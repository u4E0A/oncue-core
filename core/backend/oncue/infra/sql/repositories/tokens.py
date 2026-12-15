"""API token persistence and revocation."""

from __future__ import annotations

import json
from datetime import datetime
from typing import Literal

from oncue.domain.models import ApiToken
from oncue.infra.sql.dialect import RowMapping
from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_datetime, encode_datetime


class SQLTokenRepository(SQLRepository):
    def create(self, token: ApiToken) -> None:
        self._begin_write()
        self._conn.execute(
            """
            INSERT INTO api_tokens (
              token_id, token_type, user_id, name, token_prefix, token_hash,
              permissions_json, allowed_scope_ids_json, created_at, expires_at, revoked_at, last_used_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                token.token_id,
                token.token_type,
                token.user_id,
                token.name,
                token.token_prefix,
                token.token_hash,
                json.dumps(sorted(token.permissions)),
                json.dumps(sorted(token.allowed_scope_ids)) if token.allowed_scope_ids is not None else None,
                token.created_at.isoformat(),
                encode_datetime(token.expires_at),
                encode_datetime(token.revoked_at),
                encode_datetime(token.last_used_at),
            ),
        )

    def get_by_hash(self, token_hash: str) -> ApiToken | None:
        row = self._conn.execute("SELECT * FROM api_tokens WHERE token_hash = ?", (token_hash,)).fetchone()
        return self._to_token(row) if row else None

    def list_for_user(self, user_id: str) -> list[ApiToken]:
        rows = self._conn.execute(
            "SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC", (user_id,)
        ).fetchall()
        return [self._to_token(r) for r in rows]

    def revoke(self, token_id: str, owner_user_id: str, revoked_at: datetime) -> bool:
        self._begin_write()
        cur = self._conn.execute(
            "UPDATE api_tokens SET revoked_at = ? WHERE token_id = ? AND user_id = ? AND revoked_at IS NULL",
            (revoked_at.isoformat(), token_id, owner_user_id),
        )
        return cur.rowcount > 0

    def touch_last_used(self, token_id: str, used_at: datetime) -> None:
        self._begin_write()
        self._conn.execute(
            "UPDATE api_tokens SET last_used_at = ? WHERE token_id = ?",
            (used_at.isoformat(), token_id),
        )

    @staticmethod
    def _to_token(row: RowMapping) -> ApiToken:
        allowed_raw = row["allowed_scope_ids_json"]
        token_type_val: Literal["pat", "bot"] = "bot" if row["token_type"] == "bot" else "pat"
        return ApiToken(
            token_id=str(row["token_id"]),
            token_type=token_type_val,
            user_id=str(row["user_id"]) if row["user_id"] is not None else None,
            name=str(row["name"]),
            token_prefix=str(row["token_prefix"]),
            token_hash=str(row["token_hash"]),
            permissions=frozenset(json.loads(row["permissions_json"])),
            allowed_scope_ids=frozenset(json.loads(allowed_raw)) if allowed_raw is not None else None,
            created_at=datetime.fromisoformat(str(row["created_at"])),
            expires_at=decode_datetime(row["expires_at"]),
            revoked_at=decode_datetime(row["revoked_at"]),
            last_used_at=decode_datetime(row["last_used_at"]),
        )
