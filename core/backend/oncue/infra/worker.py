"""Background asyncio worker with atomic multi-instance claims, leases, and stale AI run sweep."""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import hmac
import json
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

import httpx

from oncue.domain.i18n import resolve_locale, t
from oncue.domain.models import (
    DomainEvent,
    MemberStatus,
    PendingNotification,
    Scope,
    TaskCard,
    TaskState,
    TimeMode,
    UserNotification,
    UserPreferences,
)
from oncue.domain.ports import Clock, IdGenerator, SecretCipher, UnitOfWork
from oncue.domain.rules.notifications import build_notification_if_eligible, compute_delivery_time
from oncue.domain.rules.privacy import is_personal_scope
from oncue.infra.event_bus import HybridEventBus

RETRY_BACKOFF_SECONDS = (10, 30, 120, 600, 1800)


def _format_due_soon_copy(task_title: str, remaining_min: float, locale: str) -> tuple[str, str]:
    rounded_min = max(1, round(remaining_min))
    if rounded_min < 60:
        mins_text = t(
            "notif.due_soon.mins",
            locale=locale,
            count=rounded_min,
        )
    else:
        mins_text = t(
            "notif.due_soon.hours",
            locale=locale,
            hours=round(remaining_min / 60, 1),
        )
    return (
        t("notif.due_soon.title", locale=locale, title=task_title),
        t("notif.due_soon.body", locale=locale, remaining=mins_text),
    )


class BackgroundDispatcher:
    def __init__(
        self,
        *,
        uow_factory: Callable[[], UnitOfWork],
        clock: Clock,
        id_gen: IdGenerator,
        cipher: SecretCipher,
        event_bus: HybridEventBus,
        url_validator: Callable[[str], str] | None = None,
        node_id: str = "node-local",
        ai_run_timeout_seconds: int = 900,
        use_leases: bool = False,
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._cipher = cipher
        self._event_bus = event_bus
        self._url_validator = url_validator
        self._node_id = node_id
        self._ai_run_timeout_seconds = max(30, int(ai_run_timeout_seconds))
        self._use_leases = use_leases
        self._task: asyncio.Task[None] | None = None
        self._stop_event = asyncio.Event()
        self._last_due_scan_monotonic = 0.0

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._stop_event.clear()
            self._task = asyncio.create_task(self._run_loop())

    async def stop(self) -> None:
        self._stop_event.set()
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None

    async def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            now_mono = time.monotonic()
            should_scan = (now_mono - self._last_due_scan_monotonic) >= 30.0
            with contextlib.suppress(Exception):
                await self.run_once(scan_due_soon=should_scan)
                if should_scan:
                    self._last_due_scan_monotonic = now_mono
            try:
                await asyncio.wait_for(self._stop_event.wait(), timeout=1.0)
            except TimeoutError:
                continue

    async def run_once(self, *, scan_due_soon: bool = True) -> None:
        if scan_due_soon:
            await self._scan_due_soon_tasks()
            await self._sweep_stale_ai_runs()
        await self._dispatch_due_notifications()
        await self._dispatch_due_webhooks()

    async def _sweep_stale_ai_runs(self) -> None:
        """Fail abandoned RUNNING ai_runs past timeout and idempotently refund their quota ledger."""
        now = self._clock.now()
        cutoff = now - timedelta(seconds=self._ai_run_timeout_seconds)
        events: list[DomainEvent] = []
        with self._uow_factory() as uow:
            if self._use_leases and not uow.admin.acquire_worker_lease(
                "stale_ai_runs_sweep", self._node_id, now, ttl_seconds=60
            ):
                return
            stale = uow.ai_runs.list_stale_running(cutoff, limit=50)
            for run in stale:
                run.status = "FAILED"
                run.stage = "failed"
                run.error_code = "RUN_TIMEOUT"
                run.error_detail = "Execution timed out"
                run.updated_at = now
                uow.ai_runs.save(run)
                if run.quota_request_id:
                    uow.admin.refund_ai_usage_by_request(run.quota_request_id, now)
                events.append(
                    uow.events.append_event(
                        event_uid=self._id_gen.new_id("evt"),
                        event_type="run.failed",
                        occurred_at=now,
                        scope_id=None,
                        actor_id=run.owner_user_id,
                        target_user_ids=(run.owner_user_id,),
                        payload={
                            "run_id": run.run_id,
                            "graph_name": run.graph_name,
                            "scope_id": run.scope_id,
                            "status": "FAILED",
                            "error_code": "RUN_TIMEOUT",
                            "detail": run.error_detail,
                        },
                    )
                )
            uow.commit()
        if events and self._event_bus is not None:
            await self._event_bus.publish(events)

    async def _scan_due_soon_tasks(self) -> None:
        now = self._clock.now()
        with self._uow_factory() as uow:
            if self._use_leases and not uow.admin.acquire_worker_lease(
                "due_soon_scan", self._node_id, now, ttl_seconds=60
            ):
                return
            candidates = uow.tasks.list_due_soon_candidates(now, max_horizon_minutes=1440)
            if not candidates:
                uow.commit()
                return
            default_locale = uow.admin.get_settings().default_locale
            prefs_cache: dict[str, UserPreferences] = {}
            scopes_cache: dict[str, Scope | None] = {}
            user_exists_cache: dict[str, bool] = {}
            for task in candidates:
                if (
                    task.due_at is None
                    or task.assignee_id == "UNASSIGNED"
                    or task.time_mode != TimeMode.EXACT
                    or task.state not in {TaskState.READY, TaskState.PENDING_CONFIRM}
                ):
                    continue
                uid = task.assignee_id
                if uid not in user_exists_cache:
                    user_exists_cache[uid] = uow.users.get_by_id(uid) is not None
                if not user_exists_cache[uid]:
                    continue
                if task.scope_id not in scopes_cache:
                    scopes_cache[task.scope_id] = uow.scopes.get_scope(task.scope_id)
                scope = scopes_cache[task.scope_id]
                if not is_personal_scope(task.scope_id) and scope is not None:
                    member = uow.scopes.get_member(task.scope_id, uid)
                    if member is None or member.status != MemberStatus.ACTIVE:
                        continue
                prefs = prefs_cache.get(uid)
                if prefs is None:
                    prefs = uow.users.get_preferences(uid) or UserPreferences(user_id=uid)
                    prefs_cache[uid] = prefs
                if prefs.due_soon_minutes <= 0:
                    continue

                due = task.due_at if task.due_at.tzinfo is not None else task.due_at.replace(tzinfo=now.tzinfo)
                remaining_min = (due - now).total_seconds() / 60.0
                if remaining_min <= 0 or remaining_min > prefs.due_soon_minutes:
                    continue

                active_pending = uow.notifications.list_pending_for_task(
                    task.task_id, "DUE_SOON", user_id=uid
                )
                has_valid_pending = False
                for pending_notif in active_pending:
                    p_sched = (
                        pending_notif.scheduled_after
                        if pending_notif.scheduled_after.tzinfo is not None
                        else pending_notif.scheduled_after.replace(tzinfo=now.tzinfo)
                    )
                    if p_sched >= due:
                        uow.notifications.cancel_pending_by_id(pending_notif.notif_id, now)
                    else:
                        has_valid_pending = True
                if has_valid_pending:
                    continue

                dedup_minutes = max(prefs.due_soon_minutes, prefs.cooldown_minutes)
                since = now - timedelta(minutes=dedup_minutes)
                if uow.notifications.has_recent_notification(
                    task.task_id, "DUE_SOON", since, user_id=uid, due_at=due
                ):
                    continue
                recipient_locale = resolve_locale(prefs.locale, default_locale)
                title_text, body_text = _format_due_soon_copy(
                    task.title, remaining_min, recipient_locale
                )
                notif = build_notification_if_eligible(
                    notif_id=self._id_gen.new_id("ntf"),
                    task=task,
                    trigger_kind="DUE_SOON",
                    title=title_text,
                    body=body_text,
                    now=now,
                    prefs=prefs,
                    scope=scope,
                    use_undo_grace=False,
                    bypass_cooldown=False,
                )
                if notif is not None:
                    sched_cmp = (
                        notif.scheduled_after
                        if notif.scheduled_after.tzinfo is not None
                        else notif.scheduled_after.replace(tzinfo=now.tzinfo)
                    )
                    if sched_cmp < due:
                        uow.notifications.enqueue(notif)
            uow.commit()

    @staticmethod
    def _is_pending_notification_still_valid(
        uow: UnitOfWork,
        notif: PendingNotification,
        task: TaskCard | None,
        now: datetime,
    ) -> bool:
        if task is None:
            return False
        if uow.users.get_by_id(notif.user_id) is None:
            return False
        if not is_personal_scope(task.scope_id):
            scope = uow.scopes.get_scope(task.scope_id)
            if scope is not None:
                member = uow.scopes.get_member(task.scope_id, notif.user_id)
                if member is None or member.status != MemberStatus.ACTIVE:
                    return False

        if notif.trigger_kind == "DUE_SOON":
            if (
                task.assignee_id != notif.user_id
                or task.state not in {TaskState.READY, TaskState.PENDING_CONFIRM}
                or task.time_mode != TimeMode.EXACT
                or task.due_at is None
            ):
                return False
            prefs = uow.users.get_preferences(notif.user_id) or UserPreferences(user_id=notif.user_id)
            if prefs.due_soon_minutes <= 0:
                return False
            due_dt = task.due_at if task.due_at.tzinfo is not None else task.due_at.replace(tzinfo=now.tzinfo)
            remaining_sec = (due_dt - now).total_seconds()
            return 0 < remaining_sec <= prefs.due_soon_minutes * 60
        if notif.trigger_kind == "UNLOCKED":
            return task.assignee_id == notif.user_id and task.state == TaskState.READY
        if notif.trigger_kind == "CANCELLED":
            return task.assignee_id == notif.user_id and task.state == TaskState.CANCELLED_NOTICE
        if notif.trigger_kind == "CONFLICT":
            return task.assignee_id == notif.user_id and task.state == TaskState.CONFLICT
        return task.state not in {TaskState.DONE, TaskState.CANCELLED_NOTICE}

    async def _dispatch_due_notifications(self) -> None:
        now = self._clock.now()
        emitted: list[DomainEvent] = []
        with self._uow_factory() as uow:
            due = uow.notifications.claim_due(now, holder_id=self._node_id, lease_seconds=60, limit=50)
            default_locale = uow.admin.get_settings().default_locale if due else "en"
            for n in due:
                task = uow.tasks.get_task(n.task_id)
                if not self._is_pending_notification_still_valid(uow, n, task, now):
                    uow.notifications.cancel_pending_by_id(n.notif_id, now)
                    continue
                if task is None:
                    uow.notifications.cancel_pending_by_id(n.notif_id, now)
                    continue
                prefs = uow.users.get_preferences(n.user_id) or UserPreferences(user_id=n.user_id)
                scope = uow.scopes.get_scope(task.scope_id)
                desired = compute_delivery_time(
                    now=now,
                    prefs=prefs,
                    scope=scope,
                    use_undo_grace=False,
                )
                desired_cmp = desired if desired.tzinfo is not None else desired.replace(tzinfo=now.tzinfo)
                if desired_cmp > now:
                    if n.trigger_kind == "DUE_SOON" and task.due_at is not None:
                        due_dt = (
                            task.due_at
                            if task.due_at.tzinfo is not None
                            else task.due_at.replace(tzinfo=now.tzinfo)
                        )
                        if desired_cmp >= due_dt:
                            uow.notifications.cancel_pending_by_id(n.notif_id, now)
                            continue
                    uow.notifications.reschedule_pending(n.notif_id, desired)
                    continue
                uow.notifications.mark_dispatched(n.notif_id, now)
                uow.tasks.touch_last_notified(n.task_id, now)
                detail_payload: dict[str, object] = {
                    "pending_notif_id": n.notif_id,
                    "task_id": n.task_id,
                    "trigger_kind": n.trigger_kind,
                    "scope_id": task.scope_id,
                    "task_title": task.title,
                }
                dispatch_title = n.title
                dispatch_body = n.body
                if n.trigger_kind == "DUE_SOON" and task.due_at is not None:
                    due_dt = (
                        task.due_at
                        if task.due_at.tzinfo is not None
                        else task.due_at.replace(tzinfo=now.tzinfo)
                    )
                    remaining_min = (due_dt - now).total_seconds() / 60.0
                    detail_payload["remaining_minutes"] = max(1, round(remaining_min))
                    detail_payload["due_at"] = due_dt.astimezone(UTC).isoformat()
                    recipient_locale = resolve_locale(prefs.locale, default_locale)
                    dispatch_title, dispatch_body = _format_due_soon_copy(
                        task.title, remaining_min, recipient_locale
                    )
                user_notif_id = self._id_gen.new_id("unot")
                uow.notifications.create_user_notification(
                    UserNotification(
                        notif_id=user_notif_id,
                        user_id=n.user_id,
                        category="schedule",
                        kind=n.trigger_kind,
                        title=dispatch_title,
                        body=dispatch_body,
                        detail=detail_payload,
                        action_type="task",
                        action_target_id=n.task_id,
                        created_at=now,
                    )
                )
                event_payload: dict[str, object] = {
                    "notif_id": user_notif_id,
                    "pending_notif_id": n.notif_id,
                    "task_id": n.task_id,
                    "trigger_kind": n.trigger_kind,
                    "title": dispatch_title,
                    "body": dispatch_body,
                }
                if "due_at" in detail_payload:
                    event_payload["due_at"] = detail_payload["due_at"]
                emitted.append(
                    uow.events.append_event(
                        event_uid=self._id_gen.new_id("evt"),
                        event_type="notification.dispatched",
                        occurred_at=now,
                        scope_id=task.scope_id,
                        actor_id=None,
                        target_user_ids=(n.user_id,),
                        payload=event_payload,
                    )
                )
            uow.commit()
        if emitted:
            await self._event_bus.publish(emitted)

    async def _dispatch_due_webhooks(self) -> None:
        now = self._clock.now()
        with self._uow_factory() as uow:
            due = uow.webhooks.claim_due_deliveries(now, holder_id=self._node_id, lease_seconds=60, limit=25)
            subs_by_id = {s.webhook_id: s for s in uow.webhooks.list_subscriptions(None)}
            uow.commit()
        if not due:
            return

        async with httpx.AsyncClient(timeout=10.0, follow_redirects=False) as client:
            for d in due:
                sub = subs_by_id.get(d.webhook_id)
                if sub is None or not sub.active:
                    continue
                target_url = sub.url
                blocked_err: str | None = None
                if self._url_validator is not None:
                    try:
                        target_url = await asyncio.to_thread(self._url_validator, sub.url)
                    except Exception as exc:  # noqa: BLE001
                        blocked_err = str(exc)[:240] or "Blocked outbound target"
                secret = self._cipher.decrypt(sub.secret_encrypted)
                ts = str(int(now.timestamp()))
                raw_bytes = d.payload_json.encode("utf-8")
                sig = (
                    "sha256="
                    + hmac.new(
                        secret.encode("utf-8"),
                        f"{ts}.".encode() + raw_bytes,
                        hashlib.sha256,
                    ).hexdigest()
                )
                try:
                    ev_payload = json.loads(d.payload_json)
                    ev_type = str(ev_payload.get("event_type", "unknown"))
                except Exception:
                    ev_type = "unknown"

                headers = {
                    "Content-Type": "application/json",
                    "X-OnCue-Event-Id": d.event_uid,
                    "X-OnCue-Event-Type": ev_type,
                    "X-OnCue-Timestamp": ts,
                    "X-OnCue-Signature-256": sig,
                }
                status_code: int | None = None
                err_msg: str | None = blocked_err
                ok = False
                if err_msg is None:
                    try:
                        resp = await client.post(target_url, content=raw_bytes, headers=headers)
                        status_code = resp.status_code
                        ok = 200 <= resp.status_code < 300
                        if not ok:
                            err_msg = f"HTTP {resp.status_code}"
                    except Exception as exc:
                        err_msg = str(exc)[:240]

                with self._uow_factory() as uow:
                    d.attempt_count += 1
                    d.last_status_code = status_code
                    d.last_error = err_msg
                    d.updated_at = self._clock.now()
                    if ok:
                        d.status = "DELIVERED"
                        d.next_retry_at = None
                    elif d.attempt_count >= len(RETRY_BACKOFF_SECONDS):
                        d.status = "DEAD_LETTER"
                        d.next_retry_at = None
                    else:
                        d.status = "RETRYING"
                        delay = RETRY_BACKOFF_SECONDS[d.attempt_count - 1]
                        d.next_retry_at = d.updated_at + timedelta(seconds=delay)
                    uow.webhooks.update_delivery(d)
                    uow.commit()
