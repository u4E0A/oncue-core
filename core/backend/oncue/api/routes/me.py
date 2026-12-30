"""Current-user profile, privacy preferences, usage, invites, BYOK LLM, notifications, and Bot/PAT tokens."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, Query, Request

from oncue.api.deps import (
    AppContainer,
    enforce_ai_rate_limit,
    get_container,
    get_principal,
    require_user_id,
)
from oncue.api.schemas import (
    CreateTokenRequest,
    LLMConfigPutRequest,
    LLMModelsFetchRequest,
    LLMTestRequest,
    NotificationMarkAllReadRequest,
    PatchBotGrantRequest,
    PreferencesPatchRequest,
    UpsertBotGrantRequest,
    bot_audit_to_dto,
    bot_grant_to_dto,
    organization_invite_to_dto,
    organization_member_to_dto,
    quota_to_dto,
    token_to_dto,
    user_notification_to_dto,
    user_to_dto,
)
from oncue.domain.errors import ForbiddenScopeError, UnauthorizedError
from oncue.domain.i18n import t
from oncue.domain.models import NotificationCategory, Principal
from oncue.domain.rules.privacy import ensure_not_non_personal_bot

router = APIRouter(prefix="/api/v1")


@router.get("/auth/me")
@router.get("/me")
async def get_me(
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    ensure_not_non_personal_bot(principal)
    if not principal.user_id:
        raise UnauthorizedError(t("auth.no_personal_context"))
    user, prefs = container.auth_service.get_user_and_prefs(principal.user_id)
    return {
        "principal_type": principal.principal_type,
        "bot_kind": principal.bot_kind,
        "user": user_to_dto(user, prefs),
    }


@router.get("/me/usage")
async def get_my_usage(
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    ensure_not_non_personal_bot(principal)
    uid = require_user_id(principal, t("auth.session_required"), allow_pat=True)
    summary = container.auth_service.get_user_usage_summary(uid)
    ai_quota = summary["ai_quota"]
    return {
        **summary,
        "ai_quota": quota_to_dto(ai_quota),  # type: ignore[arg-type]
    }


@router.get("/me/invites")
async def list_my_invites(
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    ensure_not_non_personal_bot(principal)
    require_user_id(principal, t("auth.session_required"))
    return container.scope_service.list_my_invites(principal)


@router.post("/me/invites/{invite_id}/accept")
async def accept_targeted_invite(
    invite_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    require_user_id(principal, t("auth.session_required"))
    claimed, events = container.scope_service.accept_targeted_invite(principal, invite_id)
    await container.event_bus.publish(events)
    return claimed


@router.post("/me/invites/{invite_id}/decline")
async def decline_targeted_invite(
    invite_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    require_user_id(principal, t("auth.session_required"))
    inv, events = container.scope_service.decline_targeted_invite(principal, invite_id)
    await container.event_bus.publish(events)
    return {"invite_id": inv.invite_id, "status": inv.status}


@router.post("/me/org-invites/{invite_id}/accept")
async def accept_org_invite(
    invite_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    require_user_id(principal, t("auth.session_required"))
    mem, events = container.organization_service.accept_invite(principal, invite_id)
    await container.event_bus.publish(events)
    return {"member": organization_member_to_dto(mem)}


@router.post("/me/org-invites/{invite_id}/decline")
async def decline_org_invite(
    invite_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    require_user_id(principal, t("auth.session_required"))
    inv, events = container.organization_service.decline_invite_with_events(principal, invite_id)
    await container.event_bus.publish(events)
    return {"invite": organization_invite_to_dto(inv)}


@router.get("/users/search")
async def search_users_directory(
    q: str = Query(default=""),
    scope_id: str | None = Query(default=None),
    limit: int = Query(default=10, ge=1, le=20),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    ensure_not_non_personal_bot(principal)
    if not principal.user_id or principal.principal_type == "bot":
        raise ForbiddenScopeError(t("auth.directory_requires_user"))
    matches, is_org_roster = container.auth_service.search_directory(
        q,
        caller_user_id=principal.user_id,
        scope_id=scope_id,
        limit=limit,
    )
    active_ids: set[str] = set()
    if scope_id:
        active_ids = container.scope_service.list_active_member_ids(
            principal,
            scope_id,
            allow_org_admin=is_org_roster,
        )
    return {
        "is_org_roster": is_org_roster,
        "items": [
            {
                "user_id": u.user_id if is_org_roster else None,
                "username": u.username,
                "display_name": u.display_name,
                # Never leak unrelated emails in directory search.
                "email_masked": None,
                "already_in_scope": u.user_id in active_ids,
            }
            for u in matches
        ],
    }


@router.patch("/me/preferences")
async def patch_preferences(
    body: PreferencesPatchRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    uid = require_user_id(principal, t("auth.preferences_self_only"), allow_pat=True)
    if principal.principal_type == "pat" and principal.allowed_scope_ids is not None:
        raise ForbiddenScopeError(t("privacy.token_scope_denied"))
    user, prefs = container.auth_service.update_preferences(
        uid,
        display_name=body.display_name,
        work_preset=body.work_preset,
        work_start_min=body.work_start_min,
        work_end_min=body.work_end_min,
        timezone=body.timezone,
        quiet_start_min=body.quiet_start_min,
        quiet_end_min=body.quiet_end_min,
        clear_quiet_hours=body.clear_quiet_hours,
        cooldown_minutes=body.cooldown_minutes,
        due_soon_minutes=body.due_soon_minutes,
        locale=body.locale,
        locale_provided=("locale" in body.model_fields_set),
        search_visibility=body.search_visibility,
        direct_add_policy=body.direct_add_policy,
    )
    return {"user": user_to_dto(user, prefs)}


@router.get("/me/llm-config")
async def get_llm_config(
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    uid = require_user_id(principal, t("auth.llm_view_session_only"))
    policy, _ = container.auth_service.get_instance_policy_summary()
    quota_dto = quota_to_dto(container.auth_service.get_ai_quota_snapshot(uid))
    llm = container.llm_provider.for_user(uid)
    configured = llm.is_configured()
    source = "managed_official" if configured else "none"
    if policy.allow_user_byok:
        from oncue.domain.services.auth.preferences import is_usable_byok_config

        rec = container.auth_service.get_llm_config(uid)
        if rec is not None:
            usable_byok = is_usable_byok_config(rec, policy)
            return {
                "configured": configured,
                "source": "user_byok" if usable_byok else source,
                "allow_user_byok": True,
                "base_url": rec.base_url,
                "model": rec.model,
                "planning_model": rec.planning_model or "",
                "negotiation_model": rec.negotiation_model or "",
                "has_api_key": bool(rec.api_key_encrypted),
                "ai_quota": quota_dto,
            }
    return {
        "configured": configured,
        "source": source,
        "allow_user_byok": policy.allow_user_byok,
        "base_url": "",
        "model": "",
        "planning_model": "",
        "negotiation_model": "",
        "has_api_key": False,
        "ai_quota": quota_dto,
    }


@router.put("/me/llm-config")
async def put_llm_config(
    body: LLMConfigPutRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    uid = require_user_id(principal, t("auth.llm_save_session_only"))
    rec = container.auth_service.save_llm_config(
        uid,
        base_url=body.base_url,
        model=body.model,
        api_key=body.api_key,
        planning_model=body.planning_model,
        negotiation_model=body.negotiation_model,
    )
    return {
        "configured": container.llm_provider.for_user(uid).is_configured(),
        "base_url": rec.base_url,
        "model": rec.model,
    }


@router.delete("/me/llm-config")
async def delete_llm_config(
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, str]:
    uid = require_user_id(principal, t("auth.llm_clear_session_only"))
    container.auth_service.delete_llm_config(uid)
    return {"status": "deleted"}


def _ensure_user_byok_allowed(container: AppContainer, detail: str) -> None:
    policy, _ = container.auth_service.get_instance_policy_summary()
    if not policy.allow_user_byok:
        raise ForbiddenScopeError(detail, code="USER_BYOK_DISABLED")


@router.post("/me/llm-config/test")
async def test_llm_config(
    request: Request,
    body: LLMTestRequest = Body(default_factory=LLMTestRequest),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    uid = require_user_id(principal, t("auth.llm_test_session_only"))
    enforce_ai_rate_limit(container, request, principal)
    _ensure_user_byok_allowed(container, t("auth.byok_disabled_test"))
    return await container.llm_provider.for_user(uid).test_connection(
        role=body.role,
        base_url_override=body.base_url,
        api_key_override=body.api_key,
        model_override=body.model,
    )


@router.post("/me/llm-config/models")
async def fetch_my_llm_models(
    request: Request,
    body: LLMModelsFetchRequest = Body(default_factory=LLMModelsFetchRequest),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    uid = require_user_id(principal, t("auth.llm_models_session_only"))
    enforce_ai_rate_limit(container, request, principal)
    _ensure_user_byok_allowed(container, t("auth.byok_disabled_models"))
    return await container.llm_provider.for_user(uid).list_models(
        base_url_override=body.base_url,
        api_key_override=body.api_key,
    )


@router.get("/me/notifications")
async def list_my_notifications(
    category: NotificationCategory | None = Query(default=None),
    unread_only: bool = Query(default=False),
    limit: int = Query(default=30, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    uid = require_user_id(principal, t("auth.notifications_view_user"), allow_pat=True)
    items, unread_count, total = container.notification_service.list_notifications(
        uid,
        category=category,
        unread_only=unread_only,
        limit=limit,
        offset=offset,
    )
    return {
        "items": [user_notification_to_dto(n) for n in items],
        "unread_count": unread_count,
        "total": total,
    }


@router.post("/me/notifications/read-all")
async def mark_all_my_notifications_read(
    body: NotificationMarkAllReadRequest = Body(default_factory=NotificationMarkAllReadRequest),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    uid = require_user_id(principal, t("auth.notifications_act_user"), allow_pat=True)
    updated, unread_count = container.notification_service.mark_all_read(uid, category=body.category)
    return {"marked_count": updated, "unread_count": unread_count}


@router.post("/me/notifications/{notif_id}/read")
async def mark_my_notification_read(
    notif_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    uid = require_user_id(principal, t("auth.notifications_act_user"), allow_pat=True)
    unread_count = container.notification_service.mark_read(uid, notif_id)
    return {"read": True, "unread_count": unread_count}


@router.get("/tokens")
async def list_tokens(
    organization_id: str | None = Query(default=None),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    uid = require_user_id(principal, t("auth.tokens_list_session_only"))
    entries = container.auth_service.list_tokens_with_grants(uid, organization_id=organization_id)
    return {"items": [token_to_dto(tok, grants) for tok, grants in entries]}


@router.post("/tokens", status_code=201)
async def create_token(
    body: CreateTokenRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    require_user_id(principal, t("auth.tokens_create_user_only"))
    tok, raw, grants, events = container.auth_service.create_api_token_with_events(
        principal,
        token_type=body.token_type,
        name=body.name,
        permissions=set(body.permissions),
        allowed_scope_ids=(
            set(body.allowed_scope_ids) if body.allowed_scope_ids is not None else None
        ),
        expires_days=body.expires_days,
        bot_kind=body.bot_kind,
        organization_id=body.organization_id,
        allow_direct_write=body.allow_direct_write,
    )
    await container.event_bus.publish(events)
    return {"token": raw, "meta": token_to_dto(tok, grants)}


@router.delete("/tokens/{token_id}")
async def revoke_token(
    token_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, str]:
    uid = require_user_id(principal, t("auth.tokens_revoke_owner_only"))
    _, events = container.auth_service.revoke_token_with_events(token_id, uid)
    await container.event_bus.revoke_connections(token_id=token_id)
    await container.event_bus.publish(events)
    return {"status": "revoked"}


@router.post("/tokens/{token_id}/grants", status_code=201)
async def upsert_bot_grant(
    token_id: str,
    body: UpsertBotGrantRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    require_user_id(principal, t("auth.tokens_create_user_only"))
    grant, events = container.auth_service.upsert_bot_grant_with_events(
        principal,
        token_id,
        scope_id=body.scope_id,
        permissions=set(body.permissions),
        expires_days=body.expires_days,
    )
    if grant.status != "active" or (
        "*" not in grant.permissions and "schedule:read" not in grant.permissions
    ):
        await container.event_bus.revoke_connections(token_id=token_id, scope_ids=[grant.scope_id])
    await container.event_bus.publish(events)
    return {"grant": bot_grant_to_dto(grant)}


@router.patch("/tokens/{token_id}/grants/{grant_id}")
async def patch_bot_grant(
    token_id: str,
    grant_id: str,
    body: PatchBotGrantRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    require_user_id(principal, t("auth.tokens_create_user_only"))
    grant, events = container.auth_service.update_bot_grant_with_events(
        principal,
        token_id,
        grant_id,
        status=body.status,
        permissions=set(body.permissions) if body.permissions is not None else None,
    )
    if grant.status != "active" or (
        "*" not in grant.permissions and "schedule:read" not in grant.permissions
    ):
        await container.event_bus.revoke_connections(token_id=token_id, scope_ids=[grant.scope_id])
    await container.event_bus.publish(events)
    return {"grant": bot_grant_to_dto(grant)}


@router.delete("/tokens/{token_id}/grants/{grant_id}")
async def revoke_bot_grant(
    token_id: str,
    grant_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    require_user_id(principal, t("auth.tokens_create_user_only"))
    grant, events = container.auth_service.update_bot_grant_with_events(
        principal,
        token_id,
        grant_id,
        status="revoked",
    )
    await container.event_bus.revoke_connections(token_id=token_id, scope_ids=[grant.scope_id])
    await container.event_bus.publish(events)
    return {"grant": bot_grant_to_dto(grant)}


@router.get("/tokens/{token_id}/audit-logs")
async def list_bot_audit_logs(
    token_id: str,
    limit: int = Query(default=50, ge=1, le=200),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    uid = require_user_id(principal, t("auth.tokens_list_session_only"))
    if not container.auth_service.can_view_token_audits(uid, token_id):
        raise ForbiddenScopeError(t("auth.token_not_found"))
    logs = container.auth_service.list_bot_audits(token_id=token_id, limit=limit)
    return {"items": [bot_audit_to_dto(item) for item in logs]}
