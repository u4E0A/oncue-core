"""CanonicalFact endpoints (value-only zero-LLM sync vs semantic_definition alerts)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Response

from oncue.api.deps import AppContainer, get_container, get_principal, parse_if_match
from oncue.api.schemas import CreateFactRequest, UpdateFactRequest, fact_to_dto, task_to_dto
from oncue.domain.models import Principal
from oncue.domain.rules.privacy import ensure_not_non_personal_bot

router = APIRouter(prefix="/api/v1")


@router.get("/me/facts")
async def list_all_my_facts(
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    ensure_not_non_personal_bot(principal)
    entries = container.fact_service.list_all_my_facts(principal)
    return {"items": [fact_to_dto(e["fact"], reference_count=e["reference_count"]) for e in entries]}


@router.get("/scopes/{scope_id:path}/facts")
async def list_scope_facts(
    scope_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    facts = container.fact_service.list_facts(principal, scope_id)
    return {"items": [fact_to_dto(f) for f in facts]}


@router.post("/scopes/{scope_id:path}/facts", status_code=201)
async def create_fact(
    scope_id: str,
    body: CreateFactRequest,
    response: Response,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    fact, events = container.fact_service.create_fact(
        principal,
        scope_id,
        label=body.label,
        definition=body.definition,
        value=body.value,
        fact_id=body.fact_id,
        extensions=body.extensions,
    )
    await container.event_bus.publish(events)
    response.headers["ETag"] = f'"v{fact.version}"'
    return {"fact": fact_to_dto(fact)}


@router.patch("/facts/{fact_id}")
async def update_fact(
    fact_id: str,
    body: UpdateFactRequest,
    response: Response,
    if_match_ver: int | None = Depends(parse_if_match),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    expected = body.expected_version if body.expected_version is not None else if_match_ver
    fact, affected_ids, events = container.fact_service.update_fact(
        principal,
        fact_id,
        update_mode=body.update_mode,
        value=body.value,
        definition=body.definition,
        label=body.label,
        expected_version=expected,
    )
    await container.event_bus.publish(events)
    response.headers["ETag"] = f'"v{fact.version}"'
    return {"fact": fact_to_dto(fact), "affected_task_ids": affected_ids}


@router.get("/facts/{fact_id}/references")
async def get_fact_references(
    fact_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    tasks = container.fact_service.list_references(principal, fact_id)
    return {"items": [task_to_dto(t) for t in tasks]}


@router.post("/tasks/{task_id}/facts/{fact_id}/ack-semantic-change")
async def ack_fact_semantic_change(
    task_id: str,
    fact_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    task, events = container.fact_service.ack_semantic_change(principal, task_id, fact_id)
    await container.event_bus.publish(events)
    return {"task": task_to_dto(task)}
