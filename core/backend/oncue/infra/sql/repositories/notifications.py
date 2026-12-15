"""Pending notifications and user inboxes."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any, Literal, cast

from oncue.domain.models import NotificationCategory, PendingNotification, UserNotification
from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_datetime, encode_datetime


class SQLNotificationRepository(SQLRepository):
    def enqueue(self, notif: PendingNotification) -> None:
        self._begin_write()
        self._conn.execute(
            """
            INSERT INTO pending_notifications (
              notif_id, user_id, task_id, trigger_kind, title, body, scheduled_after, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                notif.notif_id,
                notif.user_id,
                notif.task_id,
                notif.trigger_kind,
                notif.title,
                notif.body,
                notif.scheduled_after.isoformat(),
                notif.created_at.isoformat(),
            ),
        )

    def cancel_pending_for_task(self, task_id: str, trigger_kind: str, cancelled_at: datetime) -> int:
        self._begin_write()
        cur = self._conn.execute(
            """
            UPDATE pending_notifications SET cancelled_at = ?
            WHERE task_id = ? AND trigger_kind = ? AND cancelled_at IS NULL AND dispatched_at IS NULL
            """,
            (cancelled_at.isoformat(), task_id, trigger_kind),
        )
        return cur.rowcount

    def list_due(self, now: datetime, limit: int = 50) -> list[PendingNotification]:
        rows = self._conn.execute(
            """
            SELECT * FROM pending_notifications
            WHERE cancelled_at IS NULL AND dispatched_at IS NULL
            ORDER BY scheduled_after ASC
            """
        ).fetchall()
        due: list[PendingNotification] = []
        for r in rows:
            sched = datetime.fromisoformat(str(r["scheduled_after"]))
            sched_cmp = sched if sched.tzinfo is not None else sched.replace(tzinfo=now.tzinfo)
            if sched_cmp > now:
                continue
            due.append(
                PendingNotification(
                    notif_id=str(r["notif_id"]),
                    user_id=str(r["user_id"]),
                    task_id=str(r["task_id"]),
                    trigger_kind=cast(
                        Literal["UNLOCKED", "CONFLICT", "CANCELLED", "DUE_SOON", "REBALANCE", "SLOT_REQUEST"],
                        str(r["trigger_kind"]),
                    ),
                    title=str(r["title"]),
                    body=str(r["body"]),
                    scheduled_after=sched,
                    created_at=datetime.fromisoformat(str(r["created_at"])),
                )
            )
            if len(due) >= limit:
                break
        return due

    def has_recent_notification(self, task_id: str, trigger_kind: str, since: datetime) -> bool:
        rows = self._conn.execute(
            """
            SELECT created_at, cancelled_at FROM pending_notifications
            WHERE task_id = ? AND trigger_kind = ? AND cancelled_at IS NULL
            """,
            (task_id, trigger_kind),
        ).fetchall()
        for r in rows:
            created = datetime.fromisoformat(str(r["created_at"]))
            created_cmp = created if created.tzinfo is not None else created.replace(tzinfo=since.tzinfo)
            if created_cmp >= since:
                return True
        return False

    def mark_dispatched(self, notif_id: str, dispatched_at: datetime) -> None:
        self._begin_write()
        self._conn.execute(
            "UPDATE pending_notifications SET dispatched_at = ? WHERE notif_id = ?",
            (dispatched_at.isoformat(), notif_id),
        )

    def create_user_notification(self, item: UserNotification) -> None:
        self._begin_write()
        created = encode_datetime(item.created_at) or datetime.now(UTC).isoformat()
        self._conn.execute(
            """
            INSERT INTO user_notifications (
              notif_id, user_id, category, kind, title, body,
              detail_json, action_type, action_target_id, read_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                item.notif_id,
                item.user_id,
                item.category,
                item.kind,
                item.title,
                item.body,
                json.dumps(item.detail, ensure_ascii=False, default=str),
                item.action_type,
                item.action_target_id,
                encode_datetime(item.read_at),
                created,
            ),
        )

    def create_user_notifications_bulk(self, items: list[UserNotification]) -> None:
        if not items:
            return
        self._begin_write()
        now_iso = datetime.now(UTC).isoformat()
        self._conn.executemany(
            """
            INSERT INTO user_notifications (
              notif_id, user_id, category, kind, title, body,
              detail_json, action_type, action_target_id, read_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    item.notif_id,
                    item.user_id,
                    item.category,
                    item.kind,
                    item.title,
                    item.body,
                    json.dumps(item.detail, ensure_ascii=False, default=str),
                    item.action_type,
                    item.action_target_id,
                    encode_datetime(item.read_at),
                    encode_datetime(item.created_at) or now_iso,
                )
                for item in items
            ],
        )

    def list_user_notifications(
        self,
        user_id: str,
        *,
        category: NotificationCategory | None = None,
        unread_only: bool = False,
        limit: int = 30,
        offset: int = 0,
    ) -> tuple[list[UserNotification], int]:
        clauses = ["user_id = ?"]
        params: list[Any] = [user_id]
        if category is not None:
            clauses.append("category = ?")
            params.append(category)
        if unread_only:
            clauses.append("read_at IS NULL")
        where_sql = " AND ".join(clauses)
        cnt_row = self._conn.execute(
            f"SELECT COUNT(*) AS cnt FROM user_notifications WHERE {where_sql}",
            tuple(params),
        ).fetchone()
        total = int(cnt_row["cnt"]) if cnt_row else 0
        rows = self._conn.execute(
            f"""
            SELECT * FROM user_notifications
            WHERE {where_sql}
            ORDER BY created_at DESC, notif_id DESC
            LIMIT ? OFFSET ?
            """,
            tuple([*params, limit, offset]),
        ).fetchall()
        return [
            UserNotification(
                notif_id=str(r["notif_id"]),
                user_id=str(r["user_id"]),
                category=cast(NotificationCategory, str(r["category"])),
                kind=str(r["kind"]),
                title=str(r["title"]),
                body=str(r["body"] or ""),
                detail=json.loads(r["detail_json"] or "{}"),
                action_type=str(r["action_type"]) if r["action_type"] is not None else None,
                action_target_id=(str(r["action_target_id"]) if r["action_target_id"] is not None else None),
                read_at=decode_datetime(r["read_at"]),
                created_at=decode_datetime(r["created_at"]),
            )
            for r in rows
        ], total

    def count_unread_user_notifications(self, user_id: str) -> int:
        row = self._conn.execute(
            "SELECT COUNT(*) AS cnt FROM user_notifications WHERE user_id = ? AND read_at IS NULL",
            (user_id,),
        ).fetchone()
        return int(row["cnt"]) if row else 0

    def mark_user_notification_read(self, user_id: str, notif_id: str, read_at: datetime) -> bool:
        self._begin_write()
        cur = self._conn.execute(
            """
            UPDATE user_notifications
            SET read_at = COALESCE(read_at, ?)
            WHERE notif_id = ? AND user_id = ?
            """,
            (read_at.isoformat(), notif_id, user_id),
        )
        return cur.rowcount > 0

    def mark_all_user_notifications_read(
        self,
        user_id: str,
        read_at: datetime,
        *,
        category: NotificationCategory | None = None,
    ) -> int:
        self._begin_write()
        if category is not None:
            cur = self._conn.execute(
                """
                UPDATE user_notifications
                SET read_at = ?
                WHERE user_id = ? AND read_at IS NULL AND category = ?
                """,
                (read_at.isoformat(), user_id, category),
            )
        else:
            cur = self._conn.execute(
                """
                UPDATE user_notifications
                SET read_at = ?
                WHERE user_id = ? AND read_at IS NULL
                """,
                (read_at.isoformat(), user_id),
            )
        return int(cur.rowcount)
