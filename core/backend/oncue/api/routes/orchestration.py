"""LangGraph orchestration runs (ingest/plan/resume/cancel) and cross-team two-phase rebalance."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request

from oncue.api.deps import AppContainer, enforce_ai_rate_limit, get_container, get_principal
from oncue.api.schemas import (
    IngestRequest,
    InitiateRebalanceRequest,
    RebalanceDecideRequest,
    RebalanceTeamARespondRequest,
    ResumeRunRequest,
    rebalance_to_dto,
    run_to_dto,
)
from oncue.domain.errors import ValidationError
from oncue.domain.i18n import t
from oncue.domain.models import PerspectiveMeta, Principal, RebalanceTransaction

router = APIRouter(prefix="/api/v1")


def _serialize_rebalance_for_caller(
    container: AppContainer,
    tx: RebalanceTransaction,
    principal: Principal,
) -> dict[str, Any]:
    role: Literal["mediator", "team_b_initiator"] = (
        "mediator" if principal.user_id == tx.user_id else "team_b_initiator"
    )
    t_a = None
    if role == "mediator":
        with container.uow_factory() as uow:
            t_a = uow.tasks.get_task(tx.team_a_task_id)
    return {"rebalance": rebalance_to_dto(tx, viewer_role=role, team_a_task=t_a)}


@router.post("/scopes/{scope_id:path}/ingest")
async def ingest_text(
    scope_id: str,
    body: IngestRequest,
    request: Request,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if container.graph_runner is None:
        raise ValidationError(t("error.engine_not_started"))
    enforce_ai_rate_limit(container, request, principal)
    speaker_id = body.perspective_meta.speaker_id or principal.user_id or "UNASSIGNED"
    persp = PerspectiveMeta(
        speaker_id=speaker_id,
        addressee_id=body.perspective_meta.addressee_id,
        input_mode=body.perspective_meta.input_mode,
    )
    rec = await container.graph_runner.start_ingest(
        principal,
        scope_id,
        raw_text=body.raw_text,
        mode=body.mode,
        perspective=persp,
    )
    return {"run": run_to_dto(rec)}


@router.get("/runs")
async def list_runs(
    status: str | None = Query(default=None),
    limit: int = Query(default=30, ge=1, le=100),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if container.graph_runner is None:
        raise ValidationError(t("error.engine_not_started"))
    recs = container.graph_runner.list_runs(principal, status=status, limit=limit)
    return {"items": [run_to_dto(r) for r in recs]}


@router.get("/runs/{run_id}")
async def get_run(
    run_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if container.graph_runner is None:
        raise ValidationError(t("error.engine_not_started"))
    rec = container.graph_runner.get_run(principal, run_id)
    return {"run": run_to_dto(rec)}


@router.post("/runs/{run_id}/resume")
async def resume_run(
    run_id: str,
    body: ResumeRunRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if container.graph_runner is None:
        raise ValidationError(t("error.engine_not_started"))
    rec = await container.graph_runner.resume_run(
        principal, run_id, body.resume, expected_draft_hash=body.draft_hash
    )
    return {"run": run_to_dto(rec)}


@router.delete("/runs/{run_id}")
async def cancel_run(
    run_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if container.graph_runner is None:
        raise ValidationError(t("error.engine_not_started"))
    rec = await container.graph_runner.cancel_run(principal, run_id)
    return {"run": run_to_dto(rec)}


@router.post("/me/rebalance", status_code=201)
async def initiate_rebalance(
    body: InitiateRebalanceRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    tx, events = container.rebalance_service.initiate_rebalance(
        principal,
        target_user_id=body.target_user_id,
        team_b_scope_id=body.team_b_scope_id,
        team_b_title=body.team_b_title,
        team_b_checklist=body.team_b_checklist,
        team_b_start_at=body.team_b_start_at,
        team_b_duration_minutes=body.team_b_duration_minutes,
    )
    await container.event_bus.publish(events)
    return _serialize_rebalance_for_caller(container, tx, principal)


@router.post("/rebalance/{rebalance_id}/decide")
async def rebalance_decide(
    rebalance_id: str,
    body: RebalanceDecideRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    tx, events = container.rebalance_service.decide(
        principal,
        rebalance_id,
        decision=body.decision,
        handoff_to_user_id=body.handoff_to_user_id,
        reason=body.reason,
    )
    await container.event_bus.publish(events)
    return _serialize_rebalance_for_caller(container, tx, principal)


@router.post("/rebalance/{rebalance_id}/team-a-respond")
async def rebalance_team_a_respond(
    rebalance_id: str,
    body: RebalanceTeamARespondRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    tx, events = container.rebalance_service.team_a_respond(
        principal,
        rebalance_id,
        decision=body.decision,
        reason=body.reason,
    )
    await container.event_bus.publish(events)
    with container.uow_factory() as uow:
        t_a = uow.tasks.get_task(tx.team_a_task_id)
    return {"rebalance": rebalance_to_dto(tx, viewer_role="team_a_creator", team_a_task=t_a)}


@router.post("/rebalance/{rebalance_id}/withdraw")
async def rebalance_withdraw(
    rebalance_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    tx, events = container.rebalance_service.withdraw(principal, rebalance_id)
    await container.event_bus.publish(events)
    return _serialize_rebalance_for_caller(container, tx, principal)
