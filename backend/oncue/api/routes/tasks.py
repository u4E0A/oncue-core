"""Personal schedule, Inbox, search, deterministic task CRUD, 11 FSM actions, and ripple preview."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query, Response

from oncue.api.deps import AppContainer, get_container, get_principal, parse_if_match
from oncue.api.schemas import (
    CreateTaskRequest,
    RipplePreviewRequest,
    TaskActionRequest,
    UpdateTaskRequest,
    fact_to_dto,
    rebalance_to_dto,
    task_to_dto,
)
from oncue.domain.models import Principal

router = APIRouter(prefix="/api/v1")


def _load_facts_map(container: AppContainer, task_or_tasks: list[Any]) -> dict[str, Any]:
    fids = {fid for t in task_or_tasks for fid in t.fact_refs}
    if not fids:
        return {}
    out: dict[str, Any] = {}
    with container.uow_factory() as uow:
        for fid in fids:
            f = uow.facts.get_fact(fid)
            if f is not None:
                out[fid] = f
    return out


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
        reb_dtos = [
            rebalance_to_dto(
                r,
                viewer_role="mediator",
                team_a_task=uow.tasks.get_task(r.team_a_task_id),
            )
            for r in res["rebalance_requests"]
        ]
    return {
        "scheduled_tasks": [task_to_dto(t, facts_by_id=facts_map) for t in res["scheduled_tasks"]],
        "flex_tasks": [task_to_dto(t, facts_by_id=facts_map) for t in res["flex_tasks"]],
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
        my_rebs = [
            rebalance_to_dto(r, viewer_role="mediator", team_a_task=uow.tasks.get_task(r.team_a_task_id))
            for r in inbox["my_rebalances"]
        ]
        team_a_rebs = [
            rebalance_to_dto(r, viewer_role="team_a_creator", team_a_task=uow.tasks.get_task(r.team_a_task_id))
            for r in inbox["team_a_approvals"]
        ]
    return {
        "cancelled_notices": [task_to_dto(t, facts_by_id=facts_map) for t in inbox["cancelled_notices"]],
        "conflicts": [task_to_dto(t, facts_by_id=facts_map) for t in inbox["conflicts"]],
        "pending_confirm": [task_to_dto(t, facts_by_id=facts_map) for t in inbox["pending_confirm"]],
        "slot_requests": [task_to_dto(t, facts_by_id=facts_map) for t in inbox["slot_requests"]],
        "my_rebalances": my_rebs,
        "team_a_approvals": team_a_rebs,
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
        "tasks": [task_to_dto(t, facts_by_id=facts_map) for t in res["tasks"]],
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
    facts_map = _load_facts_map(container, [task])
    return {"task": task_to_dto(task, facts_by_id=facts_map)}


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
    facts_map = _load_facts_map(container, [task])
    return {"task": task_to_dto(task, facts_by_id=facts_map)}


@router.get("/tasks/{task_id}")
async def get_task(
    task_id: str,
    response: Response,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    task = container.task_service.get_task(principal, task_id)
    response.headers["ETag"] = f'"v{task.version}"'
    facts_map = _load_facts_map(container, [task])
    return {"task": task_to_dto(task, facts_by_id=facts_map)}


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
    )
    await container.event_bus.publish(events)
    response.headers["ETag"] = f'"v{task.version}"'
    facts_map = _load_facts_map(container, [task])
    return {"task": task_to_dto(task, facts_by_id=facts_map)}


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
    facts_map = _load_facts_map(container, [task])
    return {"task": task_to_dto(task, facts_by_id=facts_map), "meta": extra}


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
