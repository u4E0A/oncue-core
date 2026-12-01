"""Logically-isolated instance administration endpoints (`/api/v1/admin/*`) with Step-up Auth."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Header, Query, Request, Response

from oncue.api.deps import (
    AppContainer,
    extract_raw_admin_token,
    get_container,
    get_principal,
    require_admin_session,
)
from oncue.api.schemas import (
    AdminPromptRollbackRequest,
    AdminPromptUpdateRequest,
    AdminResetPasswordRequest,
    AdminSettingsPatchRequest,
    AdminStepUpRequest,
    AdminTestSmtpRequest,
    AdminUserPatchRequest,
    admin_audit_to_dto,
    admin_settings_to_dto,
    admin_stats_to_dto,
    admin_user_to_dto,
)
from oncue.domain.errors import ForbiddenScopeError, NotFoundError
from oncue.domain.models import Principal, User

router = APIRouter(prefix="/api/v1/admin")

_ADMIN_COOKIE_NAME = "oncue_admin_session"
_ADMIN_COOKIE_PATH = "/api/v1/admin"


def _ensure_admin_enabled(container: AppContainer) -> None:
    if not container.settings.admin_enabled:
        raise NotFoundError("系统管理后台未启用。")


@router.post("/auth/step-up")
async def admin_step_up(
    body: AdminStepUpRequest,
    response: Response,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    if principal.principal_type != "user" or not principal.user_id:
        raise ForbiddenScopeError("仅交互式登录的管理员用户可执行后台二次验证。")
    admin_user, raw_token, expires_at = container.admin_service.create_admin_session(
        user_id=principal.user_id,
        password=body.password,
    )
    response.set_cookie(
        _ADMIN_COOKIE_NAME,
        raw_token,
        httponly=True,
        samesite="strict",
        path=_ADMIN_COOKIE_PATH,
        max_age=container.settings.admin_session_ttl_minutes * 60,
    )
    return {
        "admin": admin_user_to_dto(admin_user),
        "admin_token": raw_token,
        "expires_at": expires_at.isoformat(),
    }


@router.post("/auth/logout")
async def admin_logout(
    request: Request,
    response: Response,
    x_admin_token: str | None = Header(default=None, alias="X-Admin-Token"),
    container: AppContainer = Depends(get_container),
) -> dict[str, str]:
    _ensure_admin_enabled(container)
    raw = extract_raw_admin_token(request, x_admin_token)
    container.admin_service.revoke_admin_session(raw)
    response.delete_cookie(_ADMIN_COOKIE_NAME, path=_ADMIN_COOKIE_PATH)
    return {"status": "admin_logged_out"}


@router.get("/auth/session")
async def admin_session_status(
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    return {"admin": admin_user_to_dto(admin_user)}


def _settings_dto(container: AppContainer, settings: Any, smtp_configured: bool) -> dict[str, Any]:
    inst_llm = container.llm_provider.for_instance()
    return admin_settings_to_dto(
        settings,
        smtp_configured,
        llm_configured=inst_llm.is_configured("extraction"),
        llm_source=inst_llm.resolve_admin_source("extraction"),
    )


@router.get("/overview")
async def admin_overview(
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    stats, settings, smtp_configured = container.admin_service.get_overview()
    return {
        "admin": admin_user_to_dto(admin_user),
        "stats": admin_stats_to_dto(stats),
        "settings": _settings_dto(container, settings, smtp_configured),
    }


@router.get("/settings")
async def admin_get_settings(
    _admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    settings, smtp_configured = container.admin_service.get_settings()
    return {"settings": _settings_dto(container, settings, smtp_configured)}


@router.patch("/settings")
async def admin_patch_settings(
    body: AdminSettingsPatchRequest,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    settings, smtp_configured = container.admin_service.update_settings(
        admin_user,
        registration_mode=body.registration_mode,
        email_verification_required=body.email_verification_required,
        smtp_host=body.smtp_host,
        smtp_port=body.smtp_port,
        smtp_username=body.smtp_username,
        smtp_password=body.smtp_password,
        clear_smtp_password=body.clear_smtp_password,
        smtp_from=body.smtp_from,
        smtp_use_tls=body.smtp_use_tls,
        public_base_url=body.public_base_url,
        llm_base_url=body.llm_base_url,
        llm_model=body.llm_model,
        llm_planning_model=body.llm_planning_model,
        llm_negotiation_model=body.llm_negotiation_model,
        llm_api_key=body.llm_api_key,
        clear_llm_api_key=body.clear_llm_api_key,
        allow_user_byok=body.allow_user_byok,
        free_daily_ai_limit=body.free_daily_ai_limit,
        pro_daily_ai_limit=body.pro_daily_ai_limit,
    )
    return {"settings": _settings_dto(container, settings, smtp_configured)}


@router.post("/settings/test-smtp")
async def admin_test_smtp(
    body: AdminTestSmtpRequest,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    return container.admin_service.test_smtp(admin_user, to_email=body.to_email)


@router.post("/settings/test-llm")
async def admin_test_llm(
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    try:
        res = await container.llm_provider.for_instance().test_connection(role="extraction")
    except Exception as exc:
        container.admin_service.record_llm_test_audit(
            admin_user,
            ok=False,
            summary=f"官方 AI 模型连通测试失败：{str(exc)[:180]}",
        )
        raise
    container.admin_service.record_llm_test_audit(
        admin_user,
        ok=True,
        summary=f"官方 AI 模型连通测试成功（{res.get('model')}，{res.get('latency_ms')} ms）",
        meta={"model": res.get("model"), "latency_ms": res.get("latency_ms")},
    )
    return res


@router.get("/users")
async def admin_list_users(
    q: str = Query(default=""),
    status: Literal["all", "active", "disabled", "unverified", "admin"] = Query(default="all"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    _admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    users, total = container.admin_service.list_users(
        query=q, status_filter=status, limit=limit, offset=offset
    )
    return {
        "items": [admin_user_to_dto(u) for u in users],
        "total": total,
    }


@router.patch("/users/{user_id}")
async def admin_patch_user(
    user_id: str,
    body: AdminUserPatchRequest,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    updated = container.admin_service.update_user_admin_flags(
        admin_user,
        user_id,
        is_disabled=body.is_disabled,
        is_instance_admin=body.is_instance_admin,
        email_verified=body.email_verified,
        plan_tier=body.plan_tier,
    )
    return {"user": admin_user_to_dto(updated)}


@router.post("/users/{user_id}/reset-password")
async def admin_reset_password(
    user_id: str,
    body: AdminResetPasswordRequest,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    revoked = container.admin_service.force_reset_password(
        admin_user, user_id, body.new_password
    )
    return {"reset": True, "revoked_sessions": revoked}


@router.post("/users/{user_id}/revoke-sessions")
async def admin_revoke_user_sessions(
    user_id: str,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    revoked = container.admin_service.revoke_user_sessions(admin_user, user_id)
    return {"revoked_sessions": revoked}


@router.get("/audit-logs")
async def admin_list_audit_logs(
    action: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    _admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    logs = container.admin_service.list_audit_logs(action=action, limit=limit)
    return {"items": [admin_audit_to_dto(item) for item in logs]}


@router.get("/prompts")
async def admin_list_prompts(
    _admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    return {"items": container.admin_service.list_prompts()}


@router.put("/prompts/{prompt_key}")
async def admin_update_prompt(
    prompt_key: str,
    body: AdminPromptUpdateRequest,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    prompt = container.admin_service.update_prompt(
        admin_user,
        prompt_key,
        content=body.content,
        change_note=body.change_note,
    )
    return {"prompt": prompt}


@router.post("/prompts/{prompt_key}/rollback")
async def admin_rollback_prompt(
    prompt_key: str,
    body: AdminPromptRollbackRequest,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    prompt = container.admin_service.rollback_prompt(
        admin_user,
        prompt_key,
        version=body.version,
    )
    return {"prompt": prompt}
