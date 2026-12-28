"""Pending notifications and user inboxes."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, cast

from oncue.domain.models import NotificationCategory, PendingNotification, UserNotification
from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_datetime, decode_required_datetime, encode_datetime

_INSERT_USER_NOTIFICATION_SQL = """
INSERT INTO user_notifications (
  notif_id, user_id, category, kind, title, body,
  detail_json, action_type, action_target_id, read_at, created_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
"""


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

    def cancel_pending_by_id(self, notif_id: str, cancelled_at: datetime) -> bool:
        self._begin_write()
        cur = self._conn.execute(
            """
            UPDATE pending_notifications
            SET cancelled_at = ?, claimed_by = NULL, claim_expires_at = NULL
            WHERE notif_id = ? AND cancelled_at IS NULL AND dispatched_at IS NULL
            """,
            (cancelled_at.isoformat(), notif_id),
        )
        return cur.rowcount == 1

    def reschedule_pending(self, notif_id: str, scheduled_after: datetime) -> bool:
        self._begin_write()
        cur = self._conn.execute(
            """
            UPDATE pending_notifications
            SET scheduled_after = ?, claimed_by = NULL, claim_expires_at = NULL
            WHERE notif_id = ? AND cancelled_at IS NULL AND dispatched_at IS NULL
            """,
            (scheduled_after.isoformat(), notif_id),
        )
        return cur.rowcount == 1

    def list_pending_for_user(self, user_id: str) -> list[PendingNotification]:
        rows = self._conn.execute(
            """
            SELECT * FROM pending_notifications
            WHERE user_id = ? AND cancelled_at IS NULL AND dispatched_at IS NULL
            ORDER BY scheduled_after ASC
            """,
            (user_id,),
        ).fetchall()
        return [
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
                scheduled_after=decode_required_datetime(r["scheduled_after"]),
                created_at=decode_required_datetime(r["created_at"]),
            )
            for r in rows
        ]

    def list_pending_for_task(
        self,
        task_id: str,
        trigger_kind: str,
        *,
        user_id: str | None = None,
    ) -> list[PendingNotification]:
        if user_id is not None:
            rows = self._conn.execute(
                """
                SELECT * FROM pending_notifications
                WHERE task_id = ? AND trigger_kind = ? AND user_id = ?
                  AND cancelled_at IS NULL AND dispatched_at IS NULL
                ORDER BY scheduled_after ASC
                """,
                (task_id, trigger_kind, user_id),
            ).fetchall()
        else:
            rows = self._conn.execute(
                """
                SELECT * FROM pending_notifications
                WHERE task_id = ? AND trigger_kind = ?
                  AND cancelled_at IS NULL AND dispatched_at IS NULL
                ORDER BY scheduled_after ASC
                """,
                (task_id, trigger_kind),
            ).fetchall()
        return [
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
                scheduled_after=decode_required_datetime(r["scheduled_after"]),
                created_at=decode_required_datetime(r["created_at"]),
            )
            for r in rows
        ]

    def claim_due(
        self,
        now: datetime,
        *,
        holder_id: str,
        lease_seconds: int = 60,
        limit: int = 50,
    ) -> list[PendingNotification]:
        self._begin_write()
        now_iso = now.isoformat()
        exp_iso = (now + timedelta(seconds=max(10, lease_seconds))).isoformat()
        suffix = self._dialect.lock_row_suffix()
        rows = self._conn.execute(
            f"""
            SELECT * FROM pending_notifications
            WHERE cancelled_at IS NULL AND dispatched_at IS NULL
              AND (claimed_by IS NULL OR claim_expires_at IS NULL OR claim_expires_at <= ?)
            ORDER BY scheduled_after ASC{suffix}
            """,
            (now_iso,),
        ).fetchall()
        claimed: list[PendingNotification] = []
        for r in rows:
            sched = decode_required_datetime(r["scheduled_after"])
            sched_cmp = sched if sched.tzinfo is not None else sched.replace(tzinfo=now.tzinfo)
            if sched_cmp > now:
                continue
            nid = str(r["notif_id"])
            upd = self._conn.execute(
                """
                UPDATE pending_notifications
                SET claimed_by = ?, claim_expires_at = ?
                WHERE notif_id = ? AND dispatched_at IS NULL AND cancelled_at IS NULL
                  AND (claimed_by IS NULL OR claim_expires_at IS NULL OR claim_expires_at <= ?)
                """,
                (holder_id, exp_iso, nid, now_iso),
            )
            if upd.rowcount != 1:
                continue
            claimed.append(
                PendingNotification(
                    notif_id=nid,
                    user_id=str(r["user_id"]),
                    task_id=str(r["task_id"]),
                    trigger_kind=cast(
                        Literal["UNLOCKED", "CONFLICT", "CANCELLED", "DUE_SOON", "REBALANCE", "SLOT_REQUEST"],
                        str(r["trigger_kind"]),
                    ),
                    title=str(r["title"]),
                    body=str(r["body"]),
                    scheduled_after=sched,
                    created_at=decode_required_datetime(r["created_at"]),
                )
            )
            if len(claimed) >= limit:
                break
        return claimed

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
            sched = decode_required_datetime(r["scheduled_after"])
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
                    created_at=decode_required_datetime(r["created_at"]),
                )
            )
            if len(due) >= limit:
                break
        return due

    def has_recent_notification(
        self,
        task_id: str,
        trigger_kind: str,
        since: datetime,
        *,
        user_id: str | None = None,
        due_at: datetime | None = None,
    ) -> bool:
        if user_id is not None:
            rows = self._conn.execute(
                """
                SELECT notif_id, created_at, scheduled_after, dispatched_at, cancelled_at
                FROM pending_notifications
                WHERE task_id = ? AND trigger_kind = ? AND user_id = ? AND cancelled_at IS NULL
                """,
                (task_id, trigger_kind, user_id),
            ).fetchall()
        else:
            rows = self._conn.execute(
                """
                SELECT notif_id, created_at, scheduled_after, dispatched_at, cancelled_at
                FROM pending_notifications
                WHERE task_id = ? AND trigger_kind = ? AND cancelled_at IS NULL
                """,
                (task_id, trigger_kind),
            ).fetchall()

        target_due_utc: datetime | None = None
        if due_at is not None and trigger_kind == "DUE_SOON" and user_id is not None:
            target_due_utc = (
                due_at.astimezone(UTC)
                if due_at.tzinfo is not None
                else due_at.replace(tzinfo=since.tzinfo).astimezone(UTC)
            )
        dispatched_due_by_pending_id: dict[str, datetime] | None = None

        for r in rows:
            if r["dispatched_at"] is None:
                return True
            if target_due_utc is not None and user_id is not None:
                if dispatched_due_by_pending_id is None:
                    dispatched_due_by_pending_id = {}
                    u_rows = self._conn.execute(
                        """
                        SELECT detail_json FROM user_notifications
                        WHERE user_id = ? AND action_target_id = ? AND kind = ?
                        """,
                        (user_id, task_id, trigger_kind),
                    ).fetchall()
                    for ur in u_rows:
                        try:
                            detail = json.loads(ur["detail_json"] or "{}")
                        except Exception:
                            continue
                        if not isinstance(detail, dict):
                            continue
                        pid = detail.get("pending_notif_id")
                        raw_due = detail.get("due_at")
                        if pid and raw_due:
                            parsed_due = decode_datetime(str(raw_due))
                            if parsed_due is not None:
                                dispatched_due_by_pending_id[str(pid)] = (
                                    parsed_due.astimezone(UTC)
                                    if parsed_due.tzinfo is not None
                                    else parsed_due.replace(tzinfo=since.tzinfo).astimezone(UTC)
                                )
                recorded_due = dispatched_due_by_pending_id.get(str(r["notif_id"]))
                if recorded_due is not None:
                    if recorded_due == target_due_utc:
                        return True
                    continue
            created = decode_required_datetime(r["created_at"])
            created_cmp = created if created.tzinfo is not None else created.replace(tzinfo=since.tzinfo)
            dispatched = decode_required_datetime(r["dispatched_at"])
            dispatched_cmp = (
                dispatched if dispatched.tzinfo is not None else dispatched.replace(tzinfo=since.tzinfo)
            )
            if max(created_cmp, dispatched_cmp) < since:
                continue
            return True
        return False

    def mark_dispatched(self, notif_id: str, dispatched_at: datetime) -> None:
        self._begin_write()
        self._conn.execute(
            """
            UPDATE pending_notifications
            SET dispatched_at = ?, claimed_by = NULL, claim_expires_at = NULL
            WHERE notif_id = ?
            """,
            (dispatched_at.isoformat(), notif_id),
        )

    @staticmethod
    def _user_notification_params(item: UserNotification, fallback_created_at: str) -> tuple[Any, ...]:
        return (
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
            encode_datetime(item.created_at) or fallback_created_at,
        )

    def create_user_notification(self, item: UserNotification) -> None:
        self._begin_write()
        now_iso = datetime.now(UTC).isoformat()
        self._conn.execute(
            _INSERT_USER_NOTIFICATION_SQL,
            self._user_notification_params(item, now_iso),
        )

    def create_user_notifications_bulk(self, items: list[UserNotification]) -> None:
        if not items:
            return
        self._begin_write()
        now_iso = datetime.now(UTC).isoformat()
        self._conn.executemany(
            _INSERT_USER_NOTIFICATION_SQL,
            [self._user_notification_params(item, now_iso) for item in items],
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
        rows, total = self._fetch_paginated(
            count_sql=f"SELECT COUNT(*) AS cnt FROM user_notifications WHERE {where_sql}",
            rows_sql=f"""
            SELECT * FROM user_notifications
            WHERE {where_sql}
            ORDER BY created_at DESC, notif_id DESC
            LIMIT ? OFFSET ?
            """,
            params=params,
            limit=limit,
            offset=offset,
        )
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
