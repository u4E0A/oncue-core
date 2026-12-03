"""Multi-dialect SQL UnitOfWork and Repository implementations (SQLite, PostgreSQL, MySQL)."""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal, cast

from oncue.domain.errors import VersionConflictError
from oncue.domain.models import (
    AdminAuditLog,
    ApiToken,
    AuthSession,
    CanonicalFact,
    DomainEvent,
    EmailVerificationTokenRecord,
    FederationBridge,
    InstanceSettings,
    InstanceStats,
    LLMConfigRecord,
    MemberStatus,
    MissingSlot,
    NotificationCategory,
    PendingNotification,
    PlanTier,
    PromptKey,
    PromptTemplateRecord,
    RebalanceStatus,
    RebalanceTransaction,
    RegistrationMode,
    Rigidity,
    Scope,
    ScopeGovernanceMode,
    ScopeGovernancePolicy,
    ScopeInvite,
    ScopeLink,
    ScopeMember,
    ScopeTier,
    SourceSpan,
    SubstantiveFieldDiff,
    TaskAttachment,
    TaskAuditEntry,
    TaskCard,
    TaskNegotiation,
    TaskNegotiationKind,
    TaskNegotiationLeaderDecision,
    TaskNegotiationParseSource,
    TaskNegotiationStance,
    TaskNegotiationStatus,
    TaskState,
    TimeBlock,
    TimeMode,
    User,
    UserNotification,
    UserPreferences,
    WebhookDelivery,
    WebhookSubscription,
    WorkPreset,
)
from oncue.infra.sql.dialect import (
    DBConnection,
    RowMapping,
    SQLDialect,
    escape_like_pattern,
)


def _dt_to_str(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt is not None else None


def _str_to_dt(val: str | None) -> datetime | None:
    if val is None:
        return None
    return datetime.fromisoformat(str(val))


def _fts_safe_query(raw: str) -> str:
    tokens = re.findall(r"[\w\u4e00-\u9fff]+", raw)
    if not tokens:
        return ""
    return " AND ".join(f'"{t}"*' for t in tokens[:6])


class _BaseRepo:
    def __init__(
        self,
        conn: DBConnection,
        begin_write: Callable[[], None],
        dialect: SQLDialect,
    ) -> None:
        self._conn = conn
        self._begin_write = begin_write
        self._dialect = dialect


class SQLUserRepository(_BaseRepo):
    def get_by_id(self, user_id: str) -> User | None:
        row = self._conn.execute("SELECT * FROM users WHERE user_id = ?", (user_id,)).fetchone()
        return self._to_user(row) if row else None

    def lock_user(self, user_id: str) -> None:
        self._begin_write()
        suffix = self._dialect.lock_row_suffix()
        self._conn.execute(f"SELECT user_id FROM users WHERE user_id = ?{suffix}", (user_id,)).fetchone()

    def get_by_username(self, username: str) -> User | None:
        row = self._conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
        return self._to_user(row) if row else None

    def get_by_email(self, email: str) -> User | None:
        row = self._conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        return self._to_user(row) if row else None

    def count_users(self) -> int:
        row = self._conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()
        return int(row["cnt"]) if row else 0

    def list_all(self) -> list[User]:
        rows = self._conn.execute("SELECT * FROM users ORDER BY created_at").fetchall()
        return [self._to_user(r) for r in rows]

    def search_users(self, query: str, *, limit: int = 10) -> list[User]:
        raw = query.strip()
        if not raw:
            return []
        starts_at = raw.startswith("@")
        clean = raw.lstrip("@").strip().lower()
        if not clean:
            return []
        last_ord = ord(clean[-1])
        prefix_hi = f"{clean[:-1]}{chr(last_ord + 1)}" if last_ord < 0x10FFFF else None

        if starts_at:
            if prefix_hi is not None:
                rows = self._conn.execute(
                    """
                    WITH hits AS (
                        SELECT user_id, 0 AS rk FROM users
                        WHERE is_disabled = 0 AND username = ?
                        UNION ALL
                        SELECT user_id, 1 AS rk FROM users
                        WHERE is_disabled = 0 AND username >= ? AND username < ?
                    )
                    SELECT u.* FROM (
                        SELECT user_id, MIN(rk) AS best_rk FROM hits GROUP BY user_id
                    ) h
                    JOIN users u ON u.user_id = h.user_id
                    ORDER BY h.best_rk ASC, u.username ASC, u.created_at ASC
                    LIMIT ?
                    """,
                    (clean, clean, prefix_hi, limit),
                ).fetchall()
            else:
                escaped = escape_like_pattern(clean)
                rows = self._conn.execute(
                    """
                    SELECT * FROM users
                    WHERE is_disabled = 0 AND LOWER(username) LIKE ? ESCAPE '!'
                    ORDER BY CASE WHEN username = ? THEN 0 ELSE 1 END, username ASC
                    LIMIT ?
                    """,
                    (f"{escaped}%", clean, limit),
                ).fetchall()
            return [self._to_user(r) for r in rows]

        escaped = escape_like_pattern(clean)
        name_like = f"%{escaped}%"
        if prefix_hi is not None:
            rows = self._conn.execute(
                """
                WITH hits AS (
                    SELECT user_id, 0 AS rk FROM users
                    WHERE is_disabled = 0 AND username = ?
                    UNION ALL
                    SELECT user_id, 1 AS rk FROM users
                    WHERE is_disabled = 0 AND email = ?
                    UNION ALL
                    SELECT user_id, 2 AS rk FROM users
                    WHERE is_disabled = 0 AND username >= ? AND username < ?
                    UNION ALL
                    SELECT user_id, 3 AS rk FROM users
                    WHERE is_disabled = 0 AND LOWER(display_name) LIKE ? ESCAPE '!'
                )
                SELECT u.* FROM (
                    SELECT user_id, MIN(rk) AS best_rk FROM hits GROUP BY user_id
                ) h
                JOIN users u ON u.user_id = h.user_id
                ORDER BY h.best_rk ASC, u.created_at ASC
                LIMIT ?
                """,
                (clean, clean, clean, prefix_hi, name_like, limit),
            ).fetchall()
        else:
            rows = self._conn.execute(
                """
                WITH hits AS (
                    SELECT user_id, 0 AS rk FROM users
                    WHERE is_disabled = 0 AND username = ?
                    UNION ALL
                    SELECT user_id, 1 AS rk FROM users
                    WHERE is_disabled = 0 AND email = ?
                    UNION ALL
                    SELECT user_id, 3 AS rk FROM users
                    WHERE is_disabled = 0 AND LOWER(display_name) LIKE ? ESCAPE '!'
                )
                SELECT u.* FROM (
                    SELECT user_id, MIN(rk) AS best_rk FROM hits GROUP BY user_id
                ) h
                JOIN users u ON u.user_id = h.user_id
                ORDER BY h.best_rk ASC, u.created_at ASC
                LIMIT ?
                """,
                (clean, clean, name_like, limit),
            ).fetchall()
        return [self._to_user(r) for r in rows]

    def save(self, user: User) -> None:
        self._begin_write()
        sql = self._dialect.upsert_sql(
            "users",
            (
                "user_id",
                "username",
                "email",
                "display_name",
                "password_hash",
                "platform_uids_json",
                "created_at",
                "is_instance_admin",
                "is_disabled",
                "email_verified_at",
                "plan_tier",
            ),
            ("user_id",),
            (
                "username",
                "email",
                "display_name",
                "password_hash",
                "platform_uids_json",
                "is_instance_admin",
                "is_disabled",
                "email_verified_at",
                "plan_tier",
            ),
        )
        self._conn.execute(
            sql,
            (
                user.user_id,
                user.username,
                user.email,
                user.display_name,
                user.password_hash or "",
                json.dumps(user.platform_uids, ensure_ascii=False),
                _dt_to_str(user.created_at) or "",
                1 if user.is_instance_admin else 0,
                1 if user.is_disabled else 0,
                _dt_to_str(user.email_verified_at),
                user.plan_tier,
            ),
        )

    def get_preferences(self, user_id: str) -> UserPreferences | None:
        row = self._conn.execute("SELECT * FROM user_preferences WHERE user_id = ?", (user_id,)).fetchone()
        if not row:
            return None
        return UserPreferences(
            user_id=str(row["user_id"]),
            work_preset=WorkPreset(row["work_preset"]),
            work_start_min=int(row["work_start_min"]),
            work_end_min=int(row["work_end_min"]),
            timezone=str(row["timezone"]),
            quiet_start_min=int(row["quiet_start_min"]) if row["quiet_start_min"] is not None else None,
            quiet_end_min=int(row["quiet_end_min"]) if row["quiet_end_min"] is not None else None,
            cooldown_minutes=int(row["cooldown_minutes"]),
            due_soon_minutes=int(row["due_soon_minutes"]),
        )

    def save_preferences(self, prefs: UserPreferences) -> None:
        self._begin_write()
        sql = self._dialect.upsert_sql(
            "user_preferences",
            (
                "user_id",
                "work_preset",
                "work_start_min",
                "work_end_min",
                "timezone",
                "quiet_start_min",
                "quiet_end_min",
                "cooldown_minutes",
                "due_soon_minutes",
            ),
            ("user_id",),
            (
                "work_preset",
                "work_start_min",
                "work_end_min",
                "timezone",
                "quiet_start_min",
                "quiet_end_min",
                "cooldown_minutes",
                "due_soon_minutes",
            ),
        )
        self._conn.execute(
            sql,
            (
                prefs.user_id,
                prefs.work_preset.value,
                prefs.work_start_min,
                prefs.work_end_min,
                prefs.timezone,
                prefs.quiet_start_min,
                prefs.quiet_end_min,
                prefs.cooldown_minutes,
                prefs.due_soon_minutes,
            ),
        )

    def get_llm_config(self, user_id: str | None) -> LLMConfigRecord | None:
        if user_id is None:
            return None
        row = self._conn.execute(
            "SELECT llm_config_encrypted FROM user_preferences WHERE user_id = ?", (user_id,)
        ).fetchone()
        if not row or not row["llm_config_encrypted"]:
            return None
        data = json.loads(row["llm_config_encrypted"])
        return LLMConfigRecord(
            user_id=user_id,
            base_url=data["base_url"],
            model=data["model"],
            api_key_encrypted=data["api_key_encrypted"],
            planning_model=data.get("planning_model"),
            negotiation_model=data.get("negotiation_model"),
            updated_at=_str_to_dt(data.get("updated_at")),
        )

    def save_llm_config(self, cfg: LLMConfigRecord) -> None:
        if cfg.user_id is None:
            return
        self._begin_write()
        payload = json.dumps(
            {
                "base_url": cfg.base_url,
                "model": cfg.model,
                "api_key_encrypted": cfg.api_key_encrypted,
                "planning_model": cfg.planning_model,
                "negotiation_model": cfg.negotiation_model,
                "updated_at": _dt_to_str(cfg.updated_at),
            },
            ensure_ascii=False,
        )
        sql = self._dialect.upsert_sql(
            "user_preferences",
            ("user_id", "llm_config_encrypted"),
            ("user_id",),
            ("llm_config_encrypted",),
        )
        self._conn.execute(sql, (cfg.user_id, payload))

    def delete_llm_config(self, user_id: str | None) -> None:
        if user_id is None:
            return
        self._begin_write()
        self._conn.execute("UPDATE user_preferences SET llm_config_encrypted = NULL WHERE user_id = ?", (user_id,))

    def create_session(
        self,
        session_id: str,
        user_id: str,
        token_hash: str,
        created_at: datetime,
        expires_at: datetime,
    ) -> None:
        self._begin_write()
        self._conn.execute(
            "INSERT INTO auth_sessions (session_id, user_id, token_hash, created_at, expires_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (session_id, user_id, token_hash, created_at.isoformat(), expires_at.isoformat()),
        )

    def get_session_info(self, token_hash: str, now: datetime) -> tuple[str, str] | None:
        row = self._conn.execute(
            "SELECT session_id, user_id, expires_at FROM auth_sessions WHERE token_hash = ?", (token_hash,)
        ).fetchone()
        if not row:
            return None
        exp = _str_to_dt(row["expires_at"])
        if exp is None or exp <= now:
            return None
        return (str(row["session_id"]), str(row["user_id"]))

    def list_sessions(self, user_id: str, now: datetime) -> list[AuthSession]:
        rows = self._conn.execute(
            "SELECT session_id, user_id, created_at, expires_at FROM auth_sessions "
            "WHERE user_id = ? ORDER BY created_at DESC",
            (user_id,),
        ).fetchall()
        out: list[AuthSession] = []
        for row in rows:
            created = _str_to_dt(row["created_at"]) or now
            exp = _str_to_dt(row["expires_at"])
            if exp is None or exp <= now:
                continue
            out.append(
                AuthSession(
                    session_id=str(row["session_id"]),
                    user_id=str(row["user_id"]),
                    created_at=created,
                    expires_at=exp,
                )
            )
        return out

    def delete_session(self, token_hash: str) -> None:
        self._begin_write()
        self._conn.execute("DELETE FROM auth_sessions WHERE token_hash = ?", (token_hash,))

    def delete_session_by_id(self, session_id: str, user_id: str) -> bool:
        self._begin_write()
        cur = self._conn.execute(
            "DELETE FROM auth_sessions WHERE session_id = ? AND user_id = ?",
            (session_id, user_id),
        )
        return cur.rowcount > 0

    def delete_other_sessions(self, user_id: str, keep_session_id: str) -> int:
        self._begin_write()
        cur = self._conn.execute(
            "DELETE FROM auth_sessions WHERE user_id = ? AND session_id != ?",
            (user_id, keep_session_id),
        )
        return int(cur.rowcount)

    def delete_all_sessions(self, user_id: str) -> int:
        self._begin_write()
        cur = self._conn.execute("DELETE FROM auth_sessions WHERE user_id = ?", (user_id,))
        return int(cur.rowcount)

    @staticmethod
    def _to_user(row: RowMapping) -> User:
        cols = set(row.keys())
        raw_tier = str(row["plan_tier"] or "free") if "plan_tier" in cols else "free"
        plan_tier: PlanTier = (
            "pro" if raw_tier == "pro" else ("unlimited" if raw_tier == "unlimited" else "free")
        )
        return User(
            user_id=str(row["user_id"]),
            username=str(row["username"]),
            email=str(row["email"]) if row["email"] is not None else None,
            display_name=str(row["display_name"]),
            password_hash=str(row["password_hash"]),
            platform_uids=json.loads(row["platform_uids_json"]),
            created_at=_str_to_dt(row["created_at"]),
            is_instance_admin=bool(row["is_instance_admin"]) if "is_instance_admin" in cols else False,
            is_disabled=bool(row["is_disabled"]) if "is_disabled" in cols else False,
            email_verified_at=(
                _str_to_dt(row["email_verified_at"]) if "email_verified_at" in cols else None
            ),
            plan_tier=plan_tier,
        )


class SQLTokenRepository(_BaseRepo):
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
                _dt_to_str(token.expires_at),
                _dt_to_str(token.revoked_at),
                _dt_to_str(token.last_used_at),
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
            expires_at=_str_to_dt(row["expires_at"]),
            revoked_at=_str_to_dt(row["revoked_at"]),
            last_used_at=_str_to_dt(row["last_used_at"]),
        )


class SQLScopeRepository(_BaseRepo):
    def get_scope(self, scope_id: str) -> Scope | None:
        row = self._conn.execute("SELECT * FROM scopes WHERE scope_id = ?", (scope_id,)).fetchone()
        return self._to_scope(row) if row else None

    def lock_scope(self, scope_id: str) -> None:
        self._begin_write()
        suffix = self._dialect.lock_row_suffix()
        self._conn.execute(f"SELECT scope_id FROM scopes WHERE scope_id = ?{suffix}", (scope_id,)).fetchone()

    def save_scope(self, scope: Scope) -> None:
        self._begin_write()
        sql = self._dialect.upsert_sql(
            "scopes",
            (
                "scope_id",
                "parent_scope_id",
                "name",
                "accent_color",
                "liaison_user_id",
                "default_work_preset",
                "default_work_start_min",
                "default_work_end_min",
                "governance_mode",
                "allow_subordinate_direct_decline",
                "allow_member_assign_others",
                "allow_subordinate_cancel_superior_task",
                "version",
                "extensions_json",
                "created_at",
            ),
            ("scope_id",),
            (
                "parent_scope_id",
                "name",
                "accent_color",
                "liaison_user_id",
                "default_work_preset",
                "default_work_start_min",
                "default_work_end_min",
                "governance_mode",
                "allow_subordinate_direct_decline",
                "allow_member_assign_others",
                "allow_subordinate_cancel_superior_task",
                "version",
                "extensions_json",
            ),
        )
        self._conn.execute(
            sql,
            (
                scope.scope_id,
                scope.parent_scope_id,
                scope.name,
                scope.accent_color,
                scope.liaison_user_id,
                scope.default_work_preset.value,
                scope.default_work_start_min,
                scope.default_work_end_min,
                scope.governance.mode,
                1 if scope.governance.allow_subordinate_direct_decline else 0,
                1 if scope.governance.allow_member_assign_others else 0,
                1 if scope.governance.allow_subordinate_cancel_superior_task else 0,
                scope.version,
                json.dumps(scope.extensions, ensure_ascii=False),
                _dt_to_str(scope.created_at) or "",
            ),
        )

    def list_scopes_for_user(self, user_id: str) -> list[Scope]:
        rows = self._conn.execute(
            """
            SELECT s.* FROM scopes s
            JOIN scope_members m ON s.scope_id = m.scope_id
            WHERE m.user_id = ?
            ORDER BY s.created_at
            """,
            (user_id,),
        ).fetchall()
        return [self._to_scope(r) for r in rows]

    def list_all_scopes(self) -> list[Scope]:
        rows = self._conn.execute("SELECT * FROM scopes ORDER BY created_at").fetchall()
        return [self._to_scope(r) for r in rows]

    def get_member(self, scope_id: str, user_id: str) -> ScopeMember | None:
        row = self._conn.execute(
            """
            SELECT sm.*, u.username AS username
            FROM scope_members sm
            LEFT JOIN users u ON u.user_id = sm.user_id
            WHERE sm.scope_id = ? AND sm.user_id = ?
            """,
            (scope_id, user_id),
        ).fetchone()
        return self._to_member(row) if row else None

    def list_members(self, scope_id: str) -> list[ScopeMember]:
        rows = self._conn.execute(
            """
            SELECT sm.*, u.username AS username
            FROM scope_members sm
            LEFT JOIN users u ON u.user_id = sm.user_id
            WHERE sm.scope_id = ?
            ORDER BY sm.display_name
            """,
            (scope_id,),
        ).fetchall()
        return [self._to_member(r) for r in rows]

    def save_member(self, member: ScopeMember) -> None:
        self._begin_write()
        sql = self._dialect.upsert_sql(
            "scope_members",
            ("scope_id", "user_id", "display_name", "unique_aliases_json", "status", "role"),
            ("scope_id", "user_id"),
            ("display_name", "unique_aliases_json", "status", "role"),
        )
        self._conn.execute(
            sql,
            (
                member.scope_id,
                member.user_id,
                member.display_name,
                json.dumps(member.unique_aliases, ensure_ascii=False),
                member.status.value,
                member.role,
            ),
        )

    def update_active_member_display_name(self, user_id: str, display_name: str) -> None:
        self._begin_write()
        self._conn.execute(
            "UPDATE scope_members SET display_name = ? WHERE user_id = ? AND status = 'ACTIVE'",
            (display_name, user_id),
        )

    def delete_member(self, scope_id: str, user_id: str) -> None:
        self._begin_write()
        self._conn.execute("DELETE FROM scope_members WHERE scope_id = ? AND user_id = ?", (scope_id, user_id))

    def save_invite(self, invite: ScopeInvite) -> None:
        self._begin_write()
        sql = self._dialect.upsert_sql(
            "scope_invites",
            (
                "invite_code_hash",
                "scope_id",
                "created_by",
                "shadow_user_id",
                "expires_at",
                "accepted_by_user_id",
                "accepted_at",
            ),
            ("invite_code_hash",),
            ("accepted_by_user_id", "accepted_at"),
        )
        self._conn.execute(
            sql,
            (
                invite.invite_code_hash,
                invite.scope_id,
                invite.created_by,
                invite.shadow_user_id,
                invite.expires_at.isoformat(),
                invite.accepted_by_user_id,
                _dt_to_str(invite.accepted_at),
            ),
        )

    def get_invite(self, invite_code_hash: str) -> ScopeInvite | None:
        row = self._conn.execute(
            "SELECT * FROM scope_invites WHERE invite_code_hash = ?", (invite_code_hash,)
        ).fetchone()
        if not row:
            return None
        return ScopeInvite(
            invite_code_hash=str(row["invite_code_hash"]),
            scope_id=str(row["scope_id"]),
            created_by=str(row["created_by"]),
            shadow_user_id=str(row["shadow_user_id"]) if row["shadow_user_id"] is not None else None,
            expires_at=datetime.fromisoformat(str(row["expires_at"])),
            accepted_by_user_id=(
                str(row["accepted_by_user_id"]) if row["accepted_by_user_id"] is not None else None
            ),
            accepted_at=_str_to_dt(row["accepted_at"]),
        )

    def save_link(self, link: ScopeLink) -> None:
        self._begin_write()
        sql = self._dialect.upsert_sql(
            "scope_links",
            ("source_scope_id", "target_scope_id", "tier"),
            ("source_scope_id", "target_scope_id"),
            ("tier",),
        )
        self._conn.execute(sql, (link.source_scope_id, link.target_scope_id, link.tier.value))

    def delete_link(self, source_scope_id: str, target_scope_id: str) -> bool:
        self._begin_write()
        cur = self._conn.execute(
            "DELETE FROM scope_links WHERE source_scope_id = ? AND target_scope_id = ?",
            (source_scope_id, target_scope_id),
        )
        return cur.rowcount > 0

    def list_links(self, scope_id: str) -> list[ScopeLink]:
        rows = self._conn.execute(
            "SELECT * FROM scope_links WHERE source_scope_id = ? OR target_scope_id = ?",
            (scope_id, scope_id),
        ).fetchall()
        return [
            ScopeLink(
                source_scope_id=str(r["source_scope_id"]),
                target_scope_id=str(r["target_scope_id"]),
                tier=ScopeTier(r["tier"]),
            )
            for r in rows
        ]

    def get_link(self, scope_a: str, scope_b: str) -> ScopeLink | None:
        row = self._conn.execute(
            """
            SELECT * FROM scope_links
            WHERE (source_scope_id = ? AND target_scope_id = ?)
               OR (source_scope_id = ? AND target_scope_id = ?)
            LIMIT 1
            """,
            (scope_a, scope_b, scope_b, scope_a),
        ).fetchone()
        if not row:
            return None
        return ScopeLink(
            source_scope_id=str(row["source_scope_id"]),
            target_scope_id=str(row["target_scope_id"]),
            tier=ScopeTier(row["tier"]),
        )

    @staticmethod
    def _to_scope(row: RowMapping) -> Scope:
        keys = set(row.keys())
        gov_mode_raw = str(row["governance_mode"]) if "governance_mode" in keys else "FLAT"
        gov_mode: ScopeGovernanceMode = "HIERARCHICAL" if gov_mode_raw == "HIERARCHICAL" else "FLAT"
        governance = ScopeGovernancePolicy(
            mode=gov_mode,
            allow_subordinate_direct_decline=bool(row["allow_subordinate_direct_decline"])
            if "allow_subordinate_direct_decline" in keys
            else True,
            allow_member_assign_others=bool(row["allow_member_assign_others"])
            if "allow_member_assign_others" in keys
            else True,
            allow_subordinate_cancel_superior_task=bool(row["allow_subordinate_cancel_superior_task"])
            if "allow_subordinate_cancel_superior_task" in keys
            else True,
        )
        return Scope(
            scope_id=str(row["scope_id"]),
            name=str(row["name"]),
            parent_scope_id=str(row["parent_scope_id"]) if row["parent_scope_id"] is not None else None,
            liaison_user_id=str(row["liaison_user_id"]),
            accent_color=str(row["accent_color"]),
            default_work_preset=WorkPreset(row["default_work_preset"]),
            default_work_start_min=int(row["default_work_start_min"]),
            default_work_end_min=int(row["default_work_end_min"]),
            version=int(row["version"]),
            extensions=json.loads(row["extensions_json"]),
            created_at=_str_to_dt(row["created_at"]),
            governance=governance,
        )

    @staticmethod
    def _to_member(row: RowMapping) -> ScopeMember:
        role_raw = row["role"]
        role_val: Literal["OWNER", "ADMIN", "MEMBER"] = (
            "OWNER" if role_raw == "OWNER" else ("ADMIN" if role_raw == "ADMIN" else "MEMBER")
        )
        keys = set(row.keys())
        return ScopeMember(
            scope_id=str(row["scope_id"]),
            user_id=str(row["user_id"]),
            display_name=str(row["display_name"]),
            unique_aliases=json.loads(row["unique_aliases_json"]),
            status=MemberStatus(row["status"]),
            role=role_val,
            username=(str(row["username"]) if row["username"] is not None else None)
            if "username" in keys
            else None,
        )


class SQLFactRepository(_BaseRepo):
    def get_fact(self, fact_id: str) -> CanonicalFact | None:
        row = self._conn.execute("SELECT * FROM canonical_facts WHERE fact_id = ?", (fact_id,)).fetchone()
        return self._to_fact(row) if row else None

    def list_facts_in_scope(self, scope_id: str, include_parent_scopes: list[str] | None = None) -> list[CanonicalFact]:
        sids = [scope_id, *(include_parent_scopes or [])]
        placeholders = ",".join("?" for _ in sids)
        rows = self._conn.execute(
            f"SELECT * FROM canonical_facts WHERE scope_id IN ({placeholders}) ORDER BY updated_at DESC",
            sids,
        ).fetchall()
        return [self._to_fact(r) for r in rows]

    def list_all_accessible_facts(self, scope_ids: list[str]) -> list[CanonicalFact]:
        if not scope_ids:
            return []
        placeholders = ",".join("?" for _ in scope_ids)
        rows = self._conn.execute(
            f"SELECT * FROM canonical_facts WHERE scope_id IN ({placeholders}) ORDER BY updated_at DESC",
            scope_ids,
        ).fetchall()
        return [self._to_fact(r) for r in rows]

    def save_fact(self, fact: CanonicalFact, expected_version: int | None = None) -> None:
        self._begin_write()
        if expected_version is None:
            self._conn.execute(
                """
                INSERT INTO canonical_facts (
                  fact_id, scope_id, label, definition, value, version, semantic_version, extensions_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    fact.fact_id,
                    fact.scope_id,
                    fact.label,
                    fact.definition,
                    fact.value,
                    fact.version,
                    fact.semantic_version,
                    json.dumps(fact.extensions, ensure_ascii=False),
                    _dt_to_str(fact.updated_at) or "",
                ),
            )
        else:
            cur = self._conn.execute(
                """
                UPDATE canonical_facts SET
                  label = ?, definition = ?, value = ?, version = ?, semantic_version = ?,
                  extensions_json = ?, updated_at = ?
                WHERE fact_id = ? AND version = ?
                """,
                (
                    fact.label,
                    fact.definition,
                    fact.value,
                    fact.version,
                    fact.semantic_version,
                    json.dumps(fact.extensions, ensure_ascii=False),
                    _dt_to_str(fact.updated_at) or "",
                    fact.fact_id,
                    expected_version,
                ),
            )
            if cur.rowcount == 0:
                latest = self.get_fact(fact.fact_id)
                raise VersionConflictError(
                    "项目资料已被其他人更新，请刷新后重试。",
                    meta={"current_version": latest.version if latest else None},
                )

    @staticmethod
    def _to_fact(row: RowMapping) -> CanonicalFact:
        return CanonicalFact(
            fact_id=str(row["fact_id"]),
            scope_id=str(row["scope_id"]),
            label=str(row["label"]),
            definition=str(row["definition"]),
            value=str(row["value"]),
            version=int(row["version"]),
            semantic_version=int(row["semantic_version"]),
            extensions=json.loads(row["extensions_json"]),
            updated_at=_str_to_dt(row["updated_at"]),
        )


class SQLTaskRepository(_BaseRepo):
    def get_task(self, task_id: str) -> TaskCard | None:
        row = self._conn.execute("SELECT * FROM tasks WHERE task_id = ?", (task_id,)).fetchone()
        return self._hydrate_task(row) if row else None

    def get_by_external_ref(self, system: str, external_id: str, scope_ids: list[str]) -> TaskCard | None:
        if not scope_ids:
            return None
        placeholders = ",".join("?" for _ in scope_ids)
        row = self._conn.execute(
            f"""
            SELECT t.* FROM tasks t
            JOIN task_external_refs r ON t.task_id = r.task_id
            WHERE r.system_name = ? AND r.external_id = ? AND r.scope_id IN ({placeholders})
            LIMIT 1
            """,
            [system, external_id, *scope_ids],
        ).fetchone()
        return self._hydrate_task(row) if row else None

    def list_tasks_in_scope(self, scope_id: str, *, include_done: bool = False) -> list[TaskCard]:
        sql = "SELECT * FROM tasks WHERE scope_id = ?"
        if not include_done:
            sql += " AND state != 'DONE'"
        sql += " ORDER BY COALESCE(due_at, '9999'), created_at"
        rows = self._conn.execute(sql, (scope_id,)).fetchall()
        return [self._hydrate_task(r) for r in rows]

    def list_tasks_for_assignee(self, user_id: str, *, include_done: bool = False) -> list[TaskCard]:
        sql = "SELECT * FROM tasks WHERE assignee_id = ?"
        if not include_done:
            sql += " AND state != 'DONE'"
        sql += " ORDER BY COALESCE(due_at, '9999'), created_at"
        rows = self._conn.execute(sql, (user_id,)).fetchall()
        return [self._hydrate_task(r) for r in rows]

    def list_due_soon_candidates(self, now: datetime, max_horizon_minutes: int = 1440) -> list[TaskCard]:
        rows = self._conn.execute(
            """
            SELECT * FROM tasks
            WHERE state IN ('READY', 'PENDING_CONFIRM')
              AND time_mode = 'EXACT'
              AND due_at IS NOT NULL
              AND assignee_id != 'UNASSIGNED'
            ORDER BY due_at ASC
            """
        ).fetchall()
        horizon = now + timedelta(minutes=max_horizon_minutes)
        candidates: list[TaskCard] = []
        for r in rows:
            task = self._hydrate_task(r)
            if task.due_at is None:
                continue
            due = task.due_at if task.due_at.tzinfo is not None else task.due_at.replace(tzinfo=now.tzinfo)
            if now < due <= horizon:
                candidates.append(task)
        return candidates

    def list_downstream_tasks(self, upstream_task_id: str, *, include_done: bool = False) -> list[TaskCard]:
        sql = """
            SELECT t.* FROM tasks t
            JOIN task_dependencies d ON t.task_id = d.task_id
            WHERE d.depends_on_task_id = ?
        """
        if not include_done:
            sql += " AND t.state != 'DONE'"
        rows = self._conn.execute(sql, (upstream_task_id,)).fetchall()
        return [self._hydrate_task(r) for r in rows]

    def list_tasks_referencing_fact(self, fact_id: str, *, include_done: bool = False) -> list[TaskCard]:
        sql = """
            SELECT t.* FROM tasks t
            JOIN task_fact_refs r ON t.task_id = r.task_id
            WHERE r.fact_id = ?
        """
        if not include_done:
            sql += " AND t.state != 'DONE'"
        rows = self._conn.execute(sql, (fact_id,)).fetchall()
        return [self._hydrate_task(r) for r in rows]

    def search_tasks(
        self,
        query: str,
        scope_ids: list[str],
        *,
        include_archive: bool = False,
        limit: int = 30,
    ) -> list[TaskCard]:
        if not scope_ids or not query.strip():
            return []
        placeholders = ",".join("?" for _ in scope_ids)
        state_clause = "" if include_archive else " AND t.state != 'DONE'"
        fts_q = _fts_safe_query(query)
        rows: list[RowMapping] = []
        if fts_q and self._dialect.supports_fts5:
            try:
                rows = self._conn.execute(
                    f"""
                    SELECT t.* FROM tasks t
                    JOIN tasks_fts f ON t.task_id = f.task_id
                    WHERE f.tasks_fts MATCH ? AND t.scope_id IN ({placeholders}){state_clause}
                    LIMIT ?
                    """,
                    [fts_q, *scope_ids, limit],
                ).fetchall()
            except Exception:
                rows = []
        if not rows:
            like = f"%{escape_like_pattern(query.strip().lower())}%"
            rows = self._conn.execute(
                f"""
                SELECT * FROM tasks t
                WHERE t.scope_id IN ({placeholders}){state_clause}
                  AND (
                    LOWER(t.title) LIKE ? ESCAPE '!'
                    OR LOWER(t.checklist_json) LIKE ? ESCAPE '!'
                    OR LOWER(COALESCE(t.deliverable, '')) LIKE ? ESCAPE '!'
                    OR LOWER(COALESCE(t.source_text, '')) LIKE ? ESCAPE '!'
                  )
                LIMIT ?
                """,
                [*scope_ids, like, like, like, like, limit],
            ).fetchall()
        return [self._hydrate_task(r) for r in rows]

    def create_task(self, task: TaskCard) -> None:
        self._begin_write()
        self._conn.execute(
            """
            INSERT INTO tasks (
              task_id, scope_id, creator_id, assignee_id, pending_handoff_to, state,
              title, checklist_json, deliverable, due_at, duration_minutes, time_mode,
              flex_window_end, rigidity, locked_fields_json, pending_diff_json,
              source_spans_json, source_text, missing_slots_json, contract_bridge_id,
              upstream_cancelled, last_notified_at, external_refs_json, extensions_json,
              version, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            self._task_params(task),
        )
        self._sync_relations(task)

    def update_task(self, task: TaskCard, expected_version: int) -> None:
        self._begin_write()
        cur = self._conn.execute(
            """
            UPDATE tasks SET
              scope_id = ?, creator_id = ?, assignee_id = ?, pending_handoff_to = ?, state = ?,
              title = ?, checklist_json = ?, deliverable = ?, due_at = ?, duration_minutes = ?,
              time_mode = ?, flex_window_end = ?, rigidity = ?, locked_fields_json = ?,
              pending_diff_json = ?, source_spans_json = ?, source_text = ?, missing_slots_json = ?,
              contract_bridge_id = ?, upstream_cancelled = ?, last_notified_at = ?,
              external_refs_json = ?, extensions_json = ?, version = ?, created_at = ?, updated_at = ?
            WHERE task_id = ? AND version = ?
            """,
            (*self._task_params(task)[1:], task.task_id, expected_version),
        )
        if cur.rowcount == 0:
            latest = self.get_task(task.task_id)
            raise VersionConflictError(
                "任务状态已被其他操作更新，请刷新后重试。",
                meta={
                    "current_version": latest.version if latest else None,
                    "current_etag": f'"v{latest.version}"' if latest else None,
                },
            )
        self._sync_relations(task)

    def touch_last_notified(self, task_id: str, notified_at: datetime) -> None:
        self._begin_write()
        self._conn.execute(
            "UPDATE tasks SET last_notified_at = ? WHERE task_id = ?",
            (notified_at.isoformat(), task_id),
        )

    def reassign_user_references(self, scope_id: str, from_user_id: str, to_user_id: str) -> int:
        self._begin_write()
        cur = self._conn.execute(
            "UPDATE tasks SET assignee_id = ? WHERE scope_id = ? AND assignee_id = ?",
            (to_user_id, scope_id, from_user_id),
        )
        return cur.rowcount

    def append_audit(self, entry: TaskAuditEntry) -> None:
        self._begin_write()
        self._conn.execute(
            "INSERT INTO task_events_audit (audit_id, task_id, actor_id, action, diff_json, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (
                entry.audit_id,
                entry.task_id,
                entry.actor_id,
                entry.action,
                json.dumps(entry.diff, ensure_ascii=False, default=str),
                entry.created_at.isoformat(),
            ),
        )

    def list_audits(self, task_id: str) -> list[TaskAuditEntry]:
        rows = self._conn.execute(
            "SELECT * FROM task_events_audit WHERE task_id = ? ORDER BY created_at DESC", (task_id,)
        ).fetchall()
        return [
            TaskAuditEntry(
                audit_id=str(r["audit_id"]),
                task_id=str(r["task_id"]),
                actor_id=str(r["actor_id"]) if r["actor_id"] is not None else None,
                action=str(r["action"]),
                diff=json.loads(r["diff_json"]),
                created_at=datetime.fromisoformat(str(r["created_at"])),
            )
            for r in rows
        ]

    def _sync_relations(self, task: TaskCard) -> None:
        self._conn.execute("DELETE FROM task_dependencies WHERE task_id = ?", (task.task_id,))
        dep_sql = self._dialect.insert_ignore_sql("task_dependencies", ("task_id", "depends_on_task_id"))
        for dep_id in task.depends_on:
            self._conn.execute(dep_sql, (task.task_id, dep_id))

        self._conn.execute("DELETE FROM task_fact_refs WHERE task_id = ?", (task.task_id,))
        fact_sql = self._dialect.insert_ignore_sql(
            "task_fact_refs", ("task_id", "fact_id", "ack_semantic_version")
        )
        for fid in task.fact_refs:
            ack_v = task.fact_ack_versions.get(fid, 0)
            self._conn.execute(fact_sql, (task.task_id, fid, ack_v))

        self._conn.execute("DELETE FROM task_external_refs WHERE task_id = ?", (task.task_id,))
        ext_sql = self._dialect.upsert_sql(
            "task_external_refs",
            ("system_name", "external_id", "scope_id", "task_id"),
            ("system_name", "external_id", "scope_id"),
            ("task_id",),
        )
        for sys_name, ext_id in task.external_refs.items():
            self._conn.execute(ext_sql, (sys_name, ext_id, task.scope_id, task.task_id))

        if self._dialect.supports_fts5:
            self._conn.execute("DELETE FROM tasks_fts WHERE task_id = ?", (task.task_id,))
            self._conn.execute(
                "INSERT INTO tasks_fts (task_id, scope_id, title, checklist_text, deliverable, source_text) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (
                    task.task_id,
                    task.scope_id,
                    task.title,
                    " ".join(task.checklist),
                    task.deliverable or "",
                    task.source_text or "",
                ),
            )

    def _hydrate_task(self, row: RowMapping) -> TaskCard:
        tid = str(row["task_id"])
        deps = [
            str(r["depends_on_task_id"])
            for r in self._conn.execute(
                "SELECT depends_on_task_id FROM task_dependencies WHERE task_id = ?", (tid,)
            ).fetchall()
        ]
        fact_rows = self._conn.execute(
            "SELECT fact_id, ack_semantic_version FROM task_fact_refs WHERE task_id = ?", (tid,)
        ).fetchall()
        fact_refs = [str(r["fact_id"]) for r in fact_rows]
        fact_ack = {str(r["fact_id"]): int(r["ack_semantic_version"]) for r in fact_rows}

        slots = [
            MissingSlot(
                slot_id=s["slot_id"],
                label=s["label"],
                requested=bool(s.get("requested", False)),
                requested_at=_str_to_dt(s.get("requested_at")),
            )
            for s in json.loads(row["missing_slots_json"])
        ]
        diffs = [
            SubstantiveFieldDiff(field_name=d["field_name"], before=d["before"], after=d["after"])
            for d in json.loads(row["pending_diff_json"])
        ]
        spans = [
            SourceSpan(
                span_id=sp["span_id"],
                start_char=sp["start_char"],
                end_char=sp["end_char"],
                excerpt=sp["excerpt"],
                speaker=sp.get("speaker"),
            )
            for sp in json.loads(row["source_spans_json"])
        ]

        return TaskCard(
            task_id=tid,
            scope_id=str(row["scope_id"]),
            creator_id=str(row["creator_id"]),
            assignee_id=str(row["assignee_id"]),
            pending_handoff_to=(
                str(row["pending_handoff_to"]) if row["pending_handoff_to"] is not None else None
            ),
            state=TaskState(row["state"]),
            title=str(row["title"]),
            checklist=json.loads(row["checklist_json"]),
            deliverable=str(row["deliverable"]) if row["deliverable"] is not None else None,
            due_at=_str_to_dt(row["due_at"]),
            duration_minutes=int(row["duration_minutes"]),
            time_mode=TimeMode(row["time_mode"]),
            flex_window_end=_str_to_dt(row["flex_window_end"]),
            rigidity=Rigidity(row["rigidity"]),
            depends_on=deps,
            fact_refs=fact_refs,
            fact_ack_versions=fact_ack,
            missing_slots=slots,
            locked_fields=set(json.loads(row["locked_fields_json"])),
            pending_diff=diffs,
            source_spans=spans,
            source_text=str(row["source_text"]) if row["source_text"] is not None else None,
            contract_bridge_id=(
                str(row["contract_bridge_id"]) if row["contract_bridge_id"] is not None else None
            ),
            upstream_cancelled=bool(row["upstream_cancelled"]),
            last_notified_at=_str_to_dt(row["last_notified_at"]),
            external_refs=json.loads(row["external_refs_json"]),
            extensions=json.loads(row["extensions_json"]),
            version=int(row["version"]),
            created_at=_str_to_dt(row["created_at"]),
            updated_at=_str_to_dt(row["updated_at"]),
        )

    @staticmethod
    def _task_params(task: TaskCard) -> tuple[Any, ...]:
        return (
            task.task_id,
            task.scope_id,
            task.creator_id,
            task.assignee_id,
            task.pending_handoff_to,
            task.state.value,
            task.title,
            json.dumps(task.checklist, ensure_ascii=False),
            task.deliverable,
            _dt_to_str(task.due_at),
            task.duration_minutes,
            task.time_mode.value,
            _dt_to_str(task.flex_window_end),
            task.rigidity.value,
            json.dumps(sorted(task.locked_fields)),
            json.dumps(
                [{"field_name": d.field_name, "before": d.before, "after": d.after} for d in task.pending_diff],
                ensure_ascii=False,
                default=str,
            ),
            json.dumps(
                [
                    {
                        "span_id": sp.span_id,
                        "start_char": sp.start_char,
                        "end_char": sp.end_char,
                        "excerpt": sp.excerpt,
                        "speaker": sp.speaker,
                    }
                    for sp in task.source_spans
                ],
                ensure_ascii=False,
            ),
            task.source_text,
            json.dumps(
                [
                    {
                        "slot_id": s.slot_id,
                        "label": s.label,
                        "requested": s.requested,
                        "requested_at": _dt_to_str(s.requested_at),
                    }
                    for s in task.missing_slots
                ],
                ensure_ascii=False,
            ),
            task.contract_bridge_id,
            1 if task.upstream_cancelled else 0,
            _dt_to_str(task.last_notified_at),
            json.dumps(task.external_refs, ensure_ascii=False),
            json.dumps(task.extensions, ensure_ascii=False),
            task.version,
            _dt_to_str(task.created_at) or "",
            _dt_to_str(task.updated_at) or "",
        )


class SQLAvailabilityRepository(_BaseRepo):
    def list_blocks_for_user(
        self,
        user_id: str,
        *,
        from_at: datetime | None = None,
        to_at: datetime | None = None,
    ) -> list[TimeBlock]:
        rows = self._conn.execute(
            "SELECT * FROM global_time_blocks WHERE user_id = ? ORDER BY start_at", (user_id,)
        ).fetchall()
        blocks: list[TimeBlock] = []
        for r in rows:
            s = datetime.fromisoformat(str(r["start_at"]))
            e = datetime.fromisoformat(str(r["end_at"]))
            if from_at is not None and e <= from_at:
                continue
            if to_at is not None and s >= to_at:
                continue
            src_type: Literal["task", "external_cal", "rebalance_hold"] = (
                "external_cal"
                if r["source_type"] == "external_cal"
                else ("rebalance_hold" if r["source_type"] == "rebalance_hold" else "task")
            )
            blocks.append(
                TimeBlock(
                    block_id=str(r["block_id"]),
                    user_id=str(r["user_id"]),
                    source_type=src_type,
                    source_id=str(r["source_id"]),
                    start_at=s,
                    end_at=e,
                    rigidity=Rigidity(r["rigidity"]),
                )
            )
        return blocks

    def upsert_task_block(self, block: TimeBlock) -> None:
        self._begin_write()
        sql = self._dialect.upsert_sql(
            "global_time_blocks",
            ("block_id", "user_id", "source_type", "source_id", "start_at", "end_at", "rigidity"),
            ("block_id",),
            ("user_id", "start_at", "end_at", "rigidity"),
        )
        self._conn.execute(
            sql,
            (
                block.block_id,
                block.user_id,
                block.source_type,
                block.source_id,
                block.start_at.isoformat(),
                block.end_at.isoformat(),
                block.rigidity.value,
            ),
        )

    def delete_blocks_by_source(self, source_type: str, source_id: str) -> None:
        self._begin_write()
        self._conn.execute(
            "DELETE FROM global_time_blocks WHERE source_type = ? AND source_id = ?",
            (source_type, source_id),
        )

    def replace_external_calendar_blocks(self, user_id: str, source_prefix: str, blocks: list[TimeBlock]) -> None:
        self._begin_write()
        self._conn.execute(
            "DELETE FROM global_time_blocks WHERE user_id = ? AND source_type = 'external_cal' "
            "AND source_id LIKE ? ESCAPE '!'",
            (user_id, f"{escape_like_pattern(source_prefix)}%"),
        )
        for blk in blocks:
            self.upsert_task_block(blk)

    def reassign_blocks_user(self, block_source_ids: list[str], from_user_id: str, to_user_id: str) -> None:
        if not block_source_ids:
            return
        self._begin_write()
        placeholders = ",".join("?" for _ in block_source_ids)
        self._conn.execute(
            f"UPDATE global_time_blocks SET user_id = ? WHERE user_id = ? AND source_id IN ({placeholders})",
            [to_user_id, from_user_id, *block_source_ids],
        )


class SQLRebalanceRepository(_BaseRepo):
    def get(self, rebalance_id: str) -> RebalanceTransaction | None:
        row = self._conn.execute(
            "SELECT * FROM rebalance_transactions WHERE rebalance_id = ?", (rebalance_id,)
        ).fetchone()
        return self._to_tx(row) if row else None

    def list_for_user(self, user_id: str) -> list[RebalanceTransaction]:
        rows = self._conn.execute(
            "SELECT * FROM rebalance_transactions "
            "WHERE user_id = ? AND status IN ('PENDING_USER', 'AWAITING_TEAM_A') ORDER BY created_at DESC",
            (user_id,),
        ).fetchall()
        return [self._to_tx(r) for r in rows]

    def list_awaiting_team_a_for_creator(self, creator_id: str) -> list[RebalanceTransaction]:
        rows = self._conn.execute(
            """
            SELECT r.* FROM rebalance_transactions r
            JOIN tasks t ON r.team_a_task_id = t.task_id
            WHERE r.status = 'AWAITING_TEAM_A' AND t.creator_id = ?
            ORDER BY r.created_at DESC
            """,
            (creator_id,),
        ).fetchall()
        return [self._to_tx(r) for r in rows]

    def save(self, tx: RebalanceTransaction, expected_version: int | None = None) -> None:
        self._begin_write()
        if expected_version is None:
            self._conn.execute(
                """
                INSERT INTO rebalance_transactions (
                  rebalance_id, user_id, team_a_task_id, team_b_scope_id, team_b_creator_id,
                  team_b_title, team_b_checklist_json, team_b_start_at, team_b_duration_minutes,
                  proposed_new_start_at, proposed_new_end_at, slack_summary, status,
                  attempt_count, last_rejection_reason, version, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    tx.rebalance_id,
                    tx.user_id,
                    tx.team_a_task_id,
                    tx.team_b_scope_id,
                    tx.team_b_creator_id,
                    tx.team_b_title,
                    json.dumps(tx.team_b_checklist, ensure_ascii=False),
                    tx.team_b_start_at.isoformat(),
                    tx.team_b_duration_minutes,
                    tx.proposed_new_start_at.isoformat(),
                    tx.proposed_new_end_at.isoformat(),
                    tx.slack_summary,
                    tx.status.value,
                    tx.attempt_count,
                    tx.last_rejection_reason,
                    tx.version,
                    _dt_to_str(tx.created_at) or "",
                    _dt_to_str(tx.updated_at) or "",
                ),
            )
        else:
            cur = self._conn.execute(
                """
                UPDATE rebalance_transactions SET
                  status = ?, attempt_count = ?, last_rejection_reason = ?,
                  proposed_new_start_at = ?, proposed_new_end_at = ?, slack_summary = ?,
                  version = ?, updated_at = ?
                WHERE rebalance_id = ? AND version = ?
                """,
                (
                    tx.status.value,
                    tx.attempt_count,
                    tx.last_rejection_reason,
                    tx.proposed_new_start_at.isoformat(),
                    tx.proposed_new_end_at.isoformat(),
                    tx.slack_summary,
                    tx.version,
                    _dt_to_str(tx.updated_at) or "",
                    tx.rebalance_id,
                    expected_version,
                ),
            )
            if cur.rowcount == 0:
                latest = self.get(tx.rebalance_id)
                raise VersionConflictError(
                    "跨团队协调状态已被他人修改，请刷新后重试。",
                    meta={"current_version": latest.version if latest else None},
                )

    @staticmethod
    def _to_tx(row: RowMapping) -> RebalanceTransaction:
        return RebalanceTransaction(
            rebalance_id=str(row["rebalance_id"]),
            user_id=str(row["user_id"]),
            team_a_task_id=str(row["team_a_task_id"]),
            team_b_scope_id=str(row["team_b_scope_id"]),
            team_b_creator_id=str(row["team_b_creator_id"]),
            team_b_title=str(row["team_b_title"]),
            team_b_checklist=json.loads(row["team_b_checklist_json"]),
            team_b_start_at=datetime.fromisoformat(str(row["team_b_start_at"])),
            team_b_duration_minutes=int(row["team_b_duration_minutes"]),
            proposed_new_start_at=datetime.fromisoformat(str(row["proposed_new_start_at"])),
            proposed_new_end_at=datetime.fromisoformat(str(row["proposed_new_end_at"])),
            slack_summary=str(row["slack_summary"]),
            status=RebalanceStatus(row["status"]),
            attempt_count=int(row["attempt_count"]),
            last_rejection_reason=(
                str(row["last_rejection_reason"]) if row["last_rejection_reason"] is not None else None
            ),
            version=int(row["version"]),
            created_at=_str_to_dt(row["created_at"]),
            updated_at=_str_to_dt(row["updated_at"]),
        )


class SQLTaskNegotiationRepository(_BaseRepo):
    def get(self, negotiation_id: str) -> TaskNegotiation | None:
        row = self._conn.execute(
            "SELECT * FROM task_negotiations WHERE negotiation_id = ?",
            (negotiation_id,),
        ).fetchone()
        return self._to_neg(row) if row else None

    def create(self, item: TaskNegotiation) -> None:
        self._begin_write()
        self._conn.execute(
            """
            INSERT INTO task_negotiations (
              negotiation_id, task_id, scope_id, initiator_id, recipient_id,
              kind, status, stance, raw_message, summary_for_recipient,
              proposed_changes_json, impact_summary_json, parse_source,
              leader_decision, leader_reply, decided_by, decided_at,
              created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                item.negotiation_id,
                item.task_id,
                item.scope_id,
                item.initiator_id,
                item.recipient_id,
                item.kind,
                item.status,
                item.stance,
                item.raw_message,
                item.summary_for_recipient,
                json.dumps(item.proposed_changes, ensure_ascii=False),
                json.dumps(item.impact_summary, ensure_ascii=False),
                item.parse_source,
                item.leader_decision,
                item.leader_reply,
                item.decided_by,
                _dt_to_str(item.decided_at),
                _dt_to_str(item.created_at) or "",
                _dt_to_str(item.updated_at) or "",
            ),
        )

    def update(self, item: TaskNegotiation) -> None:
        self._begin_write()
        self._conn.execute(
            """
            UPDATE task_negotiations SET
              status = ?,
              leader_decision = ?,
              leader_reply = ?,
              decided_by = ?,
              decided_at = ?,
              updated_at = ?
            WHERE negotiation_id = ?
            """,
            (
                item.status,
                item.leader_decision,
                item.leader_reply,
                item.decided_by,
                _dt_to_str(item.decided_at),
                _dt_to_str(item.updated_at) or "",
                item.negotiation_id,
            ),
        )

    def list_for_task(self, task_id: str) -> list[TaskNegotiation]:
        rows = self._conn.execute(
            """
            SELECT * FROM task_negotiations
            WHERE task_id = ?
            ORDER BY created_at DESC
            """,
            (task_id,),
        ).fetchall()
        return [self._to_neg(r) for r in rows]

    def list_open_inbox_for_user(self, user_id: str) -> list[TaskNegotiation]:
        rows = self._conn.execute(
            """
            SELECT * FROM task_negotiations
            WHERE recipient_id = ? AND status = 'OPEN'
            ORDER BY updated_at DESC
            """,
            (user_id,),
        ).fetchall()
        return [self._to_neg(r) for r in rows]

    def close_open_for_task(
        self,
        task_id: str,
        *,
        status: TaskNegotiationStatus,
        decision: TaskNegotiationLeaderDecision,
        actor_id: str | None,
        decided_at: datetime,
        kinds: tuple[str, ...] | None = None,
        initiator_id: str | None = None,
    ) -> int:
        self._begin_write()
        clauses = ["task_id = ?", "status = 'OPEN'"]
        params: list[Any] = [status, decision, actor_id, decided_at.isoformat(), decided_at.isoformat(), task_id]
        if kinds:
            placeholders = ",".join("?" for _ in kinds)
            clauses.append(f"kind IN ({placeholders})")
            params.extend(kinds)
        if initiator_id is not None:
            clauses.append("initiator_id = ?")
            params.append(initiator_id)
        where_sql = " AND ".join(clauses)
        cur = self._conn.execute(
            f"""
            UPDATE task_negotiations SET
              status = ?,
              leader_decision = ?,
              decided_by = ?,
              decided_at = ?,
              updated_at = ?
            WHERE {where_sql}
            """,
            tuple(params),
        )
        return int(cur.rowcount)

    @staticmethod
    def _to_neg(row: RowMapping) -> TaskNegotiation:
        return TaskNegotiation(
            negotiation_id=str(row["negotiation_id"]),
            task_id=str(row["task_id"]),
            scope_id=str(row["scope_id"]),
            initiator_id=str(row["initiator_id"]),
            recipient_id=str(row["recipient_id"]),
            kind=cast(TaskNegotiationKind, row["kind"]),
            status=cast(TaskNegotiationStatus, row["status"]),
            stance=cast(TaskNegotiationStance, row["stance"]),
            raw_message=str(row["raw_message"]),
            summary_for_recipient=str(row["summary_for_recipient"]),
            proposed_changes=json.loads(row["proposed_changes_json"]),
            impact_summary=json.loads(row["impact_summary_json"]),
            parse_source=cast(TaskNegotiationParseSource, row["parse_source"]),
            leader_decision=(
                cast(TaskNegotiationLeaderDecision, row["leader_decision"])
                if row["leader_decision"] is not None
                else None
            ),
            leader_reply=str(row["leader_reply"]),
            decided_by=str(row["decided_by"]) if row["decided_by"] is not None else None,
            decided_at=_str_to_dt(row["decided_at"]),
            created_at=_str_to_dt(row["created_at"]),
            updated_at=_str_to_dt(row["updated_at"]),
        )


class SQLEventRepository(_BaseRepo):
    def append_event(
        self,
        *,
        event_uid: str,
        event_type: str,
        occurred_at: datetime,
        scope_id: str | None,
        actor_id: str | None,
        target_user_ids: tuple[str, ...],
        payload: dict[str, Any],
    ) -> DomainEvent:
        self._begin_write()
        eid = self._dialect.insert_returning_id(
            self._conn,
            """
            INSERT INTO domain_events (
              event_uid, event_type, schema_version, occurred_at,
              scope_id, actor_id, target_user_ids_json, payload_json
            ) VALUES (?, ?, 1, ?, ?, ?, ?, ?)
            """,
            (
                event_uid,
                event_type,
                occurred_at.isoformat(),
                scope_id,
                actor_id,
                json.dumps(list(target_user_ids)),
                json.dumps(payload, ensure_ascii=False, default=str),
            ),
            id_column="event_id",
        )
        return DomainEvent(
            event_id=eid,
            event_uid=event_uid,
            event_type=event_type,
            schema_version=1,
            occurred_at=occurred_at,
            scope_id=scope_id,
            actor_id=actor_id,
            target_user_ids=target_user_ids,
            payload=payload,
        )

    def list_events_after(
        self,
        after_event_id: int,
        *,
        user_id: str | None = None,
        scope_id: str | None = None,
        limit: int = 200,
    ) -> list[DomainEvent]:
        rows = self._conn.execute(
            "SELECT * FROM domain_events WHERE event_id > ? ORDER BY event_id ASC LIMIT ?",
            (after_event_id, limit),
        ).fetchall()
        events: list[DomainEvent] = []
        for r in rows:
            targets = tuple(json.loads(r["target_user_ids_json"]))
            ev_scope = str(r["scope_id"]) if r["scope_id"] is not None else None
            if scope_id is not None and ev_scope != scope_id:
                continue
            if (
                user_id is not None
                and ev_scope
                and ev_scope.startswith("personal/")
                and ev_scope != f"personal/{user_id}"
            ):
                continue
            if (
                user_id is not None
                and targets
                and "*" not in targets
                and user_id not in targets
                and scope_id is None
                and r["actor_id"] != user_id
                and not ev_scope
            ):
                continue
            events.append(
                DomainEvent(
                    event_id=int(r["event_id"]),
                    event_uid=str(r["event_uid"]),
                    event_type=str(r["event_type"]),
                    schema_version=int(r["schema_version"]),
                    occurred_at=datetime.fromisoformat(str(r["occurred_at"])),
                    scope_id=ev_scope,
                    actor_id=str(r["actor_id"]) if r["actor_id"] is not None else None,
                    target_user_ids=targets,
                    payload=json.loads(r["payload_json"]),
                )
            )
        return events


class SQLNotificationRepository(_BaseRepo):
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
        created = _dt_to_str(item.created_at) or datetime.now(UTC).isoformat()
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
                _dt_to_str(item.read_at),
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
                    _dt_to_str(item.read_at),
                    _dt_to_str(item.created_at) or now_iso,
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
                action_target_id=(
                    str(r["action_target_id"]) if r["action_target_id"] is not None else None
                ),
                read_at=_str_to_dt(r["read_at"]),
                created_at=_str_to_dt(r["created_at"]),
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


class SQLWebhookRepository(_BaseRepo):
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
                _dt_to_str(sub.created_at) or "",
            ),
        )

    def get_subscription(self, webhook_id: str) -> WebhookSubscription | None:
        row = self._conn.execute("SELECT * FROM webhook_subscriptions WHERE webhook_id = ?", (webhook_id,)).fetchone()
        return self._to_sub(row) if row else None

    def list_subscriptions(self, scope_id: str | None = None) -> list[WebhookSubscription]:
        if scope_id is None:
            rows = self._conn.execute("SELECT * FROM webhook_subscriptions WHERE active = 1").fetchall()
        else:
            rows = self._conn.execute(
                "SELECT * FROM webhook_subscriptions WHERE active = 1 AND (scope_id IS NULL OR scope_id = ?)",
                (scope_id,),
            ).fetchall()
        return [self._to_sub(r) for r in rows]

    def delete_subscription(self, webhook_id: str) -> bool:
        self._begin_write()
        cur = self._conn.execute("DELETE FROM webhook_subscriptions WHERE webhook_id = ?", (webhook_id,))
        return cur.rowcount > 0

    def enqueue_delivery(self, delivery: WebhookDelivery) -> None:
        self._begin_write()
        self._conn.execute(
            """
            INSERT INTO webhook_deliveries (
              delivery_id, webhook_id, event_id, event_uid, status, attempt_count,
              next_retry_at, last_status_code, last_error, payload_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                delivery.delivery_id,
                delivery.webhook_id,
                delivery.event_id,
                delivery.event_uid,
                delivery.status,
                delivery.attempt_count,
                _dt_to_str(delivery.next_retry_at),
                delivery.last_status_code,
                delivery.last_error,
                delivery.payload_json,
                delivery.created_at.isoformat(),
                delivery.updated_at.isoformat(),
            ),
        )

    def list_deliveries(self, webhook_id: str, limit: int = 50) -> list[WebhookDelivery]:
        rows = self._conn.execute(
            "SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT ?",
            (webhook_id, limit),
        ).fetchall()
        return [self._to_deliv(r) for r in rows]

    def get_delivery(self, delivery_id: str) -> WebhookDelivery | None:
        row = self._conn.execute("SELECT * FROM webhook_deliveries WHERE delivery_id = ?", (delivery_id,)).fetchone()
        return self._to_deliv(row) if row else None

    def list_due_deliveries(self, now: datetime, limit: int = 50) -> list[WebhookDelivery]:
        rows = self._conn.execute(
            """
            SELECT * FROM webhook_deliveries
            WHERE status IN ('PENDING', 'RETRYING')
              AND (next_retry_at IS NULL OR next_retry_at <= ?)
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
              last_status_code = ?, last_error = ?, updated_at = ?
            WHERE delivery_id = ?
            """,
            (
                delivery.status,
                delivery.attempt_count,
                _dt_to_str(delivery.next_retry_at),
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
            created_at=_str_to_dt(row["created_at"]),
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
            next_retry_at=_str_to_dt(row["next_retry_at"]),
            last_status_code=(
                int(row["last_status_code"]) if row["last_status_code"] is not None else None
            ),
            last_error=str(row["last_error"]) if row["last_error"] is not None else None,
            payload_json=str(row["payload_json"]),
            created_at=datetime.fromisoformat(str(row["created_at"])),
            updated_at=datetime.fromisoformat(str(row["updated_at"])),
        )


class SQLBridgeRepository(_BaseRepo):
    def create_bridge(self, bridge: FederationBridge) -> None:
        self._begin_write()
        self._conn.execute(
            """
            INSERT INTO federation_bridges (
              bridge_id, scope_id, contract_task_id, bridge_token_hash,
              peer_endpoint_url, status, created_by, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                bridge.bridge_id,
                bridge.scope_id,
                bridge.contract_task_id,
                bridge.bridge_token_hash,
                bridge.peer_endpoint_url,
                bridge.status,
                bridge.created_by,
                _dt_to_str(bridge.created_at) or "",
            ),
        )

    def get_bridge(self, bridge_id: str) -> FederationBridge | None:
        row = self._conn.execute("SELECT * FROM federation_bridges WHERE bridge_id = ?", (bridge_id,)).fetchone()
        return self._to_bridge(row) if row else None

    def get_bridge_by_task(self, task_id: str) -> FederationBridge | None:
        row = self._conn.execute("SELECT * FROM federation_bridges WHERE contract_task_id = ?", (task_id,)).fetchone()
        return self._to_bridge(row) if row else None

    def list_bridges_for_scope(self, scope_id: str) -> list[FederationBridge]:
        rows = self._conn.execute(
            "SELECT * FROM federation_bridges WHERE scope_id = ? ORDER BY created_at DESC",
            (scope_id,),
        ).fetchall()
        return [self._to_bridge(r) for r in rows]

    def revoke_bridge(self, bridge_id: str) -> bool:
        self._begin_write()
        cur = self._conn.execute("UPDATE federation_bridges SET status = 'REVOKED' WHERE bridge_id = ?", (bridge_id,))
        return cur.rowcount > 0

    @staticmethod
    def _to_bridge(row: RowMapping) -> FederationBridge:
        st: Literal["ACTIVE", "REVOKED"] = "REVOKED" if row["status"] == "REVOKED" else "ACTIVE"
        return FederationBridge(
            bridge_id=str(row["bridge_id"]),
            scope_id=str(row["scope_id"]),
            contract_task_id=str(row["contract_task_id"]),
            bridge_token_hash=str(row["bridge_token_hash"]),
            peer_endpoint_url=(
                str(row["peer_endpoint_url"]) if row["peer_endpoint_url"] is not None else None
            ),
            status=st,
            created_by=str(row["created_by"]),
            created_at=_str_to_dt(row["created_at"]),
        )


class SQLIdempotencyRepository(_BaseRepo):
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
        exp = _str_to_dt(row["expires_at"])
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


class SQLAdminRepository(_BaseRepo):
    def get_settings(self) -> InstanceSettings:
        row = self._conn.execute("SELECT * FROM instance_settings WHERE singleton_id = 1").fetchone()
        if not row:
            return InstanceSettings()
        cols = set(row.keys())
        return InstanceSettings(
            registration_mode=cast(RegistrationMode, str(row["registration_mode"])),
            email_verification_required=bool(row["email_verification_required"]),
            smtp_host=str(row["smtp_host"] or ""),
            smtp_port=int(row["smtp_port"] or 587),
            smtp_username=str(row["smtp_username"] or ""),
            smtp_password_encrypted=str(row["smtp_password_encrypted"] or ""),
            smtp_from=str(row["smtp_from"] or ""),
            smtp_use_tls=bool(row["smtp_use_tls"]),
            public_base_url=str(row["public_base_url"] or ""),
            site_name=str(row["site_name"] or "OnCue") if "site_name" in cols else "OnCue",
            site_subtitle=(
                str(row["site_subtitle"] or "")
                if "site_subtitle" in cols
                else "团队协作与日程协调系统"
            ),
            announcement_banner=(
                str(row["announcement_banner"] or "") if "announcement_banner" in cols else ""
            ),
            footer_text=str(row["footer_text"] or "") if "footer_text" in cols else "",
            icp_number=str(row["icp_number"] or "") if "icp_number" in cols else "",
            icp_url=str(row["icp_url"] or "") if "icp_url" in cols else "",
            default_timezone=(
                str(row["default_timezone"] or "Asia/Shanghai")
                if "default_timezone" in cols
                else "Asia/Shanghai"
            ),
            llm_base_url=str(row["llm_base_url"] or "") if "llm_base_url" in cols else "",
            llm_model=str(row["llm_model"] or "") if "llm_model" in cols else "",
            llm_planning_model=str(row["llm_planning_model"] or "") if "llm_planning_model" in cols else "",
            llm_negotiation_model=str(row["llm_negotiation_model"] or "") if "llm_negotiation_model" in cols else "",
            llm_api_key_encrypted=str(row["llm_api_key_encrypted"] or "") if "llm_api_key_encrypted" in cols else "",
            allow_user_byok=bool(row["allow_user_byok"]) if "allow_user_byok" in cols else False,
            free_daily_ai_limit=int(row["free_daily_ai_limit"]) if "free_daily_ai_limit" in cols else 20,
            pro_daily_ai_limit=int(row["pro_daily_ai_limit"]) if "pro_daily_ai_limit" in cols else 200,
            updated_at=_str_to_dt(row["updated_at"]),
        )

    def save_settings(self, settings: InstanceSettings) -> None:
        self._begin_write()
        updated = _dt_to_str(settings.updated_at) or datetime.now(UTC).isoformat()
        update_cols = (
            "registration_mode",
            "email_verification_required",
            "smtp_host",
            "smtp_port",
            "smtp_username",
            "smtp_password_encrypted",
            "smtp_from",
            "smtp_use_tls",
            "public_base_url",
            "site_name",
            "site_subtitle",
            "announcement_banner",
            "footer_text",
            "icp_number",
            "icp_url",
            "default_timezone",
            "llm_base_url",
            "llm_model",
            "llm_planning_model",
            "llm_negotiation_model",
            "llm_api_key_encrypted",
            "allow_user_byok",
            "free_daily_ai_limit",
            "pro_daily_ai_limit",
            "updated_at",
        )
        sql = self._dialect.upsert_sql(
            "instance_settings",
            ("singleton_id", *update_cols),
            ("singleton_id",),
            update_cols,
        )
        self._conn.execute(
            sql,
            (
                1,
                settings.registration_mode,
                1 if settings.email_verification_required else 0,
                settings.smtp_host,
                settings.smtp_port,
                settings.smtp_username,
                settings.smtp_password_encrypted,
                settings.smtp_from,
                1 if settings.smtp_use_tls else 0,
                settings.public_base_url,
                settings.site_name,
                settings.site_subtitle,
                settings.announcement_banner,
                settings.footer_text,
                settings.icp_number,
                settings.icp_url,
                settings.default_timezone,
                settings.llm_base_url,
                settings.llm_model,
                settings.llm_planning_model,
                settings.llm_negotiation_model,
                settings.llm_api_key_encrypted,
                1 if settings.allow_user_byok else 0,
                settings.free_daily_ai_limit,
                settings.pro_daily_ai_limit,
                updated,
            ),
        )

    def create_admin_session(
        self,
        admin_session_id: str,
        user_id: str,
        token_hash: str,
        created_at: datetime,
        expires_at: datetime,
    ) -> None:
        self._begin_write()
        self._conn.execute(
            """
            INSERT INTO admin_sessions (admin_session_id, user_id, token_hash, created_at, expires_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (admin_session_id, user_id, token_hash, created_at.isoformat(), expires_at.isoformat()),
        )

    def get_admin_session_user_id(self, token_hash: str, now: datetime) -> str | None:
        row = self._conn.execute(
            """
            SELECT a.user_id, a.expires_at, u.is_instance_admin, u.is_disabled
            FROM admin_sessions a
            JOIN users u ON u.user_id = a.user_id
            WHERE a.token_hash = ?
            """,
            (token_hash,),
        ).fetchone()
        if not row:
            return None
        exp = _str_to_dt(row["expires_at"])
        if exp is None or exp <= now:
            return None
        if not bool(row["is_instance_admin"]) or bool(row["is_disabled"]):
            return None
        return str(row["user_id"])

    def delete_admin_session(self, token_hash: str) -> None:
        self._begin_write()
        self._conn.execute("DELETE FROM admin_sessions WHERE token_hash = ?", (token_hash,))

    def delete_admin_sessions_for_user(self, user_id: str) -> int:
        self._begin_write()
        cur = self._conn.execute("DELETE FROM admin_sessions WHERE user_id = ?", (user_id,))
        return int(cur.rowcount)

    def list_users_admin(
        self,
        *,
        query: str = "",
        status_filter: Literal["all", "active", "disabled", "unverified", "admin"] = "all",
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[User], int]:
        clauses: list[str] = []
        params: list[Any] = []
        if status_filter == "active":
            clauses.append("is_disabled = 0")
        elif status_filter == "disabled":
            clauses.append("is_disabled = 1")
        elif status_filter == "unverified":
            clauses.append("email_verified_at IS NULL")
        elif status_filter == "admin":
            clauses.append("is_instance_admin = 1")

        clean = query.strip().lstrip("@").lower()
        if clean:
            escaped = escape_like_pattern(clean)
            like = f"%{escaped}%"
            clauses.append(
                "(LOWER(username) LIKE ? ESCAPE '!' "
                "OR LOWER(display_name) LIKE ? ESCAPE '!' "
                "OR LOWER(COALESCE(email, '')) LIKE ? ESCAPE '!' "
                "OR user_id = ?)"
            )
            params.extend([like, like, like, query.strip()])

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        cnt_row = self._conn.execute(
            f"SELECT COUNT(*) AS cnt FROM users {where_sql}",
            tuple(params),
        ).fetchone()
        total = int(cnt_row["cnt"]) if cnt_row else 0
        rows = self._conn.execute(
            f"SELECT * FROM users {where_sql} ORDER BY created_at DESC LIMIT ? OFFSET ?",
            tuple([*params, limit, offset]),
        ).fetchall()
        return [SQLUserRepository._to_user(r) for r in rows], total

    def count_active_admins(self) -> int:
        row = self._conn.execute(
            "SELECT COUNT(*) AS cnt FROM users WHERE is_instance_admin = 1 AND is_disabled = 0"
        ).fetchone()
        return int(row["cnt"]) if row else 0

    def create_email_verification_token(self, record: EmailVerificationTokenRecord) -> None:
        self._begin_write()
        self._conn.execute(
            """
            INSERT INTO email_verification_tokens (
              token_id, user_id, email, token_hash, created_at, expires_at, consumed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                record.token_id,
                record.user_id,
                record.email,
                record.token_hash,
                record.created_at.isoformat(),
                record.expires_at.isoformat(),
                _dt_to_str(record.consumed_at),
            ),
        )

    def get_email_verification_token(self, token_hash: str) -> EmailVerificationTokenRecord | None:
        row = self._conn.execute(
            "SELECT * FROM email_verification_tokens WHERE token_hash = ?",
            (token_hash,),
        ).fetchone()
        if not row:
            return None
        return EmailVerificationTokenRecord(
            token_id=str(row["token_id"]),
            user_id=str(row["user_id"]),
            email=str(row["email"]),
            token_hash=str(row["token_hash"]),
            created_at=_str_to_dt(row["created_at"]) or datetime.now(UTC),
            expires_at=_str_to_dt(row["expires_at"]) or datetime.now(UTC),
            consumed_at=_str_to_dt(row["consumed_at"]),
        )

    def mark_email_verification_consumed(self, token_id: str, consumed_at: datetime) -> None:
        self._begin_write()
        self._conn.execute(
            "UPDATE email_verification_tokens SET consumed_at = ? WHERE token_id = ?",
            (consumed_at.isoformat(), token_id),
        )

    def invalidate_pending_email_tokens(self, user_id: str, consumed_at: datetime) -> None:
        self._begin_write()
        self._conn.execute(
            "UPDATE email_verification_tokens SET consumed_at = ? "
            "WHERE user_id = ? AND consumed_at IS NULL",
            (consumed_at.isoformat(), user_id),
        )

    def append_audit_log(self, log: AdminAuditLog) -> None:
        self._begin_write()
        created = _dt_to_str(log.created_at) or datetime.now(UTC).isoformat()
        self._conn.execute(
            """
            INSERT INTO admin_audit_logs (
              log_id, actor_user_id, actor_label, action, target_type, target_id,
              summary, meta_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                log.log_id,
                log.actor_user_id,
                log.actor_label,
                log.action,
                log.target_type,
                log.target_id,
                log.summary,
                json.dumps(log.meta, ensure_ascii=False),
                created,
            ),
        )

    def list_audit_logs(self, *, action: str | None = None, limit: int = 50) -> list[AdminAuditLog]:
        clean = (action or "").strip()
        if clean.endswith("."):
            escaped = escape_like_pattern(clean)
            rows = self._conn.execute(
                "SELECT * FROM admin_audit_logs WHERE action LIKE ? ESCAPE '!' "
                "ORDER BY created_at DESC LIMIT ?",
                (f"{escaped}%", limit),
            ).fetchall()
        elif clean:
            rows = self._conn.execute(
                "SELECT * FROM admin_audit_logs WHERE action = ? ORDER BY created_at DESC LIMIT ?",
                (clean, limit),
            ).fetchall()
        else:
            rows = self._conn.execute(
                "SELECT * FROM admin_audit_logs ORDER BY created_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [
            AdminAuditLog(
                log_id=str(r["log_id"]),
                actor_user_id=str(r["actor_user_id"]),
                actor_label=str(r["actor_label"]),
                action=str(r["action"]),
                target_type=str(r["target_type"]),
                target_id=str(r["target_id"]) if r["target_id"] is not None else None,
                summary=str(r["summary"]),
                meta=json.loads(r["meta_json"] or "{}"),
                created_at=_str_to_dt(r["created_at"]),
            )
            for r in rows
        ]

    def get_daily_ai_usage(self, user_id: str, usage_date: str) -> int:
        row = self._conn.execute(
            "SELECT call_count FROM ai_usage_daily WHERE user_id = ? AND usage_date = ?",
            (user_id, usage_date),
        ).fetchone()
        return int(row["call_count"]) if row else 0

    def increment_daily_ai_usage(
        self,
        user_id: str,
        usage_date: str,
        now: datetime,
        delta: int = 1,
    ) -> int:
        step = max(1, int(delta))
        self._begin_write()
        sql = self._dialect.upsert_sql(
            "ai_usage_daily",
            ("user_id", "usage_date", "call_count", "updated_at"),
            ("user_id", "usage_date"),
            ("call_count", "updated_at"),
            expr_overrides={
                "call_count": self._dialect.increment_column_expr("ai_usage_daily", "call_count")
            },
        )
        self._conn.execute(sql, (user_id, usage_date, step, now.isoformat()))
        row = self._conn.execute(
            "SELECT call_count FROM ai_usage_daily WHERE user_id = ? AND usage_date = ?",
            (user_id, usage_date),
        ).fetchone()
        return int(row["call_count"]) if row else 1

    def consume_daily_ai_usage_if_within_limit(
        self,
        user_id: str,
        usage_date: str,
        now: datetime,
        *,
        limit: int,
        delta: int = 1,
    ) -> tuple[bool, int]:
        step = max(1, int(delta))
        cap = max(0, int(limit))
        now_iso = now.isoformat()
        self._begin_write()
        seed_sql = self._dialect.insert_ignore_sql(
            "ai_usage_daily",
            ("user_id", "usage_date", "call_count", "updated_at"),
        )
        self._conn.execute(seed_sql, (user_id, usage_date, 0, now_iso))
        upd_cur = self._conn.execute(
            """
            UPDATE ai_usage_daily
            SET call_count = call_count + ?, updated_at = ?
            WHERE user_id = ? AND usage_date = ? AND call_count + ? <= ?
            """,
            (step, now_iso, user_id, usage_date, step, cap),
        )
        suffix = self._dialect.lock_row_suffix()
        row = self._conn.execute(
            f"SELECT call_count FROM ai_usage_daily WHERE user_id = ? AND usage_date = ?{suffix}",
            (user_id, usage_date),
        ).fetchone()
        current = int(row["call_count"]) if row else 0
        return (upd_cur.rowcount == 1, current)

    def collect_stats(self, now: datetime, db_path: Path | None = None) -> InstanceStats:
        now_iso = now.isoformat()
        u_row = self._conn.execute(
            """
            SELECT
              COUNT(*) AS total_users,
              COALESCE(SUM(CASE WHEN is_disabled = 0 THEN 1 ELSE 0 END), 0) AS active_users,
              COALESCE(SUM(CASE WHEN is_disabled = 1 THEN 1 ELSE 0 END), 0) AS disabled_users,
              COALESCE(SUM(CASE WHEN is_instance_admin = 1 THEN 1 ELSE 0 END), 0) AS admin_users,
              COALESCE(SUM(CASE WHEN email_verified_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS verified_email_users
            FROM users
            """
        ).fetchone()
        ses_row = self._conn.execute(
            "SELECT COUNT(*) AS cnt FROM auth_sessions WHERE expires_at > ?",
            (now_iso,),
        ).fetchone()
        adm_ses_row = self._conn.execute(
            "SELECT COUNT(*) AS cnt FROM admin_sessions WHERE expires_at > ?",
            (now_iso,),
        ).fetchone()
        sc_row = self._conn.execute("SELECT COUNT(*) AS cnt FROM scopes").fetchone()
        tsk_row = self._conn.execute("SELECT COUNT(*) AS cnt FROM tasks").fetchone()
        notif_row = self._conn.execute(
            "SELECT COUNT(*) AS cnt FROM pending_notifications "
            "WHERE dispatched_at IS NULL AND cancelled_at IS NULL"
        ).fetchone()

        size_bytes = self._dialect.query_db_size_bytes(self._conn, db_path)
        att_row = self._conn.execute(
            "SELECT COUNT(*) AS cnt, COALESCE(SUM(size_bytes), 0) AS total_bytes FROM task_attachments"
        ).fetchone()

        return InstanceStats(
            total_users=int(u_row["total_users"]) if u_row else 0,
            active_users=int(u_row["active_users"]) if u_row else 0,
            disabled_users=int(u_row["disabled_users"]) if u_row else 0,
            admin_users=int(u_row["admin_users"]) if u_row else 0,
            verified_email_users=int(u_row["verified_email_users"]) if u_row else 0,
            active_sessions=int(ses_row["cnt"]) if ses_row else 0,
            active_admin_sessions=int(adm_ses_row["cnt"]) if adm_ses_row else 0,
            total_scopes=int(sc_row["cnt"]) if sc_row else 0,
            total_tasks=int(tsk_row["cnt"]) if tsk_row else 0,
            pending_notifications=int(notif_row["cnt"]) if notif_row else 0,
            db_size_bytes=size_bytes,
            total_attachments=int(att_row["cnt"]) if att_row else 0,
            attachment_size_bytes=(
                int(att_row["total_bytes"]) if att_row and att_row["total_bytes"] is not None else 0
            ),
        )

    @staticmethod
    def _row_to_prompt_template(row: RowMapping) -> PromptTemplateRecord:
        return PromptTemplateRecord(
            prompt_key=cast(PromptKey, row["prompt_key"]),
            version=int(row["version"]),
            content=str(row["content"]),
            is_active=bool(row["is_active"]),
            change_note=str(row["change_note"] or ""),
            updated_by=str(row["updated_by"]) if row["updated_by"] is not None else None,
            created_at=_str_to_dt(row["created_at"]),
        )

    def get_active_prompt(self, prompt_key: PromptKey) -> PromptTemplateRecord | None:
        row = self._conn.execute(
            """
            SELECT * FROM prompt_templates
            WHERE prompt_key = ? AND is_active = 1
            ORDER BY version DESC LIMIT 1
            """,
            (prompt_key,),
        ).fetchone()
        return self._row_to_prompt_template(row) if row is not None else None

    def list_active_prompts(self) -> list[PromptTemplateRecord]:
        rows = self._conn.execute(
            "SELECT * FROM prompt_templates WHERE is_active = 1 ORDER BY prompt_key, version DESC"
        ).fetchall()
        return [self._row_to_prompt_template(r) for r in rows]

    def list_prompt_versions(self, prompt_key: PromptKey, *, limit: int = 20) -> list[PromptTemplateRecord]:
        rows = self._conn.execute(
            """
            SELECT * FROM prompt_templates
            WHERE prompt_key = ?
            ORDER BY version DESC
            LIMIT ?
            """,
            (prompt_key, limit),
        ).fetchall()
        return [self._row_to_prompt_template(r) for r in rows]

    def save_prompt_version(
        self,
        *,
        prompt_key: PromptKey,
        content: str,
        change_note: str,
        updated_by: str,
        created_at: datetime,
    ) -> PromptTemplateRecord:
        self._begin_write()
        row = self._conn.execute(
            "SELECT COALESCE(MAX(version), 0) AS max_ver FROM prompt_templates WHERE prompt_key = ?",
            (prompt_key,),
        ).fetchone()
        next_ver = (int(row["max_ver"]) if row is not None else 0) + 1
        self._conn.execute(
            "UPDATE prompt_templates SET is_active = 0 WHERE prompt_key = ? AND is_active = 1",
            (prompt_key,),
        )
        self._conn.execute(
            """
            INSERT INTO prompt_templates (prompt_key, version, content, is_active, change_note, updated_by, created_at)
            VALUES (?, ?, ?, 1, ?, ?, ?)
            """,
            (prompt_key, next_ver, content, change_note, updated_by, created_at.isoformat()),
        )
        return PromptTemplateRecord(
            prompt_key=prompt_key,
            version=next_ver,
            content=content,
            is_active=True,
            change_note=change_note,
            updated_by=updated_by,
            created_at=created_at,
        )

    def activate_prompt_version(self, prompt_key: PromptKey, version: int) -> PromptTemplateRecord | None:
        self._begin_write()
        target = self._conn.execute(
            "SELECT * FROM prompt_templates WHERE prompt_key = ? AND version = ?",
            (prompt_key, version),
        ).fetchone()
        if target is None:
            return None
        self._conn.execute(
            "UPDATE prompt_templates SET is_active = 0 WHERE prompt_key = ? AND is_active = 1",
            (prompt_key,),
        )
        self._conn.execute(
            "UPDATE prompt_templates SET is_active = 1 WHERE prompt_key = ? AND version = ?",
            (prompt_key, version),
        )
        refreshed = self._conn.execute(
            "SELECT * FROM prompt_templates WHERE prompt_key = ? AND version = ?",
            (prompt_key, version),
        ).fetchone()
        return self._row_to_prompt_template(refreshed) if refreshed is not None else None

    def deactivate_prompt_overrides(self, prompt_key: PromptKey) -> int:
        self._begin_write()
        cur = self._conn.execute(
            "UPDATE prompt_templates SET is_active = 0 WHERE prompt_key = ? AND is_active = 1",
            (prompt_key,),
        )
        return cur.rowcount


class SQLAttachmentRepository(_BaseRepo):
    def create(self, attachment: TaskAttachment) -> None:
        self._begin_write()
        created = _dt_to_str(attachment.created_at) or datetime.now(UTC).isoformat()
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
            created_at=_str_to_dt(row["created_at"]),
        )


class SQLUnitOfWork:
    def __init__(self, conn_factory: Callable[[], DBConnection], dialect: SQLDialect) -> None:
        self._conn_factory = conn_factory
        self._dialect = dialect
        self._conn: DBConnection | None = None
        self._in_tx = False

    def __enter__(self) -> SQLUnitOfWork:
        self._conn = self._conn_factory()
        self._in_tx = False
        self.users = SQLUserRepository(self._conn, self._ensure_write_tx, self._dialect)
        self.tokens = SQLTokenRepository(self._conn, self._ensure_write_tx, self._dialect)
        self.scopes = SQLScopeRepository(self._conn, self._ensure_write_tx, self._dialect)
        self.facts = SQLFactRepository(self._conn, self._ensure_write_tx, self._dialect)
        self.tasks = SQLTaskRepository(self._conn, self._ensure_write_tx, self._dialect)
        self.availability = SQLAvailabilityRepository(self._conn, self._ensure_write_tx, self._dialect)
        self.rebalances = SQLRebalanceRepository(self._conn, self._ensure_write_tx, self._dialect)
        self.negotiations = SQLTaskNegotiationRepository(self._conn, self._ensure_write_tx, self._dialect)
        self.events = SQLEventRepository(self._conn, self._ensure_write_tx, self._dialect)
        self.notifications = SQLNotificationRepository(self._conn, self._ensure_write_tx, self._dialect)
        self.webhooks = SQLWebhookRepository(self._conn, self._ensure_write_tx, self._dialect)
        self.bridges = SQLBridgeRepository(self._conn, self._ensure_write_tx, self._dialect)
        self.idempotency = SQLIdempotencyRepository(self._conn, self._ensure_write_tx, self._dialect)
        self.admin = SQLAdminRepository(self._conn, self._ensure_write_tx, self._dialect)
        self.attachments = SQLAttachmentRepository(self._conn, self._ensure_write_tx, self._dialect)
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        del exc_type, exc_val, exc_tb
        try:
            if self._in_tx:
                self.rollback()
            elif self._conn is not None and self._dialect.backend_id != "sqlite":
                self._conn.rollback()
        finally:
            if self._conn is not None:
                self._conn.close()
                self._conn = None

    def _ensure_write_tx(self) -> None:
        if self._conn is not None and not self._in_tx:
            self._dialect.begin_write(self._conn)
            self._in_tx = True

    def commit(self) -> None:
        if self._conn is not None and self._in_tx:
            self._dialect.commit_write(self._conn)
            self._in_tx = False

    def rollback(self) -> None:
        if self._conn is not None and self._in_tx:
            self._dialect.rollback_write(self._conn)
            self._in_tx = False
