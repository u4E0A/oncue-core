"""Logically-isolated instance administration endpoints (`/api/v1/admin/*`) with Step-up Auth."""

from __future__ import annotations

import contextlib
import os
import tempfile
from collections.abc import Sequence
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
from oncue.domain.i18n import t
from oncue.domain.models import DomainEvent, Principal, User
from oncue.domain.services.admin.settings import InstanceSettingsPatch
from oncue.infra.sqlite.backup import create_sqlite_backup

router = APIRouter(prefix="/api/v1/admin")

_ADMIN_COOKIE_NAME = "oncue_admin_session"
_ADMIN_COOKIE_PATH = "/api/v1/admin"


def _ensure_admin_enabled(container: AppContainer) -> None:
    if not container.settings.admin_enabled:
        raise NotFoundError(t("admin.disabled"))


def _require_enabled_admin(
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> User:
    _ensure_admin_enabled(container)
    return admin_user


protected_router = APIRouter(dependencies=[Depends(_require_enabled_admin)])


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
        raise ForbiddenScopeError(t("admin.step_up_user_only"))
    ip = extract_client_ip(request, trust_proxy_headers=container.settings.trust_proxy_headers)
    enforce_rate_limit(
        container,
        bucket="admin_step_up",
        key=f"{ip}:{principal.user_id}",
        limit=container.settings.auth_rate_limit_per_min,
        detail=t("admin.rate_step_up"),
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


@protected_router.get("/auth/session")
async def admin_session_status(
    admin_user: User = Depends(require_admin_session),
) -> dict[str, Any]:
    return {"admin": admin_user_to_dto(admin_user)}


def _settings_dto(container: AppContainer, settings: Any, smtp_configured: bool) -> dict[str, Any]:
    inst_llm = container.llm_provider.for_instance()
    comm = commercial_to_dto(container.commercial_extensions, container.billing_provider)
    return admin_settings_to_dto(
        settings,
        smtp_configured,
        llm_configured=inst_llm.is_configured("extraction"),
        llm_source=inst_llm.resolve_admin_source("extraction"),
        quota_enforcement_enabled=bool(comm["quota_enforcement_enabled"]),
    )


@protected_router.get("/overview")
async def admin_overview(
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    stats, settings, smtp_configured = container.admin_service.get_overview()
    redis_healthy = await container.coordination.ping() if container.coordination.mode == "redis" else True
    return {
        "admin": admin_user_to_dto(admin_user),
        "stats": admin_stats_to_dto(stats),
        "settings": _settings_dto(container, settings, smtp_configured),
        "storage_backend": container.storage_backend,
        "blob_backend": container.blob_backend,
        "runtime": {
            "coordination_mode": container.coordination.mode,
            "redis_healthy": redis_healthy,
            "node_id": container.coordination.node_id,
        },
        "commercial": commercial_to_dto(
            container.commercial_extensions, container.billing_provider
        ),
    }


@protected_router.get("/settings")
async def admin_get_settings(
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    settings, smtp_configured = container.admin_service.get_settings()
    return {"settings": _settings_dto(container, settings, smtp_configured)}


async def _publish_admin_broadcast(
    container: AppContainer,
    admin_user: User,
    *,
    event_type: str = "instance.settings_updated",
    target_user_ids: tuple[str, ...] = ("*",),
    payload: dict[str, Any] | None = None,
    extra_events: Sequence[DomainEvent] = (),
) -> None:
    ev = container.admin_service.emit_broadcast_event(
        admin_user,
        event_type=event_type,
        target_user_ids=target_user_ids,
        payload=payload,
    )
    await container.event_bus.publish([*extra_events, ev])


@protected_router.patch("/settings")
async def admin_patch_settings(
    body: AdminSettingsPatchRequest,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    settings, smtp_configured, events = container.admin_service.update_settings(
        admin_user,
        InstanceSettingsPatch(**body.model_dump()),
    )
    if events:
        await container.event_bus.publish(events)
    return {"settings": _settings_dto(container, settings, smtp_configured)}


@protected_router.post("/settings/test-smtp")
async def admin_test_smtp(
    body: AdminTestSmtpRequest,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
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


@protected_router.post("/settings/test-llm")
async def admin_test_llm(
    body: LLMTestRequest = Body(default_factory=LLMTestRequest),
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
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
            meta={"error": str(exc)[:180]},
        )
        await _publish_admin_broadcast(container, admin_user, payload={"source": "llm_test"})
        raise
    container.admin_service.record_llm_test_audit(
        admin_user,
        ok=True,
        meta={"model": res.get("model"), "latency_ms": res.get("latency_ms")},
    )
    await _publish_admin_broadcast(container, admin_user, payload={"source": "llm_test"})
    return res


@protected_router.post("/settings/llm-models")
async def admin_fetch_llm_models(
    body: LLMModelsFetchRequest,
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    return await container.llm_provider.for_instance().list_models(
        base_url_override=body.base_url,
        api_key_override=body.api_key,
    )


@protected_router.post("/notifications/broadcast")
async def admin_broadcast_notification(
    body: AdminBroadcastNotificationRequest,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    sent_count, ev = container.notification_service.broadcast_platform_notification(
        admin_user,
        title=body.title,
        body=body.body,
        category=body.category,
    )
    await _publish_admin_broadcast(
        container,
        admin_user,
        payload={"source": "notification_broadcast"},
        extra_events=[ev],
    )
    return {"sent_count": sent_count}


@protected_router.get("/users")
async def admin_list_users(
    q: str = Query(default=""),
    status: Literal["all", "active", "disabled", "unverified", "admin"] = Query(default="all"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    users, total = container.admin_service.list_users(
        query=q, status_filter=status, limit=limit, offset=offset
    )
    return {
        "items": [admin_user_to_dto(u) for u in users],
        "total": total,
    }


@protected_router.patch("/users/{user_id}")
async def admin_patch_user(
    user_id: str,
    body: AdminUserPatchRequest,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    updated, created_notification = container.admin_service.update_user_admin_flags(
        admin_user,
        user_id,
        is_disabled=body.is_disabled,
        is_instance_admin=body.is_instance_admin,
        email_verified=body.email_verified,
    )
    extra: list[DomainEvent] = []
    if created_notification is not None:
        extra.append(
            container.admin_service.emit_broadcast_event(
                admin_user,
                event_type="notification.created",
                target_user_ids=(user_id,),
                payload={
                    "notif_id": created_notification.notif_id,
                    "category": "security",
                    "kind": created_notification.kind,
                    "title": created_notification.title,
                    "body": created_notification.body,
                    "target_user_id": user_id,
                },
            )
        )
    await _publish_admin_broadcast(
        container,
        admin_user,
        payload={"source": "user_updated"},
        extra_events=extra,
    )
    if body.is_disabled is True:
        await container.event_bus.revoke_connections(user_id=user_id)
    return {"user": admin_user_to_dto(updated)}


@protected_router.post("/users/{user_id}/reset-password")
async def admin_reset_password(
    user_id: str,
    body: AdminResetPasswordRequest,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    revoked, reset_notif = container.admin_service.force_reset_password(
        admin_user, user_id, body.new_password
    )
    await _publish_admin_broadcast(
        container,
        admin_user,
        event_type="notification.created",
        target_user_ids=(user_id,),
        payload={
            "notif_id": reset_notif.notif_id,
            "category": "security",
            "kind": reset_notif.kind,
            "title": reset_notif.title,
            "body": reset_notif.body,
            "target_user_id": user_id,
        },
    )
    await container.event_bus.revoke_connections(user_id=user_id)
    return {"reset": True, "revoked_sessions": revoked}


@protected_router.post("/users/{user_id}/revoke-sessions")
async def admin_revoke_user_sessions(
    user_id: str,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    revoked = container.admin_service.revoke_user_sessions(admin_user, user_id)
    await container.event_bus.revoke_connections(user_id=user_id)
    return {"revoked_sessions": revoked}


@protected_router.get("/audit-logs")
async def admin_list_audit_logs(
    action: str | None = Query(default=None),
    q: str = Query(default=""),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    logs, total = container.admin_service.list_audit_logs(
        action=action, query=q, limit=limit, offset=offset
    )
    return {"items": [admin_audit_to_dto(item) for item in logs], "total": total}


@protected_router.get("/prompts")
async def admin_list_prompts(
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    return {"items": container.admin_service.list_prompts()}


@protected_router.put("/prompts/{prompt_key}")
async def admin_update_prompt(
    prompt_key: str,
    body: AdminPromptUpdateRequest,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    prompt = container.admin_service.update_prompt(
        admin_user,
        prompt_key,
        content=body.content,
        change_note=body.change_note,
    )
    await _publish_admin_broadcast(
        container,
        admin_user,
        payload={"source": "prompt_updated", "prompt_key": prompt_key},
    )
    return {"prompt": prompt}


def _safe_unlink(path: str) -> None:
    with contextlib.suppress(OSError):
        os.unlink(path)


@protected_router.get("/backup")
async def admin_download_backup(
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> FileResponse:
    if container.storage_backend != "sqlite":
        raise DomainError(
            t("admin.backup_external_db", backend=container.storage_backend),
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


@protected_router.post("/prompts/{prompt_key}/rollback")
async def admin_rollback_prompt(
    prompt_key: str,
    body: AdminPromptRollbackRequest,
    admin_user: User = Depends(require_admin_session),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    prompt = container.admin_service.rollback_prompt(
        admin_user,
        prompt_key,
        version=body.version,
    )
    await _publish_admin_broadcast(
        container,
        admin_user,
        payload={"source": "prompt_rollback", "prompt_key": prompt_key},
    )
    return {"prompt": prompt}


router.include_router(protected_router)
