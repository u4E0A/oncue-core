"""Deterministic post-LLM reconciliation (`domain.reconcile`) enforcing language-agnostic hard invariants."""

from __future__ import annotations

from datetime import date, datetime, timedelta

from oncue.domain.i18n import t
from oncue.domain.models import (
    MAX_CHECKLIST_ITEM_VISUAL_UNITS,
    MAX_CHECKLIST_ITEMS,
    MAX_MISSING_SLOTS,
    MAX_TASK_DURATION_MINUTES,
    MAX_TITLE_VISUAL_UNITS,
    DraftTaskProposal,
    PerspectiveMeta,
    Scope,
    ScopeMember,
    TimeMode,
    UserPreferences,
)
from oncue.domain.rules.perspective import resolve_deterministic_assignee
from oncue.domain.rules.text_width import truncate_visual_width
from oncue.domain.rules.time_resolver import resolve_anchor_datetime


def _parse_iso_date(raw: str | None) -> str | None:
    if not raw:
        return None
    clean = raw.strip()
    if not clean:
        return None
    try:
        return date.fromisoformat(clean).isoformat()
    except ValueError:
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
            assignee_relation=p.assignee_relation,
        )

        # Enforce 4-element visual-width bounds cleanly (30 units = 15 CJK / 30 Latin chars)
        clean_title = truncate_visual_width(p.title.strip(), MAX_TITLE_VISUAL_UNITS) or t("task.default_title")
        clean_checklist = [
            item_str
            for item in p.checklist
            if (item_str := truncate_visual_width(item.strip(), MAX_CHECKLIST_ITEM_VISUAL_UNITS))
        ][:MAX_CHECKLIST_ITEMS]
        clean_slots = [s.strip()[:24] for s in p.missing_slots if s.strip()][:MAX_MISSING_SLOTS]
        clean_facts = [fid for fid in p.fact_refs if fid in valid_fact_ids]
        clean_deps = [did for did in p.depends_on_draft_ids if did in valid_draft_ids and did != p.draft_id]

        # Deterministic time resolution: whenever (anchor_date, anchor) exist, compute exact clock from user prefs
        today = now.date()
        resolved_dt: datetime | None = p.exact_datetime
        resolved_mode = p.time_mode
        resolved_anchor = p.anchor
        raw_anchor_date = (p.anchor_date or "").strip()
        raw_flex_end = (p.flex_window_end or "").strip()
        parsed_anchor_date = _parse_iso_date(p.anchor_date)
        parsed_flex_end = _parse_iso_date(p.flex_window_end)
        anchor_date_invalid_or_stale = bool(raw_anchor_date) and (
            parsed_anchor_date is None or (today - date.fromisoformat(parsed_anchor_date)).days > 365
        )
        flex_end_invalid_or_stale = bool(raw_flex_end) and (
            parsed_flex_end is None or (today - date.fromisoformat(parsed_flex_end)).days > 365
        )
        resolved_anchor_date = None if anchor_date_invalid_or_stale else parsed_anchor_date
        clean_flex_end = None if flex_end_invalid_or_stale else parsed_flex_end

        if resolved_anchor_date and resolved_anchor is not None:
            parsed_date = date.fromisoformat(resolved_anchor_date)
            user_prefs = prefs_by_user.get(assignee_id)
            resolved_dt = resolve_anchor_datetime(
                anchor_date=parsed_date,
                anchor=resolved_anchor,
                prefs=user_prefs,
                scope=scope,
            )
            resolved_mode = TimeMode.EXACT
            clean_flex_end = None
        elif anchor_date_invalid_or_stale and resolved_anchor is not None:
            resolved_mode = TimeMode.TBD
            resolved_dt = None
            resolved_anchor = None
            clean_flex_end = None

        if resolved_mode == TimeMode.EXACT:
            if (
                resolved_dt is None
                or resolved_dt.tzinfo is None
                or (resolved_dt < now and (now - resolved_dt).days > 365)
            ):
                # Never trust naive or absurdly stale datetimes from LLM; drop to TBD
                resolved_mode = TimeMode.TBD
                resolved_dt = None
                resolved_anchor = None
                resolved_anchor_date = None
                clean_flex_end = None
            else:
                clean_flex_end = None

        if resolved_mode == TimeMode.FLEXIBLE and (
            flex_end_invalid_or_stale or (not raw_flex_end and anchor_date_invalid_or_stale)
        ):
            resolved_mode = TimeMode.TBD
            resolved_dt = None
            resolved_anchor = None
            resolved_anchor_date = None
            clean_flex_end = None

        if resolved_mode == TimeMode.TBD and resolved_dt is None and clean_flex_end is not None:
            resolved_mode = TimeMode.FLEXIBLE

        if resolved_mode == TimeMode.FLEXIBLE:
            resolved_dt = None
            resolved_anchor = None
            clean_flex_end = clean_flex_end or resolved_anchor_date
            resolved_anchor_date = clean_flex_end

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
                anchor=resolved_anchor,
                duration_minutes=max(1, min(MAX_TASK_DURATION_MINUTES, p.duration_minutes or 60)),
                assignee_relation=p.assignee_relation,
                flex_window_end=clean_flex_end,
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
        overlap_label = t("task.overlap_slot")
        for idx, curr in enumerate(items):
            assert curr.exact_datetime is not None
            has_overlap = False
            for prev in items[:idx]:
                assert prev.exact_datetime is not None
                prev_end = prev.exact_datetime + timedelta(minutes=prev.duration_minutes)
                if prev_end <= curr.exact_datetime:
                    continue
                gap_minutes = int((curr.exact_datetime - prev.exact_datetime).total_seconds() // 60)
                if prev.anchor is not None and curr.anchor is None and gap_minutes >= 15:
                    prev.duration_minutes = gap_minutes
                    prev_end = prev.exact_datetime + timedelta(minutes=prev.duration_minutes)
                if prev_end > curr.exact_datetime:
                    has_overlap = True
            if has_overlap and overlap_label not in curr.missing_slots:
                curr.missing_slots = [*curr.missing_slots, overlap_label][:MAX_MISSING_SLOTS]

    return reconciled
