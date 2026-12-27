"""Users, preferences (including privacy settings), model configuration and sign-in sessions."""

from __future__ import annotations

import json
from collections.abc import Sequence
from datetime import datetime
from typing import cast

from oncue.domain.models import (
    AuthSession,
    DirectAddPolicy,
    LLMConfigRecord,
    SearchVisibility,
    User,
    UserPreferences,
    WorkPreset,
)
from oncue.infra.sql.dialect import escape_like_pattern
from oncue.infra.sql.repositories.base import SQLRepository, row_get
from oncue.infra.sql.repositories.mapping import decode_datetime, encode_datetime, user_from_row

_VALID_VISIBILITY = {"public", "exact_username", "shared_scope_only", "hidden"}
_VALID_DIRECT_ADD = {"anyone", "shared_scope_only", "confirm_always", "self_join_only"}


class SQLUserRepository(SQLRepository):
    def get_by_id(self, user_id: str) -> User | None:
        row = self._conn.execute("SELECT * FROM users WHERE user_id = ?", (user_id,)).fetchone()
        return user_from_row(row) if row else None

    def get_by_ids(self, user_ids: Sequence[str]) -> dict[str, User]:
        rows = self._fetchall_by_ids("SELECT * FROM users WHERE user_id IN ({placeholders})", user_ids)
        return {user.user_id: user for user in (user_from_row(r) for r in rows)}

    def lock_user(self, user_id: str) -> None:
        self._begin_write()
        suffix = self._dialect.lock_row_suffix()
        self._conn.execute(f"SELECT user_id FROM users WHERE user_id = ?{suffix}", (user_id,)).fetchone()

    def get_by_username(self, username: str) -> User | None:
        row = self._conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
        return user_from_row(row) if row else None

    def get_by_email(self, email: str) -> User | None:
        row = self._conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        return user_from_row(row) if row else None

    def count_users(self) -> int:
        row = self._conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()
        return int(row["cnt"]) if row else 0

    def list_all(self) -> list[User]:
        rows = self._conn.execute("SELECT * FROM users ORDER BY created_at").fetchall()
        return [user_from_row(r) for r in rows]

    def search_users(self, query: str, *, limit: int = 10) -> list[User]:
        """Candidate user lookup by exact username or display_name (never fuzzy email)."""
        clean = query.strip().lstrip("@").strip().lower()
        if not clean:
            return []
        escaped = escape_like_pattern(clean)
        name_like = f"%{escaped}%"
        rows = self._conn.execute(
            """
            SELECT u.* FROM users u
            WHERE u.is_disabled = 0
              AND (LOWER(u.username) = ? OR LOWER(u.display_name) LIKE ? ESCAPE '!')
            ORDER BY CASE WHEN LOWER(u.username) = ? THEN 0 ELSE 1 END, u.username ASC
            LIMIT ?
            """,
            (clean, name_like, clean, max(1, limit)),
        ).fetchall()
        return [user_from_row(r) for r in rows]

    def save(self, user: User) -> None:
        self._begin_write()
        self._upsert_row(
            "users",
            {
                "user_id": user.user_id,
                "username": user.username,
                "email": user.email,
                "display_name": user.display_name,
                "password_hash": user.password_hash or "",
                "platform_uids_json": json.dumps(user.platform_uids, ensure_ascii=False),
                "created_at": encode_datetime(user.created_at) or "",
                "is_instance_admin": 1 if user.is_instance_admin else 0,
                "is_disabled": 1 if user.is_disabled else 0,
                "email_verified_at": encode_datetime(user.email_verified_at),
            },
            ("user_id",),
        )

    def get_preferences(self, user_id: str) -> UserPreferences | None:
        row = self._conn.execute("SELECT * FROM user_preferences WHERE user_id = ?", (user_id,)).fetchone()
        if not row:
            return None
        cols = set(row.keys())
        raw_locale = row_get(row, cols, "locale", None)
        raw_vis = str(row_get(row, cols, "search_visibility", "exact_username") or "exact_username")
        raw_add = str(row_get(row, cols, "direct_add_policy", "confirm_always") or "confirm_always")
        search_vis = cast(SearchVisibility, raw_vis if raw_vis in _VALID_VISIBILITY else "exact_username")
        direct_add = cast(DirectAddPolicy, raw_add if raw_add in _VALID_DIRECT_ADD else "confirm_always")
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
            locale=str(raw_locale) if raw_locale else None,
            search_visibility=search_vis,
            direct_add_policy=direct_add,
        )

    def save_preferences(self, prefs: UserPreferences) -> None:
        self._begin_write()
        self._upsert_row(
            "user_preferences",
            {
                "user_id": prefs.user_id,
                "work_preset": prefs.work_preset.value,
                "work_start_min": prefs.work_start_min,
                "work_end_min": prefs.work_end_min,
                "timezone": prefs.timezone,
                "quiet_start_min": prefs.quiet_start_min,
                "quiet_end_min": prefs.quiet_end_min,
                "cooldown_minutes": prefs.cooldown_minutes,
                "due_soon_minutes": prefs.due_soon_minutes,
                "locale": prefs.locale,
                "search_visibility": prefs.search_visibility,
                "direct_add_policy": prefs.direct_add_policy,
            },
            ("user_id",),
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
            updated_at=decode_datetime(data.get("updated_at")),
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
                "updated_at": encode_datetime(cfg.updated_at),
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
        exp = decode_datetime(row["expires_at"])
        if exp is None or exp <= now:
            return None
        return (str(row["session_id"]), str(row["user_id"]))

    def get_session_by_id(self, session_id: str, now: datetime) -> AuthSession | None:
        row = self._conn.execute(
            "SELECT session_id, user_id, created_at, expires_at FROM auth_sessions WHERE session_id = ?",
            (session_id,),
        ).fetchone()
        if not row:
            return None
        exp = decode_datetime(row["expires_at"])
        if exp is None or exp <= now:
            return None
        return AuthSession(
            session_id=str(row["session_id"]),
            user_id=str(row["user_id"]),
            created_at=decode_datetime(row["created_at"]) or now,
            expires_at=exp,
        )

    def list_sessions(self, user_id: str, now: datetime) -> list[AuthSession]:
        rows = self._conn.execute(
            "SELECT session_id, user_id, created_at, expires_at FROM auth_sessions "
            "WHERE user_id = ? ORDER BY created_at DESC",
            (user_id,),
        ).fetchall()
        out: list[AuthSession] = []
        for row in rows:
            created = decode_datetime(row["created_at"]) or now
            exp = decode_datetime(row["expires_at"])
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
