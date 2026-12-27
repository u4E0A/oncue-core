"""NegotiationGraph: multi-round cross-team conflict simulation and durable interrupt recovery."""

from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from typing import Any, TypedDict

from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt

from oncue.domain.i18n import t
from oncue.domain.models import Principal
from oncue.domain.ports import Clock, LLMProvider, UoWFactory
from oncue.domain.services import RebalanceService
from oncue.orchestrator.common import (
    StageCallback,
    build_stage_emitter,
    load_rendered_prompt,
    principal_from_state,
)
from oncue.orchestrator.schemas import NegotiationOptionsOutput
from oncue.orchestrator.tools import DomainTools


class NegotiationState(TypedDict, total=False):
    run_id: str
    rebalance_id: str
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
    options: list[dict[str, Any]]
    round_count: int
    last_feedback: str | None
    final_status: str
    stage: str


class _NegotiationNodes:
    """Stateless node implementations for NegotiationGraph."""

    def __init__(
        self,
        *,
        uow_factory: UoWFactory,
        clock: Clock,
        llm_factory: Callable[[Principal, str | None], LLMProvider],
        rebalance_service: RebalanceService,
        emit_stage: Callable[[str, str, dict[str, Any] | None], Awaitable[None]],
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._llm_factory = llm_factory
        self._rebalance_service = rebalance_service
        self._emit_stage = emit_stage
        self._tools = DomainTools(uow_factory)

    async def analyze_options(self, state: NegotiationState, config: RunnableConfig | None = None) -> dict[str, Any]:
        await self._emit_stage(state["run_id"], "negotiating", None)
        principal = principal_from_state(state, config)
        with self._uow_factory() as uow:
            tx = uow.rebalances.get(state["rebalance_id"])
            if tx is None:
                return {"options": [], "final_status": "NOT_FOUND"}
            team_a_task = uow.tasks.get_task(tx.team_a_task_id)
            if team_a_task is None:
                return {"options": [], "final_status": "NOT_FOUND"}

        radar = self._tools.get_member_radar(
            team_a_task.scope_id,
            tx.user_id,
            from_at=self._clock.now(),
            to_at=self._clock.now() + timedelta(days=7),
            duration_minutes=team_a_task.duration_minutes,
        )
        ripple_checks: list[dict[str, Any]] = []
        for slot in radar["suggested_slots"]:
            dt = datetime.fromisoformat(slot["start_at"])
            rep = self._tools.simulate_ripple_for_task(team_a_task.task_id, dt)
            if rep is not None:
                ripple_checks.append({"slot": slot, "ripple": rep})

        llm = self._llm_factory(principal, None)
        sys_prompt = load_rendered_prompt(self._uow_factory, "negotiation_options", {})
        proposed = await llm.generate_structured(
            role="negotiation",
            messages=[
                {"role": "system", "content": sys_prompt},
                {
                    "role": "user",
                    "content": (
                        f"Previous rejection feedback: {state.get('last_feedback')}\n"
                        f"Radar & ripple candidates: {ripple_checks}"
                    ),
                },
            ],
            output_schema=NegotiationOptionsOutput,
        )
        return {
            "stage": "awaiting_human",
            "options": [opt.model_dump() for opt in proposed.options],
            "round_count": state.get("round_count", 0) + 1,
        }

    async def human_decision(self, state: NegotiationState, config: RunnableConfig | None = None) -> dict[str, Any]:
        decision_payload = interrupt(
            {
                "kind": "negotiation_options",
                "run_id": state["run_id"],
                "rebalance_id": state["rebalance_id"],
                "options": state.get("options", []),
                "round_count": state.get("round_count", 1),
            }
        )
        if not isinstance(decision_payload, dict):
            return {"final_status": "CANCELLED"}

        principal = principal_from_state(state, config)
        action = str(decision_payload.get("action", "decide"))
        if action == "replan":
            return {
                "last_feedback": str(decision_payload.get("reason") or t("orch.neg_recalculate")),
                "final_status": "REPLAN",
            }
        if action == "team_a_respond":
            tx, _ = self._rebalance_service.team_a_respond(
                principal,
                state["rebalance_id"],
                decision="approve" if decision_payload.get("decision") == "approve" else "reject",
                reason=decision_payload.get("reason"),
            )
            if tx.status.value == "PENDING_USER":
                return {
                    "last_feedback": tx.last_rejection_reason,
                    "final_status": "REPLAN",
                }
            return {"final_status": tx.status.value}

        tx, _ = self._rebalance_service.decide(
            principal,
            state["rebalance_id"],
            decision=decision_payload.get("decision", "decline"),
            handoff_to_user_id=decision_payload.get("handoff_to_user_id"),
            reason=decision_payload.get("reason"),
        )
        return {"final_status": tx.status.value}

    @staticmethod
    def route_after_decision(state: NegotiationState) -> str:
        if state.get("final_status") == "REPLAN" and state.get("round_count", 1) < 5:
            return "analyze_options"
        return END


def build_negotiation_graph(
    *,
    uow_factory: UoWFactory,
    clock: Clock,
    llm_factory: Callable[[Principal, str | None], LLMProvider],
    rebalance_service: RebalanceService,
    checkpointer: BaseCheckpointSaver[Any],
    stage_callback: StageCallback | None = None,
) -> Any:
    nodes = _NegotiationNodes(
        uow_factory=uow_factory,
        clock=clock,
        llm_factory=llm_factory,
        rebalance_service=rebalance_service,
        emit_stage=build_stage_emitter(stage_callback),
    )
    builder = StateGraph(NegotiationState)
    builder.add_node("analyze_options", nodes.analyze_options)
    builder.add_node("human_decision", nodes.human_decision)

    builder.add_edge(START, "analyze_options")
    builder.add_edge("analyze_options", "human_decision")
    builder.add_conditional_edges(
        "human_decision",
        nodes.route_after_decision,
        {"analyze_options": "analyze_options", END: END},
    )
    return builder.compile(checkpointer=checkpointer)
