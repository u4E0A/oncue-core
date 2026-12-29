"""Task negotiation parsing, submission, resolution, and deterministic/AI suggestions routes."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Request, Response

from oncue.api.deps import AppContainer, enforce_ai_rate_limit, get_container, get_principal
from oncue.api.hydration import build_task_dtos, enrich_negotiations_dtos, load_facts_map
from oncue.api.routes.ai_helpers import user_ai_call
from oncue.api.schemas import (
    ParseTaskNegotiationRequest,
    ResolveTaskNegotiationRequest,
    SubmitTaskNegotiationRequest,
)
from oncue.domain.i18n import t
from oncue.domain.models import Principal
from oncue.orchestrator.task_negotiation import parse_task_negotiation_message
from oncue.orchestrator.task_suggestions import generate_ai_negotiation_suggestions

router = APIRouter(prefix="/api/v1")


@router.post("/tasks/{task_id}/negotiations/parse")
async def parse_task_negotiation(
    task_id: str,
    body: ParseTaskNegotiationRequest,
    request: Request,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    enforce_ai_rate_limit(container, request, principal)
    ctx = container.negotiation_service.build_parse_context(principal, task_id)
    async with user_ai_call(
        container,
        principal,
        scope_id=ctx["task"].scope_id,
        role="negotiation",
        prompt_key="task_negotiation_parse",
        unconfigured_detail=t("neg.unconfigured_parse"),
    ) as (llm, prompt_tpl):
        parsed = await parse_task_negotiation_message(
            llm=llm,
            prompt_template=prompt_tpl,
            task=ctx["task"],
            scope_members=ctx["scope_members"],
            calendar_ref=ctx["calendar_ref"],
            raw_message=body.message,
        )
    preview = container.negotiation_service.preview_proposal(
        principal,
        task_id,
        raw_message=body.message,
        stance=parsed.stance,
        proposed_due_at=parsed.proposed_due_at,
        proposed_anchor_date=parsed.proposed_anchor_date,
        proposed_anchor=parsed.proposed_anchor,
        proposed_duration_minutes=parsed.proposed_duration_minutes,
        proposed_time_mode=parsed.proposed_time_mode,
        proposed_deliverable=parsed.proposed_deliverable,
        proposed_checklist=parsed.proposed_checklist,
        suggested_assignee_id=parsed.suggested_assignee_id,
        summary_for_recipient=parsed.summary_for_recipient,
    )
    return {
        "raw_message": body.message.strip(),
        "parse_source": "llm",
        **preview,
    }


@router.post("/tasks/{task_id}/negotiations", status_code=201)
async def submit_task_negotiation(
    task_id: str,
    body: SubmitTaskNegotiationRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    item, events = container.negotiation_service.submit_negotiation(
        principal,
        task_id,
        raw_message=body.raw_message,
        stance=body.stance,
        summary_for_recipient=body.summary_for_recipient,
        proposed_changes=body.proposed_changes,
        parse_source=body.parse_source,
    )
    await container.event_bus.publish(events)
    with container.uow_factory() as uow:
        return {"negotiation": enrich_negotiations_dtos(uow, [item])[0]}


@router.get("/tasks/{task_id}/negotiations")
async def list_task_negotiations(
    task_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    items = container.negotiation_service.list_negotiations(principal, task_id)
    with container.uow_factory() as uow:
        return {"items": enrich_negotiations_dtos(uow, items)}


@router.post("/tasks/{task_id}/negotiations/{negotiation_id}/resolve")
async def resolve_task_negotiation(
    task_id: str,
    negotiation_id: str,
    body: ResolveTaskNegotiationRequest,
    response: Response,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    neg, task, events = container.negotiation_service.resolve_negotiation(
        principal,
        task_id,
        negotiation_id,
        decision=body.decision,
        reply=body.reply,
        assignee_id=body.assignee_id,
        due_at=body.due_at,
        clear_due_at=body.clear_due_at,
        duration_minutes=body.duration_minutes,
        time_mode=body.time_mode,
        flex_window_end=body.flex_window_end,
        clear_flex_window_end=body.clear_flex_window_end,
        deliverable=body.deliverable,
        checklist=body.checklist,
    )
    await container.event_bus.publish(events)
    response.headers["ETag"] = f'"v{task.version}"'
    with container.uow_factory() as uow:
        neg_dto = enrich_negotiations_dtos(uow, [neg])[0]
        facts_map = load_facts_map(uow, [task])
        task_dto = build_task_dtos(
            uow, actor_user_id=principal.user_id, tasks=[task], facts_by_id=facts_map
        )[0]
    return {
        "negotiation": neg_dto,
        "task": task_dto,
    }


@router.get("/tasks/{task_id}/negotiations/suggestions")
async def get_task_negotiation_suggestions(
    task_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    return container.negotiation_service.get_deterministic_suggestions(principal, task_id)


@router.post("/tasks/{task_id}/negotiations/suggestions/ai")
async def generate_task_negotiation_ai_suggestions(
    task_id: str,
    request: Request,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    enforce_ai_rate_limit(container, request, principal)
    ctx = container.negotiation_service.build_ai_suggest_context(principal, task_id)
    async with user_ai_call(
        container,
        principal,
        scope_id=ctx["task"].scope_id,
        role="negotiation",
        prompt_key="task_negotiation_suggest",
        unconfigured_detail=t("neg.unconfigured_suggest"),
    ) as (llm, prompt_tpl):
        out = await generate_ai_negotiation_suggestions(
            llm=llm,
            prompt_template=prompt_tpl,
            task=ctx["task"],
            scope_members=ctx["scope_members"],
            member_loads=ctx["member_loads"],
            free_slots=ctx["free_slots"],
            calendar_ref=ctx["calendar_ref"],
        )
    items = container.negotiation_service.reconcile_ai_suggestions(
        principal,
        task_id,
        [item.model_dump() for item in out.items],
    )
    return {"items": items}
