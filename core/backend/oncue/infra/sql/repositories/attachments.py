"""Attachment metadata, single-owner storage usage queries, and transfer audits."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import cast

from oncue.domain.models import AttachmentTransferAudit, SubjectType, TaskAttachment
from oncue.infra.sql.dialect import RowMapping
from oncue.infra.sql.repositories.base import SQLRepository, row_get
from oncue.infra.sql.repositories.mapping import decode_datetime, encode_datetime


class SQLAttachmentRepository(SQLRepository):
    def create(self, attachment: TaskAttachment) -> None:
        self._begin_write()
        created = encode_datetime(attachment.created_at) or datetime.now(UTC).isoformat()
        self._conn.execute(
            """
            INSERT INTO task_attachments (
              attachment_id, task_id, scope_id, uploader_id, filename,
              content_type, size_bytes, sha256, storage_backend, object_key,
              resource_owner_type, resource_owner_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                attachment.attachment_id,
                attachment.task_id,
                attachment.scope_id,
                attachment.uploader_id,
                attachment.filename,
                attachment.content_type,
                attachment.size_bytes,
                attachment.sha256,
                attachment.storage_backend,
                attachment.object_key,
                attachment.resource_owner_type,
                attachment.resource_owner_id,
                created,
            ),
        )

    def get(self, attachment_id: str) -> TaskAttachment | None:
        row = self._conn.execute(
            "SELECT * FROM task_attachments WHERE attachment_id = ?",
            (attachment_id,),
        ).fetchone()
        return self._to_attachment(row) if row is not None else None

    def list_for_task(self, task_id: str) -> list[TaskAttachment]:
        rows = self._conn.execute(
            "SELECT * FROM task_attachments WHERE task_id = ? ORDER BY created_at ASC, attachment_id ASC",
            (task_id,),
        ).fetchall()
        return [self._to_attachment(r) for r in rows]

    def list_for_scope(self, scope_id: str) -> list[TaskAttachment]:
        rows = self._conn.execute(
            "SELECT * FROM task_attachments WHERE scope_id = ? ORDER BY created_at ASC, attachment_id ASC",
            (scope_id,),
        ).fetchall()
        return [self._to_attachment(r) for r in rows]

    def count_for_task(self, task_id: str) -> int:
        row = self._conn.execute(
            "SELECT COUNT(*) AS cnt FROM task_attachments WHERE task_id = ?",
            (task_id,),
        ).fetchone()
        return int(row["cnt"]) if row else 0

    def delete(self, attachment_id: str) -> bool:
        self._begin_write()
        cur = self._conn.execute(
            "DELETE FROM task_attachments WHERE attachment_id = ?",
            (attachment_id,),
        )
        return cur.rowcount > 0

    def update_owner(
        self,
        attachment_id: str,
        *,
        owner_type: SubjectType,
        owner_id: str,
    ) -> None:
        self._begin_write()
        self._conn.execute(
            """
            UPDATE task_attachments
            SET resource_owner_type = ?, resource_owner_id = ?
            WHERE attachment_id = ?
            """,
            (owner_type, owner_id, attachment_id),
        )

    def append_transfer_audit(self, audit: AttachmentTransferAudit) -> None:
        self._begin_write()
        created = encode_datetime(audit.created_at) or datetime.now(UTC).isoformat()
        self._conn.execute(
            """
            INSERT INTO attachment_transfer_audits (
              transfer_audit_id, attachment_id, scope_id,
              from_owner_type, from_owner_id, to_owner_type, to_owner_id,
              actor_user_id, reason, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                audit.transfer_audit_id,
                audit.attachment_id,
                audit.scope_id,
                audit.from_owner_type,
                audit.from_owner_id,
                audit.to_owner_type,
                audit.to_owner_id,
                audit.actor_user_id,
                audit.reason,
                created,
            ),
        )

    def list_transfer_audits_for_attachment(self, attachment_id: str) -> list[AttachmentTransferAudit]:
        rows = self._conn.execute(
            "SELECT * FROM attachment_transfer_audits WHERE attachment_id = ? ORDER BY created_at DESC",
            (attachment_id,),
        ).fetchall()
        return [
            AttachmentTransferAudit(
                transfer_audit_id=str(r["transfer_audit_id"]),
                attachment_id=str(r["attachment_id"]),
                scope_id=str(r["scope_id"]),
                from_owner_type=cast(SubjectType, str(r["from_owner_type"])),
                from_owner_id=str(r["from_owner_id"]),
                to_owner_type=cast(SubjectType, str(r["to_owner_type"])),
                to_owner_id=str(r["to_owner_id"]),
                actor_user_id=str(r["actor_user_id"]) if r["actor_user_id"] is not None else None,
                reason=str(r["reason"] or ""),
                created_at=decode_datetime(r["created_at"]),
            )
            for r in rows
        ]

    def count_and_total_bytes(self) -> tuple[int, int]:
        row = self._conn.execute(
            "SELECT COUNT(*) AS cnt, COALESCE(SUM(size_bytes), 0) AS total_bytes FROM task_attachments"
        ).fetchone()
        if not row:
            return 0, 0
        return (
            int(row["cnt"]),
            int(row["total_bytes"]) if row["total_bytes"] is not None else 0,
        )

    def total_bytes_for_owner(self, owner_type: SubjectType, owner_id: str) -> int:
        """Single canonical usage query shared by upload checks, user/org views, and Billing."""
        row = self._conn.execute(
            """
            SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes
            FROM task_attachments
            WHERE resource_owner_type = ? AND resource_owner_id = ?
            """,
            (owner_type, owner_id),
        ).fetchone()
        if not row or row["total_bytes"] is None:
            return 0
        return int(row["total_bytes"])

    def total_bytes_for_scope(self, scope_id: str) -> int:
        row = self._conn.execute(
            "SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes FROM task_attachments WHERE scope_id = ?",
            (scope_id,),
        ).fetchone()
        if not row or row["total_bytes"] is None:
            return 0
        return int(row["total_bytes"])

    @staticmethod
    def _to_attachment(row: RowMapping) -> TaskAttachment:
        cols = set(row.keys())
        raw_ot = str(row_get(row, cols, "resource_owner_type", "user") or "user")
        owner_type: SubjectType = "organization" if raw_ot == "organization" else "user"
        owner_id = str(row_get(row, cols, "resource_owner_id", "") or row["uploader_id"])
        return TaskAttachment(
            attachment_id=str(row["attachment_id"]),
            task_id=str(row["task_id"]),
            scope_id=str(row["scope_id"]),
            uploader_id=str(row["uploader_id"]),
            filename=str(row["filename"]),
            content_type=str(row["content_type"]),
            size_bytes=int(row["size_bytes"]),
            sha256=str(row["sha256"]),
            storage_backend=str(row["storage_backend"]),
            object_key=str(row["object_key"]),
            resource_owner_type=owner_type,
            resource_owner_id=owner_id,
            created_at=decode_datetime(row["created_at"]),
        )
