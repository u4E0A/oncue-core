"""Deterministic post-LLM reconciliation for task counter-proposals (zero external deps)."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any
from zoneinfo import ZoneInfo

from oncue.domain.errors import ValidationError
from oncue.domain.i18n import t
from oncue.domain.models import (
    MAX_CHECKLIST_ITEM_VISUAL_UNITS,
    MAX_CHECKLIST_ITEMS,
    MAX_TASK_DURATION_MINUTES,
    Scope,
    ScopeMember,
    TaskCard,
    TaskNegotiationStance,
    TimeAnchor,
    TimeMode,
    UserPreferences,
)
from oncue.domain.rules.perspective import resolve_member_candidate
from oncue.domain.rules.text_width import truncate_visual_width
from oncue.domain.rules.time_resolver import resolve_anchor_datetime, resolve_work_window

VALID_BARGAIN_STANCES: tuple[TaskNegotiationStance, ...] = (
    "COUNTER_TERMS",
    "PROPOSE_CHANGES",
    "REQUEST_REASSIGN",
    "SUGGEST_CANCEL",
)


def _clamp_stance(raw: str | None, *, suggested_assignee_id: str | None) -> TaskNegotiationStance:
    if raw in VALID_BARGAIN_STANCES:
        return raw
    if suggested_assignee_id is not None:
        return "REQUEST_REASSIGN"
    return "PROPOSE_CHANGES"


def _resolve_candidate_assignee(
    raw_candidate: str | None,
    scope_members: list[ScopeMember],
) -> str | None:
    if not raw_candidate:
        return None
    clean = raw_candidate.strip()
    if not clean:
        return None
    if clean.upper() == "UNASSIGNED":
        return "UNASSIGNED"
    valid_ids = {m.user_id for m in scope_members}
    if clean in valid_ids:
        return clean
    matched = resolve_member_candidate(clean, scope_members)
    return matched if (matched and matched != "AMBIGUOUS" and matched in valid_ids) else None


def _parse_iso_datetime(raw: str | datetime | None, default_tz_name: str) -> datetime | None:
    if raw is None:
        return None
    if isinstance(raw, datetime):
        dt = raw
    else:
        clean = raw.strip()
        if not clean:
            return None
        try:
            dt = datetime.fromisoformat(clean)
        except ValueError:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=ZoneInfo(default_tz_name))
    return dt


def _parse_anchor_date(raw: str | None) -> date | None:
    if not raw:
        return None
    clean = raw.strip()
    if not clean:
        return None
    try:
        return date.fromisoformat(clean)
    except ValueError:
        return None


def _parse_anchor(raw: str | TimeAnchor | None) -> TimeAnchor | None:
    if raw is None:
        return None
    if isinstance(raw, TimeAnchor):
        return raw
    try:
        return TimeAnchor(raw.strip().upper())
    except ValueError:
        return None


def reconcile_negotiation_proposal(
    *,
    task: TaskCard,
    scope: Scope | None,
    scope_members: list[ScopeMember],
    prefs_by_user: dict[str, UserPreferences],
    raw_message: str,
    stance: str | None = None,
    proposed_due_at: str | datetime | None = None,
    proposed_anchor_date: str | None = None,
    proposed_anchor: str | TimeAnchor | None = None,
    proposed_duration_minutes: int | None = None,
    proposed_time_mode: str | TimeMode | None = None,
    proposed_deliverable: str | None = None,
    proposed_checklist: list[str] | None = None,
    suggested_assignee_id: str | None = None,
    summary_for_recipient: str | None = None,
) -> tuple[TaskNegotiationStance, str, dict[str, Any]]:
    """Sanitize LLM-parsed or manually submitted negotiation fields against domain invariants."""
    clean_assignee = _resolve_candidate_assignee(suggested_assignee_id, scope_members)
    clean_stance = _clamp_stance(stance, suggested_assignee_id=clean_assignee)

    target_user_id = clean_assignee if (clean_assignee and clean_assignee != "UNASSIGNED") else task.assignee_id
    target_prefs = prefs_by_user.get(target_user_id)
    _, _, tz_name = resolve_work_window(target_prefs, scope)

    resolved_due_dt: datetime | None = None
    anchor_date = _parse_anchor_date(proposed_anchor_date)
    anchor = _parse_anchor(proposed_anchor)
    if anchor_date is not None and anchor is not None:
        resolved_due_dt = resolve_anchor_datetime(
            anchor_date=anchor_date,
            anchor=anchor,
            prefs=target_prefs,
            scope=scope,
        )
    elif proposed_due_at is not None:
        resolved_due_dt = _parse_iso_datetime(proposed_due_at, tz_name)

    resolved_mode: str | None = None
    if proposed_time_mode is not None:
        try:
            resolved_mode = TimeMode(str(proposed_time_mode).strip().upper()).value
        except ValueError:
            resolved_mode = None
    if resolved_due_dt is not None and resolved_mode is None:
        resolved_mode = TimeMode.EXACT.value

    resolved_duration: int | None = None
    if proposed_duration_minutes is not None:
        if isinstance(proposed_duration_minutes, bool):
            raise ValidationError(t("task.val.summary"))
        try:
            parsed_dur = int(proposed_duration_minutes)
        except (TypeError, ValueError) as exc:
            raise ValidationError(t("task.val.summary")) from exc
        resolved_duration = max(1, min(MAX_TASK_DURATION_MINUTES, parsed_dur))

    resolved_deliverable: str | None = None
    if proposed_deliverable is not None:
        stripped_deliv = proposed_deliverable.strip()
        if stripped_deliv:
            resolved_deliverable = stripped_deliv[:500]

    resolved_checklist: list[str] | None = None
    if proposed_checklist is not None:
        cleaned_items = [
            item_str
            for item in proposed_checklist
            if (item_str := truncate_visual_width(item.strip(), MAX_CHECKLIST_ITEM_VISUAL_UNITS))
        ][:MAX_CHECKLIST_ITEMS]
        if cleaned_items or proposed_checklist == []:
            resolved_checklist = cleaned_items

    clean_summary = (summary_for_recipient or "").strip()[:240]
    if not clean_summary:
        clean_summary = (raw_message or "").strip()[:160] or t("neg.default_summary")

    changes: dict[str, Any] = {}
    if resolved_due_dt is not None:
        changes["due_at"] = resolved_due_dt.isoformat()
    if resolved_duration is not None:
        changes["duration_minutes"] = resolved_duration
    if resolved_mode is not None:
        changes["time_mode"] = resolved_mode
    if resolved_deliverable is not None:
        changes["deliverable"] = resolved_deliverable
    if resolved_checklist is not None:
        changes["checklist"] = resolved_checklist
    if clean_assignee is not None:
        changes["suggested_assignee_id"] = clean_assignee

    return clean_stance, clean_summary, changes
