"""Unit-of-Work backed DTO hydration helpers kept separate from pure request schemas."""

from __future__ import annotations

from typing import Any

from oncue.api.schemas.dto import task_negotiation_to_dto, task_to_dto
from oncue.domain.models import CanonicalFact, Scope, ScopeMember, TaskCard, TaskNegotiation
from oncue.domain.ports import UnitOfWork
from oncue.domain.rules.governance import compute_task_permissions


def load_facts_map(uow_factory: Any, tasks: list[TaskCard]) -> dict[str, CanonicalFact]:
    fids = list({fid for t in tasks for fid in t.fact_refs})
    if not fids:
        return {}
    with uow_factory() as uow:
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
    fmap = facts_map if facts_map is not None else load_facts_map(uow_factory, tasks)
    with uow_factory() as uow:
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
        return [task_to_dto(t, facts_by_id=facts_by_id) for t in tasks]

    scope_cache: dict[str, Scope | None] = {}
    members_cache: dict[str, dict[str, ScopeMember]] = {}
    out: list[dict[str, Any]] = []
    for t in tasks:
        if t.scope_id not in scope_cache:
            scope_cache[t.scope_id] = uow.scopes.get_scope(t.scope_id)
            members_cache[t.scope_id] = {m.user_id: m for m in uow.scopes.list_members(t.scope_id)}
        perms = compute_task_permissions(
            scope=scope_cache[t.scope_id],
            actor_user_id=actor_user_id,
            task=t,
            members_by_user=members_cache[t.scope_id],
        )
        out.append(task_to_dto(t, facts_by_id=facts_by_id, permissions=perms))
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
        t = tasks_by_id.get(n.task_id)
        suggested_id = n.proposed_changes.get("suggested_assignee_id")
        suggested_name: str | None = None
        if isinstance(suggested_id, str) and suggested_id:
            suggested_name = "未指定" if suggested_id == "UNASSIGNED" else names.get(suggested_id, suggested_id)
        out.append(
            task_negotiation_to_dto(
                n,
                task_title=t.title if t else None,
                task_state=t.state.value if t else None,
                task_due_at=t.due_at if t else None,
                initiator_name=names.get(n.initiator_id),
                recipient_name=names.get(n.recipient_id),
                suggested_assignee_name=suggested_name,
            )
        )
    return out
