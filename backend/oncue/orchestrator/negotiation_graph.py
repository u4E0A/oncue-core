"""NegotiationGraph: multi-round cross-team conflict simulation and durable interrupt recovery."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any, TypedDict

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt

from oncue.domain.models import Principal
from oncue.domain.ports import Clock, LLMProvider, UnitOfWork
from oncue.domain.services import RebalanceService
from oncue.orchestrator.schemas import NegotiationOptionsOutput
from oncue.orchestrator.tools import DomainTools


class NegotiationState(TypedDict, total=False):
    run_id: str
    rebalance_id: str
    actor_id: str
    permissions: list[str]
    options: list[dict[str, Any]]
    round_count: int
    last_feedback: str | None
    final_status: str
    stage: str


def build_negotiation_graph(
    *,
    uow_factory: Callable[[], UnitOfWork],
    clock: Clock,
    llm_factory: Callable[[str | None], LLMProvider],
    rebalance_service: RebalanceService,
    checkpointer: BaseCheckpointSaver[Any],
    stage_callback: Callable[[str, str], Any] | None = None,
) -> Any:
    tools = DomainTools(uow_factory)

    def _principal(state: NegotiationState) -> Principal:
        return Principal(
            principal_type="user",
            user_id=state["actor_id"],
            token_id=None,
            permissions=frozenset(state.get("permissions", [])),
        )

    async def analyze_options(state: NegotiationState) -> dict[str, Any]:
        if stage_callback:
            await stage_callback(state["run_id"], "negotiating")
        with uow_factory() as uow:
            tx = uow.rebalances.get(state["rebalance_id"])
            if tx is None:
                return {"options": [], "final_status": "NOT_FOUND"}
            team_a_task = uow.tasks.get_task(tx.team_a_task_id)
            if team_a_task is None:
                return {"options": [], "final_status": "NOT_FOUND"}

        radar = tools.get_member_radar(
            team_a_task.scope_id,
            tx.user_id,
            from_at=clock.now(),
            to_at=clock.now() + timedelta(days=7),
            duration_minutes=team_a_task.duration_minutes,
        )
        ripple_checks: list[dict[str, Any]] = []
        for slot in radar["suggested_slots"]:
            dt = datetime.fromisoformat(slot["start_at"])
            rep = tools.simulate_ripple_for_task(team_a_task.task_id, dt)
            if rep is not None:
                ripple_checks.append({"slot": slot, "ripple": rep})

        llm = llm_factory(state["actor_id"])
        proposed = await llm.generate_structured(
            role="negotiation",
            messages=[
                {
                    "role": "system",
                    "content": (
                        "Generate 2-3 clear schedule negotiation options for the mediator user "
                        "based strictly on sanitized suggested slots and ripple impacts. Never leak Team B info."
                    ),
                },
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

    async def human_decision(state: NegotiationState) -> dict[str, Any]:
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

        principal = _principal(state)
        action = str(decision_payload.get("action", "decide"))
        if action == "replan":
            return {
                "last_feedback": str(decision_payload.get("reason") or "需重新试算其他空档"),
                "final_status": "REPLAN",
            }
        if action == "team_a_respond":
            tx, _ = rebalance_service.team_a_respond(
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

        tx, _ = rebalance_service.decide(
            principal,
            state["rebalance_id"],
            decision=decision_payload.get("decision", "decline"),
            handoff_to_user_id=decision_payload.get("handoff_to_user_id"),
            reason=decision_payload.get("reason"),
        )
        return {"final_status": tx.status.value}

    def route_after_decision(state: NegotiationState) -> str:
        if state.get("final_status") == "REPLAN" and state.get("round_count", 1) < 5:
            return "analyze_options"
        return END

    builder = StateGraph(NegotiationState)
    builder.add_node("analyze_options", analyze_options)
    builder.add_node("human_decision", human_decision)

    builder.add_edge(START, "analyze_options")
    builder.add_edge("analyze_options", "human_decision")
    builder.add_conditional_edges(
        "human_decision",
        route_after_decision,
        {"analyze_options": "analyze_options", END: END},
    )
    return builder.compile(checkpointer=checkpointer)
