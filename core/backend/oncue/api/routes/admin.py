"""Logically-isolated instance administration endpoints (`/api/v1/admin/*`) with Step-up Auth."""

from __future__ import annotations

import contextlib
import os
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Body, Depends, Header, Query, Request, Response
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from oncue.api.deps import (
    AppContainer,
    enforce_rate_limit,
    extract_client_ip,
    extract_raw_admin_token,
    get_container,
    get_principal,
    is_https_request,
    require_admin_session,
)
from oncue.api.schemas import (
    AdminBroadcastNotificationRequest,
    AdminPromptRollbackRequest,
    AdminPromptUpdateRequest,
    AdminResetPasswordRequest,
    AdminSettingsPatchRequest,
    AdminStepUpRequest,
    AdminTestSmtpRequest,
    AdminUserPatchRequest,
    LLMModelsFetchRequest,
    LLMTestRequest,
    admin_audit_to_dto,
    admin_settings_to_dto,
    admin_stats_to_dto,
    admin_user_to_dto,
    commercial_to_dto,
)
from oncue.domain.errors import DomainError, ForbiddenScopeError, NotFoundError
from oncue.domain.models import Principal, User
from oncue.infra.sqlite.backup import create_sqlite_backup

router = APIRouter(prefix="/api/v1/admin")

_ADMIN_COOKIE_NAME = "oncue_admin_session"
_ADMIN_COOKIE_PATH = "/api/v1/admin"


def _ensure_admin_enabled(container: AppContainer) -> None:
    if not container.settings.admin_enabled:
        raise NotFoundError("系统管理后台未启用。")


@router.post("/auth/step-up")
async def admin_step_up(
    body: AdminStepUpRequest,
    request: Request,
    response: Response,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    if principal.principal_type != "user" or not principal.user_id:
        raise ForbiddenScopeError("仅交互式登录的管理员用户可执行后台二次验证。")
    ip = extract_client_ip(request, trust_proxy_headers=container.settings.trust_proxy_headers)
    enforce_rate_limit(
        container,
        request,
        bucket="admin_step_up",
        key=f"{ip}:{principal.user_id}",
        limit=container.settings.auth_rate_limit_per_min,
        detail="管理员验证尝试过于频繁，请稍后再试。",
    )
    admin_user, raw_token, expires_at = container.admin_service.create_admin_session(
        user_id=principal.user_id,
        password=body.password,
    )
    response.set_cookie(
        _ADMIN_COOKIE_NAME,
        raw_token,
        httponly=True,
        samesite="strict",
        secure=is_https_request(request),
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
        quota_enforcement_enabled=container.settings.quota_enforcement_enabled,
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
        "storage_backend": container.storage_backend,
        "blob_backend": container.blob_backend,
        "commercial": commercial_to_dto(
            container.commercial_extensions, container.billing_provider
        ),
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
    prev_settings, _ = container.admin_service.get_settings()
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
        site_name=body.site_name,
        site_subtitle=body.site_subtitle,
        announcement_banner=body.announcement_banner,
        footer_text=body.footer_text,
        icp_number=body.icp_number,
        icp_url=body.icp_url,
        default_timezone=body.default_timezone,
        notify_users_on_banner=body.notify_users_on_banner,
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
    if settings.updated_at != prev_settings.updated_at:
        events = [
            container.admin_service.emit_broadcast_event(
                admin_user,
                event_type="instance.settings_updated",
                payload={"updated_at": settings.updated_at.isoformat() if settings.updated_at else None},
            )
        ]
        if (
            body.notify_users_on_banner
            and settings.announcement_banner
            and settings.announcement_banner != prev_settings.announcement_banner
        ):
            events.append(
                container.admin_service.emit_broadcast_event(
                    admin_user,
                    event_type="notification.created",
                    payload={
                        "category": "platform",
                        "kind": "SITE_ANNOUNCEMENT",
                        "title": "全站公告更新",
                        "body": settings.announcement_banner,
                    },
                )
            )
        await container.event_bus.publish(events)
    return {"settings": _settings_dto(container, settings, smtp_configured)}


@router.post("/settings/test-smtp")
async def admin_test_smtp(
    body: AdminTestSmtpRequest,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    return container.admin_service.test_smtp(
        admin_user,
        to_email=body.to_email,
        smtp_host=body.smtp_host,
        smtp_port=body.smtp_port,
        smtp_username=body.smtp_username,
        smtp_password=body.smtp_password,
        clear_smtp_password=body.clear_smtp_password,
        smtp_from=body.smtp_from,
        smtp_use_tls=body.smtp_use_tls,
    )


@router.post("/settings/test-llm")
async def admin_test_llm(
    body: LLMTestRequest = Body(default_factory=LLMTestRequest),
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    try:
        res = await container.llm_provider.for_instance().test_connection(
            role=body.role,
            base_url_override=body.base_url,
            api_key_override=body.api_key,
            model_override=body.model,
        )
    except Exception as exc:
        container.admin_service.record_llm_test_audit(
            admin_user,
            ok=False,
            summary=f"系统 AI 模型连通性测试失败：{str(exc)[:180]}",
        )
        await container.event_bus.publish(
            [
                container.admin_service.emit_broadcast_event(
                    admin_user,
                    event_type="instance.settings_updated",
                    payload={"source": "llm_test"},
                )
            ]
        )
        raise
    container.admin_service.record_llm_test_audit(
        admin_user,
        ok=True,
        summary=f"系统 AI 模型连通性测试成功（{res.get('model')}，{res.get('latency_ms')} ms）",
        meta={"model": res.get("model"), "latency_ms": res.get("latency_ms")},
    )
    await container.event_bus.publish(
        [
            container.admin_service.emit_broadcast_event(
                admin_user,
                event_type="instance.settings_updated",
                payload={"source": "llm_test"},
            )
        ]
    )
    return res


@router.post("/settings/llm-models")
async def admin_fetch_llm_models(
    body: LLMModelsFetchRequest,
    _admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    return await container.llm_provider.for_instance().list_models(
        base_url_override=body.base_url,
        api_key_override=body.api_key,
    )


@router.post("/notifications/broadcast")
async def admin_broadcast_notification(
    body: AdminBroadcastNotificationRequest,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    sent_count, ev = container.notification_service.broadcast_platform_notification(
        admin_user,
        title=body.title,
        body=body.body,
        category=body.category,
    )
    await container.event_bus.publish(
        [
            ev,
            container.admin_service.emit_broadcast_event(
                admin_user,
                event_type="instance.settings_updated",
                payload={"source": "notification_broadcast"},
            ),
        ]
    )
    return {"sent_count": sent_count}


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
    await container.event_bus.publish(
        [
            container.admin_service.emit_broadcast_event(
                admin_user,
                event_type="notification.created",
                target_user_ids=(user_id,),
                payload={"category": "security", "target_user_id": user_id},
            ),
            container.admin_service.emit_broadcast_event(
                admin_user,
                event_type="instance.settings_updated",
                payload={"source": "user_updated"},
            ),
        ]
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
    await container.event_bus.publish(
        [
            container.admin_service.emit_broadcast_event(
                admin_user,
                event_type="notification.created",
                target_user_ids=(user_id,),
                payload={"category": "security", "target_user_id": user_id},
            )
        ]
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
    q: str = Query(default=""),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    _admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _ensure_admin_enabled(container)
    logs, total = container.admin_service.list_audit_logs(
        action=action, query=q, limit=limit, offset=offset
    )
    return {"items": [admin_audit_to_dto(item) for item in logs], "total": total}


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
    await container.event_bus.publish(
        [
            container.admin_service.emit_broadcast_event(
                admin_user,
                event_type="instance.settings_updated",
                payload={"source": "prompt_updated", "prompt_key": prompt_key},
            )
        ]
    )
    return {"prompt": prompt}


def _safe_unlink(path: str) -> None:
    with contextlib.suppress(OSError):
        os.unlink(path)


@router.get("/backup")
async def admin_download_backup(
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> FileResponse:
    _ensure_admin_enabled(container)
    if container.storage_backend != "sqlite":
        raise DomainError(
            "当前运行于外部数据库（"
            f"{container.storage_backend}），请直接使用对应数据库的原生备份工具（pg_dump / mysqldump）。",
            code="SQLITE_BACKUP_ONLY",
            http_status=400,
            title="Online snapshot download is only supported for local SQLite storage",
        )
    fd, tmp_path = tempfile.mkstemp(prefix="oncue-backup-", suffix=".db")
    os.close(fd)
    try:
        size_bytes = create_sqlite_backup(container.settings.resolved_sqlite_path, Path(tmp_path))
    except Exception:
        _safe_unlink(tmp_path)
        raise
    filename = f"oncue-backup-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S')}.db"
    container.admin_service.record_backup_audit(
        admin_user, filename=filename, size_bytes=size_bytes
    )
    return FileResponse(
        path=tmp_path,
        media_type="application/x-sqlite3",
        filename=filename,
        background=BackgroundTask(_safe_unlink, tmp_path),
    )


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
    await container.event_bus.publish(
        [
            container.admin_service.emit_broadcast_event(
                admin_user,
                event_type="instance.settings_updated",
                payload={"source": "prompt_rollback", "prompt_key": prompt_key},
            )
        ]
    )
    return {"prompt": prompt}
