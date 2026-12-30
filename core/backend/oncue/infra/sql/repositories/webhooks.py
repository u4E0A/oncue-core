"""Webhook subscriptions, deliveries and retries."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Literal

from oncue.domain.models import WebhookDelivery, WebhookSubscription
from oncue.infra.sql.dialect import RowMapping
from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_datetime, encode_datetime


class SQLWebhookRepository(SQLRepository):
    def create_subscription(self, sub: WebhookSubscription) -> None:
        self._begin_write()
        self._conn.execute(
            """
            INSERT INTO webhook_subscriptions (
              webhook_id, scope_id, url, secret_encrypted, events_json, created_by, active, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                sub.webhook_id,
                sub.scope_id,
                sub.url,
                sub.secret_encrypted,
                json.dumps(sub.events),
                sub.created_by,
                1 if sub.active else 0,
                encode_datetime(sub.created_at) or "",
            ),
        )

    def get_subscription(self, webhook_id: str) -> WebhookSubscription | None:
        row = self._conn.execute("SELECT * FROM webhook_subscriptions WHERE webhook_id = ?", (webhook_id,)).fetchone()
        return self._to_sub(row) if row else None

    def list_subscriptions(
        self, scope_id: str | None = None, *, include_inactive: bool = False
    ) -> list[WebhookSubscription]:
        if scope_id is None:
            sql = (
                "SELECT * FROM webhook_subscriptions"
                if include_inactive
                else "SELECT * FROM webhook_subscriptions WHERE active = 1"
            )
            rows = self._conn.execute(sql).fetchall()
        elif include_inactive:
            rows = self._conn.execute(
                "SELECT * FROM webhook_subscriptions WHERE scope_id = ?",
                (scope_id,),
            ).fetchall()
        else:
            rows = self._conn.execute(
                "SELECT * FROM webhook_subscriptions WHERE active = 1 AND scope_id = ?",
                (scope_id,),
            ).fetchall()
        return [self._to_sub(r) for r in rows]

    def update_subscription(
        self,
        webhook_id: str,
        *,
        active: bool | None = None,
        events: list[str] | None = None,
    ) -> bool:
        sets: list[str] = []
        params: list[object] = []
        if active is not None:
            sets.append("active = ?")
            params.append(1 if active else 0)
        if events is not None:
            sets.append("events_json = ?")
            params.append(json.dumps(events))
        if not sets:
            return False
        self._begin_write()
        params.append(webhook_id)
        cur = self._conn.execute(
            f"UPDATE webhook_subscriptions SET {', '.join(sets)} WHERE webhook_id = ?",
            tuple(params),
        )
        return cur.rowcount > 0

    def cancel_pending_for_webhook(self, webhook_id: str, now: datetime) -> int:
        self._begin_write()
        cur = self._conn.execute(
            """
            UPDATE webhook_deliveries
            SET status = 'DEAD_LETTER', last_error = 'webhook_deactivated',
                claimed_by = NULL, claim_expires_at = NULL, updated_at = ?
            WHERE webhook_id = ? AND status IN ('PENDING', 'RETRYING')
            """,
            (now.isoformat(), webhook_id),
        )
        return cur.rowcount

    def deactivate_member_subscriptions(
        self, scope_id: str, user_id: str, now: datetime | None = None
    ) -> int:
        self._begin_write()
        ts = now or datetime.now(UTC)
        rows = self._conn.execute(
            "SELECT webhook_id FROM webhook_subscriptions WHERE scope_id = ? AND created_by = ? AND active = 1",
            (scope_id, user_id),
        ).fetchall()
        cur = self._conn.execute(
            "UPDATE webhook_subscriptions SET active = 0 WHERE scope_id = ? AND created_by = ? AND active = 1",
            (scope_id, user_id),
        )
        for r in rows:
            self.cancel_pending_for_webhook(str(r["webhook_id"]), ts)
        return cur.rowcount

    def deactivate_scope_subscriptions(self, scope_id: str, now: datetime | None = None) -> int:
        self._begin_write()
        ts = now or datetime.now(UTC)
        rows = self._conn.execute(
            "SELECT webhook_id FROM webhook_subscriptions WHERE scope_id = ? AND active = 1",
            (scope_id,),
        ).fetchall()
        cur = self._conn.execute(
            "UPDATE webhook_subscriptions SET active = 0 WHERE scope_id = ? AND active = 1",
            (scope_id,),
        )
        for r in rows:
            self.cancel_pending_for_webhook(str(r["webhook_id"]), ts)
        return cur.rowcount

    def delete_subscription(self, webhook_id: str) -> bool:
        self._begin_write()
        cur = self._conn.execute("DELETE FROM webhook_subscriptions WHERE webhook_id = ?", (webhook_id,))
        return cur.rowcount > 0

    def enqueue_delivery(self, delivery: WebhookDelivery) -> bool:
        self._begin_write()
        sql = self._dialect.insert_ignore_sql(
            "webhook_deliveries",
            (
                "delivery_id",
                "webhook_id",
                "event_id",
                "event_uid",
                "status",
                "attempt_count",
                "next_retry_at",
                "last_status_code",
                "last_error",
                "payload_json",
                "created_at",
                "updated_at",
            ),
        )
        cur = self._conn.execute(
            sql,
            (
                delivery.delivery_id,
                delivery.webhook_id,
                delivery.event_id,
                delivery.event_uid,
                delivery.status,
                delivery.attempt_count,
                encode_datetime(delivery.next_retry_at),
                delivery.last_status_code,
                delivery.last_error,
                delivery.payload_json,
                delivery.created_at.isoformat(),
                delivery.updated_at.isoformat(),
            ),
        )
        return cur.rowcount == 1

    def list_deliveries(self, webhook_id: str, limit: int = 50) -> list[WebhookDelivery]:
        rows = self._conn.execute(
            "SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT ?",
            (webhook_id, limit),
        ).fetchall()
        return [self._to_deliv(r) for r in rows]

    def get_delivery(self, delivery_id: str) -> WebhookDelivery | None:
        row = self._conn.execute("SELECT * FROM webhook_deliveries WHERE delivery_id = ?", (delivery_id,)).fetchone()
        return self._to_deliv(row) if row else None

    def claim_due_deliveries(
        self,
        now: datetime,
        *,
        holder_id: str,
        lease_seconds: int = 60,
        limit: int = 50,
    ) -> list[WebhookDelivery]:
        self._begin_write()
        now_iso = now.isoformat()
        exp_iso = (now + timedelta(seconds=max(10, lease_seconds))).isoformat()
        suffix = self._dialect.lock_row_suffix()
        rows = self._conn.execute(
            f"""
            SELECT * FROM webhook_deliveries
            WHERE status IN ('PENDING', 'RETRYING')
              AND (next_retry_at IS NULL OR next_retry_at <= ?)
              AND (claimed_by IS NULL OR claim_expires_at IS NULL OR claim_expires_at <= ?)
              AND EXISTS (
                SELECT 1 FROM webhook_subscriptions ws
                WHERE ws.webhook_id = webhook_deliveries.webhook_id AND ws.active = 1
              )
            ORDER BY created_at ASC LIMIT ?{suffix}
            """,
            (now_iso, now_iso, limit),
        ).fetchall()
        claimed: list[WebhookDelivery] = []
        for r in rows:
            did = str(r["delivery_id"])
            upd = self._conn.execute(
                """
                UPDATE webhook_deliveries
                SET claimed_by = ?, claim_expires_at = ?
                WHERE delivery_id = ?
                  AND status IN ('PENDING', 'RETRYING')
                  AND (claimed_by IS NULL OR claim_expires_at IS NULL OR claim_expires_at <= ?)
                """,
                (holder_id, exp_iso, did, now_iso),
            )
            if upd.rowcount == 1:
                claimed.append(self._to_deliv(r))
        return claimed

    def list_due_deliveries(self, now: datetime, limit: int = 50) -> list[WebhookDelivery]:
        rows = self._conn.execute(
            """
            SELECT * FROM webhook_deliveries
            WHERE status IN ('PENDING', 'RETRYING')
              AND (next_retry_at IS NULL OR next_retry_at <= ?)
              AND EXISTS (
                SELECT 1 FROM webhook_subscriptions ws
                WHERE ws.webhook_id = webhook_deliveries.webhook_id AND ws.active = 1
              )
            ORDER BY created_at ASC LIMIT ?
            """,
            (now.isoformat(), limit),
        ).fetchall()
        return [self._to_deliv(r) for r in rows]

    def update_delivery(self, delivery: WebhookDelivery) -> None:
        self._begin_write()
        self._conn.execute(
            """
            UPDATE webhook_deliveries SET
              status = ?, attempt_count = ?, next_retry_at = ?,
              last_status_code = ?, last_error = ?, updated_at = ?,
              claimed_by = NULL, claim_expires_at = NULL
            WHERE delivery_id = ?
            """,
            (
                delivery.status,
                delivery.attempt_count,
                encode_datetime(delivery.next_retry_at),
                delivery.last_status_code,
                delivery.last_error,
                delivery.updated_at.isoformat(),
                delivery.delivery_id,
            ),
        )

    @staticmethod
    def _to_sub(row: RowMapping) -> WebhookSubscription:
        return WebhookSubscription(
            webhook_id=str(row["webhook_id"]),
            scope_id=str(row["scope_id"]) if row["scope_id"] is not None else None,
            url=str(row["url"]),
            secret_encrypted=str(row["secret_encrypted"]),
            events=json.loads(row["events_json"]),
            created_by=str(row["created_by"]),
            active=bool(row["active"]),
            created_at=decode_datetime(row["created_at"]),
        )

    @staticmethod
    def _to_deliv(row: RowMapping) -> WebhookDelivery:
        st_raw = row["status"]
        st: Literal["PENDING", "DELIVERED", "RETRYING", "DEAD_LETTER"] = (
            "DELIVERED"
            if st_raw == "DELIVERED"
            else ("RETRYING" if st_raw == "RETRYING" else ("DEAD_LETTER" if st_raw == "DEAD_LETTER" else "PENDING"))
        )
        return WebhookDelivery(
            delivery_id=str(row["delivery_id"]),
            webhook_id=str(row["webhook_id"]),
            event_id=int(row["event_id"]),
            event_uid=str(row["event_uid"]),
            status=st,
            attempt_count=int(row["attempt_count"]),
            next_retry_at=decode_datetime(row["next_retry_at"]),
            last_status_code=(int(row["last_status_code"]) if row["last_status_code"] is not None else None),
            last_error=str(row["last_error"]) if row["last_error"] is not None else None,
            payload_json=str(row["payload_json"]),
            created_at=datetime.fromisoformat(str(row["created_at"])),
            updated_at=datetime.fromisoformat(str(row["updated_at"])),
        )
