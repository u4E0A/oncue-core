"""Lightweight organization REST endpoints (`/api/v1/organizations/*`)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query

from oncue.api.deps import AppContainer, get_container, get_principal
from oncue.api.schemas import (
    AddRegisteredMemberRequest,
    CreateOrganizationInviteRequest,
    CreateOrganizationRequest,
    CreateOrgScopeRequest,
    PasswordConfirmRequest,
    RequestAdoptScopeRequest,
    RequestDetachScopeRequest,
    TransferOrganizationOwnershipRequest,
    UpdateOrganizationMemberRoleRequest,
    UpdateOrganizationRequest,
    member_to_dto,
    organization_audit_to_dto,
    organization_invite_to_dto,
    organization_member_to_dto,
    organization_to_dto,
    organization_transfer_to_dto,
    scope_to_dto,
)
from oncue.domain.models import Principal

router = APIRouter(prefix="/api/v1")


@router.get("/organizations")
async def list_organizations(
    include_archived: bool = Query(default=False),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    rows = container.organization_service.list_my_organizations(
        principal, include_archived=include_archived
    )
    return {"items": [organization_to_dto(org, mem) for org, mem in rows]}


@router.post("/organizations", status_code=201)
async def create_organization(
    body: CreateOrganizationRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    org, mem = container.organization_service.create_organization(
        principal, name=body.name, slug=body.slug
    )
    return {"organization": organization_to_dto(org, mem)}


@router.get("/organizations/{org_id}")
async def get_organization(
    org_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    org, mem = container.organization_service.get_organization(principal, org_id)
    return {"organization": organization_to_dto(org, mem)}


@router.patch("/organizations/{org_id}")
async def update_organization(
    org_id: str,
    body: UpdateOrganizationRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    org, events = container.organization_service.update_organization(
        principal, org_id, name=body.name
    )
    await container.event_bus.publish(events)
    return {"organization": organization_to_dto(org)}


@router.post("/organizations/{org_id}/transfer-ownership")
async def transfer_ownership(
    org_id: str,
    body: TransferOrganizationOwnershipRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    mem, events = container.organization_service.transfer_ownership(
        principal,
        org_id,
        target_user_id=body.target_user_id,
        current_password=body.current_password,
    )
    await container.event_bus.publish(events)
    return {"member": organization_member_to_dto(mem)}


@router.post("/organizations/{org_id}/archive")
async def archive_organization(
    org_id: str,
    body: PasswordConfirmRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    org, events, revoked_token_ids = container.organization_service.archive_organization(
        principal, org_id, current_password=body.current_password
    )
    for tid in revoked_token_ids:
        await container.event_bus.revoke_connections(token_id=tid)
    await container.event_bus.publish(events)
    return {"organization": organization_to_dto(org)}


@router.get("/organizations/{org_id}/members")
async def list_org_members(
    org_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    members = container.organization_service.list_members(principal, org_id)
    return {"items": [organization_member_to_dto(m) for m in members]}


@router.patch("/organizations/{org_id}/members/{user_id}")
async def update_org_member_role(
    org_id: str,
    user_id: str,
    body: UpdateOrganizationMemberRoleRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    mem, events = container.organization_service.update_member_role(
        principal, org_id, user_id, role=body.role
    )
    await container.event_bus.publish(events)
    return {"member": organization_member_to_dto(mem)}


@router.delete("/organizations/{org_id}/members/{user_id}")
async def remove_org_member(
    org_id: str,
    user_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    res, events, revoked_tokens, affected_scopes = container.organization_service.remove_member(
        principal, org_id, user_id
    )
    await container.event_bus.publish(events)
    if affected_scopes:
        revoke_scopes = list(affected_scopes)
        with container.uow_factory() as uow:
            direct_scopes = {s.scope_id for s in uow.scopes.list_scopes_for_user(user_id)}
            seen = set(revoke_scopes)
            for sid in affected_scopes:
                for lk in uow.scopes.list_links(sid):
                    if lk.tier.value != "SHARED":
                        continue
                    peer_id = lk.target_scope_id if lk.source_scope_id == sid else lk.source_scope_id
                    if peer_id in seen or peer_id in direct_scopes:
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
                        seen.add(peer_id)
                        revoke_scopes.append(peer_id)
        await container.event_bus.revoke_connections(user_id=user_id, scope_ids=revoke_scopes)
    for tid in revoked_tokens:
        await container.event_bus.revoke_connections(token_id=tid)
    return res


@router.get("/organizations/{org_id}/invites")
async def list_org_invites(
    org_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    items = container.organization_service.list_org_invites(principal, org_id)
    return {"items": [organization_invite_to_dto(i) for i in items]}


@router.post("/organizations/{org_id}/invites", status_code=201)
async def create_org_invite(
    org_id: str,
    body: CreateOrganizationInviteRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    inv, events = container.organization_service.create_invite(
        principal,
        org_id,
        target_username=body.target_username,
        target_user_id=body.target_user_id,
        role=body.role,
        expires_days=body.expires_days,
    )
    await container.event_bus.publish(events)
    return {"invite": organization_invite_to_dto(inv)}


@router.delete("/organizations/{org_id}/invites/{invite_id}")
async def revoke_org_invite(
    org_id: str,
    invite_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    inv, events = container.organization_service.revoke_invite_with_events(principal, org_id, invite_id)
    await container.event_bus.publish(events)
    return {"invite": organization_invite_to_dto(inv)}


@router.get("/organizations/{org_id}/scopes")
async def list_org_scopes(
    org_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    rows = container.organization_service.list_org_scopes(principal, org_id)
    return {
        "items": [
            {
                **scope_to_dto(r["scope"]),
                "joined": r["joined"],
                "member_count": r["member_count"],
                "storage_bytes": r["storage_bytes"],
            }
            for r in rows
        ]
    }


@router.post("/organizations/{org_id}/scopes", status_code=201)
async def create_org_scope(
    org_id: str,
    body: CreateOrgScopeRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    scope = container.organization_service.create_org_scope(
        principal,
        org_id,
        name=body.name,
        scope_id=body.scope_id,
        accent_color=body.accent_color,
        default_work_preset=body.default_work_preset,
    )
    return {"scope": scope_to_dto(scope, effective_tier="SHARED")}


@router.post("/organizations/{org_id}/scopes/{scope_id:path}/join-explicit")
async def explicit_join_org_scope(
    org_id: str,
    scope_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    mem, events = container.organization_service.explicit_join_org_scope(
        principal, org_id, scope_id
    )
    await container.event_bus.publish(events)
    return {"member": member_to_dto(mem)}


@router.post("/organizations/{org_id}/scopes/{scope_id:path}/members")
async def assign_org_scope_member(
    org_id: str,
    scope_id: str,
    body: AddRegisteredMemberRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    # Verify org ownership of scope before delegating roster-direct assignment
    container.organization_service.get_organization(principal, org_id)
    outcome, member, invite, reclaimed, events = container.scope_service.add_registered_member(
        principal,
        scope_id,
        target_username=body.target_username,
        target_user_id=body.target_user_id,
        unique_aliases=body.unique_aliases,
        claim_shadow_user_id=body.claim_shadow_user_id,
        role=body.role,
        expected_organization_id=org_id,
    )
    await container.event_bus.publish(events)
    return {
        "outcome": outcome,
        "member": member_to_dto(member) if member is not None else None,
        "invite_id": invite.invite_id if invite is not None else None,
        "reclaimed_tasks": reclaimed,
    }


@router.get("/organizations/{org_id}/scope-transfers")
async def list_org_transfers(
    org_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    items = container.organization_service.list_transfers(principal, org_id)
    return {"items": [organization_transfer_to_dto(tx) for tx in items]}


@router.post("/organizations/{org_id}/scope-transfers/adopt", status_code=201)
async def request_adopt_scope(
    org_id: str,
    body: RequestAdoptScopeRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    tx, events = container.organization_service.request_adopt_scope_with_events(
        principal,
        org_id,
        body.scope_id,
        transfer_existing_attachments=body.transfer_existing_attachments,
        reason=body.reason,
    )
    await container.event_bus.publish(events)
    return {"transfer": organization_transfer_to_dto(tx)}


@router.post("/organizations/{org_id}/scope-transfers/detach", status_code=201)
async def request_detach_scope(
    org_id: str,
    body: RequestDetachScopeRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    tx, events = container.organization_service.request_detach_scope_with_events(
        principal, org_id, body.scope_id, reason=body.reason
    )
    await container.event_bus.publish(events)
    return {"transfer": organization_transfer_to_dto(tx)}


@router.post("/organizations/{org_id}/scope-transfers/{transfer_id}/approve")
async def approve_org_transfer(
    org_id: str,
    transfer_id: str,
    body: PasswordConfirmRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    tx, events, revoked_tokens = container.organization_service.approve_transfer(
        principal, org_id, transfer_id, current_password=body.current_password
    )
    await container.event_bus.publish(events)
    for tid in revoked_tokens:
        await container.event_bus.revoke_connections(token_id=tid)
    return {"transfer": organization_transfer_to_dto(tx)}


@router.post("/organizations/{org_id}/scope-transfers/{transfer_id}/reject")
async def reject_org_transfer(
    org_id: str,
    transfer_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    tx, events = container.organization_service.reject_or_cancel_transfer_with_events(
        principal, org_id, transfer_id, mode="reject"
    )
    await container.event_bus.publish(events)
    return {"transfer": organization_transfer_to_dto(tx)}


@router.post("/organizations/{org_id}/scope-transfers/{transfer_id}/cancel")
async def cancel_org_transfer(
    org_id: str,
    transfer_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    tx, events = container.organization_service.reject_or_cancel_transfer_with_events(
        principal, org_id, transfer_id, mode="cancel"
    )
    await container.event_bus.publish(events)
    return {"transfer": organization_transfer_to_dto(tx)}


@router.get("/organizations/{org_id}/usage")
async def get_org_usage(
    org_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    return container.organization_service.get_org_usage(principal, org_id)


@router.get("/organizations/{org_id}/audit-logs")
async def list_org_audit_logs(
    org_id: str,
    action: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    items, total = container.organization_service.list_audit_logs(
        principal, org_id, action=action, limit=limit, offset=offset
    )
    return {"items": [organization_audit_to_dto(a) for a in items], "total": total}
