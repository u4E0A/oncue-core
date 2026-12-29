"""Deterministic anti-disturbance notifications: 3 hard triggers, cooldown, quiet hours, and 5s undo grace."""

from __future__ import annotations

from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from oncue.domain.models import (
    DEFAULT_COOLDOWN_MINUTES,
    UNDO_GRACE_SECONDS,
    PendingNotification,
    Scope,
    TaskCard,
    UserPreferences,
)
from oncue.domain.rules.time_resolver import resolve_work_window


def is_in_cooldown(
    last_notified_at: datetime | None,
    now: datetime,
    cooldown_minutes: int = DEFAULT_COOLDOWN_MINUTES,
) -> bool:
    if last_notified_at is None:
        return False
    return (now - last_notified_at) < timedelta(minutes=cooldown_minutes)


def compute_delivery_time(
    *,
    now: datetime,
    prefs: UserPreferences | None,
    scope: Scope | None,
    use_undo_grace: bool = False,
) -> datetime:
    """Apply optional 5s undo grace window, then defer past quiet hours to next WORK_START."""
    candidate = now + timedelta(seconds=UNDO_GRACE_SECONDS if use_undo_grace else 0)
    if prefs is None or prefs.quiet_start_min is None or prefs.quiet_end_min is None:
        return candidate

    work_start_min, _, tz_name = resolve_work_window(prefs, scope)
    tz = ZoneInfo(tz_name)
    local_dt = candidate.astimezone(tz)
    minute_of_day = local_dt.hour * 60 + local_dt.minute
    qs = prefs.quiet_start_min
    qe = prefs.quiet_end_min

    in_quiet = False
    if qs > qe:  # crosses midnight (e.g., 22:00 -> 09:00)
        in_quiet = minute_of_day >= qs or minute_of_day < qe
        target_day = local_dt.date() + timedelta(days=1 if minute_of_day >= qs else 0)
    elif qs < qe:  # same day (e.g., 12:00 -> 14:00)
        in_quiet = qs <= minute_of_day < qe
        target_day = local_dt.date()
    else:
        target_day = local_dt.date()

    if not in_quiet:
        return candidate

    if qs > qe:
        wake_min = work_start_min if (qe <= work_start_min < qs) else qe
    else:
        wake_min = work_start_min if (qe <= work_start_min < 1440) else qe
    wake_min = max(0, min(1439, wake_min))
    wake_h, wake_m = divmod(wake_min, 60)
    return datetime.combine(target_day, time(wake_h, wake_m), tzinfo=tz)


def build_notification_if_eligible(
    *,
    notif_id: str,
    task: TaskCard,
    trigger_kind: str,
    title: str,
    body: str,
    now: datetime,
    prefs: UserPreferences | None,
    scope: Scope | None,
    use_undo_grace: bool = False,
    bypass_cooldown: bool = False,
) -> PendingNotification | None:
    cooldown = prefs.cooldown_minutes if prefs else DEFAULT_COOLDOWN_MINUTES
    if not bypass_cooldown and is_in_cooldown(task.last_notified_at, now, cooldown):
        return None
    scheduled_after = compute_delivery_time(
        now=now,
        prefs=prefs,
        scope=scope,
        use_undo_grace=use_undo_grace,
    )
    return PendingNotification(
        notif_id=notif_id,
        user_id=task.assignee_id,
        task_id=task.task_id,
        trigger_kind=trigger_kind,  # type: ignore[arg-type]
        title=title,
        body=body,
        scheduled_after=scheduled_after,
        created_at=now,
    )
