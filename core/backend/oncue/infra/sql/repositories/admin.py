"""Instance settings, administration, usage accounting and prompt versions."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal, cast

from oncue.domain.models import (
    AdminAuditLog,
    EmailVerificationTokenRecord,
    InstanceSettings,
    InstanceStats,
    PasswordResetTokenRecord,
    PromptKey,
    PromptTemplateRecord,
    RegistrationMode,
    User,
)
from oncue.infra.sql.dialect import RowMapping, escape_like_pattern
from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_datetime, encode_datetime, user_from_row


class SQLAdminRepository(SQLRepository):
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
            site_subtitle=(str(row["site_subtitle"] or "") if "site_subtitle" in cols else "团队协作与日程协调系统"),
            announcement_banner=(str(row["announcement_banner"] or "") if "announcement_banner" in cols else ""),
            footer_text=str(row["footer_text"] or "") if "footer_text" in cols else "",
            icp_number=str(row["icp_number"] or "") if "icp_number" in cols else "",
            icp_url=str(row["icp_url"] or "") if "icp_url" in cols else "",
            default_timezone=(
                str(row["default_timezone"] or "Asia/Shanghai") if "default_timezone" in cols else "Asia/Shanghai"
            ),
            llm_base_url=str(row["llm_base_url"] or "") if "llm_base_url" in cols else "",
            llm_model=str(row["llm_model"] or "") if "llm_model" in cols else "",
            llm_planning_model=str(row["llm_planning_model"] or "") if "llm_planning_model" in cols else "",
            llm_negotiation_model=str(row["llm_negotiation_model"] or "") if "llm_negotiation_model" in cols else "",
            llm_api_key_encrypted=str(row["llm_api_key_encrypted"] or "") if "llm_api_key_encrypted" in cols else "",
            allow_user_byok=bool(row["allow_user_byok"]) if "allow_user_byok" in cols else False,
            free_daily_ai_limit=int(row["free_daily_ai_limit"]) if "free_daily_ai_limit" in cols else 20,
            pro_daily_ai_limit=int(row["pro_daily_ai_limit"]) if "pro_daily_ai_limit" in cols else 200,
            updated_at=decode_datetime(row["updated_at"]),
        )

    def save_settings(self, settings: InstanceSettings) -> None:
        self._begin_write()
        updated = encode_datetime(settings.updated_at) or datetime.now(UTC).isoformat()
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
        exp = decode_datetime(row["expires_at"])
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
        return [user_from_row(r) for r in rows], total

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
                encode_datetime(record.consumed_at),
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
            created_at=decode_datetime(row["created_at"]) or datetime.now(UTC),
            expires_at=decode_datetime(row["expires_at"]) or datetime.now(UTC),
            consumed_at=decode_datetime(row["consumed_at"]),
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
            "UPDATE email_verification_tokens SET consumed_at = ? WHERE user_id = ? AND consumed_at IS NULL",
            (consumed_at.isoformat(), user_id),
        )

    def create_password_reset_token(self, record: PasswordResetTokenRecord) -> None:
        self._begin_write()
        self._conn.execute(
            """
            INSERT INTO password_reset_tokens (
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
                encode_datetime(record.consumed_at),
            ),
        )

    def get_password_reset_token(self, token_hash: str) -> PasswordResetTokenRecord | None:
        row = self._conn.execute(
            "SELECT * FROM password_reset_tokens WHERE token_hash = ?",
            (token_hash,),
        ).fetchone()
        if not row:
            return None
        return PasswordResetTokenRecord(
            token_id=str(row["token_id"]),
            user_id=str(row["user_id"]),
            email=str(row["email"]),
            token_hash=str(row["token_hash"]),
            created_at=decode_datetime(row["created_at"]) or datetime.now(UTC),
            expires_at=decode_datetime(row["expires_at"]) or datetime.now(UTC),
            consumed_at=decode_datetime(row["consumed_at"]),
        )

    def mark_password_reset_consumed(self, token_id: str, consumed_at: datetime) -> None:
        self._begin_write()
        self._conn.execute(
            "UPDATE password_reset_tokens SET consumed_at = ? WHERE token_id = ?",
            (consumed_at.isoformat(), token_id),
        )

    def invalidate_pending_password_reset_tokens(self, user_id: str, consumed_at: datetime) -> None:
        self._begin_write()
        self._conn.execute(
            "UPDATE password_reset_tokens SET consumed_at = ? WHERE user_id = ? AND consumed_at IS NULL",
            (consumed_at.isoformat(), user_id),
        )

    def append_audit_log(self, log: AdminAuditLog) -> None:
        self._begin_write()
        created = encode_datetime(log.created_at) or datetime.now(UTC).isoformat()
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

    def list_audit_logs(
        self,
        *,
        action: str | None = None,
        query: str = "",
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[AdminAuditLog], int]:
        clauses: list[str] = []
        params: list[Any] = []
        clean = (action or "").strip()
        if clean.endswith("."):
            escaped = escape_like_pattern(clean)
            clauses.append("action LIKE ? ESCAPE '!'")
            params.append(f"{escaped}%")
        elif clean:
            clauses.append("action = ?")
            params.append(clean)

        clean_q = query.strip().lower()
        if clean_q:
            like = f"%{escape_like_pattern(clean_q)}%"
            clauses.append(
                "(LOWER(summary) LIKE ? ESCAPE '!' "
                "OR LOWER(actor_label) LIKE ? ESCAPE '!' "
                "OR LOWER(action) LIKE ? ESCAPE '!' "
                "OR LOWER(COALESCE(target_id, '')) LIKE ? ESCAPE '!')"
            )
            params.extend([like, like, like, like])

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        cnt_row = self._conn.execute(
            f"SELECT COUNT(*) AS cnt FROM admin_audit_logs {where_sql}",
            tuple(params),
        ).fetchone()
        total = int(cnt_row["cnt"]) if cnt_row else 0
        rows = self._conn.execute(
            f"SELECT * FROM admin_audit_logs {where_sql} ORDER BY created_at DESC LIMIT ? OFFSET ?",
            tuple([*params, limit, offset]),
        ).fetchall()
        items = [
            AdminAuditLog(
                log_id=str(r["log_id"]),
                actor_user_id=str(r["actor_user_id"]),
                actor_label=str(r["actor_label"]),
                action=str(r["action"]),
                target_type=str(r["target_type"]),
                target_id=str(r["target_id"]) if r["target_id"] is not None else None,
                summary=str(r["summary"]),
                meta=json.loads(r["meta_json"] or "{}"),
                created_at=decode_datetime(r["created_at"]),
            )
            for r in rows
        ]
        return items, total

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
            expr_overrides={"call_count": self._dialect.increment_column_expr("ai_usage_daily", "call_count")},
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

    def refund_daily_ai_usage(
        self,
        user_id: str,
        usage_date: str,
        now: datetime,
        delta: int = 1,
    ) -> int:
        step = max(1, int(delta))
        now_iso = now.isoformat()
        self._begin_write()
        self._conn.execute(
            """
            UPDATE ai_usage_daily
            SET call_count = CASE WHEN call_count >= ? THEN call_count - ? ELSE 0 END,
                updated_at = ?
            WHERE user_id = ? AND usage_date = ?
            """,
            (step, step, now_iso, user_id, usage_date),
        )
        row = self._conn.execute(
            "SELECT call_count FROM ai_usage_daily WHERE user_id = ? AND usage_date = ?",
            (user_id, usage_date),
        ).fetchone()
        return int(row["call_count"]) if row else 0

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
            "SELECT COUNT(*) AS cnt FROM pending_notifications WHERE dispatched_at IS NULL AND cancelled_at IS NULL"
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
            created_at=decode_datetime(row["created_at"]),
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
