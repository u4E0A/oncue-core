"""Task attachment lifecycle service built on pluggable BlobStorage ports and single resource owner."""

from __future__ import annotations

import contextlib
import hashlib
import mimetypes
import re

from oncue.domain.commercial import BillingProvider
from oncue.domain.errors import (
    DomainError,
    ForbiddenScopeError,
    NotFoundError,
    PlanLimitExceededError,
    ValidationError,
)
from oncue.domain.i18n import t
from oncue.domain.models import (
    AttachmentTransferAudit,
    DomainEvent,
    Principal,
    SubjectType,
    TaskAttachment,
    TaskAuditEntry,
)
from oncue.domain.ports import BlobStorage, Clock, IdGenerator, UnitOfWork, UoWFactory
from oncue.domain.rules.privacy import ensure_permission, ensure_scope_access
from oncue.domain.services.common import emit_domain_event, load_readable_task, require_scope_access
from oncue.domain.services.resource_owner import (
    lock_resource_owner,
    lock_resource_owner_pair,
    resolve_scope_resource_owner,
)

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
        uow_factory: UoWFactory,
        clock: Clock,
        id_gen: IdGenerator,
        blob_storage: BlobStorage,
        *,
        max_file_bytes: int = 20 * 1024 * 1024,
        max_per_task: int = 20,
        billing_provider: BillingProvider | None = None,
    ) -> None:
        self._uow_factory: UoWFactory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._blob_storage = blob_storage
        self._max_file_bytes = max_file_bytes
        self._max_per_task = max_per_task
        self._billing_provider = billing_provider

    def set_billing_provider(self, provider: BillingProvider | None) -> None:
        self._billing_provider = provider

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()

    def _enforce_attachment_limits(
        self,
        uow: UnitOfWork,
        *,
        owner_type: SubjectType,
        owner_id: str,
        incoming_bytes: int,
    ) -> None:
        if self._billing_provider is None:
            return
        if owner_type == "user":
            target_user = uow.users.get_by_id(owner_id)
            if target_user is None or target_user.is_instance_admin:
                return
        inst = uow.admin.get_settings()
        ent = self._billing_provider.resolve_entitlement(owner_type, owner_id, inst)
        if ent.max_attachment_bytes is not None and incoming_bytes > ent.max_attachment_bytes:
            limit_mb = max(1, round(ent.max_attachment_bytes / (1024 * 1024)))
            raise PlanLimitExceededError(
                t("attachment.limit_single", limit_mb=limit_mb),
                http_status=413,
                meta={
                    "limit_kind": "max_attachment_bytes",
                    "owner_type": owner_type,
                    "owner_id": owner_id,
                    "limit": ent.max_attachment_bytes,
                    "actual_bytes": incoming_bytes,
                    "plan_id": ent.plan_id,
                    "plan_name": ent.plan_name,
                },
            )
        if ent.max_storage_bytes is not None:
            used_bytes = uow.attachments.total_bytes_for_owner(owner_type, owner_id)
            if used_bytes + incoming_bytes > ent.max_storage_bytes:
                limit_mb = max(1, round(ent.max_storage_bytes / (1024 * 1024)))
                raise PlanLimitExceededError(
                    t("attachment.limit_storage", limit_mb=limit_mb),
                    meta={
                        "limit_kind": "max_storage_bytes",
                        "owner_type": owner_type,
                        "owner_id": owner_id,
                        "used_bytes": used_bytes,
                        "incoming_bytes": incoming_bytes,
                        "limit": ent.max_storage_bytes,
                        "plan_id": ent.plan_id,
                        "plan_name": ent.plan_name,
                    },
                )

    def list_task_attachments(self, principal: Principal, task_id: str) -> list[TaskAttachment]:
        ensure_permission(principal, "tasks:read")
        with self._uow() as uow:
            task = load_readable_task(uow, principal, task_id)
            ensure_permission(principal, "tasks:read", scope_id=task.scope_id)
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
            raise ValidationError(t("attachment.empty"))
        if len(data) > self._max_file_bytes:
            limit_mb = max(1, round(self._max_file_bytes / (1024 * 1024)))
            raise DomainError(
                t("attachment.limit_single", limit_mb=limit_mb),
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
                raise NotFoundError(t("task.not_found"))
            ensure_permission(principal, "tasks:write", scope_id=task.scope_id)
            require_scope_access(uow, principal, task.scope_id, write=True, require_exists=False)
            scope_obj = uow.scopes.get_scope(task.scope_id)
            if scope_obj is not None and scope_obj.organization_id:
                org_obj = uow.organizations.get(scope_obj.organization_id)
                if org_obj is None or org_obj.status != "active":
                    raise ValidationError(t("org.archived_readonly"))

            existing_count = uow.attachments.count_for_task(task_id)
            if existing_count >= self._max_per_task:
                raise ValidationError(t("attachment.max_per_task", max_count=self._max_per_task))

            owner_type, owner_id = resolve_scope_resource_owner(
                uow, task.scope_id, principal=principal, fallback_user_id=principal.user_id
            )
            if not owner_id:
                raise ForbiddenScopeError(
                    t("privacy.bot_resource_owner_required"),
                    code="RESOURCE_OWNER_REQUIRED",
                )
            self._enforce_attachment_limits(
                uow,
                owner_type=owner_type,
                owner_id=owner_id,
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
            resource_owner_type=owner_type,
            resource_owner_id=owner_id,
            created_at=now,
        )

        self._blob_storage.put(object_key, data, content_type=safe_ctype)
        try:
            with self._uow() as uow:
                lock_resource_owner(uow, owner_type, owner_id)
                uow.scopes.lock_scope(task.scope_id)

                locked_task = uow.tasks.get_task(task_id)
                if locked_task is None:
                    raise NotFoundError(t("task.not_found"))
                require_scope_access(uow, principal, locked_task.scope_id, write=True, require_exists=False)
                locked_ot, locked_oid = resolve_scope_resource_owner(
                    uow, locked_task.scope_id, principal=principal, fallback_user_id=principal.user_id
                )
                if (locked_ot, locked_oid) != (owner_type, owner_id):
                    raise ValidationError(
                        t("attachment.owner_changed_retry"),
                        code="RESOURCE_OWNER_CHANGED",
                    )
                if uow.attachments.count_for_task(task_id) >= self._max_per_task:
                    raise ValidationError(t("attachment.max_per_task", max_count=self._max_per_task))
                self._enforce_attachment_limits(
                    uow,
                    owner_type=owner_type,
                    owner_id=owner_id,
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
                            "resource_owner_type": att.resource_owner_type,
                            "resource_owner_id": att.resource_owner_id,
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

    def transfer_attachment(
        self,
        principal: Principal,
        attachment_id: str,
        *,
        to_owner_type: SubjectType,
        to_owner_id: str,
        reason: str = "",
    ) -> tuple[TaskAttachment, AttachmentTransferAudit]:
        ensure_permission(principal, "tasks:write")
        if not principal.user_id or principal.principal_type == "bot":
            raise ForbiddenScopeError(t("attachment.transfer_denied"))
        now = self._clock.now()
        with self._uow() as uow:
            pre = uow.attachments.get(attachment_id)
            if pre is None:
                raise NotFoundError(t("attachment.not_found"))
            lock_resource_owner_pair(
                uow,
                (pre.resource_owner_type, pre.resource_owner_id),
                (to_owner_type, to_owner_id),
            )
            uow.scopes.lock_scope(pre.scope_id)
            att = uow.attachments.get(attachment_id)
            if att is None:
                raise NotFoundError(t("attachment.not_found"))
            member = uow.scopes.get_member(att.scope_id, principal.user_id)
            scope = uow.scopes.get_scope(att.scope_id)
            is_org_admin = False
            if scope is not None and scope.organization_id:
                org = uow.organizations.get(scope.organization_id)
                if org is None or org.status != "active":
                    raise ValidationError(t("org.archived_readonly"))
                org_mem = uow.organizations.get_member(scope.organization_id, principal.user_id)
                is_org_admin = bool(
                    org_mem is not None and org_mem.status == "active" and org_mem.role in {"OWNER", "ADMIN"}
                )
            if not is_org_admin:
                ensure_scope_access(principal, att.scope_id, is_member=member is not None, write=True)
            is_scope_admin = bool(
                is_org_admin or (member is not None and member.role in {"OWNER", "ADMIN"})
            )
            is_allowed = principal.user_id == att.resource_owner_id or is_scope_admin
            if not is_allowed:
                raise ForbiddenScopeError(t("attachment.transfer_denied"))
            if to_owner_type == "user" and to_owner_id != principal.user_id and not is_scope_admin:
                raise ForbiddenScopeError(t("attachment.transfer_denied"))

            if to_owner_type == "user":
                tm = uow.scopes.get_member(att.scope_id, to_owner_id)
                if tm is None or tm.status.value != "ACTIVE":
                    raise ValidationError(t("attachment.transfer_target_invalid"))
            else:
                if scope is None or scope.organization_id != to_owner_id:
                    raise ValidationError(t("attachment.transfer_target_invalid"))

            if (att.resource_owner_type, att.resource_owner_id) != (to_owner_type, to_owner_id):
                self._enforce_attachment_limits(
                    uow,
                    owner_type=to_owner_type,
                    owner_id=to_owner_id,
                    incoming_bytes=att.size_bytes,
                )
            old_ot, old_oid = att.resource_owner_type, att.resource_owner_id
            uow.attachments.update_owner(att.attachment_id, owner_type=to_owner_type, owner_id=to_owner_id)
            att.resource_owner_type = to_owner_type
            att.resource_owner_id = to_owner_id
            audit = AttachmentTransferAudit(
                transfer_audit_id=self._id_gen.new_id("ata"),
                attachment_id=att.attachment_id,
                scope_id=att.scope_id,
                from_owner_type=old_ot,
                from_owner_id=old_oid,
                to_owner_type=to_owner_type,
                to_owner_id=to_owner_id,
                actor_user_id=principal.user_id,
                reason=reason.strip()[:240],
                created_at=now,
            )
            uow.attachments.append_transfer_audit(audit)
            uow.commit()
            return att, audit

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
                raise NotFoundError(t("attachment.not_found"))
            ensure_permission(principal, "tasks:read", scope_id=att.scope_id)
            load_readable_task(uow, principal, att.task_id)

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
                raise NotFoundError(t("attachment.not_found"))
            ensure_permission(principal, "tasks:write", scope_id=att.scope_id)
            task = uow.tasks.get_task(att.task_id)
            if task is None:
                raise NotFoundError(t("attachment.task_not_found"))
            member = (
                uow.scopes.get_member(task.scope_id, principal.user_id)
                if principal.user_id is not None
                else None
            )
            ensure_scope_access(principal, task.scope_id, is_member=member is not None, write=True)

            is_privileged = (
                principal.user_id is not None
                and (
                    principal.user_id in {att.uploader_id, task.creator_id, task.assignee_id, att.resource_owner_id}
                    or (member is not None and member.role in {"OWNER", "ADMIN"})
                )
            )
            if not is_privileged:
                raise ForbiddenScopeError(t("attachment.delete_denied"))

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
