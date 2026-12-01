"""Deterministic post-LLM reconciliation (`domain.reconcile`) enforcing hard invariants."""

from __future__ import annotations

import calendar
import re
from datetime import date, datetime, timedelta

from oncue.domain.models import (
    MAX_CHECKLIST_ITEM_CHARS,
    MAX_CHECKLIST_ITEMS,
    MAX_MISSING_SLOTS,
    MAX_TITLE_CHARS,
    DraftTaskProposal,
    PerspectiveMeta,
    Scope,
    ScopeMember,
    TimeMode,
    UserPreferences,
)
from oncue.domain.rules.perspective import resolve_deterministic_assignee
from oncue.domain.rules.time_resolver import resolve_anchor_datetime

_FLEXIBLE_CUES_RE = re.compile(
    r"(?:有空|抽空|找时间|随时|月底前|月底之前|这月底|本月底|这周内|本周内|下周内|顺便|啥时候.{0,6}啥时候)"
)


def _infer_flex_anchor_date(text: str, now: datetime) -> str | None:
    """Infer concrete deadline window date for common Chinese flexible deadlines."""
    if any(tok in text for tok in ("这月底", "本月底", "月底前", "月底之前")):
        last_day = calendar.monthrange(now.year, now.month)[1]
        return date(now.year, now.month, last_day).isoformat()
    if "下周内" in text:
        days_to_next_sun = (6 - now.weekday()) + 7
        return (now.date() + timedelta(days=days_to_next_sun)).isoformat()
    if any(tok in text for tok in ("这周内", "本周内")):
        days_to_sun = 6 - now.weekday()
        return (now.date() + timedelta(days=days_to_sun)).isoformat()
    return None


def reconcile_draft_proposals(
    *,
    proposals: list[DraftTaskProposal],
    raw_text: str,
    perspective: PerspectiveMeta,
    scope: Scope | None,
    scope_members: list[ScopeMember],
    prefs_by_user: dict[str, UserPreferences],
    is_personal_scope: bool,
    valid_fact_ids: set[str],
    now: datetime,
) -> list[DraftTaskProposal]:
    """Sanitize and deterministically clamp every LLM output before human review or persistence."""
    reconciled: list[DraftTaskProposal] = []
    valid_draft_ids = {p.draft_id for p in proposals}

    for p in proposals:
        source_slice = p.source_excerpt or raw_text
        assignee_id = resolve_deterministic_assignee(
            text=source_slice,
            candidate_assignee=p.assignee_id,
            perspective=perspective,
            scope_members=scope_members,
            is_personal_scope=is_personal_scope,
            full_raw_text=raw_text,
        )

        # Enforce 4-element length bounds cleanly
        clean_title = p.title.strip()[:MAX_TITLE_CHARS] or "待整理任务"
        clean_checklist = [item.strip()[:MAX_CHECKLIST_ITEM_CHARS] for item in p.checklist if item.strip()][
            :MAX_CHECKLIST_ITEMS
        ]
        clean_slots = [s.strip()[:24] for s in p.missing_slots if s.strip()][:MAX_MISSING_SLOTS]
        clean_facts = [fid for fid in p.fact_refs if fid in valid_fact_ids]
        clean_deps = [did for did in p.depends_on_draft_ids if did in valid_draft_ids and did != p.draft_id]

        # Deterministic time resolution: whenever (anchor_date, anchor) exist, compute exact clock from user prefs
        resolved_dt: datetime | None = p.exact_datetime
        resolved_mode = p.time_mode
        resolved_anchor_date = p.anchor_date
        if p.anchor_date and p.anchor is not None:
            try:
                parsed_date = datetime.fromisoformat(p.anchor_date).date()
                user_prefs = prefs_by_user.get(assignee_id)
                resolved_dt = resolve_anchor_datetime(
                    anchor_date=parsed_date,
                    anchor=p.anchor,
                    prefs=user_prefs,
                    scope=scope,
                )
                resolved_mode = TimeMode.EXACT
            except ValueError:
                resolved_mode = TimeMode.TBD
                resolved_dt = None
        elif resolved_mode == TimeMode.EXACT and resolved_dt is None:
            resolved_mode = TimeMode.TBD
        elif resolved_mode == TimeMode.EXACT and resolved_dt is not None:
            if resolved_dt.tzinfo is None:
                # Never trust naive datetimes from LLM; drop to TBD
                resolved_mode = TimeMode.TBD
                resolved_dt = None
            elif resolved_dt < now and (now - resolved_dt).days > 365:
                resolved_mode = TimeMode.TBD
                resolved_dt = None

        if resolved_mode == TimeMode.TBD and resolved_dt is None and _FLEXIBLE_CUES_RE.search(source_slice):
            resolved_mode = TimeMode.FLEXIBLE
            if not resolved_anchor_date:
                resolved_anchor_date = _infer_flex_anchor_date(source_slice, now)
        elif resolved_mode == TimeMode.FLEXIBLE and not resolved_anchor_date:
            resolved_anchor_date = _infer_flex_anchor_date(source_slice, now)

        reconciled.append(
            DraftTaskProposal(
                draft_id=p.draft_id,
                title=clean_title,
                checklist=clean_checklist,
                deliverable=p.deliverable.strip()[:80] if p.deliverable else None,
                assignee_id=assignee_id,
                time_mode=resolved_mode,
                exact_datetime=resolved_dt,
                anchor_date=resolved_anchor_date,
                anchor=p.anchor,
                duration_minutes=max(15, min(8 * 60, p.duration_minutes or 60)),
                depends_on_draft_ids=clean_deps,
                depends_on_task_ids=list(p.depends_on_task_ids),
                fact_refs=clean_facts,
                missing_slots=clean_slots,
                source_span_id=p.source_span_id,
                source_excerpt=p.source_excerpt,
            )
        )

    # Intra-batch overlap guard for EXACT drafts assigned to the same real member
    by_user: dict[str, list[DraftTaskProposal]] = {}
    for draft in reconciled:
        if draft.time_mode == TimeMode.EXACT and draft.exact_datetime is not None and draft.assignee_id != "UNASSIGNED":
            by_user.setdefault(draft.assignee_id, []).append(draft)

    for items in by_user.values():
        items.sort(key=lambda d: d.exact_datetime or now)
        for prev, curr in zip(items, items[1:]):
            assert prev.exact_datetime is not None and curr.exact_datetime is not None
            prev_end = prev.exact_datetime + timedelta(minutes=prev.duration_minutes)
            if prev_end <= curr.exact_datetime:
                continue
            gap_minutes = int((curr.exact_datetime - prev.exact_datetime).total_seconds() // 60)
            if prev.anchor is not None and curr.anchor is None and gap_minutes >= 15:
                prev.duration_minutes = gap_minutes
                prev_end = prev.exact_datetime + timedelta(minutes=prev.duration_minutes)
            if prev_end > curr.exact_datetime and "与同日日程时间重叠" not in curr.missing_slots:
                curr.missing_slots = [*curr.missing_slots, "与同日日程时间重叠"][:MAX_MISSING_SLOTS]

    return reconciled
