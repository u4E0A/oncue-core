"""Request fingerprints and replayable responses."""

from __future__ import annotations

from datetime import datetime

from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_datetime


class SQLIdempotencyRepository(SQLRepository):
    def get(
        self, principal_key: str, method: str, path: str, idempotency_key: str, now: datetime
    ) -> tuple[str, int, str] | None:
        row = self._conn.execute(
            """
            SELECT request_sha256, response_status, response_body, expires_at
            FROM idempotency_keys
            WHERE principal_key = ? AND method = ? AND path = ? AND idempotency_key = ?
            """,
            (principal_key, method, path, idempotency_key),
        ).fetchone()
        if not row:
            return None
        exp = decode_datetime(row["expires_at"])
        if exp is None or exp <= now:
            return None
        return str(row["request_sha256"]), int(row["response_status"]), str(row["response_body"])

    def save(
        self,
        *,
        principal_key: str,
        method: str,
        path: str,
        idempotency_key: str,
        request_sha256: str,
        response_status: int,
        response_body: str,
        expires_at: datetime,
    ) -> None:
        self._begin_write()
        sql = self._dialect.upsert_sql(
            "idempotency_keys",
            (
                "principal_key",
                "method",
                "path",
                "idempotency_key",
                "request_sha256",
                "response_status",
                "response_body",
                "expires_at",
            ),
            ("principal_key", "method", "path", "idempotency_key"),
            ("request_sha256", "response_status", "response_body", "expires_at"),
        )
        self._conn.execute(
            sql,
            (
                principal_key,
                method,
                path,
                idempotency_key,
                request_sha256,
                response_status,
                response_body,
                expires_at.isoformat(),
            ),
        )
