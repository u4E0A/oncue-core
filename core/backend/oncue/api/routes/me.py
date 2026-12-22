"""Current-user profile lookup, preferences, BYOK LLM config, notifications, and API tokens."""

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
    PreferencesPatchRequest,
    quota_to_dto,
    token_to_dto,
    user_notification_to_dto,
    user_to_dto,
)
from oncue.domain.errors import ForbiddenScopeError, UnauthorizedError
from oncue.domain.i18n import t
from oncue.domain.models import NotificationCategory, Principal

router = APIRouter(prefix="/api/v1")


def _mask_email(email: str | None, query: str) -> str | None:
    if not email:
        return None
    if query.strip().lower() == email.lower():
        return email
    local, _, domain = email.partition("@")
    if not domain:
        return email
    prefix = local[:2] if len(local) >= 2 else local[:1]
    return f"{prefix}***@{domain}"


@router.get("/auth/me")
@router.get("/me")
async def get_me(
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if not principal.user_id:
        raise UnauthorizedError(t("auth.no_personal_context"))
    user, prefs = container.auth_service.get_user_and_prefs(principal.user_id)
    return {
        "principal_type": principal.principal_type,
        "user": user_to_dto(user, prefs),
    }


@router.get("/users/search")
async def search_users_directory(
    q: str = Query(default=""),
    scope_id: str | None = Query(default=None),
    limit: int = Query(default=10, ge=1, le=20),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if not principal.user_id:
        raise ForbiddenScopeError(t("auth.directory_requires_user"))
    matches = container.auth_service.search_directory(q, limit=limit)
    active_ids: set[str] = set()
    if scope_id:
        active_ids = container.scope_service.list_active_member_ids(principal, scope_id)
    return {
        "items": [
            {
                "username": u.username,
                "display_name": u.display_name,
                "email_masked": _mask_email(u.email, q),
                "already_in_scope": u.user_id in active_ids,
            }
            for u in matches
        ]
    }


@router.patch("/me/preferences")
async def patch_preferences(
    body: PreferencesPatchRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    uid = require_user_id(principal, t("auth.preferences_self_only"), allow_pat=True)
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
        rec = container.auth_service.get_llm_config(uid)
        if rec is not None:
            return {
                "configured": configured,
                "source": "user_byok",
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
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    uid = require_user_id(principal, t("auth.tokens_list_session_only"))
    toks = container.auth_service.list_tokens(uid)
    return {"items": [token_to_dto(t) for t in toks]}


@router.post("/tokens", status_code=201)
async def create_token(
    body: CreateTokenRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    require_user_id(principal, t("auth.tokens_create_user_only"))
    tok, raw = container.auth_service.create_api_token(
        principal,
        token_type=body.token_type,
        name=body.name,
        permissions=set(body.permissions),
        allowed_scope_ids=set(body.allowed_scope_ids) if body.allowed_scope_ids else None,
        expires_days=body.expires_days,
    )
    return {"token": raw, "meta": token_to_dto(tok)}


@router.delete("/tokens/{token_id}")
async def revoke_token(
    token_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, str]:
    uid = require_user_id(principal, t("auth.tokens_revoke_owner_only"))
    container.auth_service.revoke_token(token_id, uid)
    return {"status": "revoked"}
