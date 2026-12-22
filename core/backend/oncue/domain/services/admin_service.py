"""System Administration service: Step-up auth, instance policy, SMTP verification, user lifecycle & CLI rescue."""

from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from oncue.domain.errors import ForbiddenScopeError, NotFoundError, UnauthorizedError, ValidationError
from oncue.domain.models import (
    AdminAuditLog,
    DomainEvent,
    InstanceSettings,
    InstanceStats,
    PlanTier,
    PromptKey,
    PromptTemplateRecord,
    RegistrationMode,
    User,
    UserNotification,
)
from oncue.domain.ports import (
    Clock,
    EmailSender,
    IdGenerator,
    PasswordHasher,
    SecretCipher,
    UnitOfWork,
    UoWFactory,
)
from oncue.domain.prompts import PROMPT_KEY_ORDER, PROMPT_SPECS, PromptSpec
from oncue.domain.services.common import (
    EMAIL_RE,
    MIN_PASSWORD_LENGTH,
    generate_raw_token,
    hash_token_sha256,
    normalize_handle,
)

_EMAIL_RE = EMAIL_RE


class AdminService:
    """Isolated system administration surface protected by short-lived Step-up sessions."""

    def __init__(
        self,
        uow_factory: UoWFactory,
        clock: Clock,
        id_gen: IdGenerator,
        password_hasher: PasswordHasher,
        cipher: SecretCipher,
        mailer: EmailSender,
        *,
        db_path: Path | None = None,
        session_ttl_minutes: int = 30,
    ) -> None:
        self._uow_factory: UoWFactory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._hasher = password_hasher
        self._cipher = cipher
        self._mailer = mailer
        self._db_path = db_path
        self._session_ttl_minutes = session_ttl_minutes

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()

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
        site_name: str | None = None,
        site_subtitle: str | None = None,
        announcement_banner: str | None = None,
        footer_text: str | None = None,
        icp_number: str | None = None,
        icp_url: str | None = None,
        default_timezone: str | None = None,
        notify_users_on_banner: bool = False,
        llm_base_url: str | None = None,
        llm_model: str | None = None,
        llm_planning_model: str | None = None,
        llm_negotiation_model: str | None = None,
        llm_api_key: str | None = None,
        clear_llm_api_key: bool = False,
        allow_user_byok: bool | None = None,
        free_daily_ai_limit: int | None = None,
        pro_daily_ai_limit: int | None = None,
    ) -> tuple[InstanceSettings, bool]:
        changed_fields: list[str] = []
        summary_parts: list[str] = []
        smtp_changed = False
        site_changed = False
        llm_changed = False
        now = self._clock.now()
        reg_labels = {"open": "开放注册", "invite_only": "仅限邀请", "closed": "关闭注册"}

        with self._uow() as uow:
            settings = uow.admin.get_settings()
            if registration_mode is not None and registration_mode != settings.registration_mode:
                settings.registration_mode = registration_mode
                changed_fields.append("registration_mode")
                summary_parts.append(f"注册策略改为「{reg_labels.get(registration_mode, registration_mode)}」")
            if (
                email_verification_required is not None
                and email_verification_required != settings.email_verification_required
            ):
                settings.email_verification_required = email_verification_required
                changed_fields.append("email_verification_required")
                summary_parts.append("开启注册邮箱验证" if email_verification_required else "关闭注册邮箱验证")
            if smtp_host is not None:
                clean_host = smtp_host.strip()
                if clean_host != settings.smtp_host:
                    settings.smtp_host = clean_host
                    changed_fields.append("smtp_host")
                    smtp_changed = True
            if smtp_port is not None:
                if not (1 <= smtp_port <= 65535):
                    raise ValidationError("SMTP 端口需在 1–65535 之间。")
                if smtp_port != settings.smtp_port:
                    settings.smtp_port = smtp_port
                    changed_fields.append("smtp_port")
                    smtp_changed = True
            if smtp_username is not None:
                clean_user = smtp_username.strip()
                if clean_user != settings.smtp_username:
                    settings.smtp_username = clean_user
                    changed_fields.append("smtp_username")
                    smtp_changed = True
            if clear_smtp_password:
                if settings.smtp_password_encrypted:
                    settings.smtp_password_encrypted = ""
                    changed_fields.append("smtp_password")
                    smtp_changed = True
            elif smtp_password is not None and smtp_password.strip():
                settings.smtp_password_encrypted = self._cipher.encrypt(smtp_password.strip())
                changed_fields.append("smtp_password")
                smtp_changed = True
            if smtp_from is not None:
                clean_from = smtp_from.strip()
                if clean_from != settings.smtp_from:
                    settings.smtp_from = clean_from
                    changed_fields.append("smtp_from")
                    smtp_changed = True
            if smtp_use_tls is not None and smtp_use_tls != settings.smtp_use_tls:
                settings.smtp_use_tls = smtp_use_tls
                changed_fields.append("smtp_use_tls")
                smtp_changed = True
            if public_base_url is not None:
                clean_url = self._validate_http_url(public_base_url, "站点公开域名 / 访问地址")
                if clean_url != settings.public_base_url:
                    settings.public_base_url = clean_url
                    changed_fields.append("public_base_url")
                    summary_parts.append("更新站点公开域名")
            if site_name is not None:
                clean_site_name = (site_name.strip() or "OnCue")[:40]
                if clean_site_name != settings.site_name:
                    settings.site_name = clean_site_name
                    changed_fields.append("site_name")
                    site_changed = True
            if site_subtitle is not None:
                clean_subtitle = site_subtitle.strip()[:80]
                if clean_subtitle != settings.site_subtitle:
                    settings.site_subtitle = clean_subtitle
                    changed_fields.append("site_subtitle")
                    site_changed = True
            if announcement_banner is not None:
                clean_banner = announcement_banner.strip()[:240]
                if clean_banner != settings.announcement_banner:
                    settings.announcement_banner = clean_banner
                    changed_fields.append("announcement_banner")
                    site_changed = True
            if footer_text is not None:
                clean_footer = footer_text.strip()[:160]
                if clean_footer != settings.footer_text:
                    settings.footer_text = clean_footer
                    changed_fields.append("footer_text")
                    site_changed = True
            if icp_number is not None:
                clean_icp = icp_number.strip()[:64]
                if clean_icp != settings.icp_number:
                    settings.icp_number = clean_icp
                    changed_fields.append("icp_number")
                    site_changed = True
            if icp_url is not None:
                clean_icp_url = self._validate_http_url(icp_url, "备案跳转链接", max_len=200)
                if clean_icp_url != settings.icp_url:
                    settings.icp_url = clean_icp_url
                    changed_fields.append("icp_url")
                    site_changed = True
            if default_timezone is not None:
                clean_tz = default_timezone.strip() or "Asia/Shanghai"
                try:
                    ZoneInfo(clean_tz)
                except (ZoneInfoNotFoundError, ValueError) as exc:
                    raise ValidationError(f"无效的默认 IANA 时区：{clean_tz}") from exc
                if clean_tz != settings.default_timezone:
                    settings.default_timezone = clean_tz
                    changed_fields.append("default_timezone")
                    site_changed = True

            if llm_base_url is not None:
                clean_llm_url = llm_base_url.strip().rstrip("/")
                if clean_llm_url and not (
                    clean_llm_url.startswith("http://") or clean_llm_url.startswith("https://")
                ):
                    raise ValidationError("模型 Base URL 必须以 http:// 或 https:// 开头。")
                if clean_llm_url != settings.llm_base_url:
                    settings.llm_base_url = clean_llm_url
                    changed_fields.append("llm_base_url")
                    llm_changed = True
            if llm_model is not None:
                clean_model = llm_model.strip()
                if clean_model != settings.llm_model:
                    settings.llm_model = clean_model
                    changed_fields.append("llm_model")
                    llm_changed = True
            if llm_planning_model is not None:
                clean_plan = llm_planning_model.strip()
                if clean_plan != settings.llm_planning_model:
                    settings.llm_planning_model = clean_plan
                    changed_fields.append("llm_planning_model")
                    llm_changed = True
            if llm_negotiation_model is not None:
                clean_neg = llm_negotiation_model.strip()
                if clean_neg != settings.llm_negotiation_model:
                    settings.llm_negotiation_model = clean_neg
                    changed_fields.append("llm_negotiation_model")
                    llm_changed = True
            if clear_llm_api_key:
                if settings.llm_api_key_encrypted:
                    settings.llm_api_key_encrypted = ""
                    changed_fields.append("llm_api_key")
                    llm_changed = True
            elif llm_api_key is not None and llm_api_key.strip():
                settings.llm_api_key_encrypted = self._cipher.encrypt(llm_api_key.strip())
                changed_fields.append("llm_api_key")
                llm_changed = True
            if allow_user_byok is not None and allow_user_byok != settings.allow_user_byok:
                settings.allow_user_byok = allow_user_byok
                changed_fields.append("allow_user_byok")
                summary_parts.append(
                    "开放客户端个人 API Key" if allow_user_byok else "关闭个人 API Key（仅服务端托管）"
                )
            if free_daily_ai_limit is not None:
                if free_daily_ai_limit < 0 or free_daily_ai_limit > 100000:
                    raise ValidationError("免费版每日 AI 额度需在 0–100000 之间。")
                if free_daily_ai_limit != settings.free_daily_ai_limit:
                    settings.free_daily_ai_limit = free_daily_ai_limit
                    changed_fields.append("free_daily_ai_limit")
                    llm_changed = True
            if pro_daily_ai_limit is not None:
                if pro_daily_ai_limit < 0 or pro_daily_ai_limit > 1000000:
                    raise ValidationError("专业版每日 AI 额度需在 0–1000000 之间。")
                if pro_daily_ai_limit != settings.pro_daily_ai_limit:
                    settings.pro_daily_ai_limit = pro_daily_ai_limit
                    changed_fields.append("pro_daily_ai_limit")
                    llm_changed = True

            if site_changed:
                summary_parts.append("更新站点品牌与区域设置")
            if smtp_changed:
                summary_parts.append("更新 SMTP 发信配置")
            if llm_changed:
                summary_parts.append("更新官方 AI 模型与额度配置")

            smtp_configured = self._mailer.is_configured(settings)
            if settings.email_verification_required and not smtp_configured:
                raise ValidationError(
                    "开启注册邮箱验证前，请先完成 SMTP 邮件服务配置。",
                    code="SMTP_REQUIRED",
                )

            if changed_fields:
                settings.updated_at = now
                uow.admin.save_settings(settings)
                if (
                    notify_users_on_banner
                    and "announcement_banner" in changed_fields
                    and settings.announcement_banner
                ):
                    active_users = [u for u in uow.users.list_all() if not u.is_disabled]
                    uow.notifications.create_user_notifications_bulk(
                        [
                            UserNotification(
                                notif_id=self._id_gen.new_id("unot"),
                                user_id=u.user_id,
                                category="platform",
                                kind="SITE_ANNOUNCEMENT",
                                title="全站公告更新",
                                body=settings.announcement_banner,
                                detail={
                                    "site_name": settings.site_name or "OnCue",
                                    "updated_by": f"@{actor.username}",
                                },
                                created_at=now,
                            )
                            for u in active_users
                        ]
                    )
                self._log(
                    uow,
                    actor_user_id=actor.user_id,
                    actor_label=f"@{actor.username}",
                    action="settings.updated",
                    target_type="instance_settings",
                    target_id="singleton",
                    summary="、".join(summary_parts),
                    meta={"changed_fields": changed_fields},
                    now=now,
                )
                uow.commit()
            return settings, smtp_configured

    def emit_broadcast_event(
        self,
        actor: User | None,
        *,
        event_type: str,
        target_user_ids: tuple[str, ...] = ("*",),
        payload: dict[str, Any] | None = None,
    ) -> DomainEvent:
        now = self._clock.now()
        with self._uow() as uow:
            ev = uow.events.append_event(
                event_uid=self._id_gen.new_id("evt"),
                event_type=event_type,
                occurred_at=now,
                scope_id=None,
                actor_id=actor.user_id if actor else None,
                target_user_ids=target_user_ids,
                payload=payload or {},
            )
            uow.commit()
            return ev

    @staticmethod
    def _validate_http_url(raw: str, label: str, *, max_len: int = 240) -> str:
        clean = raw.strip().rstrip("/")
        if not clean:
            return ""
        clean = clean[:max_len]
        parsed = urlparse(clean)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise ValidationError(f"{label} 必须为有效的 http:// 或 https:// 网址。")
        return clean

    def record_backup_audit(self, actor: User, *, filename: str, size_bytes: int) -> None:
        with self._uow() as uow:
            self._log(
                uow,
                actor_user_id=actor.user_id,
                actor_label=f"@{actor.username}",
                action="admin.backup_downloaded",
                target_type="database",
                target_id=filename,
                summary=f"下载 SQLite 在线热备份 {filename}（{size_bytes} 字节）",
                meta={"filename": filename, "size_bytes": size_bytes},
            )
            uow.commit()

    def record_llm_test_audit(
        self,
        actor: User,
        *,
        ok: bool,
        summary: str,
        meta: dict[str, Any] | None = None,
    ) -> None:
        with self._uow() as uow:
            self._log(
                uow,
                actor_user_id=actor.user_id,
                actor_label=f"@{actor.username}",
                action="settings.llm_tested" if ok else "settings.llm_test_failed",
                target_type="instance_settings",
                target_id="singleton",
                summary=summary,
                meta=meta or {},
            )
            uow.commit()

    def test_smtp(
        self,
        actor: User,
        *,
        to_email: str,
        smtp_host: str | None = None,
        smtp_port: int | None = None,
        smtp_username: str | None = None,
        smtp_password: str | None = None,
        clear_smtp_password: bool = False,
        smtp_from: str | None = None,
        smtp_use_tls: bool | None = None,
    ) -> dict[str, Any]:
        clean_to = to_email.strip().lower()
        if not _EMAIL_RE.fullmatch(clean_to):
            raise ValidationError("请输入有效的测试收件人邮箱。")
        with self._uow() as uow:
            settings = uow.admin.get_settings()

        updates: dict[str, Any] = {}
        if smtp_host is not None:
            updates["smtp_host"] = smtp_host.strip()
        if smtp_port is not None:
            if not (1 <= smtp_port <= 65535):
                raise ValidationError("SMTP 端口需在 1–65535 之间。")
            updates["smtp_port"] = smtp_port
        if smtp_username is not None:
            updates["smtp_username"] = smtp_username.strip()
        if clear_smtp_password:
            updates["smtp_password_encrypted"] = ""
        elif smtp_password is not None and smtp_password.strip():
            updates["smtp_password_encrypted"] = self._cipher.encrypt(smtp_password.strip())
        if smtp_from is not None:
            updates["smtp_from"] = smtp_from.strip()
        if smtp_use_tls is not None:
            updates["smtp_use_tls"] = smtp_use_tls
        effective = replace(settings, **updates) if updates else settings

        if not self._mailer.is_configured(effective):
            raise ValidationError("请先填写 SMTP 服务器地址与发件人邮箱。")
        try:
            latency_ms = self._mailer.send_test_email(effective, to_email=clean_to)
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
        plan_tier: PlanTier | None = None,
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

            if plan_tier is not None:
                if plan_tier not in {"free", "pro", "unlimited"}:
                    raise ValidationError("无效的 AI 套餐等级。")
                if plan_tier != target.plan_tier:
                    tier_labels = {"free": "免费版", "pro": "专业版", "unlimited": "团队版"}
                    target.plan_tier = plan_tier
                    actions.append(f"AI 套餐调整为{tier_labels[plan_tier]}")

            uow.users.save(target)
            if is_instance_admin is not None and any(
                a in {"授予管理员", "撤销管理员"} for a in actions
            ):
                uow.notifications.create_user_notification(
                    UserNotification(
                        notif_id=self._id_gen.new_id("unot"),
                        user_id=target.user_id,
                        category="security",
                        kind="ADMIN_ROLE_CHANGED",
                        title="管理员权限变更",
                        body=(
                            f"管理员 @{actor.username} 已授予你系统管理员权限。"
                            if target.is_instance_admin
                            else f"管理员 @{actor.username} 已撤销你的系统管理员权限。"
                        ),
                        detail={"actor": f"@{actor.username}", "is_instance_admin": target.is_instance_admin},
                        created_at=now,
                    )
                )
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
        if len(new_password) < MIN_PASSWORD_LENGTH:
            raise ValidationError(f"新密码至少需要 {MIN_PASSWORD_LENGTH} 个字符。")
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
            uow.notifications.create_user_notification(
                UserNotification(
                    notif_id=self._id_gen.new_id("unot"),
                    user_id=target.user_id,
                    category="security",
                    kind="PASSWORD_RESET",
                    title="账号密码已被管理员重置",
                    body="管理员已重置你的登录密码并下线了所有旧会话，请使用新密码重新登录。",
                    detail={"actor": f"@{actor.username}"},
                    created_at=now,
                )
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

    def list_audit_logs(
        self,
        *,
        action: str | None = None,
        query: str = "",
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[AdminAuditLog], int]:
        with self._uow() as uow:
            return uow.admin.list_audit_logs(
                action=action, query=query, limit=limit, offset=offset
            )

    def record_audit_log(
        self,
        actor: User,
        *,
        action: str,
        target_type: str,
        target_id: str | None,
        summary: str,
        meta: dict[str, Any] | None = None,
    ) -> None:
        """Append a standalone administrator audit log entry for extension actions."""
        now = self._clock.now()
        with self._uow() as uow:
            self._log(
                uow,
                actor_user_id=actor.user_id,
                actor_label=f"@{actor.username}",
                action=action,
                target_type=target_type,
                target_id=target_id,
                summary=summary,
                meta=meta or {},
                now=now,
            )
            uow.commit()

    # ------------------------------------------------------------------
    # Prompt Strategy Registry & DB Versioning (`prompt_templates`)
    # ------------------------------------------------------------------

    @staticmethod
    def _validate_prompt_key(prompt_key: str) -> PromptSpec:
        if prompt_key not in PROMPT_SPECS:
            raise NotFoundError(f"未知 Prompt 策略键：'{prompt_key}'。")
        return PROMPT_SPECS[prompt_key]

    @staticmethod
    def _prompt_view(
        spec: PromptSpec,
        active: PromptTemplateRecord | None,
        versions: list[PromptTemplateRecord],
    ) -> dict[str, Any]:
        return {
            "prompt_key": spec.key,
            "title": spec.title,
            "description": spec.description,
            "role": spec.role,
            "variables": list(spec.variables),
            "default_content": spec.default_content,
            "active_content": active.content if active is not None else spec.default_content,
            "active_version": active.version if active is not None else 0,
            "is_override": active is not None,
            "updated_by": active.updated_by if active is not None else None,
            "updated_at": active.created_at.isoformat() if active and active.created_at else None,
            "versions": [
                {
                    "version": v.version,
                    "content": v.content,
                    "is_active": v.is_active,
                    "change_note": v.change_note,
                    "updated_by": v.updated_by,
                    "created_at": v.created_at.isoformat() if v.created_at else None,
                }
                for v in versions
            ],
        }

    def list_prompts(self) -> list[dict[str, Any]]:
        with self._uow() as uow:
            active_map = {rec.prompt_key: rec for rec in uow.admin.list_active_prompts()}
            out: list[dict[str, Any]] = []
            for key in PROMPT_KEY_ORDER:
                spec = PROMPT_SPECS[key]
                versions = uow.admin.list_prompt_versions(key, limit=20)
                out.append(self._prompt_view(spec, active_map.get(key), versions))
            return out

    def update_prompt(
        self,
        actor: User,
        prompt_key: str,
        *,
        content: str,
        change_note: str = "",
    ) -> dict[str, Any]:
        spec = self._validate_prompt_key(prompt_key)
        clean_content = content.strip()
        if not clean_content:
            raise ValidationError("Prompt 模板内容不能为空。")
        if len(clean_content) > 16000:
            raise ValidationError("Prompt 模板内容不得超过 16000 字符。")
        clean_note = change_note.strip()[:200]
        now = self._clock.now()
        actor_label = f"@{actor.username}"
        key: PromptKey = spec.key
        with self._uow() as uow:
            rec = uow.admin.save_prompt_version(
                prompt_key=key,
                content=clean_content,
                change_note=clean_note,
                updated_by=actor_label,
                created_at=now,
            )
            self._log(
                uow,
                actor_user_id=actor.user_id,
                actor_label=actor_label,
                action="prompt.updated",
                target_type="prompt_template",
                target_id=key,
                summary=f"更新 Prompt 策略 {key}（v{rec.version}）" + (f"：{clean_note}" if clean_note else ""),
                meta={"prompt_key": key, "version": rec.version, "change_note": clean_note},
                now=now,
            )
            versions = uow.admin.list_prompt_versions(key, limit=20)
            uow.commit()
            return self._prompt_view(spec, rec, versions)

    def rollback_prompt(
        self,
        actor: User,
        prompt_key: str,
        *,
        version: int | None = None,
    ) -> dict[str, Any]:
        spec = self._validate_prompt_key(prompt_key)
        now = self._clock.now()
        actor_label = f"@{actor.username}"
        key: PromptKey = spec.key
        with self._uow() as uow:
            if version is None or version == 0:
                uow.admin.deactivate_prompt_overrides(key)
                active: PromptTemplateRecord | None = None
                self._log(
                    uow,
                    actor_user_id=actor.user_id,
                    actor_label=actor_label,
                    action="prompt.reset_default",
                    target_type="prompt_template",
                    target_id=key,
                    summary=f"将 Prompt 策略 {key} 恢复为内置默认模板",
                    meta={"prompt_key": key},
                    now=now,
                )
            else:
                active = uow.admin.activate_prompt_version(key, version)
                if active is None:
                    raise NotFoundError(f"未找到 Prompt {key} 的第 {version} 版记录。")
                self._log(
                    uow,
                    actor_user_id=actor.user_id,
                    actor_label=actor_label,
                    action="prompt.rolled_back",
                    target_type="prompt_template",
                    target_id=key,
                    summary=f"将 Prompt 策略 {key} 回滚至 v{version}",
                    meta={"prompt_key": key, "version": version},
                    now=now,
                )
            versions = uow.admin.list_prompt_versions(key, limit=20)
            uow.commit()
            return self._prompt_view(spec, active, versions)

    # ------------------------------------------------------------------
    # Local CLI rescue commands (`oncue admin ...`)
    # ------------------------------------------------------------------

    @staticmethod
    def _resolve_cli_user(uow: UnitOfWork, ident: str) -> User:
        clean = normalize_handle(ident)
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
        if len(new_password) < MIN_PASSWORD_LENGTH:
            raise ValidationError(f"新密码至少需要 {MIN_PASSWORD_LENGTH} 个字符。")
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
