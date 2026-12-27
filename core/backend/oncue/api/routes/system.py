"""System health, readiness (Redis-aware), capabilities discovery, and event JSON schema endpoints."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Header, Request, Response

from oncue import __version__
from oncue.api.deps import AppContainer, extract_raw_token, get_container
from oncue.api.schemas import commercial_to_dto, quota_to_dto, site_config_to_dto
from oncue.domain.errors import ForbiddenScopeError, UnauthorizedError
from oncue.domain.i18n import SUPPORTED_LOCALES, normalize_locale, resolve_locale, set_request_locale
from oncue.domain.models import (
    BATCH_THRESHOLD_CHARS,
    MAX_CHECKLIST_ITEM_CHARS,
    MAX_CHECKLIST_ITEM_VISUAL_UNITS,
    MAX_CHECKLIST_ITEMS,
    MAX_EXTENSIONS_BYTES,
    MAX_MISSING_SLOTS,
    MAX_TITLE_CHARS,
    MAX_TITLE_VISUAL_UNITS,
)

router = APIRouter()


@router.get("/healthz")
async def healthz() -> dict[str, str]:
    return {"status": "ok"}


@router.get("/readyz")
async def readyz(
    response: Response,
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    with container.uow_factory() as uow:
        uow.scopes.list_all_scopes()
    redis_healthy = True
    if container.coordination.mode == "redis":
        redis_healthy = await container.coordination.ping()
    if not redis_healthy:
        response.status_code = 503
        return {
            "status": "not_ready",
            "storage_backend": container.storage_backend,
            "coordination_mode": container.coordination.mode,
            "redis_healthy": False,
            "initialized": container.auth_service.has_any_users(),
        }
    return {
        "status": "ready",
        "storage_backend": container.storage_backend,
        "coordination_mode": container.coordination.mode,
        "redis_healthy": True,
        "initialized": container.auth_service.has_any_users(),
    }


@router.get("/api/v1/capabilities")
async def capabilities(
    request: Request,
    authorization: str | None = Header(default=None),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    principal = None
    user_id: str | None = None
    try:
        raw = extract_raw_token(request, authorization)
        principal = container.auth_service.authenticate_bearer_or_session(raw)
        if principal.principal_type != "bot" or principal.bot_kind == "personal":
            user_id = principal.user_id
    except (UnauthorizedError, ForbiddenScopeError):
        principal = None
        user_id = None

    if user_id is not None and not getattr(request.state, "has_accept_language", False):
        try:
            _, prefs = container.auth_service.get_user_and_prefs(user_id)
            normalized = normalize_locale(prefs.locale)
            if normalized is not None:
                set_request_locale(normalized)
                request.state.locale = normalized
        except Exception:
            pass

    llm_scope_id = (
        f"personal/{user_id}"
        if principal is not None
        and principal.principal_type == "bot"
        and principal.bot_kind == "personal"
        and user_id is not None
        else None
    )
    llm = (
        container.llm_provider.for_principal(principal, scope_id=llm_scope_id)
        if principal is not None
        else container.llm_provider.for_instance()
    )
    policy, smtp_configured = container.auth_service.get_instance_policy_summary()
    commercial_dto = commercial_to_dto(
        container.commercial_extensions, container.billing_provider
    )
    quota_dto = (
        quota_to_dto(container.auth_service.get_ai_quota_snapshot(user_id))
        if user_id is not None and principal is not None and principal.principal_type != "bot"
        else None
    )
    return {
        "api_version": "v1",
        "server_version": __version__,
        "initialized": container.auth_service.has_any_users(),
        "registration_open": policy.registration_mode != "closed",
        "registration_mode": policy.registration_mode,
        "email_verification_required": policy.email_verification_required,
        "smtp_configured": smtp_configured,
        "admin_enabled": container.settings.admin_enabled,
        "allow_user_byok": policy.allow_user_byok,
        "quota_enforcement_enabled": bool(commercial_dto["quota_enforcement_enabled"]),
        "coordination_mode": container.coordination.mode,
        "site": site_config_to_dto(policy),
        "i18n": {
            "default_locale": resolve_locale(policy.default_locale),
            "supported_locales": list(SUPPORTED_LOCALES),
        },
        "storage_backend": container.storage_backend,
        "blob_backend": container.blob_backend,
        "max_attachment_bytes": container.settings.attachment_max_bytes,
        "max_attachments_per_task": container.settings.attachment_max_per_task,
        "llm_configured": llm.is_configured("extraction"),
        "llm_source": llm.resolve_source("extraction"),
        "ai_quota": quota_dto,
        "llm_roles": {
            "extraction": llm.is_configured("extraction"),
            "planning": llm.is_configured("planning"),
            "negotiation": llm.is_configured("negotiation"),
        },
        "features": {
            "unified_accounts": True,
            "multi_user": True,
            "organizations": True,
            "federation_bridges": True,
            "webhooks": True,
            "sse": True,
            "ics_feed": True,
            "mcp_server": True,
        },
        "plugins": container.plugins.snapshot_names(),
        "commercial": commercial_dto,
        "limits": {
            "max_ingest_chars": container.settings.ingest_max_chars,
            "max_plan_chars": container.settings.plan_max_chars,
            "ingest_chunk_size": container.settings.ingest_chunk_size,
            "max_ingest_chunks": container.settings.ingest_max_chunks,
            "max_parser_upload_bytes": container.settings.parser_upload_max_bytes,
            "max_json_body_bytes": container.settings.max_json_body_bytes,
            "batch_threshold_chars": BATCH_THRESHOLD_CHARS,
            "max_task_title_chars": MAX_TITLE_CHARS,
            "max_task_title_visual_units": MAX_TITLE_VISUAL_UNITS,
            "max_checklist_items": MAX_CHECKLIST_ITEMS,
            "max_checklist_item_chars": MAX_CHECKLIST_ITEM_CHARS,
            "max_checklist_item_visual_units": MAX_CHECKLIST_ITEM_VISUAL_UNITS,
            "max_missing_slots": MAX_MISSING_SLOTS,
            "max_extensions_bytes": MAX_EXTENSIONS_BYTES,
        },
    }


@router.get("/api/v1/schemas/events.json")
async def event_schemas() -> dict[str, Any]:
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "title": "OnCueDomainEvent",
        "type": "object",
        "required": [
            "event_id",
            "event_uid",
            "event_type",
            "schema_version",
            "occurred_at",
            "payload",
        ],
        "properties": {
            "event_id": {"type": "integer"},
            "event_uid": {"type": "string"},
            "event_type": {
                "type": "string",
                "enum": [
                    "task.created",
                    "task.updated",
                    "task.state_changed",
                    "task.unlocked",
                    "task.completed",
                    "task.completion_undone",
                    "task.cancelled",
                    "task.cancel_acked",
                    "task.handed_off",
                    "task.relayed",
                    "task.rigidity_changed",
                    "task.slot_requested",
                    "task.slot_filled",
                    "fact.created",
                    "fact.value_updated",
                    "fact.definition_changed",
                    "fact.semantic_ack",
                    "rebalance.requested",
                    "rebalance.deferred_to_team_a",
                    "rebalance.approved",
                    "rebalance.rejected_rollback",
                    "rebalance.declined",
                    "rebalance.withdrawn",
                    "rebalance.handed_off",
                    "run.stage_changed",
                    "run.interrupted",
                    "run.completed",
                    "run.failed",
                    "run.cancelled",
                    "scope.updated",
                    "scope.member_removed",
                    "member.added",
                    "member.shadow_promoted",
                    "invite.created",
                    "invite.updated",
                    "organization.updated",
                    "organization.member_removed",
                    "bot.grant_updated",
                    "notification.queued",
                    "notification.dispatched",
                    "notification.created",
                    "instance.settings_updated",
                    "billing.updated",
                ],
            },
            "schema_version": {"type": "integer"},
            "occurred_at": {"type": "string", "format": "date-time"},
            "scope_id": {"type": ["string", "null"]},
            "actor_id": {"type": ["string", "null"]},
            "payload": {"type": "object"},
        },
    }
