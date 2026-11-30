"""System Administration service: Step-up auth, instance policy, SMTP verification, user lifecycle & CLI rescue."""

from __future__ import annotations

import re
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Literal

from oncue.domain.errors import ForbiddenScopeError, NotFoundError, UnauthorizedError, ValidationError
from oncue.domain.models import (
    AdminAuditLog,
    EmailVerificationTokenRecord,
    InstanceSettings,
    InstanceStats,
    RegistrationMode,
    User,
)
from oncue.domain.ports import (
    Clock,
    EmailSender,
    IdGenerator,
    PasswordHasher,
    SecretCipher,
    UnitOfWork,
)
from oncue.domain.services.common import generate_raw_token, hash_token_sha256

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class AdminService:
    """Isolated system administration surface protected by short-lived Step-up sessions."""

    def __init__(
        self,
        uow_factory: type[UnitOfWork] | object,
        clock: Clock,
        id_gen: IdGenerator,
        password_hasher: PasswordHasher,
        cipher: SecretCipher,
        mailer: EmailSender,
        *,
        db_path: Path | None = None,
        session_ttl_minutes: int = 30,
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._hasher = password_hasher
        self._cipher = cipher
        self._mailer = mailer
        self._db_path = db_path
        self._session_ttl_minutes = session_ttl_minutes

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()  # type: ignore[operator, no-any-return]

    @staticmethod
    def _ensure_not_last_active_admin(uow: UnitOfWork, target: User, message: str) -> None:
        if target.is_instance_admin and not target.is_disabled and uow.admin.count_active_admins() <= 1:
            raise ValidationError(message)

    def _log(
        self,
        uow: UnitOfWork,
        *,
        actor_user_id: str,
        actor_label: str,
        action: str,
        target_type: str,
        target_id: str | None,
        summary: str,
        meta: dict[str, Any] | None = None,
        now: datetime | None = None,
    ) -> None:
        uow.admin.append_audit_log(
            AdminAuditLog(
                log_id=self._id_gen.new_id("adm"),
                actor_user_id=actor_user_id,
                actor_label=actor_label,
                action=action,
                target_type=target_type,
                target_id=target_id,
                summary=summary,
                meta=meta or {},
                created_at=now or self._clock.now(),
            )
        )

    def create_admin_session(self, *, user_id: str, password: str) -> tuple[User, str, datetime]:
        if not password:
            raise UnauthorizedError("请输入当前管理员密码进行二次验证。")
        with self._uow() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None or not user.password_hash:
                raise UnauthorizedError("账号不存在。")
            if user.is_disabled:
                raise ForbiddenScopeError("账号已被禁用。", code="ACCOUNT_DISABLED")
            if not user.is_instance_admin:
                raise ForbiddenScopeError("当前账号不是系统管理员，无法进入系统后台。", code="ADMIN_REQUIRED")
            if not self._hasher.verify_password(password, user.password_hash):
                raise UnauthorizedError("管理员二次验证密码不正确。")

            now = self._clock.now()
            expires_at = now + timedelta(minutes=self._session_ttl_minutes)
            raw_token = generate_raw_token("oc_adm_")
            uow.admin.create_admin_session(
                admin_session_id=self._id_gen.new_id("adms"),
                user_id=user.user_id,
                token_hash=hash_token_sha256(raw_token),
                created_at=now,
                expires_at=expires_at,
            )
            self._log(
                uow,
                actor_user_id=user.user_id,
                actor_label=f"@{user.username}",
                action="admin.step_up_login",
                target_type="admin_session",
                target_id=user.user_id,
                summary=f"管理员 @{user.username} 通过二次验证进入系统后台",
                now=now,
            )
            uow.commit()
            return user, raw_token, expires_at

    def authenticate_admin_session(self, raw_token: str | None) -> User:
        if not raw_token or not raw_token.startswith("oc_adm_"):
            raise UnauthorizedError("管理后台会话已过期或未通过二次验证。", code="ADMIN_STEP_UP_REQUIRED")
        now = self._clock.now()
        with self._uow() as uow:
            uid = uow.admin.get_admin_session_user_id(hash_token_sha256(raw_token), now)
            if uid is None:
                raise UnauthorizedError("管理后台会话已失效，请重新验证密码。", code="ADMIN_STEP_UP_REQUIRED")
            user = uow.users.get_by_id(uid)
            if user is None or user.is_disabled or not user.is_instance_admin:
                raise ForbiddenScopeError("当前账号不再具备系统管理员权限。", code="ADMIN_REQUIRED")
            return user

    def revoke_admin_session(self, raw_token: str | None) -> None:
        if not raw_token or not raw_token.startswith("oc_adm_"):
            return
        with self._uow() as uow:
            uow.admin.delete_admin_session(hash_token_sha256(raw_token))
            uow.commit()

    def get_overview(self) -> tuple[InstanceStats, InstanceSettings, bool]:
        now = self._clock.now()
        with self._uow() as uow:
            stats = uow.admin.collect_stats(now, self._db_path)
            settings = uow.admin.get_settings()
        return stats, settings, self._mailer.is_configured(settings)

    def get_settings(self) -> tuple[InstanceSettings, bool]:
        with self._uow() as uow:
            settings = uow.admin.get_settings()
        return settings, self._mailer.is_configured(settings)

    def update_settings(
        self,
        actor: User,
        *,
        registration_mode: RegistrationMode | None = None,
        email_verification_required: bool | None = None,
        smtp_host: str | None = None,
        smtp_port: int | None = None,
        smtp_username: str | None = None,
        smtp_password: str | None = None,
        clear_smtp_password: bool = False,
        smtp_from: str | None = None,
        smtp_use_tls: bool | None = None,
        public_base_url: str | None = None,
    ) -> tuple[InstanceSettings, bool]:
        changed: list[str] = []
        now = self._clock.now()
        with self._uow() as uow:
            settings = uow.admin.get_settings()
            if registration_mode is not None and registration_mode != settings.registration_mode:
                settings.registration_mode = registration_mode
                changed.append(f"registration_mode={registration_mode}")
            if (
                email_verification_required is not None
                and email_verification_required != settings.email_verification_required
            ):
                settings.email_verification_required = email_verification_required
                changed.append(f"email_verification={'on' if email_verification_required else 'off'}")
            if smtp_host is not None:
                settings.smtp_host = smtp_host.strip()
                changed.append("smtp_host")
            if smtp_port is not None:
                if not (1 <= smtp_port <= 65535):
                    raise ValidationError("SMTP 端口需在 1–65535 之间。")
                settings.smtp_port = smtp_port
                changed.append("smtp_port")
            if smtp_username is not None:
                settings.smtp_username = smtp_username.strip()
                changed.append("smtp_username")
            if clear_smtp_password:
                settings.smtp_password_encrypted = ""
                changed.append("smtp_password_cleared")
            elif smtp_password is not None and smtp_password.strip():
                settings.smtp_password_encrypted = self._cipher.encrypt(smtp_password.strip())
                changed.append("smtp_password_updated")
            if smtp_from is not None:
                settings.smtp_from = smtp_from.strip()
                changed.append("smtp_from")
            if smtp_use_tls is not None:
                settings.smtp_use_tls = smtp_use_tls
                changed.append("smtp_use_tls")
            if public_base_url is not None:
                settings.public_base_url = public_base_url.strip().rstrip("/")
                changed.append("public_base_url")

            settings.updated_at = now
            uow.admin.save_settings(settings)
            self._log(
                uow,
                actor_user_id=actor.user_id,
                actor_label=f"@{actor.username}",
                action="settings.updated",
                target_type="instance_settings",
                target_id="singleton",
                summary=f"更新系统策略与邮件配置 ({', '.join(changed) or '无字段变化'})",
                meta={"changed_fields": changed},
                now=now,
            )
            uow.commit()
            return settings, self._mailer.is_configured(settings)

    def test_smtp(self, actor: User, *, to_email: str) -> dict[str, Any]:
        clean_to = to_email.strip().lower()
        if not _EMAIL_RE.fullmatch(clean_to):
            raise ValidationError("请输入有效的测试收件人邮箱。")
        with self._uow() as uow:
            settings = uow.admin.get_settings()
        if not self._mailer.is_configured(settings):
            raise ValidationError("请先填写 SMTP 服务器地址与发件人邮箱。")
        try:
            latency_ms = self._mailer.send_test_email(settings, to_email=clean_to)
        except Exception as exc:  # noqa: BLE001
            raise ValidationError(f"SMTP 测试发送失败：{exc}") from exc

        with self._uow() as uow:
            self._log(
                uow,
                actor_user_id=actor.user_id,
                actor_label=f"@{actor.username}",
                action="settings.smtp_tested",
                target_type="instance_settings",
                target_id=clean_to,
                summary=f"向 {clean_to} 发送 SMTP 测试邮件成功 ({latency_ms} ms)",
                meta={"latency_ms": latency_ms},
            )
            uow.commit()
        return {"sent_to": clean_to, "latency_ms": latency_ms}

    def list_users(
        self,
        *,
        query: str = "",
        status_filter: Literal["all", "active", "disabled", "unverified", "admin"] = "all",
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[User], int]:
        with self._uow() as uow:
            return uow.admin.list_users_admin(
                query=query, status_filter=status_filter, limit=limit, offset=offset
            )

    def update_user_admin_flags(
        self,
        actor: User,
        target_user_id: str,
        *,
        is_disabled: bool | None = None,
        is_instance_admin: bool | None = None,
        email_verified: bool | None = None,
    ) -> User:
        now = self._clock.now()
        with self._uow() as uow:
            target = uow.users.get_by_id(target_user_id)
            if target is None:
                raise NotFoundError("目标用户不存在。")

            actions: list[str] = []
            if is_disabled is not None and is_disabled != target.is_disabled:
                if target.user_id == actor.user_id and is_disabled:
                    raise ValidationError("不能禁用当前登录的管理员账号。")
                if is_disabled:
                    self._ensure_not_last_active_admin(uow, target, "不能禁用系统中最后一位可用管理员。")
                target.is_disabled = is_disabled
                if is_disabled:
                    uow.users.delete_all_sessions(target.user_id)
                    uow.admin.delete_admin_sessions_for_user(target.user_id)
                actions.append("禁用账号" if is_disabled else "恢复账号")

            if is_instance_admin is not None and is_instance_admin != target.is_instance_admin:
                if target.user_id == actor.user_id and not is_instance_admin:
                    raise ValidationError("不能撤销自己的管理员权限。")
                if not is_instance_admin:
                    self._ensure_not_last_active_admin(uow, target, "至少需保留一位有效系统管理员。")
                target.is_instance_admin = is_instance_admin
                if not is_instance_admin:
                    uow.admin.delete_admin_sessions_for_user(target.user_id)
                actions.append("授予管理员" if is_instance_admin else "撤销管理员")

            if email_verified is not None:
                if email_verified:
                    if not target.email:
                        raise ValidationError("该账号尚未填写邮箱，无法标记为已验证。")
                    target.email_verified_at = now
                    uow.admin.invalidate_pending_email_tokens(target.user_id, now)
                    actions.append("人工验证邮箱")
                else:
                    target.email_verified_at = None
                    actions.append("重置邮箱为未验证")

            uow.users.save(target)
            if actions:
                self._log(
                    uow,
                    actor_user_id=actor.user_id,
                    actor_label=f"@{actor.username}",
                    action="user.updated",
                    target_type="user",
                    target_id=target.user_id,
                    summary=f"对 @{target.username} 执行：{'、'.join(actions)}",
                    meta={"actions": actions},
                    now=now,
                )
            uow.commit()
            return target

    def force_reset_password(self, actor: User, target_user_id: str, new_password: str) -> int:
        if len(new_password) < 6:
            raise ValidationError("新密码至少需要 6 个字符。")
        now = self._clock.now()
        with self._uow() as uow:
            target = uow.users.get_by_id(target_user_id)
            if target is None:
                raise NotFoundError("目标用户不存在。")
            target.password_hash = self._hasher.hash_password(new_password)
            uow.users.save(target)
            revoked = uow.users.delete_all_sessions(target.user_id)
            revoked += uow.admin.delete_admin_sessions_for_user(target.user_id)
            self._log(
                uow,
                actor_user_id=actor.user_id,
                actor_label=f"@{actor.username}",
                action="user.password_reset",
                target_type="user",
                target_id=target.user_id,
                summary=f"重置 @{target.username} 密码并吊销 {revoked} 个活跃会话",
                now=now,
            )
            uow.commit()
            return revoked

    def revoke_user_sessions(self, actor: User, target_user_id: str) -> int:
        with self._uow() as uow:
            target = uow.users.get_by_id(target_user_id)
            if target is None:
                raise NotFoundError("目标用户不存在。")
            revoked = uow.users.delete_all_sessions(target.user_id)
            revoked += uow.admin.delete_admin_sessions_for_user(target.user_id)
            self._log(
                uow,
                actor_user_id=actor.user_id,
                actor_label=f"@{actor.username}",
                action="user.sessions_revoked",
                target_type="user",
                target_id=target.user_id,
                summary=f"强制下线 @{target.username}（吊销 {revoked} 个会话）",
            )
            uow.commit()
            return revoked

    def issue_verification_link(
        self,
        actor: User,
        target_user_id: str,
        *,
        base_url_fallback: str = "",
    ) -> dict[str, Any]:
        now = self._clock.now()
        expires_at = now + timedelta(hours=24)
        with self._uow() as uow:
            target = uow.users.get_by_id(target_user_id)
            if target is None:
                raise NotFoundError("目标用户不存在。")
            if not target.email:
                raise ValidationError("目标用户尚未绑定邮箱，无法生成验证链接。")
            settings = uow.admin.get_settings()
            uow.admin.invalidate_pending_email_tokens(target.user_id, now)
            raw_token = generate_raw_token("oc_evf_")
            uow.admin.create_email_verification_token(
                EmailVerificationTokenRecord(
                    token_id=self._id_gen.new_id("evf"),
                    user_id=target.user_id,
                    email=target.email,
                    token_hash=hash_token_sha256(raw_token),
                    created_at=now,
                    expires_at=expires_at,
                )
            )
            base = (settings.public_base_url or base_url_fallback).strip().rstrip("/")
            url = f"{base}/verify-email?token={raw_token}" if base else f"/verify-email?token={raw_token}"
            self._log(
                uow,
                actor_user_id=actor.user_id,
                actor_label=f"@{actor.username}",
                action="user.verification_link_issued",
                target_type="user",
                target_id=target.user_id,
                summary=f"为 @{target.username} 生成一次性邮箱验证链接",
                now=now,
            )
            uow.commit()
            return {
                "username": target.username,
                "email": target.email,
                "token": raw_token,
                "verification_url": url,
                "expires_at": expires_at.isoformat(),
            }

    def list_audit_logs(self, *, limit: int = 50) -> list[AdminAuditLog]:
        with self._uow() as uow:
            return uow.admin.list_audit_logs(limit=limit)

    # ------------------------------------------------------------------
    # Local CLI rescue commands (`oncue admin ...`)
    # ------------------------------------------------------------------

    @staticmethod
    def _resolve_cli_user(uow: UnitOfWork, ident: str) -> User:
        clean = ident.strip().lstrip("@").lower()
        user = uow.users.get_by_username(clean) or uow.users.get_by_email(clean) or uow.users.get_by_id(ident.strip())
        if user is None:
            raise NotFoundError(f"未找到账号 '{ident}'。")
        return user

    def cli_set_admin(self, ident: str, *, is_admin: bool) -> User:
        with self._uow() as uow:
            target = self._resolve_cli_user(uow, ident)
            if not is_admin:
                self._ensure_not_last_active_admin(uow, target, "至少需保留一位有效系统管理员。")
            target.is_instance_admin = is_admin
            if not is_admin:
                uow.admin.delete_admin_sessions_for_user(target.user_id)
            uow.users.save(target)
            self._log(
                uow,
                actor_user_id="cli",
                actor_label="CLI (oncue admin)",
                action="cli.admin_role",
                target_type="user",
                target_id=target.user_id,
                summary=f"CLI {'授予' if is_admin else '撤销'} @{target.username} 管理员权限",
            )
            uow.commit()
            return target

    def cli_set_disabled(self, ident: str, *, disabled: bool) -> User:
        with self._uow() as uow:
            target = self._resolve_cli_user(uow, ident)
            if disabled:
                self._ensure_not_last_active_admin(uow, target, "不能禁用系统中最后一位可用管理员。")
            target.is_disabled = disabled
            if disabled:
                uow.users.delete_all_sessions(target.user_id)
                uow.admin.delete_admin_sessions_for_user(target.user_id)
            uow.users.save(target)
            self._log(
                uow,
                actor_user_id="cli",
                actor_label="CLI (oncue admin)",
                action="cli.user_disabled",
                target_type="user",
                target_id=target.user_id,
                summary=f"CLI {'禁用' if disabled else '恢复'}账号 @{target.username}",
            )
            uow.commit()
            return target

    def cli_reset_password(self, ident: str, *, new_password: str) -> User:
        if len(new_password) < 6:
            raise ValidationError("新密码至少需要 6 个字符。")
        with self._uow() as uow:
            target = self._resolve_cli_user(uow, ident)
            target.password_hash = self._hasher.hash_password(new_password)
            uow.users.save(target)
            uow.users.delete_all_sessions(target.user_id)
            uow.admin.delete_admin_sessions_for_user(target.user_id)
            self._log(
                uow,
                actor_user_id="cli",
                actor_label="CLI (oncue admin)",
                action="cli.password_reset",
                target_type="user",
                target_id=target.user_id,
                summary=f"CLI 重置 @{target.username} 密码并清理全部会话",
            )
            uow.commit()
            return target

    def cli_set_registration_mode(self, mode: RegistrationMode) -> InstanceSettings:
        with self._uow() as uow:
            settings = uow.admin.get_settings()
            settings.registration_mode = mode
            settings.updated_at = self._clock.now()
            uow.admin.save_settings(settings)
            self._log(
                uow,
                actor_user_id="cli",
                actor_label="CLI (oncue admin)",
                action="cli.registration_mode",
                target_type="instance_settings",
                target_id="singleton",
                summary=f"CLI 切换注册策略为 {mode}",
            )
            uow.commit()
            return settings

    def cli_set_email_verification(self, *, required: bool) -> InstanceSettings:
        with self._uow() as uow:
            settings = uow.admin.get_settings()
            settings.email_verification_required = required
            settings.updated_at = self._clock.now()
            uow.admin.save_settings(settings)
            self._log(
                uow,
                actor_user_id="cli",
                actor_label="CLI (oncue admin)",
                action="cli.email_verification",
                target_type="instance_settings",
                target_id="singleton",
                summary=f"CLI {'开启' if required else '关闭'}邮箱验证强制开关",
            )
            uow.commit()
            return settings

    def cli_verify_email(self, ident: str) -> User:
        now = self._clock.now()
        with self._uow() as uow:
            target = self._resolve_cli_user(uow, ident)
            if not target.email:
                raise ValidationError(f"账号 @{target.username} 尚未设置邮箱。")
            target.email_verified_at = now
            uow.users.save(target)
            uow.admin.invalidate_pending_email_tokens(target.user_id, now)
            self._log(
                uow,
                actor_user_id="cli",
                actor_label="CLI (oncue admin)",
                action="cli.verify_email",
                target_type="user",
                target_id=target.user_id,
                summary=f"CLI 人工标记 @{target.username} 邮箱为已验证",
                now=now,
            )
            uow.commit()
            return target
