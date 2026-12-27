"""Authentication, registration (invite admission only, no auto-join), sessions, and password resets."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, Header, Request, Response

from oncue.api.deps import (
    AppContainer,
    enforce_rate_limit,
    extract_client_ip,
    extract_raw_token,
    get_container,
    get_principal,
    is_https_request,
    require_user_id,
)
from oncue.api.schemas import (
    ChangePasswordRequest,
    ForgotPasswordRequest,
    LoginRequest,
    LogoutAllRequest,
    ProfileUpdateRequest,
    RegisterRequest,
    ResendVerificationRequest,
    ResetPasswordRequest,
    VerifyEmailRequest,
    user_to_dto,
)
from oncue.domain.i18n import t
from oncue.domain.models import Principal
from oncue.domain.services.common import hash_token_sha256

router = APIRouter(prefix="/api/v1")


def _clean_invite_code(raw: str | None) -> str | None:
    return raw.strip() if raw and raw.strip() else None


def _set_session_cookie(response: Response, request: Request, raw_session: str) -> None:
    response.set_cookie(
        "oncue_session",
        raw_session,
        httponly=True,
        samesite="lax",
        secure=is_https_request(request),
        max_age=2592000,
    )


@router.post("/auth/register")
async def register(
    body: RegisterRequest,
    request: Request,
    response: Response,
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    enforce_rate_limit(
        container,
        bucket="auth",
        key=extract_client_ip(request, trust_proxy_headers=container.settings.trust_proxy_headers),
        limit=container.settings.auth_rate_limit_per_min,
        detail=t("auth.rate_register"),
    )
    invite_code = _clean_invite_code(body.invite_code)
    invite_hash = hash_token_sha256(invite_code) if invite_code else None

    # v0.4.0: invite_code atomically binds registration admission to this single account,
    # and NEVER auto-joins any workspace or claims shadow tasks. User confirms explicitly later.
    outcome = container.auth_service.register_user_with_policy(
        username=body.username,
        display_name=body.display_name,
        password=body.password,
        confirm_password=body.confirm_password,
        email=body.email,
        timezone=body.timezone,
        locale=body.locale,
        create_default_workspace=(invite_code is None),
        has_valid_invite=False,
        invite_code_hash=invite_hash,
        base_url_fallback=str(request.base_url).rstrip("/"),
    )
    user = outcome.user
    _, prefs = container.auth_service.get_user_and_prefs(user.user_id)
    if outcome.session_token is not None:
        _set_session_cookie(response, request, outcome.session_token)
    return {
        "user": user_to_dto(user, prefs),
        "session_token": outcome.session_token,
        "invite_bound": bool(invite_code),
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
        bucket="auth",
        key=extract_client_ip(request, trust_proxy_headers=container.settings.trust_proxy_headers),
        limit=container.settings.auth_rate_limit_per_min,
        detail=t("auth.rate_login"),
    )
    user, raw_session = container.auth_service.login(
        username_or_email=body.username_or_email,
        password=body.password,
    )
    _, prefs = container.auth_service.get_user_and_prefs(user.user_id)
    _set_session_cookie(response, request, raw_session)
    return {
        "user": user_to_dto(user, prefs),
        "session_token": raw_session,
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
        current_sid = container.auth_service.get_current_session_id(raw)
        container.auth_service.logout(raw)
        if current_sid:
            await container.event_bus.revoke_connections(session_id=current_sid)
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
    uid = require_user_id(principal, t("auth.session_required"))
    raw = extract_raw_token(request, authorization)
    current_sid = container.auth_service.get_current_session_id(raw) if body.keep_current else None
    revoked = container.auth_service.logout_all(uid, keep_session_id=current_sid)
    if not body.keep_current:
        response.delete_cookie("oncue_session")
    await container.event_bus.revoke_connections(
        user_id=uid,
        exclude_session_id=current_sid if body.keep_current else None,
    )
    return {"revoked_sessions": revoked, "kept_current": body.keep_current}


@router.post("/auth/verify-email")
async def verify_email(
    body: VerifyEmailRequest,
    request: Request,
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    enforce_rate_limit(
        container,
        bucket="auth",
        key=extract_client_ip(request, trust_proxy_headers=container.settings.trust_proxy_headers),
        limit=container.settings.auth_rate_limit_per_min,
        detail=t("auth.rate_verify_email"),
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
        bucket="email",
        key=f"{ip}:{body.username_or_email.strip().lower()}",
        limit=container.settings.email_rate_limit_per_min,
        detail=t("auth.rate_resend_verification"),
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
        bucket="email",
        key=f"{ip}:{body.username_or_email.strip().lower()}",
        limit=container.settings.email_rate_limit_per_min,
        detail=t("auth.rate_forgot_password"),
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
        bucket="auth",
        key=extract_client_ip(request, trust_proxy_headers=container.settings.trust_proxy_headers),
        limit=container.settings.auth_rate_limit_per_min,
        detail=t("auth.rate_reset_password"),
    )
    user = container.auth_service.reset_password_with_token(
        raw_token=body.token,
        new_password=body.new_password,
    )
    await container.event_bus.revoke_connections(user_id=user.user_id)
    return {"reset": True, "username": user.username}


@router.patch("/auth/profile")
async def update_profile(
    body: ProfileUpdateRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    uid = require_user_id(principal, t("auth.session_modify_profile"))
    user, prefs = container.auth_service.update_profile(
        uid,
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
    uid = require_user_id(principal, t("auth.session_change_password"))
    raw = extract_raw_token(request, authorization)
    current_sid = container.auth_service.get_current_session_id(raw)
    revoked = container.auth_service.change_password(
        uid,
        current_password=body.current_password,
        new_password=body.new_password,
        keep_session_id=current_sid,
        revoke_other_sessions=body.revoke_other_sessions,
    )
    if body.revoke_other_sessions and revoked > 0:
        await container.event_bus.revoke_connections(
            user_id=uid,
            exclude_session_id=current_sid,
        )
    return {"status": "password_updated", "revoked_other_sessions": revoked}


@router.get("/auth/sessions")
async def list_sessions(
    request: Request,
    authorization: str | None = Header(default=None),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    uid = require_user_id(principal, t("auth.session_list_sessions"))
    raw = extract_raw_token(request, authorization)
    current_sid = container.auth_service.get_current_session_id(raw)
    items = container.auth_service.list_sessions(uid, current_session_id=current_sid)
    return {"items": items}


@router.delete("/auth/sessions/{session_id}")
async def revoke_session(
    session_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, str]:
    uid = require_user_id(principal, t("auth.session_revoke_sessions"))
    container.auth_service.revoke_session(uid, session_id)
    await container.event_bus.revoke_connections(user_id=uid, session_id=session_id)
    return {"status": "revoked"}
