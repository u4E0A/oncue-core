"""Unit-of-Work backed DTO hydration helpers kept separate from pure request schemas."""

from __future__ import annotations

from typing import Any

from oncue.api.schemas.dto import task_negotiation_to_dto, task_to_dto
from oncue.domain.i18n import t
from oncue.domain.models import CanonicalFact, Scope, ScopeMember, TaskCard, TaskNegotiation
from oncue.domain.ports import UnitOfWork
from oncue.domain.rules.governance import compute_task_permissions


def load_facts_map(uow: UnitOfWork, tasks: list[TaskCard]) -> dict[str, CanonicalFact]:
    fids = list({fid for task in tasks for fid in task.fact_refs})
    if not fids:
        return {}
    return uow.facts.get_facts_by_ids(fids)


def serialize_tasks(
    uow_factory: Any,
    actor_user_id: str | None,
    tasks: list[TaskCard],
    *,
    facts_map: dict[str, CanonicalFact] | None = None,
) -> list[dict[str, Any]]:
    if not tasks:
        return []
    with uow_factory() as uow:
        fmap = facts_map if facts_map is not None else load_facts_map(uow, tasks)
        return build_task_dtos(uow, actor_user_id=actor_user_id, tasks=tasks, facts_by_id=fmap)


def build_task_dtos(
    uow: UnitOfWork,
    *,
    actor_user_id: str | None,
    tasks: list[TaskCard],
    facts_by_id: dict[str, CanonicalFact] | None = None,
) -> list[dict[str, Any]]:
    """Serialize TaskCards with cached per-scope governance permission flags."""
    if not tasks:
        return []
    if not actor_user_id:
        return [task_to_dto(task, facts_by_id=facts_by_id) for task in tasks]

    scope_cache: dict[str, Scope | None] = {}
    members_cache: dict[str, dict[str, ScopeMember]] = {}
    out: list[dict[str, Any]] = []
    for task in tasks:
        if task.scope_id not in scope_cache:
            scope_cache[task.scope_id] = uow.scopes.get_scope(task.scope_id)
            members_cache[task.scope_id] = {m.user_id: m for m in uow.scopes.list_members(task.scope_id)}
        perms = compute_task_permissions(
            scope=scope_cache[task.scope_id],
            actor_user_id=actor_user_id,
            task=task,
            members_by_user=members_cache[task.scope_id],
        )
        out.append(task_to_dto(task, facts_by_id=facts_by_id, permissions=perms))
    return out


def enrich_negotiations_dtos(uow: UnitOfWork, items: list[TaskNegotiation]) -> list[dict[str, Any]]:
    """Serialize negotiations enriched with batched task summaries and member display names."""
    if not items:
        return []
    tasks_by_id = uow.tasks.get_tasks_by_ids([n.task_id for n in items])
    members_cache: dict[str, dict[str, str]] = {}
    out: list[dict[str, Any]] = []
    for n in items:
        if n.scope_id not in members_cache:
            members_cache[n.scope_id] = {m.user_id: m.display_name for m in uow.scopes.list_members(n.scope_id)}
        names = members_cache[n.scope_id]
        task = tasks_by_id.get(n.task_id)
        suggested_id = n.proposed_changes.get("suggested_assignee_id")
        suggested_name: str | None = None
        if isinstance(suggested_id, str) and suggested_id:
            suggested_name = (
                t("scope.unspecified") if suggested_id == "UNASSIGNED" else names.get(suggested_id, suggested_id)
            )
        out.append(
            task_negotiation_to_dto(
                n,
                task_title=task.title if task else None,
                task_state=task.state.value if task else None,
                task_due_at=task.due_at if task else None,
                task_duration_minutes=task.duration_minutes if task else None,
                task_time_mode=task.time_mode.value if task else None,
                task_deliverable=task.deliverable if task else None,
                task_checklist=task.checklist if task else None,
                task_flex_window_end=task.flex_window_end if task else None,
                initiator_name=names.get(n.initiator_id),
                recipient_name=names.get(n.recipient_id),
                suggested_assignee_name=suggested_name,
            )
        )
    return out
