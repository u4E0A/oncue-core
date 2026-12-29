"""SSE event streams, Webhooks, FederationBridge inbound, ICS calendar feed, and file parser."""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncIterator
from contextlib import suppress
from datetime import UTC, datetime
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
    UpdateWebhookRequest,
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
from oncue.domain.services.common import list_accessible_scope_ids, require_scope_access
from oncue.infra.event_bus import _MAX_CONSECUTIVE_OVERFLOWS, parse_replay_cursor

router = APIRouter(prefix="/api/v1")

_SSE_REVERIFY_INTERVAL_SECONDS = 15.0


def _format_sse(ev: DomainEvent, cursor_id: str | None = None) -> str:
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
    id_line = cursor_id if cursor_id is not None else str(ev.event_id)
    return f"id: {id_line}\nevent: {ev.event_type}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _format_resync_sse(
    cursor_id: str | None,
    *,
    reason: str,
    latest_event_id: int,
    scope_id: str | None,
    occurred_at: str,
) -> str:
    payload = {
        "event_id": 0,
        "event_uid": f"resync:{reason}:{latest_event_id}",
        "event_type": "stream.resync_required",
        "schema_version": 1,
        "occurred_at": occurred_at,
        "scope_id": scope_id,
        "actor_id": None,
        "payload": {
            "reason": reason,
            "latest_event_id": latest_event_id,
        },
    }
    id_prefix = f"id: {cursor_id}\n" if cursor_id is not None else ""
    return f"{id_prefix}event: stream.resync_required\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _compute_readable_scope_ids(
    container: AppContainer,
    principal: Principal,
    scope_id: str | None,
) -> frozenset[str] | None:
    if principal.principal_type == "bot":
        bot_granted = frozenset(
            sid
            for sid in (principal.allowed_scope_ids or frozenset())
            if principal.has_perm("schedule:read", scope_id=sid)
        )
        if principal.bot_kind == "personal":
            if not principal.user_id:
                return frozenset()
            with container.uow_factory() as uow:
                owner = uow.users.get_by_id(principal.user_id)
                if owner is None:
                    return frozenset()
                return bot_granted & frozenset(list_accessible_scope_ids(uow, owner))
        return bot_granted
    if scope_id is not None:
        return None
    if not principal.user_id:
        return frozenset()
    with container.uow_factory() as uow:
        user = uow.users.get_by_id(principal.user_id)
        if user is None:
            return frozenset()
        accessible = frozenset(list_accessible_scope_ids(uow, user))
    if principal.principal_type == "pat" and principal.allowed_scope_ids is not None:
        return accessible & principal.allowed_scope_ids
    return accessible


@router.get("/me/events")
async def stream_my_events(
    request: Request,
    after_event_id: str | None = Query(default=None),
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
    after_event_id: str | None = Query(default=None),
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
    after_event_id: str | None,
    last_event_id: str | None,
) -> StreamingResponse:
    raw_cursor = after_event_id if after_event_id is not None else last_event_id
    parsed_cursor = parse_replay_cursor(raw_cursor)
    refreshed = container.auth_service.reverify_sse_access(principal, scope_id=scope_id)
    readable_scopes = _compute_readable_scope_ids(container, refreshed, scope_id)
    slot_id = container.event_bus.reserve_connection_slot(refreshed.user_id)

    async def _reverify(cur_principal: Principal, sub: Any) -> Principal | None:
        try:
            nxt = await asyncio.to_thread(
                container.auth_service.reverify_sse_access,
                cur_principal,
                scope_id=scope_id,
            )
        except DomainError:
            sub.closed.set()
            return None
        new_readable = await asyncio.to_thread(_compute_readable_scope_ids, container, nxt, scope_id)
        sub.update_access(
            allowed_scope_ids=nxt.allowed_scope_ids,
            readable_scope_ids=new_readable,
        )
        return nxt

    async def _verify_before_delivery(
        cur_principal: Principal, sub: Any, ev: DomainEvent
    ) -> tuple[Principal | None, bool]:
        check_fn = getattr(container.auth_service, "check_sse_delivery", None)
        if check_fn is None:
            nxt = await _reverify(cur_principal, sub)
            if nxt is None:
                return None, False
            return nxt, sub.matches_event(ev)
        is_self_removal = (
            scope_id is None
            and ev.event_type == "scope.member_removed"
            and ev.payload.get("user_id") == cur_principal.user_id
        )
        try:
            nxt, allowed = await asyncio.to_thread(
                check_fn,
                cur_principal,
                stream_scope_id=scope_id,
                event_scope_id=ev.scope_id,
                is_self_removal=is_self_removal,
            )
        except DomainError:
            sub.closed.set()
            return None, False
        if not allowed:
            if scope_id is None and ev.scope_id is not None and sub.readable_scope_ids is not None:
                sub.update_access(
                    allowed_scope_ids=nxt.allowed_scope_ids,
                    readable_scope_ids=sub.readable_scope_ids - {ev.scope_id},
                )
            return nxt, False
        if (
            scope_id is None
            and ev.scope_id is not None
            and sub.readable_scope_ids is not None
            and ev.scope_id not in sub.readable_scope_ids
        ):
            sub.update_access(
                allowed_scope_ids=nxt.allowed_scope_ids,
                readable_scope_ids=sub.readable_scope_ids | {ev.scope_id},
            )
        if (
            nxt.grant_version != cur_principal.grant_version
            or (
                cur_principal.principal_type == "pat"
                and nxt.allowed_scope_ids != cur_principal.allowed_scope_ids
            )
        ):
            new_readable = await asyncio.to_thread(_compute_readable_scope_ids, container, nxt, scope_id)
            sub.update_access(
                allowed_scope_ids=nxt.allowed_scope_ids,
                readable_scope_ids=new_readable,
            )
        return nxt, True

    async def event_gen() -> AsyncIterator[str]:
        current_principal = refreshed
        last_verified = time.monotonic()
        async with container.event_bus.subscribe_managed(
            user_id=current_principal.user_id,
            scope_id=scope_id,
            after_event_id=parsed_cursor.format() if parsed_cursor is not None else None,
            token_id=current_principal.token_id,
            session_id=current_principal.session_id,
            principal_type=current_principal.principal_type,
            bot_kind=current_principal.bot_kind,
            allowed_scope_ids=current_principal.allowed_scope_ids,
            readable_scope_ids=readable_scopes,
            reserved_slot_id=slot_id,
        ) as (backlog, sub):
            async for ev in backlog:
                if sub.closed.is_set() or await request.is_disconnected():
                    return
                nxt, allowed = await _verify_before_delivery(current_principal, sub, ev)
                if nxt is None:
                    return
                current_principal = nxt
                last_verified = time.monotonic()
                if not allowed:
                    continue
                cursor_str = await asyncio.to_thread(container.event_bus.format_event_cursor, sub, ev)
                resync_reason = sub.consume_snapshot_resync_reason()
                if resync_reason:
                    yield _format_resync_sse(
                        None,
                        reason=resync_reason,
                        latest_event_id=ev.event_id,
                        scope_id=scope_id,
                        occurred_at=ev.occurred_at.isoformat(),
                    )
                yield _format_sse(ev, cursor_str)

            pending_resync = sub.consume_snapshot_resync_reason()
            if pending_resync:
                yield _format_resync_sse(
                    None,
                    reason=pending_resync,
                    latest_event_id=sub.high_water_id,
                    scope_id=scope_id,
                    occurred_at=(
                        container.clock.now().isoformat()
                        if hasattr(container, "clock")
                        else datetime.now(UTC).isoformat()
                    ),
                )

            while not sub.closed.is_set():
                if await request.is_disconnected():
                    break
                if time.monotonic() - last_verified >= _SSE_REVERIFY_INTERVAL_SECONDS:
                    nxt = await _reverify(current_principal, sub)
                    if nxt is None:
                        return
                    current_principal = nxt
                    last_verified = time.monotonic()

                if sub.resync_event.is_set():
                    sub.consecutive_overflows += 1
                    if sub.consecutive_overflows > _MAX_CONSECUTIVE_OVERFLOWS:
                        yield _format_resync_sse(
                            None,
                            reason="queue_overflow",
                            latest_event_id=sub.high_water_id,
                            scope_id=scope_id,
                            occurred_at=(
                                container.clock.now().isoformat()
                                if hasattr(container, "clock")
                                else datetime.now(UTC).isoformat()
                            ),
                        )
                        return
                    from_id = sub.consume_resync_from_id()
                    nxt = await _reverify(current_principal, sub)
                    if nxt is None:
                        return
                    current_principal = nxt
                    last_verified = time.monotonic()
                    if from_id is not None:
                        async for ev in container.event_bus.resync_from_sql(sub, from_id):
                            if sub.closed.is_set() or await request.is_disconnected():
                                return
                            nxt, allowed = await _verify_before_delivery(current_principal, sub, ev)
                            if nxt is None:
                                return
                            current_principal = nxt
                            last_verified = time.monotonic()
                            if not allowed:
                                continue
                            cursor_str = await asyncio.to_thread(
                                container.event_bus.format_event_cursor, sub, ev
                            )
                            resync_reason = sub.consume_snapshot_resync_reason()
                            if resync_reason:
                                yield _format_resync_sse(
                                    None,
                                    reason=resync_reason,
                                    latest_event_id=ev.event_id,
                                    scope_id=scope_id,
                                    occurred_at=ev.occurred_at.isoformat(),
                                )
                            yield _format_sse(ev, cursor_str)
                    if not sub.resync_event.is_set():
                        sub.consecutive_overflows = 0
                    continue

                get_task = asyncio.create_task(sub.queue.get())
                close_task = asyncio.create_task(sub.closed.wait())
                resync_task = asyncio.create_task(sub.resync_event.wait())
                snapshot_task = asyncio.create_task(sub.snapshot_resync_event.wait())
                done, pending = await asyncio.wait(
                    {get_task, close_task, resync_task, snapshot_task},
                    timeout=_SSE_REVERIFY_INTERVAL_SECONDS,
                    return_when=asyncio.FIRST_COMPLETED,
                )
                for p in pending:
                    p.cancel()
                    with suppress(asyncio.CancelledError):
                        await p
                if sub.closed.is_set() or close_task in done:
                    return
                if snapshot_task in done or sub.snapshot_resync_event.is_set():
                    snap_reason = sub.consume_snapshot_resync_reason()
                    if snap_reason:
                        yield _format_resync_sse(
                            None,
                            reason=snap_reason,
                            latest_event_id=max(sub.high_water_id, container.event_bus.last_polled_id),
                            scope_id=scope_id,
                            occurred_at=(
                                container.clock.now().isoformat()
                                if hasattr(container, "clock")
                                else datetime.now(UTC).isoformat()
                            ),
                        )
                    continue
                if sub.resync_event.is_set() or resync_task in done:
                    continue
                if get_task in done:
                    ev = get_task.result()
                    if ev.event_id in sub.delivered_above:
                        continue
                    nxt, allowed = await _verify_before_delivery(current_principal, sub, ev)
                    if nxt is None:
                        return
                    current_principal = nxt
                    last_verified = time.monotonic()
                    if not allowed:
                        continue
                    if sub.matches_event(ev) and sub.mark_seen(ev.event_uid):
                        cursor_str = await asyncio.to_thread(
                            container.event_bus.format_event_cursor, sub, ev
                        )
                        resync_reason = sub.consume_snapshot_resync_reason()
                        if resync_reason:
                            yield _format_resync_sse(
                                None,
                                reason=resync_reason,
                                latest_event_id=ev.event_id,
                                scope_id=scope_id,
                                occurred_at=ev.occurred_at.isoformat(),
                            )
                        yield _format_sse(ev, cursor_str)
                else:
                    nxt = await _reverify(current_principal, sub)
                    if nxt is None:
                        return
                    current_principal = nxt
                    last_verified = time.monotonic()
                    sub.expire_stale_gaps(container.event_bus.last_polled_id)
                    snap_reason = sub.consume_snapshot_resync_reason()
                    if snap_reason:
                        yield _format_resync_sse(
                            None,
                            reason=snap_reason,
                            latest_event_id=max(sub.high_water_id, container.event_bus.last_polled_id),
                            scope_id=scope_id,
                            occurred_at=(
                                container.clock.now().isoformat()
                                if hasattr(container, "clock")
                                else datetime.now(UTC).isoformat()
                            ),
                        )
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


@router.patch("/webhooks/{webhook_id}")
async def update_webhook(
    webhook_id: str,
    body: UpdateWebhookRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    sub = container.webhook_service.update_subscription(
        principal, webhook_id, active=body.active, events=body.events
    )
    return {"webhook": webhook_to_dto(sub)}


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
    try:
        decoded = raw_body.decode("utf-8") if raw_body else ""
        payload = json.loads(decoded) if decoded.strip() else {}
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValidationError(t("integ.bridge_payload_invalid")) from exc
    if not isinstance(payload, dict):
        raise ValidationError(t("integ.bridge_payload_invalid"))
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
