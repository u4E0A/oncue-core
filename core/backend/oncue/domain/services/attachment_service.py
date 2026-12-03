"""Task attachment lifecycle service built on pluggable BlobStorage ports."""

from __future__ import annotations

import contextlib
import hashlib
import mimetypes
import re
from typing import Any

from oncue.domain.commercial import BillingProvider
from oncue.domain.errors import (
    DomainError,
    ForbiddenScopeError,
    NotFoundError,
    PlanLimitExceededError,
    ValidationError,
)
from oncue.domain.models import DomainEvent, Principal, TaskAttachment, TaskAuditEntry
from oncue.domain.ports import BlobStorage, Clock, IdGenerator, UnitOfWork
from oncue.domain.rules.privacy import (
    ensure_permission,
    ensure_scope_access,
    ensure_task_readable,
    is_personal_scope,
)
from oncue.domain.services.common import emit_domain_event, member_scope_ids_for_shared_links

_SAFE_INLINE_IMAGE_TYPES = frozenset({"image/png", "image/jpeg", "image/webp", "image/gif"})
_CTRL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]+")


def sanitize_attachment_filename(raw: str | None) -> str:
    """Strip paths and control bytes while preserving extension within 255 characters."""
    name = (raw or "").replace("\\", "/").rsplit("/", 1)[-1].strip()
    name = _CTRL_CHARS_RE.sub("", name)
    if name in {"", ".", ".."}:
        return "attachment"
    if len(name) <= 255:
        return name
    stem, dot, ext = name.rpartition(".")
    if dot and ext and len(ext) <= 16:
        max_stem = 255 - 1 - len(ext)
        return f"{stem[:max_stem]}.{ext}"
    return name[:255]


def normalize_content_type(raw_type: str | None, filename: str) -> str:
    cleaned = (raw_type or "").split(";", 1)[0].strip().lower()
    if cleaned and cleaned != "application/octet-stream":
        return cleaned
    guessed, _ = mimetypes.guess_type(filename)
    return guessed or cleaned or "application/octet-stream"


def is_safe_inline_content_type(content_type: str) -> bool:
    base = content_type.split(";", 1)[0].strip().lower()
    return base in _SAFE_INLINE_IMAGE_TYPES


class AttachmentService:
    def __init__(
        self,
        uow_factory: Any,
        clock: Clock,
        id_gen: IdGenerator,
        blob_storage: BlobStorage,
        *,
        max_file_bytes: int = 20 * 1024 * 1024,
        max_per_task: int = 20,
        billing_provider: BillingProvider | None = None,
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._blob_storage = blob_storage
        self._max_file_bytes = max_file_bytes
        self._max_per_task = max_per_task
        self._billing_provider = billing_provider

    def set_billing_provider(self, provider: BillingProvider | None) -> None:
        self._billing_provider = provider

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()  # type: ignore[no-any-return]

    def _resolve_quota_owner_id(
        self,
        uow: UnitOfWork,
        *,
        scope_id: str,
        uploader_id: str,
    ) -> str | None:
        if is_personal_scope(scope_id):
            return uploader_id or scope_id[len("personal/") :]
        scope = uow.scopes.get_scope(scope_id)
        members = uow.scopes.list_members(scope_id)
        owner_members = [m for m in members if m.role == "OWNER"]
        if scope is not None and any(m.user_id == scope.liaison_user_id for m in owner_members):
            return scope.liaison_user_id
        if owner_members:
            return owner_members[0].user_id
        if scope is not None:
            return scope.liaison_user_id
        return uploader_id or None

    def _enforce_attachment_limits(
        self,
        uow: UnitOfWork,
        *,
        scope_id: str,
        uploader_id: str,
        incoming_bytes: int,
    ) -> None:
        if self._billing_provider is None:
            return
        is_personal = is_personal_scope(scope_id)
        target_uid = self._resolve_quota_owner_id(uow, scope_id=scope_id, uploader_id=uploader_id)
        target_user = uow.users.get_by_id(target_uid) if target_uid else None
        if target_user is None or target_user.is_instance_admin:
            return
        inst = uow.admin.get_settings()
        ent = self._billing_provider.resolve_entitlement(target_user, inst)
        if ent.max_attachment_bytes is not None and incoming_bytes > ent.max_attachment_bytes:
            limit_mb = max(1, round(ent.max_attachment_bytes / (1024 * 1024)))
            raise PlanLimitExceededError(
                f"单个附件大小超出当前套餐上限（最大 {limit_mb} MB），请升级套餐或压缩文件。",
                http_status=413,
                meta={
                    "limit_kind": "max_attachment_bytes",
                    "limit": ent.max_attachment_bytes,
                    "actual_bytes": incoming_bytes,
                    "plan_tier": ent.plan_tier,
                    "plan_name": ent.plan_name,
                },
            )
        if ent.max_storage_bytes is not None:
            if is_personal:
                used_bytes = uow.attachments.total_bytes_for_uploader(target_user.user_id)
            else:
                # Bound by both this workspace and total storage across all scopes owned by this user
                # so creating extra workspaces cannot multiply free storage allowance.
                used_bytes = max(
                    uow.attachments.total_bytes_for_scope(scope_id),
                    uow.attachments.total_bytes_for_owner_scopes(target_user.user_id),
                )
            if used_bytes + incoming_bytes > ent.max_storage_bytes:
                limit_mb = max(1, round(ent.max_storage_bytes / (1024 * 1024)))
                raise PlanLimitExceededError(
                    f"附件存储空间已达当前套餐上限（总容量 {limit_mb} MB），请清理旧附件或升级套餐。",
                    meta={
                        "limit_kind": "max_storage_bytes",
                        "used_bytes": used_bytes,
                        "incoming_bytes": incoming_bytes,
                        "limit": ent.max_storage_bytes,
                        "plan_tier": ent.plan_tier,
                        "plan_name": ent.plan_name,
                    },
                )

    def list_task_attachments(self, principal: Principal, task_id: str) -> list[TaskAttachment]:
        ensure_permission(principal, "tasks:read")
        with self._uow() as uow:
            task = uow.tasks.get_task(task_id)
            if task is None:
                raise NotFoundError("任务不存在。")
            is_member = (
                principal.user_id is not None
                and uow.scopes.get_member(task.scope_id, principal.user_id) is not None
            )
            links = uow.scopes.list_links(task.scope_id)
            member_scope_ids = member_scope_ids_for_shared_links(
                uow, principal, is_member=is_member, links=links
            )
            ensure_task_readable(
                principal,
                task,
                is_scope_member=is_member,
                links=links,
                member_scope_ids=member_scope_ids,
            )
            return uow.attachments.list_for_task(task_id)

    def upload_task_attachment(
        self,
        principal: Principal,
        task_id: str,
        *,
        filename: str | None,
        content_type: str | None,
        data: bytes,
    ) -> tuple[TaskAttachment, list[DomainEvent]]:
        ensure_permission(principal, "tasks:write")
        if not data:
            raise ValidationError("附件内容不能为空。")
        if len(data) > self._max_file_bytes:
            limit_mb = max(1, round(self._max_file_bytes / (1024 * 1024)))
            raise DomainError(
                f"单个附件大小超出上限（最大 {limit_mb} MB）。",
                code="ATTACHMENT_TOO_LARGE",
                http_status=413,
                title="Attachment exceeds maximum allowed size",
                meta={"max_file_bytes": self._max_file_bytes, "actual_bytes": len(data)},
            )

        safe_name = sanitize_attachment_filename(filename)
        safe_ctype = normalize_content_type(content_type, safe_name)
        now = self._clock.now()

        with self._uow() as uow:
            task = uow.tasks.get_task(task_id)
            if task is None:
                raise NotFoundError("任务不存在。")
            is_member = (
                principal.user_id is not None
                and uow.scopes.get_member(task.scope_id, principal.user_id) is not None
            )
            ensure_scope_access(principal, task.scope_id, is_member=is_member, write=True)

            existing_count = uow.attachments.count_for_task(task_id)
            if existing_count >= self._max_per_task:
                raise ValidationError(f"单个任务最多支持挂载 {self._max_per_task} 个附件。")

            uploader_key = principal.user_id or ""
            quota_owner_id = self._resolve_quota_owner_id(
                uow, scope_id=task.scope_id, uploader_id=uploader_key
            )
            self._enforce_attachment_limits(
                uow,
                scope_id=task.scope_id,
                uploader_id=uploader_key,
                incoming_bytes=len(data),
            )

        att_id = self._id_gen.new_id("att")
        scope_hash = hashlib.sha256(task.scope_id.encode("utf-8")).hexdigest()[:16]
        object_key = f"tasks/{scope_hash}/{now.year:04d}/{now.month:02d}/{att_id}"
        digest = hashlib.sha256(data).hexdigest()

        att = TaskAttachment(
            attachment_id=att_id,
            task_id=task.task_id,
            scope_id=task.scope_id,
            uploader_id=principal.user_id or "bot",
            filename=safe_name,
            content_type=safe_ctype,
            size_bytes=len(data),
            sha256=digest,
            storage_backend=self._blob_storage.backend_id,
            object_key=object_key,
            created_at=now,
        )

        self._blob_storage.put(object_key, data, content_type=safe_ctype)
        try:
            with self._uow() as uow:
                if quota_owner_id:
                    uow.users.lock_user(quota_owner_id)
                uow.scopes.lock_scope(task.scope_id)

                locked_task = uow.tasks.get_task(task_id)
                if locked_task is None:
                    raise NotFoundError("任务不存在。")
                is_member = (
                    principal.user_id is not None
                    and uow.scopes.get_member(locked_task.scope_id, principal.user_id) is not None
                )
                ensure_scope_access(principal, locked_task.scope_id, is_member=is_member, write=True)
                if uow.attachments.count_for_task(task_id) >= self._max_per_task:
                    raise ValidationError(f"单个任务最多支持挂载 {self._max_per_task} 个附件。")
                self._enforce_attachment_limits(
                    uow,
                    scope_id=locked_task.scope_id,
                    uploader_id=uploader_key,
                    incoming_bytes=len(data),
                )

                uow.attachments.create(att)
                uow.tasks.append_audit(
                    TaskAuditEntry(
                        audit_id=self._id_gen.new_id("aud"),
                        task_id=locked_task.task_id,
                        actor_id=principal.user_id,
                        action="attachment_added",
                        diff={
                            "attachment_id": att.attachment_id,
                            "filename": att.filename,
                            "size_bytes": att.size_bytes,
                        },
                        created_at=now,
                    )
                )
                ev = emit_domain_event(
                    uow,
                    self._id_gen,
                    self._clock,
                    event_type="task.updated",
                    scope_id=locked_task.scope_id,
                    actor_id=principal.user_id,
                    target_user_ids=tuple({locked_task.creator_id, locked_task.assignee_id}),
                    payload={"task_id": locked_task.task_id, "attachment_added": att.attachment_id},
                )
                uow.commit()
        except Exception:
            with contextlib.suppress(Exception):
                self._blob_storage.delete(object_key)
            raise

        return att, [ev]

    def get_download_payload(
        self,
        principal: Principal,
        attachment_id: str,
        *,
        inline: bool = False,
        use_presign: bool = False,
        presign_ttl_seconds: int = 300,
    ) -> tuple[TaskAttachment, str | None, bytes | None, bool]:
        ensure_permission(principal, "tasks:read")
        with self._uow() as uow:
            att = uow.attachments.get(attachment_id)
            if att is None:
                raise NotFoundError("附件不存在。")
            task = uow.tasks.get_task(att.task_id)
            if task is None:
                raise NotFoundError("所属任务不存在。")
            is_member = (
                principal.user_id is not None
                and uow.scopes.get_member(task.scope_id, principal.user_id) is not None
            )
            links = uow.scopes.list_links(task.scope_id)
            member_scope_ids = member_scope_ids_for_shared_links(
                uow, principal, is_member=is_member, links=links
            )
            ensure_task_readable(
                principal,
                task,
                is_scope_member=is_member,
                links=links,
                member_scope_ids=member_scope_ids,
            )

        effective_inline = bool(inline and is_safe_inline_content_type(att.content_type))
        if use_presign:
            presigned = self._blob_storage.presign_get_url(
                att.object_key,
                filename=att.filename,
                content_type=att.content_type,
                inline=effective_inline,
                ttl_seconds=presign_ttl_seconds,
            )
            if presigned:
                return att, presigned, None, effective_inline

        raw_bytes = self._blob_storage.get(att.object_key)
        return att, None, raw_bytes, effective_inline

    def delete_attachment(
        self,
        principal: Principal,
        attachment_id: str,
    ) -> tuple[TaskAttachment, list[DomainEvent]]:
        ensure_permission(principal, "tasks:write")
        now = self._clock.now()
        with self._uow() as uow:
            att = uow.attachments.get(attachment_id)
            if att is None:
                raise NotFoundError("附件不存在。")
            task = uow.tasks.get_task(att.task_id)
            if task is None:
                raise NotFoundError("所属任务不存在。")
            member = (
                uow.scopes.get_member(task.scope_id, principal.user_id)
                if principal.user_id is not None
                else None
            )
            ensure_scope_access(principal, task.scope_id, is_member=member is not None, write=True)

            is_privileged = (
                principal.user_id is not None
                and (
                    principal.user_id in {att.uploader_id, task.creator_id, task.assignee_id}
                    or (member is not None and member.role in {"OWNER", "ADMIN"})
                )
            )
            if not is_privileged:
                raise ForbiddenScopeError("仅上传者、任务相关成员或工作区管理员可删除此附件。")

            uow.attachments.delete(att.attachment_id)
            uow.tasks.append_audit(
                TaskAuditEntry(
                    audit_id=self._id_gen.new_id("aud"),
                    task_id=task.task_id,
                    actor_id=principal.user_id,
                    action="attachment_removed",
                    diff={"attachment_id": att.attachment_id, "filename": att.filename},
                    created_at=now,
                )
            )
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="task.updated",
                scope_id=task.scope_id,
                actor_id=principal.user_id,
                target_user_ids=tuple({task.creator_id, task.assignee_id}),
                payload={"task_id": task.task_id, "attachment_removed": att.attachment_id},
            )
            uow.commit()

        with contextlib.suppress(Exception):
            self._blob_storage.delete(att.object_key)
        return att, [ev]
