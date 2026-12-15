"""Users, preferences, model configuration and sign-in sessions."""

from __future__ import annotations

import json
from collections.abc import Sequence
from datetime import datetime

from oncue.domain.models import AuthSession, LLMConfigRecord, User, UserPreferences, WorkPreset
from oncue.infra.sql.dialect import escape_like_pattern
from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_datetime, encode_datetime, user_from_row


class SQLUserRepository(SQLRepository):
    def get_by_id(self, user_id: str) -> User | None:
        row = self._conn.execute("SELECT * FROM users WHERE user_id = ?", (user_id,)).fetchone()
        return user_from_row(row) if row else None

    def get_by_ids(self, user_ids: Sequence[str]) -> dict[str, User]:
        unique_ids = list(dict.fromkeys(uid for uid in user_ids if uid))
        if not unique_ids:
            return {}
        out: dict[str, User] = {}
        for start in range(0, len(unique_ids), 500):
            chunk = unique_ids[start : start + 500]
            placeholders = ", ".join("?" for _ in chunk)
            rows = self._conn.execute(
                f"SELECT * FROM users WHERE user_id IN ({placeholders})",
                tuple(chunk),
            ).fetchall()
            for row in rows:
                user = user_from_row(row)
                out[user.user_id] = user
        return out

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
            return [user_from_row(r) for r in rows]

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
        return [user_from_row(r) for r in rows]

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
                encode_datetime(user.created_at) or "",
                1 if user.is_instance_admin else 0,
                1 if user.is_disabled else 0,
                encode_datetime(user.email_verified_at),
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
