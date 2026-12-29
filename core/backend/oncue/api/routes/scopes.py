"""Scope management, members, invites (SHADOW -> ACTIVE claim), links, radar, and bridges."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, Query, Request

from oncue.api.deps import AppContainer, enforce_ai_rate_limit, get_container, get_principal
from oncue.api.hydration import build_task_dtos
from oncue.api.routes.ai_helpers import user_ai_call
from oncue.api.schemas import (
    AddRegisteredMemberRequest,
    AIScopeSuggestionsRequest,
    CreateBridgeRequest,
    CreateInviteRequest,
    CreateScopeLinkRequest,
    CreateScopeRequest,
    CreateShadowMemberRequest,
    UpdateMemberRoleRequest,
    UpdateScopeRequest,
    bridge_to_dto,
    link_to_dto,
    member_to_dto,
    scope_bot_grant_to_dto,
    scope_to_dto,
    task_to_dto,
)
from oncue.domain.i18n import t
from oncue.domain.models import MAX_TASK_DURATION_MINUTES, Principal
from oncue.orchestrator.task_suggestions import generate_ai_task_suggestions

router = APIRouter(prefix="/api/v1")
catchall_router = APIRouter(prefix="/api/v1")


@router.get("/scopes")
async def list_scopes(
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    entries = container.scope_service.list_visible_scopes(principal)
    return {
        "items": [scope_to_dto(e["scope"], effective_tier=str(e["effective_tier"])) for e in entries]
    }


@router.post("/scopes", status_code=201)
async def create_scope(
    body: CreateScopeRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    scope = container.scope_service.create_scope(
        principal,
        name=body.name,
        scope_id=body.scope_id,
        parent_scope_id=body.parent_scope_id,
        accent_color=body.accent_color,
        default_work_preset=body.default_work_preset,
    )
    return {"scope": scope_to_dto(scope, effective_tier="SHARED")}


@router.get("/scopes/{scope_id:path}/schedule")
async def get_scope_schedule(
    scope_id: str,
    assignee_id: str | None = None,
    include_done: bool = False,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    tasks = container.schedule_service.get_scope_schedule(
        principal, scope_id, assignee_id=assignee_id, include_done=include_done
    )
    facts_by_id = {}
    with container.uow_factory() as uow:
        for f in uow.facts.list_facts_in_scope(scope_id):
            facts_by_id[f.fact_id] = f
        return {"items": build_task_dtos(uow, actor_user_id=principal.user_id, tasks=tasks, facts_by_id=facts_by_id)}


@router.get("/scopes/{scope_id:path}/suggestions")
async def get_scope_suggestions(
    scope_id: str,
    assignee_id: str | None = None,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    return container.schedule_service.get_scope_suggestions(
        principal, scope_id, assignee_id=assignee_id
    )


@router.post("/scopes/{scope_id:path}/suggestions/ai")
async def generate_scope_ai_suggestions(
    scope_id: str,
    body: AIScopeSuggestionsRequest,
    request: Request,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    enforce_ai_rate_limit(container, request, principal)
    ctx = container.schedule_service.build_scope_ai_suggest_context(
        principal, scope_id, assignee_id=body.assignee_id, hint=body.hint
    )
    async with user_ai_call(
        container,
        principal,
        scope_id=scope_id,
        role="extraction",
        prompt_key="task_assign_suggest",
        unconfigured_detail=t("sched.unconfigured_suggest"),
    ) as (llm, prompt_tpl):
        out = await generate_ai_task_suggestions(
            llm=llm,
            prompt_template=prompt_tpl,
            scope=ctx["scope"],
            scope_members=ctx["members"],
            member_loads=ctx["member_loads"],
            free_slots=ctx["free_slots"],
            recent_tasks=ctx["recent_tasks"],
            calendar_ref=ctx["calendar_ref"],
            hint=ctx["hint"],
        )
    items = container.schedule_service.reconcile_ai_task_suggestions(
        principal,
        scope_id,
        [item.model_dump() for item in out.items],
    )
    return {"items": items}


@router.get("/scopes/{scope_id:path}/members/{uid}/radar")
async def get_member_radar(
    scope_id: str,
    uid: str,
    from_at: datetime | None = Query(default=None, alias="from"),
    to_at: datetime | None = Query(default=None, alias="to"),
    duration_minutes: int = Query(default=60, ge=1, le=MAX_TASK_DURATION_MINUTES),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    snap = container.schedule_service.get_member_radar(
        principal,
        scope_id,
        uid,
        from_at=from_at,
        to_at=to_at,
        duration_minutes=duration_minutes,
    )
    return {
        "user_id": snap.user_id,
        "active_task_count": snap.active_task_count,
        "blocks": [
            {
                "start_at": b.start_at.isoformat(),
                "end_at": b.end_at.isoformat(),
                "rigidity": b.rigidity.value,
            }
            for b in snap.blocks
        ],
        "suggested_slots": [
            {"start_at": s.start_at.isoformat(), "end_at": s.end_at.isoformat()} for s in snap.suggested_slots
        ],
    }


@router.get("/scopes/{scope_id:path}/members")
async def list_members(
    scope_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    members = container.scope_service.list_members(principal, scope_id)
    return {"items": [member_to_dto(m) for m in members]}


@router.post("/scopes/{scope_id:path}/members/add-user")
async def add_registered_member(
    scope_id: str,
    body: AddRegisteredMemberRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    outcome, member, invite, reclaimed, events = container.scope_service.add_registered_member(
        principal,
        scope_id,
        target_username=body.target_username,
        target_user_id=body.target_user_id,
        unique_aliases=body.unique_aliases,
        claim_shadow_user_id=body.claim_shadow_user_id,
        role=body.role,
    )
    await container.event_bus.publish(events)
    return {
        "outcome": outcome,
        "member": member_to_dto(member) if member is not None else None,
        "invite": (
            {
                "invite_id": invite.invite_id,
                "scope_id": invite.scope_id,
                "status": invite.status,
                "target_user_id": invite.target_user_id,
                "shadow_user_id": invite.shadow_user_id,
                "expires_at": invite.expires_at.isoformat(),
            }
            if invite is not None
            else None
        ),
        "reclaimed_tasks": reclaimed,
    }


@router.post("/scopes/{scope_id:path}/members", status_code=201)
async def add_shadow_member(
    scope_id: str,
    body: CreateShadowMemberRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    member = container.scope_service.add_shadow_member(
        principal,
        scope_id,
        display_name=body.display_name,
        unique_aliases=body.unique_aliases,
    )
    return {"member": member_to_dto(member)}


@router.get("/scopes/{scope_id:path}/bot-grants")
async def list_scope_bot_grants(
    scope_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    entries = container.auth_service.list_scope_bot_grants(principal, scope_id)
    return {"items": [scope_bot_grant_to_dto(g, tok) for g, tok in entries]}


@router.get("/scopes/{scope_id:path}/invites")
async def list_scope_invites(
    scope_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    items = container.scope_service.list_scope_invites(principal, scope_id)
    return {"items": items}


@router.post("/scopes/{scope_id:path}/invites", status_code=201)
async def create_invite(
    scope_id: str,
    body: CreateInviteRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    inv, raw_code, events = container.scope_service.create_invite_with_events(
        principal,
        scope_id,
        shadow_user_id=body.shadow_user_id,
        expires_days=body.expires_days,
    )
    await container.event_bus.publish(events)
    return {
        "invite_id": inv.invite_id,
        "invite_code": raw_code,
        "scope_id": inv.scope_id,
        "shadow_user_id": inv.shadow_user_id,
        "expires_at": inv.expires_at.isoformat(),
    }


@router.delete("/scopes/{scope_id:path}/invites/{invite_id}")
async def revoke_scope_invite(
    scope_id: str,
    invite_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    inv, events = container.scope_service.revoke_invite(principal, scope_id, invite_id)
    await container.event_bus.publish(events)
    return {"invite_id": inv.invite_id, "status": inv.status}


@router.patch("/scopes/{scope_id:path}/members/{member_user_id}/role")
async def update_member_role(
    scope_id: str,
    member_user_id: str,
    body: UpdateMemberRoleRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    member, events = container.scope_service.update_member_role(
        principal,
        scope_id,
        member_user_id,
        body.role,
    )
    await container.event_bus.publish(events)
    return {"member": member_to_dto(member)}


@router.delete("/scopes/{scope_id:path}/members/{member_user_id}")
async def remove_member(
    scope_id: str,
    member_user_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, object]:
    res, events = container.scope_service.remove_member(principal, scope_id, member_user_id)
    await container.event_bus.publish(events)
    revoke_scopes: list[str] = [scope_id]
    with container.uow_factory() as uow:
        direct_scopes = {s.scope_id for s in uow.scopes.list_scopes_for_user(member_user_id)}
        for lk in uow.scopes.list_links(scope_id):
            if lk.tier.value != "SHARED":
                continue
            peer_id = lk.target_scope_id if lk.source_scope_id == scope_id else lk.source_scope_id
            if peer_id in direct_scopes:
                continue
            still_linked = any(
                pl.tier.value == "SHARED"
                and (
                    (pl.target_scope_id if pl.source_scope_id == peer_id else pl.source_scope_id)
                    in direct_scopes
                )
                for pl in uow.scopes.list_links(peer_id)
            )
            if not still_linked:
                revoke_scopes.append(peer_id)
    await container.event_bus.revoke_connections(user_id=member_user_id, scope_ids=revoke_scopes)
    return res


@router.get("/invites/{code}")
async def preview_invite(
    code: str,
    container: AppContainer = Depends(get_container),
) -> dict[str, object]:
    return container.scope_service.preview_invite(code)


@router.post("/invites/{code}/accept")
async def accept_invite(
    code: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, object]:
    claimed, events = container.scope_service.accept_invite(principal, code)
    await container.event_bus.publish(events)
    return claimed


@router.get("/scopes/{scope_id:path}/links")
async def list_scope_links(
    scope_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    links = container.scope_service.list_links(principal, scope_id)
    return {"items": [link_to_dto(lk) for lk in links]}


@router.post("/scopes/{scope_id:path}/links", status_code=201)
async def create_scope_link(
    scope_id: str,
    body: CreateScopeLinkRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    with container.uow_factory() as uow:
        prev_link = uow.scopes.get_link(scope_id, body.target_scope_id)
    link = container.scope_service.set_scope_link(
        principal,
        source_scope_id=scope_id,
        target_scope_id=body.target_scope_id,
        tier=body.tier,
    )
    if prev_link is not None and prev_link.tier.value == "SHARED" and link.tier.value != "SHARED":
        with container.uow_factory() as uow:
            src_members = {m.user_id for m in uow.scopes.list_members(scope_id)}
            tgt_members = {m.user_id for m in uow.scopes.list_members(body.target_scope_id)}
        for uid in tgt_members - src_members:
            await container.event_bus.revoke_connections(user_id=uid, scope_ids=[scope_id])
        for uid in src_members - tgt_members:
            await container.event_bus.revoke_connections(user_id=uid, scope_ids=[body.target_scope_id])
    return {"link": link_to_dto(link)}


@router.delete("/scopes/{scope_id:path}/links")
async def delete_scope_link(
    scope_id: str,
    target_scope_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, bool]:
    with container.uow_factory() as uow:
        prev_link = uow.scopes.get_link(scope_id, target_scope_id)
    deleted = container.scope_service.delete_scope_link(
        principal, source_scope_id=scope_id, target_scope_id=target_scope_id
    )
    if deleted and prev_link is not None and prev_link.tier.value == "SHARED":
        with container.uow_factory() as uow:
            src_members = {m.user_id for m in uow.scopes.list_members(scope_id)}
            tgt_members = {m.user_id for m in uow.scopes.list_members(target_scope_id)}
        for uid in tgt_members - src_members:
            await container.event_bus.revoke_connections(user_id=uid, scope_ids=[scope_id])
        for uid in src_members - tgt_members:
            await container.event_bus.revoke_connections(user_id=uid, scope_ids=[target_scope_id])
    return {"deleted": deleted}


@router.get("/scopes/{scope_id:path}/bridges")
async def list_bridges(
    scope_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    bridges = container.bridge_service.list_bridges(principal, scope_id)
    return {"items": [bridge_to_dto(b) for b in bridges]}


@router.post("/scopes/{scope_id:path}/bridges", status_code=201)
async def create_bridge(
    scope_id: str,
    body: CreateBridgeRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    bridge, task, raw_secret = container.bridge_service.create_bridge(
        principal,
        scope_id,
        contract_title=body.contract_title,
        due_at=body.due_at,
        deliverable=body.deliverable,
        peer_endpoint_url=body.peer_endpoint_url,
    )
    return {
        "bridge": bridge_to_dto(bridge),
        "bridge_token": raw_secret,
        "contract_task": task_to_dto(task),
    }


@router.delete("/scopes/{scope_id:path}/bridges/{bridge_id}")
async def revoke_bridge(
    scope_id: str,
    bridge_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, str]:
    container.bridge_service.revoke_bridge(principal, scope_id, bridge_id)
    return {"status": "revoked"}


@catchall_router.patch("/scopes/{scope_id:path}")
async def update_scope(
    scope_id: str,
    body: UpdateScopeRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    scope, events = container.scope_service.update_scope_with_events(
        principal,
        scope_id,
        name=body.name,
        liaison_user_id=body.liaison_user_id,
        accent_color=body.accent_color,
        default_work_preset=body.default_work_preset,
        governance_mode=body.governance_mode,
        allow_subordinate_direct_decline=body.allow_subordinate_direct_decline,
        allow_member_assign_others=body.allow_member_assign_others,
        allow_subordinate_cancel_superior_task=body.allow_subordinate_cancel_superior_task,
    )
    await container.event_bus.publish(events)
    return {"scope": scope_to_dto(scope)}


@catchall_router.get("/scopes/{scope_id:path}")
async def get_scope(
    scope_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    entry = container.scope_service.get_visible_scope(principal, scope_id)
    return {"scope": scope_to_dto(entry["scope"], effective_tier=entry["effective_tier"])}
