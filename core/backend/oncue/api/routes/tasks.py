"""Personal schedule, Inbox, search, deterministic task CRUD, 12 workflow actions, and ripple preview."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query, Response

from oncue.api.deps import AppContainer, get_container, get_principal, parse_if_match
from oncue.api.hydration import build_task_dtos, enrich_negotiations_dtos, load_facts_map, serialize_tasks
from oncue.api.schemas import (
    CreateTaskRequest,
    RipplePreviewRequest,
    TaskActionRequest,
    UpdateTaskRequest,
    fact_to_dto,
    rebalance_to_dto,
)
from oncue.domain.models import Principal

router = APIRouter(prefix="/api/v1")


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
    with container.uow_factory() as uow:
        facts_map = load_facts_map(uow, all_t)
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
    with container.uow_factory() as uow:
        facts_map = load_facts_map(uow, all_t)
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
    with container.uow_factory() as uow:
        facts_map = load_facts_map(uow, res["tasks"])
        task_dtos = build_task_dtos(
            uow, actor_user_id=principal.user_id, tasks=res["tasks"], facts_by_id=facts_map
        )
    return {
        "tasks": task_dtos,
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
    return {"task": serialize_tasks(container.uow_factory, principal.user_id, [task])[0]}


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
    return {"task": serialize_tasks(container.uow_factory, principal.user_id, [task])[0]}


@router.get("/tasks/{task_id}")
async def get_task(
    task_id: str,
    response: Response,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    task = container.task_service.get_task(principal, task_id)
    response.headers["ETag"] = f'"v{task.version}"'
    return {"task": serialize_tasks(container.uow_factory, principal.user_id, [task])[0]}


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
        clear_flex_window_end=body.clear_flex_window_end,
        depends_on=body.depends_on,
        fact_refs=body.fact_refs,
        unlock_fields=body.unlock_fields,
        extensions=body.extensions,
        external_refs=body.external_refs,
        assignee_id=body.assignee_id,
    )
    await container.event_bus.publish(events)
    response.headers["ETag"] = f'"v{task.version}"'
    return {"task": serialize_tasks(container.uow_factory, principal.user_id, [task])[0]}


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
    return {"task": serialize_tasks(container.uow_factory, principal.user_id, [task])[0], "meta": extra}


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
