"""Deterministic timezone-aware schedule anchor resolver and free-slot finder."""

from __future__ import annotations

from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from oncue.domain.models import (
    FreeSlotSuggestion,
    Scope,
    TimeAnchor,
    TimeBlock,
    UserPreferences,
    WorkPreset,
)


def preset_bounds(preset: WorkPreset, custom_start: int, custom_end: int) -> tuple[int, int]:
    if preset == WorkPreset.STANDARD_9_18:
        return 9 * 60, 18 * 60
    if preset == WorkPreset.DEV_10_20:
        return 10 * 60, 20 * 60
    return custom_start, custom_end


def resolve_work_window(
    prefs: UserPreferences | None,
    scope: Scope | None,
) -> tuple[int, int, str]:
    """Precedence: User personal work preset > Scope default work preset > 09:00-18:00."""
    if prefs is not None:
        if prefs.work_preset == WorkPreset.CUSTOM or (
            prefs.work_start_min,
            prefs.work_end_min,
        ) != (9 * 60, 18 * 60):
            return prefs.work_start_min, prefs.work_end_min, prefs.timezone
        start_min, end_min = preset_bounds(prefs.work_preset, prefs.work_start_min, prefs.work_end_min)
        return start_min, end_min, prefs.timezone
    if scope is not None:
        start_min, end_min = preset_bounds(
            scope.default_work_preset, scope.default_work_start_min, scope.default_work_end_min
        )
        return start_min, end_min, "Asia/Shanghai"
    return 9 * 60, 18 * 60, "Asia/Shanghai"


def resolve_anchor_datetime(
    *,
    anchor_date: date,
    anchor: TimeAnchor,
    prefs: UserPreferences | None,
    scope: Scope | None,
) -> datetime:
    """Deterministically convert `(date, anchor)` using explicit work schedule & IANA timezone."""
    work_start_min, work_end_min, tz_name = resolve_work_window(prefs, scope)
    tz = ZoneInfo(tz_name)

    if anchor == TimeAnchor.WORK_START:
        minutes = work_start_min
    elif anchor == TimeAnchor.NOON:
        minutes = 12 * 60
    elif anchor == TimeAnchor.WORK_END:
        minutes = work_end_min
    else:  # TimeAnchor.EVENING
        minutes = max(work_end_min, 20 * 60)

    hour, minute = divmod(minutes, 60)
    if hour >= 24:
        anchor_date = anchor_date + timedelta(days=1)
        hour -= 24
    return datetime.combine(anchor_date, time(hour=hour, minute=minute), tzinfo=tz)


def find_overlapping_blocks(
    start_at: datetime,
    end_at: datetime,
    blocks: list[TimeBlock],
    *,
    exclude_source_id: str | None = None,
) -> list[TimeBlock]:
    overlapping: list[TimeBlock] = []
    for block in blocks:
        if exclude_source_id is not None and block.source_id == exclude_source_id:
            continue
        if block.start_at < end_at and block.end_at > start_at:
            overlapping.append(block)
    return sorted(overlapping, key=lambda b: b.start_at)


def suggest_free_slots(
    *,
    search_from: datetime,
    duration_minutes: int,
    blocks: list[TimeBlock],
    prefs: UserPreferences | None,
    scope: Scope | None,
    max_suggestions: int = 2,
    horizon_days: int = 7,
    work_days: tuple[int, ...] = (0, 1, 2, 3, 4),
) -> tuple[FreeSlotSuggestion, ...]:
    """Deterministically scan work hours over upcoming days for zero-conflict openings."""
    if duration_minutes <= 0:
        return ()
    work_start_min, work_end_min, tz_name = resolve_work_window(prefs, scope)
    tz = ZoneInfo(tz_name)
    local_start = search_from.astimezone(tz)
    suggestions: list[FreeSlotSuggestion] = []
    step = timedelta(minutes=30)
    duration = timedelta(minutes=duration_minutes)

    clamped_start = max(0, min(work_start_min, 24 * 60 - 1))
    clamped_end = max(clamped_start + 1, min(work_end_min, 24 * 60))
    work_span = clamped_end - clamped_start

    primary_days = [
        day_offset
        for day_offset in range(horizon_days)
        if (local_start.date() + timedelta(days=day_offset)).weekday() in work_days
    ]
    fallback_days = [
        day_offset
        for day_offset in range(horizon_days)
        if (local_start.date() + timedelta(days=day_offset)).weekday() not in work_days
    ]

    for day_offsets in (primary_days, fallback_days):
        for day_offset in day_offsets:
            day = local_start.date() + timedelta(days=day_offset)
            day_midnight = datetime.combine(day, time(0, 0), tzinfo=tz)
            day_start = day_midnight + timedelta(minutes=clamped_start)
            day_end = day_midnight + timedelta(minutes=clamped_end)
            cursor = max(day_start, local_start)
            # Align cursor strictly upward to 30-min boundary without rounding backward
            rem = cursor.minute % 30
            if rem != 0 or cursor.second != 0 or cursor.microsecond != 0:
                cursor = cursor.replace(second=0, microsecond=0) + timedelta(minutes=(30 - rem))

            if duration_minutes <= work_span:
                while cursor + duration <= day_end:
                    candidate_end = cursor + duration
                    if not find_overlapping_blocks(cursor, candidate_end, blocks):
                        suggestions.append(FreeSlotSuggestion(start_at=cursor, end_at=candidate_end))
                        if len(suggestions) >= max_suggestions:
                            return tuple(suggestions)
                        cursor = candidate_end
                    else:
                        cursor += step
            else:
                # Allow long/overnight tasks (> work span) to start within work hours.
                while cursor < day_end:
                    candidate_end = cursor + duration
                    if not find_overlapping_blocks(cursor, candidate_end, blocks):
                        suggestions.append(FreeSlotSuggestion(start_at=cursor, end_at=candidate_end))
                        if len(suggestions) >= max_suggestions:
                            return tuple(suggestions)
                        cursor = max(day_end, candidate_end)
                    else:
                        cursor += step
    return tuple(suggestions)
