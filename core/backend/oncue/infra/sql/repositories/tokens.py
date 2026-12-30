"""API token, Bot scope grants, and Bot audit persistence."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Literal, cast

from oncue.domain.models import ApiToken, BotAuditLog, BotGrantStatus, BotKind, BotScopeGrant, SubjectType
from oncue.infra.sql.dialect import RowMapping
from oncue.infra.sql.repositories.base import SQLRepository, row_get
from oncue.infra.sql.repositories.mapping import decode_datetime, encode_datetime


class SQLTokenRepository(SQLRepository):
    def create(self, token: ApiToken) -> None:
        self._begin_write()
        self._conn.execute(
            """
            INSERT INTO api_tokens (
              token_id, token_type, user_id, name, token_prefix, token_hash,
              permissions_json, allowed_scope_ids_json, created_at, expires_at,
              revoked_at, last_used_at, bot_kind, organization_id,
              responsible_user_id, allow_direct_write, grant_version
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
                token.bot_kind,
                token.organization_id,
                token.responsible_user_id or token.user_id,
                1 if token.allow_direct_write else 0,
                token.grant_version,
            ),
        )

    def get_by_id(self, token_id: str) -> ApiToken | None:
        row = self._conn.execute("SELECT * FROM api_tokens WHERE token_id = ?", (token_id,)).fetchone()
        return self._to_token(row) if row else None

    def get_by_hash(self, token_hash: str) -> ApiToken | None:
        row = self._conn.execute("SELECT * FROM api_tokens WHERE token_hash = ?", (token_hash,)).fetchone()
        return self._to_token(row) if row else None

    def list_for_user(self, user_id: str) -> list[ApiToken]:
        rows = self._conn.execute(
            "SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC", (user_id,)
        ).fetchall()
        return [self._to_token(r) for r in rows]

    def list_for_organization(self, org_id: str) -> list[ApiToken]:
        rows = self._conn.execute(
            "SELECT * FROM api_tokens WHERE organization_id = ? ORDER BY created_at DESC",
            (org_id,),
        ).fetchall()
        return [self._to_token(r) for r in rows]

    def revoke(self, token_id: str, owner_user_id: str, revoked_at: datetime) -> bool:
        self._begin_write()
        cur = self._conn.execute(
            """
            UPDATE api_tokens
            SET revoked_at = ?, grant_version = grant_version + 1
            WHERE token_id = ? AND user_id = ? AND revoked_at IS NULL
            """,
            (revoked_at.isoformat(), token_id, owner_user_id),
        )
        return cur.rowcount > 0

    def revoke_by_id(self, token_id: str, revoked_at: datetime) -> bool:
        self._begin_write()
        cur = self._conn.execute(
            """
            UPDATE api_tokens
            SET revoked_at = ?, grant_version = grant_version + 1
            WHERE token_id = ? AND revoked_at IS NULL
            """,
            (revoked_at.isoformat(), token_id),
        )
        return cur.rowcount > 0

    def bump_grant_version(self, token_id: str) -> int:
        self._begin_write()
        self._conn.execute(
            "UPDATE api_tokens SET grant_version = grant_version + 1 WHERE token_id = ?",
            (token_id,),
        )
        row = self._conn.execute(
            "SELECT grant_version FROM api_tokens WHERE token_id = ?", (token_id,)
        ).fetchone()
        return int(row["grant_version"]) if row else 1

    def touch_last_used(self, token_id: str, used_at: datetime) -> None:
        self._begin_write()
        self._conn.execute(
            "UPDATE api_tokens SET last_used_at = ? WHERE token_id = ?",
            (used_at.isoformat(), token_id),
        )

    def save_grant(self, grant: BotScopeGrant) -> None:
        self._begin_write()
        now_iso = datetime.now(UTC).isoformat()
        self._upsert_row(
            "bot_scope_grants",
            {
                "grant_id": grant.grant_id,
                "token_id": grant.token_id,
                "scope_id": grant.scope_id,
                "status": grant.status,
                "permissions_json": json.dumps(sorted(grant.permissions)),
                "resource_owner_type": grant.resource_owner_type,
                "resource_owner_id": grant.resource_owner_id,
                "granted_by": grant.granted_by,
                "approved_by": grant.approved_by,
                "expires_at": encode_datetime(grant.expires_at),
                "grant_version": grant.grant_version,
                "created_at": encode_datetime(grant.created_at) or now_iso,
                "updated_at": encode_datetime(grant.updated_at) or now_iso,
                "revoked_at": encode_datetime(grant.revoked_at),
            },
            ("token_id", "scope_id"),
            exclude_update=("grant_id", "created_at"),
        )

    def get_grant(self, grant_id: str) -> BotScopeGrant | None:
        row = self._conn.execute("SELECT * FROM bot_scope_grants WHERE grant_id = ?", (grant_id,)).fetchone()
        return self._to_grant(row) if row else None

    def get_grant_by_token_scope(self, token_id: str, scope_id: str) -> BotScopeGrant | None:
        row = self._conn.execute(
            "SELECT * FROM bot_scope_grants WHERE token_id = ? AND scope_id = ?",
            (token_id, scope_id),
        ).fetchone()
        return self._to_grant(row) if row else None

    def list_grants_for_token(self, token_id: str) -> list[BotScopeGrant]:
        rows = self._conn.execute(
            "SELECT * FROM bot_scope_grants WHERE token_id = ? ORDER BY created_at ASC",
            (token_id,),
        ).fetchall()
        return [self._to_grant(r) for r in rows]

    def list_grants_for_scope(self, scope_id: str) -> list[BotScopeGrant]:
        rows = self._conn.execute(
            "SELECT * FROM bot_scope_grants WHERE scope_id = ? ORDER BY created_at ASC",
            (scope_id,),
        ).fetchall()
        return [self._to_grant(r) for r in rows]

    def update_allowed_scopes(self, token_id: str, allowed_scope_ids: frozenset[str] | None) -> None:
        self._begin_write()
        raw_scopes = (
            json.dumps(sorted(allowed_scope_ids)) if allowed_scope_ids is not None else None
        )
        self._conn.execute(
            "UPDATE api_tokens SET allowed_scope_ids_json = ? WHERE token_id = ?",
            (raw_scopes, token_id),
        )

    def revoke_grants_for_scope(self, scope_id: str, revoked_at: datetime) -> list[str]:
        self._begin_write()
        rows = self._conn.execute(
            "SELECT DISTINCT token_id FROM bot_scope_grants WHERE scope_id = ? AND status != 'revoked'",
            (scope_id,),
        ).fetchall()
        token_ids = [str(r["token_id"]) for r in rows]
        if token_ids:
            self._conn.execute(
                """
                UPDATE bot_scope_grants
                SET status = 'revoked', revoked_at = ?, updated_at = ?, grant_version = grant_version + 1
                WHERE scope_id = ? AND status != 'revoked'
                """,
                (revoked_at.isoformat(), revoked_at.isoformat(), scope_id),
            )
            placeholders = ",".join("?" for _ in token_ids)
            self._conn.execute(
                f"UPDATE api_tokens SET grant_version = grant_version + 1 WHERE token_id IN ({placeholders})",
                tuple(token_ids),
            )
        return token_ids

    def revoke_grants_for_org_user(self, org_id: str, user_id: str, revoked_at: datetime) -> list[str]:
        self._begin_write()
        now_iso = revoked_at.isoformat()
        rows = self._conn.execute(
            """
            SELECT DISTINCT g.token_id
            FROM bot_scope_grants g
            JOIN api_tokens t ON t.token_id = g.token_id
            JOIN scopes s ON s.scope_id = g.scope_id
            WHERE s.organization_id = ?
              AND g.status != 'revoked'
              AND (t.user_id = ? OR t.responsible_user_id = ?)
            """,
            (org_id, user_id, user_id),
        ).fetchall()
        token_ids = [str(r["token_id"]) for r in rows]
        for tid in token_ids:
            self._conn.execute(
                """
                UPDATE bot_scope_grants
                SET status = 'revoked', revoked_at = ?, updated_at = ?, grant_version = grant_version + 1
                WHERE token_id = ?
                  AND scope_id IN (SELECT scope_id FROM scopes WHERE organization_id = ?)
                  AND status != 'revoked'
                """,
                (now_iso, now_iso, tid, org_id),
            )
            self.bump_grant_version(tid)
        # Also revoke org Bot tokens whose responsible user was removed from the org.
        org_tok_rows = self._conn.execute(
            """
            SELECT token_id FROM api_tokens
            WHERE organization_id = ? AND bot_kind = 'organization'
              AND (user_id = ? OR responsible_user_id = ?)
              AND revoked_at IS NULL
            """,
            (org_id, user_id, user_id),
        ).fetchall()
        for r in org_tok_rows:
            tid = str(r["token_id"])
            if tid not in token_ids:
                token_ids.append(tid)
            self._conn.execute(
                "UPDATE api_tokens SET revoked_at = ?, grant_version = grant_version + 1 WHERE token_id = ?",
                (now_iso, tid),
            )
        return token_ids

    def append_bot_audit(self, log: BotAuditLog) -> None:
        self._begin_write()
        created = encode_datetime(log.created_at) or datetime.now(UTC).isoformat()
        self._conn.execute(
            """
            INSERT INTO bot_audit_logs (
              log_id, token_id, bot_kind, org_id, scope_id, actor_user_id,
              action, target_id, grant_version, decision, summary, meta_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                log.log_id,
                log.token_id,
                log.bot_kind,
                log.org_id,
                log.scope_id,
                log.actor_user_id,
                log.action,
                log.target_id,
                log.grant_version,
                log.decision,
                log.summary,
                json.dumps(log.meta, ensure_ascii=False, default=str),
                created,
            ),
        )

    def list_bot_audits(
        self,
        *,
        token_id: str | None = None,
        org_id: str | None = None,
        scope_id: str | None = None,
        limit: int = 50,
    ) -> list[BotAuditLog]:
        clauses: list[str] = []
        params: list[object] = []
        if token_id:
            clauses.append("token_id = ?")
            params.append(token_id)
        if org_id:
            clauses.append("org_id = ?")
            params.append(org_id)
        if scope_id:
            clauses.append("scope_id = ?")
            params.append(scope_id)
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(max(1, min(200, limit)))
        rows = self._conn.execute(
            f"SELECT * FROM bot_audit_logs {where_sql} ORDER BY created_at DESC LIMIT ?",
            tuple(params),
        ).fetchall()
        return [
            BotAuditLog(
                log_id=str(r["log_id"]),
                token_id=str(r["token_id"]),
                bot_kind=cast(BotKind, str(r["bot_kind"])),
                org_id=str(r["org_id"]) if r["org_id"] is not None else None,
                scope_id=str(r["scope_id"]) if r["scope_id"] is not None else None,
                actor_user_id=str(r["actor_user_id"]) if r["actor_user_id"] is not None else None,
                action=str(r["action"]),
                target_id=str(r["target_id"]) if r["target_id"] is not None else None,
                grant_version=int(r["grant_version"] or 1),
                decision=cast(Literal["allowed", "denied"], str(r["decision"])),
                summary=str(r["summary"]),
                meta=json.loads(r["meta_json"] or "{}"),
                created_at=decode_datetime(r["created_at"]),
            )
            for r in rows
        ]

    @staticmethod
    def _to_token(row: RowMapping) -> ApiToken:
        keys = set(row.keys())
        allowed_raw = row["allowed_scope_ids_json"]
        token_type_val: Literal["pat", "bot"] = "bot" if row["token_type"] == "bot" else "pat"
        raw_bk = row_get(row, keys, "bot_kind")
        bot_kind = cast(BotKind, str(raw_bk)) if raw_bk in {"personal", "workspace", "organization"} else None
        org_id = row_get(row, keys, "organization_id")
        resp_uid = row_get(row, keys, "responsible_user_id")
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
            bot_kind=bot_kind,
            organization_id=str(org_id) if org_id is not None else None,
            responsible_user_id=str(resp_uid) if resp_uid is not None else None,
            allow_direct_write=bool(row_get(row, keys, "allow_direct_write", False)),
            grant_version=int(row_get(row, keys, "grant_version", 1) or 1),
        )

    @staticmethod
    def _to_grant(row: RowMapping) -> BotScopeGrant:
        return BotScopeGrant(
            grant_id=str(row["grant_id"]),
            token_id=str(row["token_id"]),
            scope_id=str(row["scope_id"]),
            status=cast(BotGrantStatus, str(row["status"])),
            permissions=frozenset(json.loads(row["permissions_json"] or "[]")),
            resource_owner_type=cast(SubjectType, str(row["resource_owner_type"])),
            resource_owner_id=str(row["resource_owner_id"]),
            granted_by=str(row["granted_by"]),
            approved_by=str(row["approved_by"]) if row["approved_by"] is not None else None,
            expires_at=decode_datetime(row["expires_at"]),
            grant_version=int(row["grant_version"] or 1),
            created_at=decode_datetime(row["created_at"]),
            updated_at=decode_datetime(row["updated_at"]),
            revoked_at=decode_datetime(row["revoked_at"]),
        )
