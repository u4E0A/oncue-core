"""Task attachment upload, listing, safe download, and deletion endpoints."""

from __future__ import annotations

from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Query, Response, UploadFile
from fastapi.responses import RedirectResponse

from oncue.api.deps import AppContainer, get_container, get_principal
from oncue.api.schemas import (
    TransferAttachmentRequest,
    attachment_to_dto,
    attachment_transfer_audit_to_dto,
)
from oncue.domain.models import Principal

router = APIRouter(prefix="/api/v1")


def _content_disposition(filename: str, *, inline: bool) -> str:
    disp = "inline" if inline else "attachment"
    ascii_fallback = "".join(
        ch if 32 <= ord(ch) < 127 and ch not in {'"', "\\", ";"} else "_"
        for ch in filename
    ).strip() or "attachment"
    encoded = quote(filename, safe="")
    return f"{disp}; filename=\"{ascii_fallback}\"; filename*=UTF-8''{encoded}"


@router.get("/tasks/{task_id}/attachments")
async def list_task_attachments(
    task_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    items = container.attachment_service.list_task_attachments(principal, task_id)
    return {"items": [attachment_to_dto(att) for att in items]}


@router.post("/tasks/{task_id}/attachments")
async def upload_task_attachment(
    task_id: str,
    file: UploadFile = File(...),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    try:
        raw_bytes = await file.read(container.settings.attachment_max_bytes + 1)
    finally:
        await file.close()
    att, events = container.attachment_service.upload_task_attachment(
        principal,
        task_id,
        filename=file.filename,
        content_type=file.content_type,
        data=raw_bytes,
    )
    await container.event_bus.publish(events)
    return {"attachment": attachment_to_dto(att)}


@router.get("/attachments/{attachment_id}/download")
async def download_task_attachment(
    attachment_id: str,
    inline: bool = Query(default=False),
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> Response:
    att, presigned_url, raw_bytes, effective_inline = (
        container.attachment_service.get_download_payload(
            principal,
            attachment_id,
            inline=inline,
            use_presign=container.settings.s3_presign_download,
            presign_ttl_seconds=container.settings.s3_presign_ttl_seconds,
        )
    )
    if presigned_url:
        return RedirectResponse(
            url=presigned_url,
            status_code=302,
            headers={"Cache-Control": "no-store"},
        )
    payload = raw_bytes if raw_bytes is not None else b""
    return Response(
        content=payload,
        media_type=att.content_type,
        headers={
            "Content-Disposition": _content_disposition(att.filename, inline=effective_inline),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, max-age=300",
            "ETag": f'"{att.sha256}"',
        },
    )


@router.post("/attachments/{attachment_id}/transfer")
async def transfer_task_attachment(
    attachment_id: str,
    body: TransferAttachmentRequest,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    att, audit = container.attachment_service.transfer_attachment(
        principal,
        attachment_id,
        to_owner_type=body.to_owner_type,
        to_owner_id=body.to_owner_id,
        reason=body.reason,
    )
    return {
        "attachment": attachment_to_dto(att),
        "audit": attachment_transfer_audit_to_dto(audit),
    }


@router.delete("/attachments/{attachment_id}")
async def delete_task_attachment(
    attachment_id: str,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    att, events = container.attachment_service.delete_attachment(principal, attachment_id)
    await container.event_bus.publish(events)
    return {"deleted": True, "attachment_id": att.attachment_id}
