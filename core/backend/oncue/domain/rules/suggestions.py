"""Pure-Python context-aware smart suggestion builders (zero external deps)."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from oncue.domain.i18n import t, t_plural
from oncue.domain.models import (
    MAX_CHECKLIST_ITEM_VISUAL_UNITS,
    MAX_CHECKLIST_ITEMS,
    MAX_TASK_DURATION_MINUTES,
    MAX_TITLE_VISUAL_UNITS,
    FreeSlotSuggestion,
    MemberStatus,
    Scope,
    ScopeMember,
    TaskCard,
    TaskState,
)
from oncue.domain.rules.privacy import is_personal_scope
from oncue.domain.rules.text_width import truncate_visual_width


def default_decline_reasons(locale: str | None = None) -> tuple[str, ...]:
    return (
        t("sug.decline.1", locale=locale),
        t("sug.decline.2", locale=locale),
        t("sug.decline.3", locale=locale),
        t("sug.decline.4", locale=locale),
    )


DEFAULT_DECLINE_REASONS: tuple[str, ...] = default_decline_reasons("en")


def format_slot_label(slot_dt: datetime, now: datetime, *, locale: str | None = None) -> str:
    local_slot = slot_dt.astimezone(now.tzinfo) if now.tzinfo else slot_dt
    local_now = now
    delta_days = (local_slot.date() - local_now.date()).days
    hm = local_slot.strftime("%H:%M")
    if delta_days == 0:
        return t("sug.slot.today", locale=locale, hm=hm)
    if delta_days == 1:
        return t("sug.slot.tomorrow", locale=locale, hm=hm)
    if delta_days == 2:
        return t("sug.slot.day_after", locale=locale, hm=hm)
    return f"{local_slot.strftime('%m/%d')} {hm}"


def clamp_suggestion_title(raw: str) -> str:
    return truncate_visual_width(raw.strip(), MAX_TITLE_VISUAL_UNITS) or t("sug.fallback_title")


def clamp_suggestion_checklist(items: list[str] | tuple[str, ...]) -> list[str]:
    out: list[str] = []
    for item in items:
        clean = truncate_visual_width(item.strip(), MAX_CHECKLIST_ITEM_VISUAL_UNITS)
        if clean:
            out.append(clean)
        if len(out) >= MAX_CHECKLIST_ITEMS:
            break
    return out


def build_deterministic_negotiation_suggestions(
    *,
    task: TaskCard,
    free_slots: tuple[FreeSlotSuggestion, ...],
    members_with_load: list[tuple[ScopeMember, int]],
    actor_user_id: str,
    now: datetime,
) -> list[dict[str, Any]]:
    """Build instant, conflict-checked negotiation proposals from live calendar & roster."""
    suggestions: list[dict[str, Any]] = []

    # 1. Free-slot schedule counter-proposals (avoid echoing exact same due_at)
    slot_added = 0
    for idx, slot in enumerate(free_slots):
        if task.due_at is not None and abs((slot.start_at - task.due_at).total_seconds()) < 60:
            continue
        label_dt = format_slot_label(slot.start_at, now)
        suggestions.append(
            {
                "suggestion_id": f"det_slot_{idx + 1}",
                "source": "deterministic",
                "label": t("sug.neg.slot_label", slot=label_dt),
                "description": t("sug.neg.slot_desc", mins=task.duration_minutes),
                "stance": "COUNTER_TERMS",
                "raw_message": t("sug.neg.slot_msg", slot=label_dt, mins=task.duration_minutes),
                "summary_for_recipient": t("sug.neg.slot_summary", slot=label_dt, mins=task.duration_minutes),
                "proposed_changes": {
                    "due_at": slot.start_at.isoformat(),
                    "duration_minutes": task.duration_minutes,
                    "time_mode": "EXACT",
                },
            }
        )
        slot_added += 1
        if slot_added >= 2:
            break

    # 2. Scope / deliverable phased delivery or duration adjustment
    if task.checklist or task.duration_minutes >= 60:
        first_focus = task.checklist[0] if task.checklist else task.title
        phased_deliv = truncate_visual_width(t("sug.neg.split_deliv", focus=first_focus), 60)
        reduced_dur = max(30, min(task.duration_minutes - 30, 60)) if task.duration_minutes >= 90 else None
        ch: dict[str, Any] = {"deliverable": phased_deliv}
        if reduced_dur is not None:
            ch["duration_minutes"] = reduced_dur
        suggestions.append(
            {
                "suggestion_id": "det_scope_split",
                "source": "deterministic",
                "label": t("sug.neg.split_label"),
                "description": t("sug.neg.split_desc"),
                "stance": "PROPOSE_CHANGES",
                "raw_message": t("sug.neg.split_msg", deliv=phased_deliv),
                "summary_for_recipient": t("sug.neg.split_summary", focus=first_focus),
                "proposed_changes": ch,
            }
        )
    else:
        bumped = min(MAX_TASK_DURATION_MINUTES, task.duration_minutes + 30)
        suggestions.append(
            {
                "suggestion_id": "det_extend_duration",
                "source": "deterministic",
                "label": t("sug.neg.extend_label", mins=bumped),
                "description": t("sug.neg.extend_desc"),
                "stance": "COUNTER_TERMS",
                "raw_message": t("sug.neg.extend_msg", mins=bumped),
                "summary_for_recipient": t("sug.neg.extend_summary", mins=bumped),
                "proposed_changes": {"duration_minutes": bumped},
            }
        )

    # 3. Lowest-load collaborator reassignment option
    candidates = [
        (m, load)
        for m, load in members_with_load
        if m.user_id != actor_user_id and m.status == MemberStatus.ACTIVE
    ]
    if candidates:
        candidates.sort(key=lambda pair: (pair[0].user_id == task.creator_id, pair[1], pair[0].display_name))
        best_member, best_load = candidates[0]
        suggestions.append(
            {
                "suggestion_id": f"det_reassign_{best_member.user_id}",
                "source": "deterministic",
                "label": t_plural("sug.neg.reassign_label", best_load, name=best_member.display_name),
                "description": t("sug.neg.reassign_desc", name=best_member.display_name),
                "stance": "REQUEST_REASSIGN",
                "raw_message": t_plural("sug.neg.reassign_msg", best_load, name=best_member.display_name),
                "summary_for_recipient": t("sug.neg.reassign_summary", name=best_member.display_name, count=best_load),
                "proposed_changes": {"suggested_assignee_id": best_member.user_id},
            }
        )

    return suggestions


def build_deterministic_scope_task_suggestions(
    *,
    scope: Scope,
    scope_tasks: list[TaskCard],
    members_with_load: list[tuple[ScopeMember, int]],
    preferred_assignee_id: str | None,
    assignee_free_slots: tuple[FreeSlotSuggestion, ...],
    current_user_id: str,
    now: datetime,
) -> list[dict[str, Any]]:
    """Build instant, context-aware task creation/assignment presets for a workspace."""
    is_personal = is_personal_scope(scope.scope_id)
    valid_ids = {m.user_id for m, _ in members_with_load}
    default_assignee = preferred_assignee_id if preferred_assignee_id in valid_ids else None
    if default_assignee is None and members_with_load:
        sorted_members = sorted(
            members_with_load,
            key=lambda pair: (pair[1], pair[0].user_id == current_user_id, pair[0].display_name),
        )
        default_assignee = sorted_members[0][0].user_id
    if default_assignee is None:
        default_assignee = current_user_id

    member_names = {m.user_id: m.display_name for m, _ in members_with_load}
    default_slot = assignee_free_slots[0] if assignee_free_slots else None
    default_due = default_slot.start_at.isoformat() if default_slot is not None else None
    default_time_mode = "EXACT" if default_due else "FLEXIBLE"
    slot_hint = (
        t("sug.scope.slot_hint", slot=format_slot_label(default_slot.start_at, now))
        if default_slot
        else ""
    )

    suggestions: list[dict[str, Any]] = []
    seen_titles: set[str] = set()

    def _push_item(
        *,
        suggestion_id: str,
        title: str,
        checklist: list[str],
        deliverable: str,
        description: str,
        assignee_id: str,
        duration_minutes: int = 60,
        time_mode: str = default_time_mode,
        due_at: str | None = default_due,
    ) -> None:
        clean_title = clamp_suggestion_title(title)
        if clean_title in seen_titles:
            return
        seen_titles.add(clean_title)
        suggestions.append(
            {
                "suggestion_id": suggestion_id,
                "source": "deterministic",
                "title": clean_title,
                "checklist": clamp_suggestion_checklist(checklist),
                "deliverable": deliverable[:80],
                "assignee_id": assignee_id,
                "assignee_name": member_names.get(assignee_id, assignee_id),
                "duration_minutes": duration_minutes,
                "time_mode": time_mode,
                "due_at": due_at,
                "description": description,
            }
        )

    # 1. Context-derived follow-ups from active & conflicting scope tasks
    live_tasks = [t for t in scope_tasks if t.state not in (TaskState.DONE, TaskState.CANCELLED_NOTICE)]
    for idx, t_item in enumerate(live_tasks[:2]):
        if t_item.state == TaskState.CONFLICT or t_item.assignee_id == "UNASSIGNED":
            _push_item(
                suggestion_id=f"det_ctx_conflict_{idx}",
                title=t("sug.scope.ctx_conflict_title", title=t_item.title),
                checklist=[t("sug.scope.ctx_conflict_c1"), t("sug.scope.ctx_conflict_c2")],
                deliverable=t("sug.scope.ctx_conflict_deliv"),
                description=t("sug.scope.ctx_conflict_desc", title=t_item.title, hint=slot_hint),
                assignee_id=default_assignee,
                duration_minutes=30,
            )
        else:
            reviewer = current_user_id if t_item.assignee_id != current_user_id else default_assignee
            _push_item(
                suggestion_id=f"det_ctx_follow_{idx}",
                title=t("sug.scope.ctx_review_title", title=t_item.title),
                checklist=[t("sug.scope.ctx_review_c1"), t("sug.scope.ctx_review_c2")],
                deliverable=t("sug.scope.ctx_review_deliv", title=t_item.title),
                description=t("sug.scope.ctx_review_desc", title=t_item.title, hint=slot_hint),
                assignee_id=reviewer,
                duration_minutes=30,
            )

    # 2. Clean workspace starter / cadence presets up to 4 items total
    cadence_presets = (
        [
            (
                "det_personal_focus",
                t("sug.scope.personal_focus_title"),
                [t("sug.scope.personal_focus_c1"), t("sug.scope.personal_focus_c2")],
                t("sug.scope.personal_focus_deliv"),
                t("sug.scope.personal_focus_desc"),
                45,
            ),
            (
                "det_personal_review",
                t("sug.scope.personal_review_title"),
                [t("sug.scope.personal_review_c1"), t("sug.scope.personal_review_c2")],
                t("sug.scope.personal_review_deliv"),
                t("sug.scope.personal_review_desc"),
                30,
            ),
        ]
        if is_personal
        else [
            (
                "det_team_sync",
                t("sug.scope.team_sync_title"),
                [t("sug.scope.team_sync_c1"), t("sug.scope.team_sync_c2")],
                t("sug.scope.team_sync_deliv"),
                t("sug.scope.team_sync_desc", hint=slot_hint),
                45,
            ),
            (
                "det_team_integration",
                t("sug.scope.team_int_title"),
                [t("sug.scope.team_int_c1"), t("sug.scope.team_int_c2")],
                t("sug.scope.team_int_deliv"),
                t("sug.scope.team_int_desc", hint=slot_hint),
                60,
            ),
            (
                "det_team_docs",
                t("sug.scope.team_docs_title"),
                [t("sug.scope.team_docs_c1"), t("sug.scope.team_docs_c2")],
                t("sug.scope.team_docs_deliv"),
                t("sug.scope.team_docs_desc", hint=slot_hint),
                45,
            ),
        ]
    )

    for pid, p_title, p_list, p_deliv, p_desc, p_dur in cadence_presets:
        if len(suggestions) >= 4:
            break
        _push_item(
            suggestion_id=pid,
            title=p_title,
            checklist=p_list,
            deliverable=p_deliv,
            description=p_desc,
            assignee_id=default_assignee,
            duration_minutes=p_dur,
        )

    return suggestions[:4]
