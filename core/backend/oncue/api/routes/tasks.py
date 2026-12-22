"""Personal schedule, Inbox, search, deterministic task CRUD, 12 workflow actions, and ripple preview."""

from __future__ import annotations

from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Query, Request, Response, UploadFile
from fastapi.responses import RedirectResponse

from oncue.api.deps import (
    AppContainer,
    enforce_ai_rate_limit,
    get_container,
    get_principal,
    parse_if_match,
)
from oncue.api.schemas import (
    CreateTaskRequest,
    ParseTaskNegotiationRequest,
    ResolveTaskNegotiationRequest,
    RipplePreviewRequest,
    SubmitTaskNegotiationRequest,
    TaskActionRequest,
    UpdateTaskRequest,
    attachment_to_dto,
    build_task_dtos,
    enrich_negotiations_dtos,
    fact_to_dto,
    rebalance_to_dto,
)
from oncue.domain.errors import LLMNotConfiguredError
from oncue.domain.models import Principal
from oncue.domain.prompts import PROMPT_SPECS
from oncue.orchestrator.task_negotiation import parse_task_negotiation_message
from oncue.orchestrator.task_suggestions import generate_ai_negotiation_suggestions

router = APIRouter(prefix="/api/v1")


def _load_facts_map(container: AppContainer, task_or_tasks: list[Any]) -> dict[str, Any]:
    fids = list({fid for t in task_or_tasks for fid in t.fact_refs})
    if not fids:
        return {}
    with container.uow_factory() as uow:
        return uow.facts.get_facts_by_ids(fids)


def _serialize_tasks(
    container: AppContainer,
    principal: Principal,
    tasks: list[Any],
    *,
    facts_map: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    if not tasks:
        return []
    fmap = facts_map if facts_map is not None else _load_facts_map(container, tasks)
    with container.uow_factory() as uow:
        return build_task_dtos(uow, actor_user_id=principal.user_id, tasks=tasks, facts_by_id=fmap)


@router.get("/me/schedule")
async def get_my_schedule(
    scope_id: str | None = None,
    include_done: bool = False,
    include_flex: bool = True,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    res = container.schedule_service.get_my_schedule(
        principal, scope_id=scope_id, include_done=include_done, include_flex=include_flex
    )
    all_t = [*res["scheduled_tasks"], *res["flex_tasks"]]
    facts_map = _load_facts_map(container, all_t)
    with container.uow_factory() as uow:
        team_a_ids = [r.team_a_task_id for r in res["rebalance_requests"] if r.team_a_task_id]
        team_a_map = uow.tasks.get_tasks_by_ids(team_a_ids)
        reb_dtos = [
            rebalance_to_dto(
                r,
                viewer_role="mediator",
                team_a_task=team_a_map.get(r.team_a_task_id),
            )
            for r in res["rebalance_requests"]
        ]
        scheduled_dtos = build_task_dtos(
            uow, actor_user_id=principal.user_id, tasks=res["scheduled_tasks"], facts_by_id=facts_map
        )
        flex_dtos = build_task_dtos(
            uow, actor_user_id=principal.user_id, tasks=res["flex_tasks"], facts_by_id=facts_map
        )
    return {
        "scheduled_tasks": scheduled_dtos,
        "flex_tasks": flex_dtos,
        "rebalance_requests": reb_dtos,
    }


@router.get("/me/inbox")
async def get_my_inbox(
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    inbox = container.schedule_service.get_my_inbox(principal)
    all_t = [
        *inbox["cancelled_notices"],
        *inbox["conflicts"],
        *inbox["pending_confirm"],
        *inbox["slot_requests"],
    ]
    facts_map = _load_facts_map(container, all_t)
    with container.uow_factory() as uow:
        team_a_ids = [
            r.team_a_task_id
            for r in (*inbox["my_rebalances"], *inbox["team_a_approvals"])
            if r.team_a_task_id
        ]
        team_a_map = uow.tasks.get_tasks_by_ids(team_a_ids)
        my_rebs = [
            rebalance_to_dto(r, viewer_role="mediator", team_a_task=team_a_map.get(r.team_a_task_id))
            for r in inbox["my_rebalances"]
        ]
        team_a_rebs = [
            rebalance_to_dto(r, viewer_role="team_a_creator", team_a_task=team_a_map.get(r.team_a_task_id))
            for r in inbox["team_a_approvals"]
        ]
        cancelled_dtos = build_task_dtos(
            uow, actor_user_id=principal.user_id, tasks=inbox["cancelled_notices"], facts_by_id=facts_map
        )
        conflict_dtos = build_task_dtos(
            uow, actor_user_id=principal.user_id, tasks=inbox["conflicts"], facts_by_id=facts_map
        )
        pending_dtos = build_task_dtos(
            uow, actor_user_id=principal.user_id, tasks=inbox["pending_confirm"], facts_by_id=facts_map
        )
        slot_dtos = build_task_dtos(
            uow, actor_user_id=principal.user_id, tasks=inbox["slot_requests"], facts_by_id=facts_map
        )
        neg_dtos = enrich_negotiations_dtos(uow, inbox.get("task_negotiations", []))
    return {
        "cancelled_notices": cancelled_dtos,
        "conflicts": conflict_dtos,
        "pending_confirm": pending_dtos,
        "slot_requests": slot_dtos,
        "my_rebalances": my_rebs,
        "team_a_approvals": team_a_rebs,
        "task_negotiations": neg_dtos,
    }


@router.get("/me/search")
async def global_search(
    q: str = Query(default=""),
    include_archive: bool = False,
    limit: int = Query(default=20, ge=1, le=100),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    res = container.schedule_service.search(principal, q, include_archive=include_archive, limit=limit)
    facts_map = _load_facts_map(container, res["tasks"])
    return {
        "tasks": _serialize_tasks(container, principal, res["tasks"], facts_map=facts_map),
        "facts": [fact_to_dto(f) for f in res["facts"]],
        "members": res["members"],
    }


@router.get("/tasks/by-external-ref")
async def get_by_external_ref(
    system: str,
    external_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    task = container.task_service.get_by_external_ref(principal, system, external_id)
    return {"task": _serialize_tasks(container, principal, [task])[0]}


@router.post("/scopes/{scope_id:path}/tasks", status_code=201)
async def create_task_deterministic(
    scope_id: str,
    body: CreateTaskRequest,
    response: Response,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    task, events = container.task_service.create_task(
        principal,
        scope_id,
        title=body.title,
        checklist=body.checklist,
        deliverable=body.deliverable,
        assignee_id=body.assignee_id,
        due_at=body.due_at,
        duration_minutes=body.duration_minutes,
        time_mode=body.time_mode,
        flex_window_end=body.flex_window_end,
        rigidity=body.rigidity,
        depends_on=body.depends_on,
        fact_refs=body.fact_refs,
        missing_slots=body.missing_slots,
        source_text=body.source_text,
        external_refs=body.external_refs,
        extensions=body.extensions,
        mark_conflict_on_hard_lock=body.mark_conflict_on_hard_lock,
    )
    await container.event_bus.publish(events)
    response.headers["ETag"] = f'"v{task.version}"'
    return {"task": _serialize_tasks(container, principal, [task])[0]}


@router.get("/tasks/{task_id}")
async def get_task(
    task_id: str,
    response: Response,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    task = container.task_service.get_task(principal, task_id)
    response.headers["ETag"] = f'"v{task.version}"'
    return {"task": _serialize_tasks(container, principal, [task])[0]}


@router.patch("/tasks/{task_id}")
async def update_task(
    task_id: str,
    body: UpdateTaskRequest,
    response: Response,
    if_match_ver: int | None = Depends(parse_if_match),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    expected = body.expected_version if body.expected_version is not None else if_match_ver
    task, events = container.task_service.update_task(
        principal,
        task_id,
        expected_version=expected,
        title=body.title,
        checklist=body.checklist,
        deliverable=body.deliverable,
        clear_deliverable=body.clear_deliverable,
        due_at=body.due_at,
        clear_due_at=body.clear_due_at,
        duration_minutes=body.duration_minutes,
        time_mode=body.time_mode,
        flex_window_end=body.flex_window_end,
        depends_on=body.depends_on,
        fact_refs=body.fact_refs,
        unlock_fields=body.unlock_fields,
        extensions=body.extensions,
        external_refs=body.external_refs,
        assignee_id=body.assignee_id,
    )
    await container.event_bus.publish(events)
    response.headers["ETag"] = f'"v{task.version}"'
    return {"task": _serialize_tasks(container, principal, [task])[0]}


@router.post("/tasks/{task_id}/actions")
async def perform_task_action(
    task_id: str,
    body: TaskActionRequest,
    response: Response,
    if_match_ver: int | None = Depends(parse_if_match),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    expected = body.expected_version if body.expected_version is not None else if_match_ver
    task, events, extra = container.task_service.perform_action(
        principal,
        task_id,
        body.action,
        body.payload,
        expected_version=expected,
    )
    await container.event_bus.publish(events)
    response.headers["ETag"] = f'"v{task.version}"'
    return {"task": _serialize_tasks(container, principal, [task])[0], "meta": extra}


@router.post("/tasks/{task_id}/ripple-preview")
async def preview_ripple(
    task_id: str,
    body: RipplePreviewRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    impact = container.task_service.preview_ripple(
        principal,
        task_id,
        proposed_due_at=body.proposed_due_at,
        proposed_duration_minutes=body.proposed_duration_minutes,
    )
    return {
        "task_id": impact.task_id,
        "proposed_due_at": impact.proposed_due_at.isoformat(),
        "proposed_duration_minutes": impact.proposed_duration_minutes,
        "has_hard_conflict": impact.has_hard_conflict,
        "has_negotiable_conflict": impact.has_negotiable_conflict,
        "causes_cascade": impact.causes_cascade,
        "conflicting_blocks": [
            {
                "start_at": b.start_at.isoformat(),
                "end_at": b.end_at.isoformat(),
                "rigidity": b.rigidity.value,
            }
            for b in impact.conflicting_blocks
        ],
        "downstream_impacts": [
            {
                "task_id": d.task_id,
                "title": d.title,
                "assignee_id": d.assignee_id,
                "original_due_at": d.original_due_at.isoformat() if d.original_due_at else None,
                "projected_due_at": d.projected_due_at.isoformat() if d.projected_due_at else None,
                "slack_minutes": d.slack_minutes,
                "requires_shift": d.requires_shift,
            }
            for d in impact.downstream_impacts
        ],
    }


@router.get("/tasks/{task_id}/history")
async def get_task_history(
    task_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    audits = container.task_service.list_history(principal, task_id)
    return {
        "items": [
            {
                "audit_id": a.audit_id,
                "task_id": a.task_id,
                "actor_id": a.actor_id,
                "action": a.action,
                "diff": a.diff,
                "created_at": a.created_at.isoformat(),
            }
            for a in audits
        ]
    }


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
    llm = container.llm_provider.for_user(principal.user_id)
    if not llm.is_configured():
        raise LLMNotConfiguredError(
            "尚未配置 AI 模型或 API Key，无法自动解析协商内容，请直接填写下方表单。"
        )
    if principal.user_id:
        container.auth_service.consume_ai_quota_or_raise(principal.user_id)

    with container.uow_factory() as uow:
        override = uow.admin.get_active_prompt("task_negotiation_parse")
        prompt_tpl = (
            override.content if override is not None else PROMPT_SPECS["task_negotiation_parse"].default_content
        )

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
        duration_minutes=body.duration_minutes,
        time_mode=body.time_mode,
        deliverable=body.deliverable,
        checklist=body.checklist,
    )
    await container.event_bus.publish(events)
    response.headers["ETag"] = f'"v{task.version}"'
    with container.uow_factory() as uow:
        neg_dto = enrich_negotiations_dtos(uow, [neg])[0]
    return {
        "negotiation": neg_dto,
        "task": _serialize_tasks(container, principal, [task])[0],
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
    llm = container.llm_provider.for_user(principal.user_id)
    if not llm.is_configured():
        raise LLMNotConfiguredError("尚未配置 AI 模型，无法生成协商备选方案。")
    if principal.user_id:
        container.auth_service.consume_ai_quota_or_raise(principal.user_id)

    with container.uow_factory() as uow:
        override = uow.admin.get_active_prompt("task_negotiation_suggest")
        prompt_tpl = (
            override.content
            if override is not None
            else PROMPT_SPECS["task_negotiation_suggest"].default_content
        )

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


def _content_disposition(filename: str, *, inline: bool) -> str:
    disp = "inline" if inline else "attachment"
    ascii_fallback = "".join(
        ch if 32 <= ord(ch) < 127 and ch not in {'"', "\\", ";"} else "_"
        for ch in filename
    ).strip() or "attachment"
    encoded = quote(filename, safe="")
    return f"{disp}; filename=\"{ascii_fallback}\"; filename*=UTF-8''{encoded}"


@router.get("/tasks/{task_id}/attachments")
async def list_task_attachments(
    task_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    items = container.attachment_service.list_task_attachments(principal, task_id)
    return {"items": [attachment_to_dto(att) for att in items]}


@router.post("/tasks/{task_id}/attachments")
async def upload_task_attachment(
    task_id: str,
    file: UploadFile = File(...),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    try:
        raw_bytes = await file.read(container.settings.attachment_max_bytes + 1)
    finally:
        await file.close()
    att, events = container.attachment_service.upload_task_attachment(
        principal,
        task_id,
        filename=file.filename,
        content_type=file.content_type,
        data=raw_bytes,
    )
    await container.event_bus.publish(events)
    return {"attachment": attachment_to_dto(att)}


@router.get("/attachments/{attachment_id}/download")
async def download_task_attachment(
    attachment_id: str,
    inline: bool = Query(default=False),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> Response:
    att, presigned_url, raw_bytes, effective_inline = (
        container.attachment_service.get_download_payload(
            principal,
            attachment_id,
            inline=inline,
            use_presign=container.settings.s3_presign_download,
            presign_ttl_seconds=container.settings.s3_presign_ttl_seconds,
        )
    )
    if presigned_url:
        return RedirectResponse(
            url=presigned_url,
            status_code=302,
            headers={"Cache-Control": "no-store"},
        )
    payload = raw_bytes if raw_bytes is not None else b""
    return Response(
        content=payload,
        media_type=att.content_type,
        headers={
            "Content-Disposition": _content_disposition(att.filename, inline=effective_inline),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, max-age=300",
            "ETag": f'"{att.sha256}"',
        },
    )


@router.delete("/attachments/{attachment_id}")
async def delete_task_attachment(
    attachment_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    att, events = container.attachment_service.delete_attachment(principal, attachment_id)
    await container.event_bus.publish(events)
    return {"deleted": True, "attachment_id": att.attachment_id}
