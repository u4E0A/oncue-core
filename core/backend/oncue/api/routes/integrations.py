"""SSE event streams, Webhooks, FederationBridge inbound, ICS calendar feed, and file parser."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter, Depends, File, Header, Query, Request, Response, UploadFile
from fastapi.responses import StreamingResponse

from oncue.adapters.parsers.builtin import MarkdownMinutesParser, PlainTextParser
from oncue.api.deps import (
    AppContainer,
    enforce_rate_limit,
    extract_client_ip,
    extract_raw_token,
    get_container,
    get_principal,
)
from oncue.api.schemas import (
    CreateWebhookRequest,
    SyncExternalBlocksRequest,
    delivery_to_dto,
    task_to_dto,
    webhook_to_dto,
)
from oncue.domain.errors import DomainError, ForbiddenScopeError, ValidationError
from oncue.domain.i18n import t
from oncue.domain.models import DomainEvent, Principal
from oncue.domain.ports import ExternalBusySlot, IngestionParser
from oncue.domain.rules.perspective import needs_perspective_prompt
from oncue.domain.rules.privacy import ensure_not_non_personal_bot, ensure_permission
from oncue.domain.services.common import require_scope_access

router = APIRouter(prefix="/api/v1")


def _format_sse(ev: DomainEvent) -> str:
    payload = {
        "event_id": ev.event_id,
        "event_uid": ev.event_uid,
        "event_type": ev.event_type,
        "schema_version": ev.schema_version,
        "occurred_at": ev.occurred_at.isoformat(),
        "scope_id": ev.scope_id,
        "actor_id": ev.actor_id,
        "payload": ev.payload,
    }
    return f"id: {ev.event_id}\nevent: {ev.event_type}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


@router.get("/me/events")
async def stream_my_events(
    request: Request,
    after_event_id: int | None = Query(default=None),
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> StreamingResponse:
    ensure_not_non_personal_bot(principal)
    ensure_permission(principal, "schedule:read")
    if not principal.user_id:
        raise ForbiddenScopeError(t("integ.sse_user_required"))
    return _sse_response(request, container, principal, None, after_event_id, last_event_id)


@router.get("/scopes/{scope_id:path}/events")
async def stream_scope_events(
    scope_id: str,
    request: Request,
    after_event_id: int | None = Query(default=None),
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> StreamingResponse:
    ensure_permission(principal, "schedule:read", scope_id=scope_id)
    with container.uow_factory() as uow:
        require_scope_access(uow, principal, scope_id, write=False, require_exists=False)

    return _sse_response(request, container, principal, scope_id, after_event_id, last_event_id)


def _sse_response(
    request: Request,
    container: AppContainer,
    principal: Principal,
    scope_id: str | None,
    after_event_id: int | None,
    last_event_id: str | None,
) -> StreamingResponse:
    cursor_id = after_event_id
    if cursor_id is None and last_event_id and last_event_id.isdigit():
        cursor_id = int(last_event_id)
    container.event_bus.ensure_connection_capacity(principal.user_id)

    async def event_gen() -> AsyncIterator[str]:
        async with container.event_bus.subscribe_stream(
            user_id=principal.user_id,
            scope_id=scope_id,
            after_event_id=cursor_id,
            token_id=principal.token_id,
            bot_kind=principal.bot_kind,
            allowed_scope_ids=principal.allowed_scope_ids,
        ) as (backlog, queue, closed_event, mark_seen):
            async for ev in backlog:
                if closed_event.is_set() or await request.is_disconnected():
                    return
                yield _format_sse(ev)
            while not closed_event.is_set():
                if await request.is_disconnected():
                    break
                get_task = asyncio.create_task(queue.get())
                close_task = asyncio.create_task(closed_event.wait())
                done, pending = await asyncio.wait(
                    {get_task, close_task},
                    timeout=15.0,
                    return_when=asyncio.FIRST_COMPLETED,
                )
                for p in pending:
                    p.cancel()
                if closed_event.is_set() or close_task in done:
                    return
                if get_task in done:
                    ev = get_task.result()
                    if mark_seen(ev.event_uid):
                        yield _format_sse(ev)
                else:
                    yield ": ping\n\n"

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/webhooks")
async def list_webhooks(
    scope_id: str | None = None,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    subs = container.webhook_service.list_subscriptions(principal, scope_id=scope_id)
    return {"items": [webhook_to_dto(s) for s in subs]}


@router.post("/webhooks", status_code=201)
async def create_webhook(
    body: CreateWebhookRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    sub, secret = container.webhook_service.create_subscription(
        principal, url=body.url, events=body.events, scope_id=body.scope_id
    )
    return {"webhook": webhook_to_dto(sub), "secret": secret}


@router.delete("/webhooks/{webhook_id}")
async def delete_webhook(
    webhook_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, str]:
    container.webhook_service.delete_subscription(principal, webhook_id)
    return {"status": "deleted"}


@router.get("/webhooks/{webhook_id}/deliveries")
async def list_webhook_deliveries(
    webhook_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    items = container.webhook_service.list_deliveries(principal, webhook_id)
    return {"items": [delivery_to_dto(d) for d in items]}


@router.post("/webhooks/{webhook_id}/deliveries/{delivery_id}/replay")
async def replay_webhook_delivery(
    webhook_id: str,
    delivery_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    delivery = container.webhook_service.schedule_replay(principal, webhook_id, delivery_id)
    return {"delivery": delivery_to_dto(delivery)}


@router.post("/bridges/{bridge_id}/inbound")
async def bridge_inbound(
    bridge_id: str,
    request: Request,
    authorization: str | None = Header(default=None),
    timestamp_hdr: str | None = Header(default=None, alias="X-OnCue-Timestamp"),
    signature_hdr: str | None = Header(default=None, alias="X-OnCue-Signature-256"),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    raw_body = await request.body()
    payload = json.loads(raw_body.decode("utf-8")) if raw_body else {}
    bearer = extract_raw_token(request, authorization)
    task, events = container.bridge_service.apply_inbound_sync(
        bridge_id=bridge_id,
        bearer_token=bearer,
        timestamp_hdr=timestamp_hdr,
        signature_hdr=signature_hdr,
        raw_body=raw_body,
        payload=payload,
    )
    await container.event_bus.publish(events)
    return {"task": task_to_dto(task)}


@router.get("/me/calendar.ics")
async def get_ics_feed(
    privacy: str = Query(default="full"),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> Response:
    ensure_not_non_personal_bot(principal)
    ics = container.calendar_service.render_ics_feed(principal, privacy=privacy)
    return Response(content=ics, media_type="text/calendar; charset=utf-8")


@router.post("/me/external-blocks/sync")
async def sync_external_blocks(
    body: SyncExternalBlocksRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    ensure_not_non_personal_bot(principal)
    slots = [
        ExternalBusySlot(
            external_event_id=s.external_event_id,
            start_at=s.start_at,
            end_at=s.end_at,
            default_rigidity=s.default_rigidity,
        )
        for s in body.slots
    ]
    count = container.calendar_service.sync_external_blocks(
        principal, source_calendar_id=body.source_calendar_id, slots=slots
    )
    return {"synced_blocks": count}


@router.post("/parsers/upload")
async def parse_uploaded_file(
    request: Request,
    file: UploadFile = File(...),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    ensure_permission(principal, "ingest:run")
    ip = extract_client_ip(request, trust_proxy_headers=container.settings.trust_proxy_headers)
    enforce_rate_limit(
        container,
        bucket="parser_upload",
        key=principal.user_id or f"ip:{ip}",
        limit=container.settings.ai_rate_limit_per_min,
        detail=t("integ.rate_parse"),
    )
    max_bytes = container.settings.parser_upload_max_bytes
    try:
        raw_bytes = await file.read(max_bytes + 1)
    finally:
        await file.close()
    if not raw_bytes:
        raise ValidationError(t("integ.upload_empty"))
    if len(raw_bytes) > max_bytes:
        limit_mb = max(1, round(max_bytes / (1024 * 1024)))
        raise DomainError(
            t("integ.upload_too_large", limit_mb=limit_mb),
            code="PARSER_FILE_TOO_LARGE",
            http_status=413,
            title="Uploaded parser file exceeds maximum allowed size",
            meta={"max_bytes": max_bytes},
        )
    sample = raw_bytes[:1024].decode("utf-8", errors="replace")
    parsers: list[IngestionParser] = [MarkdownMinutesParser(), PlainTextParser()]
    best = max(
        parsers,
        key=lambda p: p.can_parse(filename=file.filename, content_type=file.content_type, sample_text=sample),
    )
    doc = best.parse(raw_bytes, filename=file.filename)
    if len(doc.raw_text) > container.settings.ingest_max_chars:
        raise DomainError(
            t("integ.upload_chars_exceeded", max_chars=container.settings.ingest_max_chars),
            code="INPUT_TOO_LARGE",
            http_status=413,
            title="Parsed text exceeds maximum allowed length",
            meta={
                "max_chars": container.settings.ingest_max_chars,
                "actual_chars": len(doc.raw_text),
            },
        )
    return {
        "doc_id": doc.doc_id,
        "filename": doc.source_filename,
        "detected_format": doc.detected_format,
        "char_count": len(doc.raw_text),
        "segment_count": len(doc.segments),
        "raw_text": doc.raw_text,
        "needs_perspective_prompt": needs_perspective_prompt(doc.raw_text),
    }
