"""Attachment metadata and storage usage queries."""

from __future__ import annotations

from datetime import UTC, datetime

from oncue.domain.models import TaskAttachment
from oncue.infra.sql.dialect import RowMapping
from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_datetime, encode_datetime


class SQLAttachmentRepository(SQLRepository):
    def create(self, attachment: TaskAttachment) -> None:
        self._begin_write()
        created = encode_datetime(attachment.created_at) or datetime.now(UTC).isoformat()
        self._conn.execute(
            """
            INSERT INTO task_attachments (
              attachment_id, task_id, scope_id, uploader_id, filename,
              content_type, size_bytes, sha256, storage_backend, object_key, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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

    def total_bytes_for_uploader(self, uploader_id: str) -> int:
        row = self._conn.execute(
            "SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes FROM task_attachments WHERE uploader_id = ?",
            (uploader_id,),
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

    def total_bytes_for_owner_scopes(self, owner_id: str) -> int:
        row = self._conn.execute(
            """
            SELECT COALESCE(SUM(a.size_bytes), 0) AS total_bytes
            FROM task_attachments a
            WHERE a.uploader_id = ?
               OR a.scope_id = ?
               OR EXISTS (
                   SELECT 1 FROM scopes s
                   WHERE s.scope_id = a.scope_id AND s.liaison_user_id = ?
               )
               OR EXISTS (
                   SELECT 1 FROM scope_members m
                   WHERE m.scope_id = a.scope_id AND m.user_id = ? AND m.role = 'OWNER'
               )
            """,
            (owner_id, f"personal/{owner_id}", owner_id, owner_id),
        ).fetchone()
        if not row or row["total_bytes"] is None:
            return 0
        return int(row["total_bytes"])

    @staticmethod
    def _to_attachment(row: RowMapping) -> TaskAttachment:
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
            created_at=decode_datetime(row["created_at"]),
        )
