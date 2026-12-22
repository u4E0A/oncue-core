"""Authentication, registration, session management, profile, API tokens (PAT/Bot), preferences & BYOK LLM."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, Header, Query, Request, Response

from oncue.api.deps import (
    AppContainer,
    enforce_ai_rate_limit,
    enforce_rate_limit,
    extract_client_ip,
    extract_raw_token,
    get_container,
    get_principal,
    is_https_request,
)
from oncue.api.schemas import (
    ChangePasswordRequest,
    CreateTokenRequest,
    ForgotPasswordRequest,
    LLMConfigPutRequest,
    LLMModelsFetchRequest,
    LLMTestRequest,
    LoginRequest,
    LogoutAllRequest,
    NotificationMarkAllReadRequest,
    PreferencesPatchRequest,
    ProfileUpdateRequest,
    RegisterRequest,
    ResendVerificationRequest,
    ResetPasswordRequest,
    VerifyEmailRequest,
    quota_to_dto,
    token_to_dto,
    user_notification_to_dto,
    user_to_dto,
)
from oncue.domain.errors import ForbiddenScopeError, UnauthorizedError
from oncue.domain.models import NotificationCategory, Principal
from oncue.domain.services import ALL_USER_PERMISSIONS

router = APIRouter(prefix="/api/v1")


@router.post("/auth/register")
async def register(
    body: RegisterRequest,
    request: Request,
    response: Response,
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    enforce_rate_limit(
        container,
        request,
        bucket="auth",
        key=extract_client_ip(request, trust_proxy_headers=container.settings.trust_proxy_headers),
        limit=container.settings.auth_rate_limit_per_min,
        detail="注册尝试过于频繁，请稍后再试。",
    )
    invite_code = body.invite_code.strip() if body.invite_code and body.invite_code.strip() else None
    if invite_code:
        # Validate invite before creating any user record so bad/expired invites never orphan an account.
        container.scope_service.preview_invite(invite_code)

    outcome = container.auth_service.register_user_with_policy(
        username=body.username,
        display_name=body.display_name,
        password=body.password,
        confirm_password=body.confirm_password,
        email=body.email,
        timezone=body.timezone,
        create_default_workspace=(invite_code is None),
        has_valid_invite=(invite_code is not None),
        base_url_fallback=str(request.base_url).rstrip("/"),
    )
    user = outcome.user
    claimed: dict[str, object] | None = None
    if invite_code:
        p = Principal(
            "user",
            user.user_id,
            None,
            ALL_USER_PERMISSIONS,
            is_instance_admin=user.is_instance_admin,
        )
        claimed, events = container.scope_service.accept_invite(p, invite_code)
        await container.event_bus.publish(events)
    _, prefs = container.auth_service.get_user_and_prefs(user.user_id)
    if outcome.session_token is not None:
        response.set_cookie(
            "oncue_session",
            outcome.session_token,
            httponly=True,
            samesite="lax",
            secure=is_https_request(request),
            max_age=2592000,
        )
    return {
        "user": user_to_dto(user, prefs),
        "session_token": outcome.session_token,
        "invite_claimed": claimed,
        "verification_required": outcome.verification_required,
        "verification_delivery": outcome.verification_delivery,
        "message": outcome.message,
    }


@router.post("/auth/login")
async def login(
    body: LoginRequest,
    request: Request,
    response: Response,
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    enforce_rate_limit(
        container,
        request,
        bucket="auth",
        key=extract_client_ip(request, trust_proxy_headers=container.settings.trust_proxy_headers),
        limit=container.settings.auth_rate_limit_per_min,
        detail="登录尝试过于频繁，请稍后再试。",
    )
    invite_code = body.invite_code.strip() if body.invite_code and body.invite_code.strip() else None
    if invite_code:
        container.scope_service.preview_invite(invite_code)

    user, raw_session = container.auth_service.login(
        username_or_email=body.username_or_email,
        password=body.password,
    )
    claimed: dict[str, object] | None = None
    if invite_code:
        p = Principal(
            "user",
            user.user_id,
            None,
            ALL_USER_PERMISSIONS,
            is_instance_admin=user.is_instance_admin,
        )
        claimed, events = container.scope_service.accept_invite(p, invite_code)
        await container.event_bus.publish(events)
    _, prefs = container.auth_service.get_user_and_prefs(user.user_id)
    response.set_cookie(
        "oncue_session",
        raw_session,
        httponly=True,
        samesite="lax",
        secure=is_https_request(request),
        max_age=2592000,
    )
    return {
        "user": user_to_dto(user, prefs),
        "session_token": raw_session,
        "invite_claimed": claimed,
    }


@router.post("/auth/logout")
async def logout(
    request: Request,
    response: Response,
    authorization: str | None = Header(default=None),
    container: AppContainer = Depends(get_container),
) -> dict[str, str]:
    raw = extract_raw_token(request, authorization)
    if raw:
        container.auth_service.logout(raw)
    response.delete_cookie("oncue_session")
    return {"status": "logged_out"}


@router.post("/auth/logout-all")
async def logout_all(
    request: Request,
    response: Response,
    body: LogoutAllRequest = Body(default_factory=LogoutAllRequest),
    authorization: str | None = Header(default=None),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if not principal.user_id or principal.principal_type != "user":
        raise ForbiddenScopeError("仅登录用户会话可操作。")
    raw = extract_raw_token(request, authorization)
    current_sid = container.auth_service.get_current_session_id(raw) if body.keep_current else None
    revoked = container.auth_service.logout_all(principal.user_id, keep_session_id=current_sid)
    if not body.keep_current:
        response.delete_cookie("oncue_session")
    return {"revoked_sessions": revoked, "kept_current": body.keep_current}


@router.get("/auth/me")
@router.get("/me")
async def get_me(
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if not principal.user_id:
        raise UnauthorizedError("服务或桥接令牌无个人账号上下文。")
    user, prefs = container.auth_service.get_user_and_prefs(principal.user_id)
    return {
        "principal_type": principal.principal_type,
        "user": user_to_dto(user, prefs),
    }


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


@router.get("/users/search")
async def search_users_directory(
    q: str = Query(default=""),
    scope_id: str | None = Query(default=None),
    limit: int = Query(default=10, ge=1, le=20),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if not principal.user_id:
        raise ForbiddenScopeError("需要已登录用户查询账号名录。")
    matches = container.auth_service.search_directory(q, limit=limit)
    active_ids: set[str] = set()
    if scope_id:
        with container.uow_factory() as uow:
            active_ids = {
                m.user_id for m in uow.scopes.list_members(scope_id) if m.status.value == "ACTIVE"
            }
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


@router.post("/auth/verify-email")
async def verify_email(
    body: VerifyEmailRequest,
    request: Request,
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    enforce_rate_limit(
        container,
        request,
        bucket="auth",
        key=extract_client_ip(request, trust_proxy_headers=container.settings.trust_proxy_headers),
        limit=container.settings.auth_rate_limit_per_min,
        detail="邮箱验证请求过于频繁，请稍后再试。",
    )
    user = container.auth_service.verify_email_token(body.token)
    return {
        "verified": True,
        "username": user.username,
        "email": user.email,
        "email_verified_at": user.email_verified_at.isoformat() if user.email_verified_at else None,
    }


@router.post("/auth/resend-verification")
async def resend_verification(
    body: ResendVerificationRequest,
    request: Request,
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    ip = extract_client_ip(request, trust_proxy_headers=container.settings.trust_proxy_headers)
    enforce_rate_limit(
        container,
        request,
        bucket="email",
        key=f"{ip}:{body.username_or_email.strip().lower()}",
        limit=container.settings.email_rate_limit_per_min,
        detail="验证邮件发送过于频繁，请稍后再试。",
    )
    return container.auth_service.request_email_verification(
        body.username_or_email,
        base_url_fallback=str(request.base_url).rstrip("/"),
    )


@router.post("/auth/forgot-password")
async def forgot_password(
    body: ForgotPasswordRequest,
    request: Request,
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    ip = extract_client_ip(request, trust_proxy_headers=container.settings.trust_proxy_headers)
    enforce_rate_limit(
        container,
        request,
        bucket="email",
        key=f"{ip}:{body.username_or_email.strip().lower()}",
        limit=container.settings.email_rate_limit_per_min,
        detail="密码重置邮件发送过于频繁，请稍后再试。",
    )
    return container.auth_service.request_password_reset(
        body.username_or_email,
        base_url_fallback=str(request.base_url).rstrip("/"),
    )


@router.post("/auth/reset-password")
async def reset_password(
    body: ResetPasswordRequest,
    request: Request,
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    enforce_rate_limit(
        container,
        request,
        bucket="auth",
        key=extract_client_ip(request, trust_proxy_headers=container.settings.trust_proxy_headers),
        limit=container.settings.auth_rate_limit_per_min,
        detail="密码重置请求过于频繁，请稍后再试。",
    )
    user = container.auth_service.reset_password_with_token(
        raw_token=body.token,
        new_password=body.new_password,
    )
    return {"reset": True, "username": user.username}


@router.patch("/auth/profile")
async def update_profile(
    body: ProfileUpdateRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if not principal.user_id or principal.principal_type != "user":
        raise ForbiddenScopeError("仅登录用户可修改个人资料。")
    user, prefs = container.auth_service.update_profile(
        principal.user_id,
        username=body.username,
        display_name=body.display_name,
        email=body.email,
        clear_email=body.clear_email,
    )
    return {"user": user_to_dto(user, prefs)}


@router.post("/auth/change-password")
async def change_password(
    body: ChangePasswordRequest,
    request: Request,
    authorization: str | None = Header(default=None),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if not principal.user_id or principal.principal_type != "user":
        raise ForbiddenScopeError("仅交互式登录用户可修改密码。")
    raw = extract_raw_token(request, authorization)
    current_sid = container.auth_service.get_current_session_id(raw)
    revoked = container.auth_service.change_password(
        principal.user_id,
        current_password=body.current_password,
        new_password=body.new_password,
        keep_session_id=current_sid,
        revoke_other_sessions=body.revoke_other_sessions,
    )
    return {"status": "password_updated", "revoked_other_sessions": revoked}


@router.get("/auth/sessions")
async def list_sessions(
    request: Request,
    authorization: str | None = Header(default=None),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if not principal.user_id or principal.principal_type != "user":
        raise ForbiddenScopeError("仅登录用户可查看活跃会话。")
    raw = extract_raw_token(request, authorization)
    current_sid = container.auth_service.get_current_session_id(raw)
    items = container.auth_service.list_sessions(principal.user_id, current_session_id=current_sid)
    return {"items": items}


@router.delete("/auth/sessions/{session_id}")
async def revoke_session(
    session_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, str]:
    if not principal.user_id or principal.principal_type != "user":
        raise ForbiddenScopeError("仅登录用户可注销会话。")
    container.auth_service.revoke_session(principal.user_id, session_id)
    return {"status": "revoked"}


@router.patch("/me/preferences")
async def patch_preferences(
    body: PreferencesPatchRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if not principal.user_id or principal.principal_type not in {"user", "pat"}:
        raise ForbiddenScopeError("仅本人可修改个人作息偏好。")
    user, prefs = container.auth_service.update_preferences(
        principal.user_id,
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
    )
    return {"user": user_to_dto(user, prefs)}


@router.get("/me/llm-config")
async def get_llm_config(
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if not principal.user_id or principal.principal_type != "user":
        raise ForbiddenScopeError("仅交互式用户会话可查看大模型配置。")
    policy, _ = container.auth_service.get_instance_policy_summary()
    quota_dto = quota_to_dto(container.auth_service.get_ai_quota_snapshot(principal.user_id))
    llm = container.llm_provider.for_user(principal.user_id)
    configured = llm.is_configured()
    if not policy.allow_user_byok:
        return {
            "configured": configured,
            "source": "managed_official" if configured else "none",
            "allow_user_byok": False,
            "base_url": "",
            "model": "",
            "planning_model": "",
            "negotiation_model": "",
            "has_api_key": False,
            "ai_quota": quota_dto,
        }
    rec = container.auth_service.get_llm_config(principal.user_id)
    if rec is None:
        return {
            "configured": configured,
            "source": "managed_official" if configured else "none",
            "allow_user_byok": True,
            "base_url": "",
            "model": "",
            "planning_model": "",
            "negotiation_model": "",
            "has_api_key": False,
            "ai_quota": quota_dto,
        }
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


@router.put("/me/llm-config")
async def put_llm_config(
    body: LLMConfigPutRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if not principal.user_id or principal.principal_type != "user":
        raise ForbiddenScopeError("仅登录用户可配置个人 AI 模型。")
    rec = container.auth_service.save_llm_config(
        principal.user_id,
        base_url=body.base_url,
        model=body.model,
        api_key=body.api_key,
        planning_model=body.planning_model,
        negotiation_model=body.negotiation_model,
    )
    return {
        "configured": container.llm_provider.for_user(principal.user_id).is_configured(),
        "base_url": rec.base_url,
        "model": rec.model,
    }


@router.delete("/me/llm-config")
async def delete_llm_config(
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, str]:
    if not principal.user_id or principal.principal_type != "user":
        raise ForbiddenScopeError("仅交互式用户会话可清除模型配置。")
    container.auth_service.delete_llm_config(principal.user_id)
    return {"status": "deleted"}


@router.post("/me/llm-config/test")
async def test_llm_config(
    request: Request,
    body: LLMTestRequest = Body(default_factory=LLMTestRequest),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if not principal.user_id or principal.principal_type != "user":
        raise ForbiddenScopeError("仅交互式用户会话可执行模型连通测试。")
    enforce_ai_rate_limit(container, request, principal)
    policy, _ = container.auth_service.get_instance_policy_summary()
    if not policy.allow_user_byok:
        raise ForbiddenScopeError(
            "当前站点使用统一 AI 服务，不支持个人自定义 API Key 测试。",
            code="USER_BYOK_DISABLED",
        )
    return await container.llm_provider.for_user(principal.user_id).test_connection(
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
    if not principal.user_id or principal.principal_type != "user":
        raise ForbiddenScopeError("仅交互式用户会话可拉取模型列表。")
    enforce_ai_rate_limit(container, request, principal)
    policy, _ = container.auth_service.get_instance_policy_summary()
    if not policy.allow_user_byok:
        raise ForbiddenScopeError(
            "当前站点使用统一 AI 服务，不支持个人自定义模型列表。",
            code="USER_BYOK_DISABLED",
        )
    return await container.llm_provider.for_user(principal.user_id).list_models(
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
    if not principal.user_id or principal.principal_type not in {"user", "pat"}:
        raise ForbiddenScopeError("仅登录账号可查看个人通知中心。")
    items, unread_count, total = container.notification_service.list_notifications(
        principal.user_id,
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
    if not principal.user_id or principal.principal_type not in {"user", "pat"}:
        raise ForbiddenScopeError("仅登录账号可操作通知状态。")
    updated, unread_count = container.notification_service.mark_all_read(
        principal.user_id, category=body.category
    )
    return {"marked_count": updated, "unread_count": unread_count}


@router.post("/me/notifications/{notif_id}/read")
async def mark_my_notification_read(
    notif_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if not principal.user_id or principal.principal_type not in {"user", "pat"}:
        raise ForbiddenScopeError("仅登录账号可操作通知状态。")
    unread_count = container.notification_service.mark_read(principal.user_id, notif_id)
    return {"read": True, "unread_count": unread_count}


@router.get("/tokens")
async def list_tokens(
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if not principal.user_id or principal.principal_type != "user":
        raise ForbiddenScopeError("仅本人用户会话可列出访问令牌。")
    toks = container.auth_service.list_tokens(principal.user_id)
    return {"items": [token_to_dto(t) for t in toks]}


@router.post("/tokens", status_code=201)
async def create_token(
    body: CreateTokenRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    if principal.principal_type != "user":
        raise ForbiddenScopeError("仅登录用户可创建访问令牌。")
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
    if not principal.user_id or principal.principal_type != "user":
        raise ForbiddenScopeError("仅令牌持有者可吊销。")
    container.auth_service.revoke_token(token_id, principal.user_id)
    return {"status": "revoked"}
