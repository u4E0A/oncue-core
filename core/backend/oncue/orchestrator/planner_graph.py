"""PlannerGraph: Plan -> Verify -> Fix zero-hard-conflict closed-loop goal planning."""

from __future__ import annotations

import json
from collections.abc import Callable
from copy import deepcopy
from datetime import datetime, timedelta
from typing import Any, Literal, TypedDict, cast

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt

from oncue.domain.context_builder import ContextBuilder
from oncue.domain.models import DomainEvent, PerspectiveMeta, Principal, TimeMode
from oncue.domain.ports import Clock, EventBus, LLMProvider, UnitOfWork
from oncue.domain.rules.perspective import (
    _has_ambiguous_name_reference,
    resolve_deterministic_assignee,
)
from oncue.domain.rules.reconcile import reconcile_draft_proposals
from oncue.domain.services import TaskService
from oncue.orchestrator.ingest_graph import (
    _item_to_proposal,
    _proposal_to_dict,
    format_calendar_reference,
    format_member_roster,
    load_rendered_prompt,
    parse_flex_window_end_dt,
)
from oncue.orchestrator.schemas import IngestExtractionOutput, PlannerFixOutput
from oncue.orchestrator.tools import DomainTools


class PlannerState(TypedDict, total=False):
    run_id: str
    scope_id: str
    actor_id: str
    permissions: list[str]
    allowed_scope_ids: list[str] | None
    goal_text: str
    perspective: dict[str, Any]
    context_summary: dict[str, Any]
    drafts: list[dict[str, Any]]
    conflicts: list[dict[str, Any]]
    fix_attempts: int
    committed_task_ids: list[str]
    stage: str


def enforce_dag_chronology(drafts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Push any EXACT downstream task forward if a prerequisite finishes after it starts."""
    items = deepcopy(drafts)
    by_id = {str(d.get("draft_id")): d for d in items if d.get("draft_id")}

    for _ in range(len(items) + 1):
        changed = False
        for d in items:
            if d.get("time_mode") != "EXACT" or not d.get("exact_datetime"):
                continue
            min_start: datetime | None = None
            for dep_id in d.get("depends_on_draft_ids") or []:
                up = by_id.get(str(dep_id))
                if not up or up.get("time_mode") != "EXACT" or not up.get("exact_datetime"):
                    continue
                try:
                    up_start = datetime.fromisoformat(str(up["exact_datetime"]))
                except ValueError:
                    continue
                up_dur = int(up.get("duration_minutes") or 60)
                up_end = up_start + timedelta(minutes=up_dur)
                if min_start is None or up_end > min_start:
                    min_start = up_end
            if min_start is None:
                continue
            try:
                curr_dt = datetime.fromisoformat(str(d["exact_datetime"]))
            except ValueError:
                continue
            if curr_dt < min_start:
                d["exact_datetime"] = min_start.isoformat()
                d["anchor_date"] = None
                d["anchor"] = None
                changed = True
        if not changed:
            break
    return items


def build_planner_graph(
    *,
    uow_factory: Callable[[], UnitOfWork],
    clock: Clock,
    llm_factory: Callable[[str | None], LLMProvider],
    task_service: TaskService,
    checkpointer: BaseCheckpointSaver[Any],
    event_bus: EventBus | None = None,
    stage_callback: Callable[[str, str], Any] | None = None,
) -> Any:
    tools = DomainTools(uow_factory)
    ctx_builder = ContextBuilder()

    def _principal_from_state(state: PlannerState) -> Principal:
        allowed = state.get("allowed_scope_ids")
        return Principal(
            principal_type="user",
            user_id=state["actor_id"],
            token_id=None,
            permissions=frozenset(state.get("permissions", [])),
            allowed_scope_ids=frozenset(allowed) if allowed is not None else None,
        )

    def _perspective_from_state(state: PlannerState) -> PerspectiveMeta:
        persp_raw = state.get("perspective", {})
        mode = str(persp_raw.get("input_mode") or "self_composer")
        if mode not in ("self_composer", "im_dm", "pasted_dm_to_me", "pasted_dm_from_me", "group_chat"):
            mode = "self_composer"
        return PerspectiveMeta(
            speaker_id=str(persp_raw.get("speaker_id") or state["actor_id"]),
            addressee_id=persp_raw.get("addressee_id"),
            input_mode=cast(
                Literal["self_composer", "im_dm", "pasted_dm_to_me", "pasted_dm_from_me", "group_chat"],
                mode,
            ),
        )

    def _reconcile_items(state: PlannerState, items: list[Any]) -> list[dict[str, Any]]:
        now = clock.now()
        persp = _perspective_from_state(state)
        with uow_factory() as uow:
            scope = uow.scopes.get_scope(state["scope_id"])
            members = uow.scopes.list_members(state["scope_id"])
            prefs_map = {m.user_id: p for m in members if (p := uow.users.get_preferences(m.user_id)) is not None}
            valid_facts = {f.fact_id for f in uow.facts.list_facts_in_scope(state["scope_id"])}

        # Reconcile under group_chat rules first so explicit member assignments (even without literal excerpt name)
        # stay intact; then promote unattributed self_composer items ('self'/'unspecified') unless outsider/ambiguous.
        reconciled = reconcile_draft_proposals(
            proposals=[_item_to_proposal(it) for it in items],
            raw_text=state["goal_text"],
            perspective=PerspectiveMeta(persp.speaker_id, persp.addressee_id, "group_chat"),
            scope=scope,
            scope_members=members,
            prefs_by_user=prefs_map,
            is_personal_scope=state["scope_id"].startswith("personal/"),
            valid_fact_ids=valid_facts,
            now=now,
        )
        if persp.input_mode == "self_composer":
            for d in reconciled:
                if d.assignee_id != "UNASSIGNED":
                    continue
                if d.assignee_relation in ("outsider", "ambiguous", "addressee"):
                    continue
                slice_text = d.source_excerpt or state["goal_text"]
                if _has_ambiguous_name_reference(slice_text, members):
                    continue
                d.assignee_id = resolve_deterministic_assignee(
                    text=slice_text,
                    candidate_assignee="UNASSIGNED",
                    perspective=persp,
                    scope_members=members,
                    is_personal_scope=state["scope_id"].startswith("personal/"),
                    full_raw_text=state["goal_text"],
                    assignee_relation=d.assignee_relation,
                )
        return enforce_dag_chronology([_proposal_to_dict(p) for p in reconciled])

    async def generate_plan(state: PlannerState) -> dict[str, Any]:
        if stage_callback:
            await stage_callback(state["run_id"], "planning")
        principal = _principal_from_state(state)
        persp = _perspective_from_state(state)
        with uow_factory() as uow:
            ctx = ctx_builder.build_for_scope(uow, principal, state["scope_id"])
        llm = llm_factory(state["actor_id"])
        now = clock.now()
        cal_ref = format_calendar_reference(now)
        roster_text = format_member_roster(list(ctx.members))
        radar = tools.get_member_radar(
            state["scope_id"],
            persp.speaker_id,
            from_at=now,
            to_at=now + timedelta(days=10),
        )
        hard_locks = [b for b in radar.get("blocks", []) if b.get("rigidity") == "HARD_LOCK"]
        sys_prompt = load_rendered_prompt(
            uow_factory,
            "planner_generate",
            {
                "calendar_ref": cal_ref,
                "scope_id": state["scope_id"],
                "input_mode": persp.input_mode,
                "speaker_id": persp.speaker_id,
                "addressee_id": str(persp.addressee_id or "None"),
                "roster_text": roster_text,
                "canonical_facts": json.dumps(list(ctx.facts), ensure_ascii=False),
                "hot_tasks": json.dumps(list(ctx.hot_tasks), ensure_ascii=False),
                "hard_locks": json.dumps(hard_locks, ensure_ascii=False),
            },
        )
        out = await llm.generate_structured(
            role="planning",
            messages=[
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": state["goal_text"]},
            ],
            output_schema=IngestExtractionOutput,
        )
        return {
            "stage": "verifying",
            "context_summary": {"members": list(ctx.members), "facts": list(ctx.facts)},
            "drafts": _reconcile_items(state, out.tasks),
            "fix_attempts": 0,
        }

    async def verify_conflicts(state: PlannerState) -> dict[str, Any]:
        if stage_callback:
            await stage_callback(state["run_id"], "checking_conflicts")
        conflicts = tools.check_conflicts(state["scope_id"], state.get("drafts", []))
        return {"conflicts": conflicts}

    def route_after_verify(state: PlannerState) -> str:
        if state.get("conflicts") and state.get("fix_attempts", 0) < 3:
            return "fix_conflicts"
        return "human_confirm"

    async def fix_conflicts(state: PlannerState) -> dict[str, Any]:
        llm = llm_factory(state["actor_id"])
        cal_ref = format_calendar_reference(clock.now())
        sys_prompt = load_rendered_prompt(
            uow_factory,
            "planner_fix",
            {"calendar_ref": cal_ref},
        )
        out = await llm.generate_structured(
            role="planning",
            messages=[
                {"role": "system", "content": sys_prompt},
                {
                    "role": "user",
                    "content": f"Drafts: {state.get('drafts', [])}\nConflicts: {state.get('conflicts', [])}",
                },
            ],
            output_schema=PlannerFixOutput,
        )
        return {
            "drafts": _reconcile_items(state, out.tasks),
            "fix_attempts": state.get("fix_attempts", 0) + 1,
        }

    async def human_confirm(state: PlannerState) -> dict[str, Any]:
        resume_val = interrupt(
            {
                "kind": "planner_dag",
                "run_id": state["run_id"],
                "scope_id": state["scope_id"],
                "drafts": state.get("drafts", []),
                "conflicts": state.get("conflicts", []),
            }
        )
        if isinstance(resume_val, dict) and "approved_tasks" in resume_val:
            return {"drafts": resume_val["approved_tasks"]}
        return {}

    async def commit_plan(state: PlannerState) -> dict[str, Any]:
        principal = _principal_from_state(state)
        scope_id = state["scope_id"]
        default_tz = clock.now().tzinfo
        drafts = list(state.get("drafts", []))
        draft_to_real_id: dict[str, str] = {}
        committed: list[str] = []
        emitted_events: list[DomainEvent] = []

        pending = list(drafts)
        for _ in range(len(pending) + 1):
            if not pending:
                break
            next_pending: list[dict[str, Any]] = []
            progressed = False
            for d in pending:
                dep_drafts = [str(x) for x in d.get("depends_on_draft_ids", [])]
                if any(
                    dd not in draft_to_real_id and any(p.get("draft_id") == dd for p in drafts) for dd in dep_drafts
                ):
                    next_pending.append(d)
                    continue
                resolved_deps = [draft_to_real_id[dd] for dd in dep_drafts if dd in draft_to_real_id]
                due_dt = datetime.fromisoformat(d["exact_datetime"]) if d.get("exact_datetime") else None
                flex_end_dt = parse_flex_window_end_dt(d, default_tz)
                created, task_events = task_service.create_task(
                    principal,
                    scope_id,
                    title=str(d["title"]),
                    checklist=[str(c) for c in d.get("checklist", [])],
                    deliverable=d.get("deliverable"),
                    assignee_id=str(d.get("assignee_id") or "UNASSIGNED"),
                    due_at=due_dt,
                    duration_minutes=int(d.get("duration_minutes", 60)),
                    time_mode=TimeMode(str(d.get("time_mode") or "TBD")),
                    flex_window_end=flex_end_dt,
                    depends_on=resolved_deps,
                    fact_refs=[str(f) for f in d.get("fact_refs", [])],
                    missing_slots=[str(ms) for ms in d.get("missing_slots", [])],
                    source_text=state["goal_text"][:400],
                    mark_conflict_on_hard_lock=True,
                )
                emitted_events.extend(task_events)
                draft_to_real_id[str(d["draft_id"])] = created.task_id
                committed.append(created.task_id)
                progressed = True
            pending = next_pending
            if not progressed:
                break
        if event_bus is not None and emitted_events:
            await event_bus.publish(emitted_events)
        return {"stage": "completed", "committed_task_ids": committed}

    builder = StateGraph(PlannerState)
    builder.add_node("generate_plan", generate_plan)
    builder.add_node("verify_conflicts", verify_conflicts)
    builder.add_node("fix_conflicts", fix_conflicts)
    builder.add_node("human_confirm", human_confirm)
    builder.add_node("commit_plan", commit_plan)

    builder.add_edge(START, "generate_plan")
    builder.add_edge("generate_plan", "verify_conflicts")
    builder.add_conditional_edges(
        "verify_conflicts",
        route_after_verify,
        {"fix_conflicts": "fix_conflicts", "human_confirm": "human_confirm"},
    )
    builder.add_edge("fix_conflicts", "verify_conflicts")
    builder.add_edge("human_confirm", "commit_plan")
    builder.add_edge("commit_plan", END)

    return builder.compile(checkpointer=checkpointer)
