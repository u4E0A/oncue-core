"""PlannerGraph: Plan -> Verify -> Fix zero-hard-conflict closed-loop goal planning."""

import json
from collections.abc import Awaitable, Callable, Sequence
from copy import deepcopy
from datetime import datetime, timedelta
from typing import Any, TypedDict

from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt

from oncue.domain.context_builder import ContextBuilder
from oncue.domain.models import PerspectiveMeta, Principal
from oncue.domain.ports import Clock, EventBus, LLMProvider, UoWFactory
from oncue.domain.rules.perspective import (
    has_ambiguous_name_reference,
    resolve_deterministic_assignee,
)
from oncue.domain.services import TaskService
from oncue.orchestrator.common import (
    StageCallback,
    build_stage_emitter,
    commit_drafts_in_order,
    format_calendar_reference,
    format_member_roster,
    load_rendered_prompt,
    perspective_from_state,
    principal_from_state,
    proposal_to_dict,
    reconcile_scope_drafts,
)
from oncue.orchestrator.schemas import ExtractedTaskItem, IngestExtractionOutput, PlannerFixOutput
from oncue.orchestrator.tools import DomainTools


class PlannerState(TypedDict, total=False):
    run_id: str
    scope_id: str
    actor_id: str | None
    principal_type: str
    token_id: str | None
    permissions: list[str]
    allowed_scope_ids: list[str] | None
    bridge_id: str | None
    is_instance_admin: bool
    bot_kind: str | None
    organization_id: str | None
    allow_direct_write: bool
    grant_version: int
    bot_scope_grants: dict[str, dict[str, Any]] | None
    session_id: str | None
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


class _PlannerNodes:
    """Stateless node implementations for PlannerGraph."""

    def __init__(
        self,
        *,
        uow_factory: UoWFactory,
        clock: Clock,
        llm_factory: Callable[[Principal, str | None], LLMProvider],
        task_service: TaskService,
        event_bus: EventBus | None,
        emit_stage: Callable[[str, str, dict[str, Any] | None], Awaitable[None]],
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._llm_factory = llm_factory
        self._task_service = task_service
        self._event_bus = event_bus
        self._emit_stage = emit_stage
        self._tools = DomainTools(uow_factory)
        self._ctx_builder = ContextBuilder()

    def _reconcile_items(self, state: PlannerState, items: Sequence[ExtractedTaskItem]) -> list[dict[str, Any]]:
        persp = perspective_from_state(state)
        # Reconcile under group_chat rules first so explicit member assignments (even without literal excerpt name)
        # stay intact; then promote unattributed self_composer items ('self'/'unspecified') unless outsider/ambiguous.
        _, members, reconciled = reconcile_scope_drafts(
            self._uow_factory,
            scope_id=state["scope_id"],
            items=items,
            raw_text=state["goal_text"],
            perspective=PerspectiveMeta(persp.speaker_id, persp.addressee_id, "group_chat"),
            now=self._clock.now(),
        )
        if persp.input_mode == "self_composer":
            is_personal = state["scope_id"].startswith("personal/")
            for d in reconciled:
                if d.assignee_id != "UNASSIGNED" or d.assignee_relation in ("outsider", "ambiguous", "addressee"):
                    continue
                slice_text = d.source_excerpt or state["goal_text"]
                if has_ambiguous_name_reference(slice_text, members):
                    continue
                d.assignee_id = resolve_deterministic_assignee(
                    text=slice_text,
                    candidate_assignee="UNASSIGNED",
                    perspective=persp,
                    scope_members=members,
                    is_personal_scope=is_personal,
                    full_raw_text=state["goal_text"],
                    assignee_relation=d.assignee_relation,
                )
        return enforce_dag_chronology([proposal_to_dict(p) for p in reconciled])

    async def generate_plan(self, state: PlannerState, config: RunnableConfig | None = None) -> dict[str, Any]:
        await self._emit_stage(state["run_id"], "planning", None)
        principal = principal_from_state(state, config)
        persp = perspective_from_state(state)
        with self._uow_factory() as uow:
            ctx = self._ctx_builder.build_for_scope(uow, principal, state["scope_id"])
        llm = self._llm_factory(principal, state.get("scope_id"))
        now = self._clock.now()
        radar = self._tools.get_member_radar(
            state["scope_id"],
            persp.speaker_id,
            from_at=now,
            to_at=now + timedelta(days=10),
        )
        hard_locks = [b for b in radar.get("blocks", []) if b.get("rigidity") == "HARD_LOCK"]
        sys_prompt = load_rendered_prompt(
            self._uow_factory,
            "planner_generate",
            {
                "calendar_ref": format_calendar_reference(now),
                "scope_id": state["scope_id"],
                "input_mode": persp.input_mode,
                "speaker_id": persp.speaker_id,
                "addressee_id": str(persp.addressee_id or "None"),
                "roster_text": format_member_roster(list(ctx.members)),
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
            "drafts": self._reconcile_items(state, out.tasks),
            "fix_attempts": 0,
        }

    async def verify_conflicts(self, state: PlannerState) -> dict[str, Any]:
        await self._emit_stage(state["run_id"], "checking_conflicts", None)
        return {"conflicts": self._tools.check_conflicts(state["scope_id"], state.get("drafts", []))}

    @staticmethod
    def route_after_verify(state: PlannerState) -> str:
        if state.get("conflicts") and state.get("fix_attempts", 0) < 3:
            return "fix_conflicts"
        return "human_confirm"

    async def fix_conflicts(self, state: PlannerState, config: RunnableConfig | None = None) -> dict[str, Any]:
        principal = principal_from_state(state, config)
        llm = self._llm_factory(principal, state.get("scope_id"))
        sys_prompt = load_rendered_prompt(
            self._uow_factory,
            "planner_fix",
            {"calendar_ref": format_calendar_reference(self._clock.now())},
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
            "drafts": self._reconcile_items(state, out.tasks),
            "fix_attempts": state.get("fix_attempts", 0) + 1,
        }

    async def human_confirm(self, state: PlannerState) -> dict[str, Any]:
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

    async def commit_plan(self, state: PlannerState, config: RunnableConfig | None = None) -> dict[str, Any]:
        principal = principal_from_state(state, config)
        committed, emitted_events = commit_drafts_in_order(
            task_service=self._task_service,
            principal=principal,
            scope_id=state["scope_id"],
            drafts=list(state.get("drafts", [])),
            default_tz=self._clock.now().tzinfo,
            fallback_source_text=state["goal_text"],
            include_source_spans=False,
            include_task_deps=False,
        )
        if self._event_bus is not None and emitted_events:
            await self._event_bus.publish(emitted_events)
        return {"stage": "completed", "committed_task_ids": committed}


def build_planner_graph(
    *,
    uow_factory: UoWFactory,
    clock: Clock,
    llm_factory: Callable[[Principal, str | None], LLMProvider],
    task_service: TaskService,
    checkpointer: BaseCheckpointSaver[Any],
    event_bus: EventBus | None = None,
    stage_callback: StageCallback | None = None,
) -> Any:
    nodes = _PlannerNodes(
        uow_factory=uow_factory,
        clock=clock,
        llm_factory=llm_factory,
        task_service=task_service,
        event_bus=event_bus,
        emit_stage=build_stage_emitter(stage_callback),
    )
    builder = StateGraph(PlannerState)
    builder.add_node("generate_plan", nodes.generate_plan)
    builder.add_node("verify_conflicts", nodes.verify_conflicts)
    builder.add_node("fix_conflicts", nodes.fix_conflicts)
    builder.add_node("human_confirm", nodes.human_confirm)
    builder.add_node("commit_plan", nodes.commit_plan)

    builder.add_edge(START, "generate_plan")
    builder.add_edge("generate_plan", "verify_conflicts")
    builder.add_conditional_edges(
        "verify_conflicts",
        nodes.route_after_verify,
        {"fix_conflicts": "fix_conflicts", "human_confirm": "human_confirm"},
    )
    builder.add_edge("fix_conflicts", "verify_conflicts")
    builder.add_edge("human_confirm", "commit_plan")
    builder.add_edge("commit_plan", END)

    return builder.compile(checkpointer=checkpointer)
