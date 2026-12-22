"""Admin step-up session verification, instance overview, settings, and SMTP testing."""

from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from oncue.domain.errors import ForbiddenScopeError, UnauthorizedError, ValidationError
from oncue.domain.i18n import (
    SUPPORTED_LOCALES,
    is_builtin_default_subtitle,
    normalize_locale,
    t,
)
from oncue.domain.models import (
    DomainEvent,
    InstanceSettings,
    InstanceStats,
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
from oncue.domain.services.admin.audit import append_audit_log, append_broadcast_event
from oncue.domain.services.common import EMAIL_RE, generate_raw_token, hash_token_sha256, validate_timezone

_REG_LABELS = {"open": "开放注册", "invite_only": "仅限邀请", "closed": "关闭注册"}


@dataclass(frozen=True, slots=True)
class InstanceSettingsPatch:
    """Partial settings update payload shared by admin HTTP routes and domain callers."""

    registration_mode: RegistrationMode | None = None
    email_verification_required: bool | None = None
    smtp_host: str | None = None
    smtp_port: int | None = None
    smtp_username: str | None = None
    smtp_password: str | None = None
    clear_smtp_password: bool = False
    smtp_from: str | None = None
    smtp_use_tls: bool | None = None
    public_base_url: str | None = None
    site_name: str | None = None
    site_subtitle: str | None = None
    announcement_banner: str | None = None
    footer_text: str | None = None
    icp_number: str | None = None
    icp_url: str | None = None
    default_timezone: str | None = None
    default_locale: str | None = None
    notify_users_on_banner: bool = False
    llm_base_url: str | None = None
    llm_model: str | None = None
    llm_planning_model: str | None = None
    llm_negotiation_model: str | None = None
    llm_api_key: str | None = None
    clear_llm_api_key: bool = False
    allow_user_byok: bool | None = None
    free_daily_ai_limit: int | None = None
    pro_daily_ai_limit: int | None = None


class _FieldPatchTracker:
    """Track modified attributes on an InstanceSettings object without repeated branching."""

    def __init__(self, target: Any) -> None:
        self._target = target
        self.changed: list[str] = []

    def set_if_changed(self, attr: str, value: Any, *, field_name: str | None = None) -> bool:
        if value is None or value == getattr(self._target, attr):
            return False
        setattr(self._target, attr, value)
        self.changed.append(field_name or attr)
        return True


def validate_http_url(raw: str, label: str, *, max_len: int = 240) -> str:
    clean = raw.strip().rstrip("/")
    if not clean:
        return ""
    clean = clean[:max_len]
    parsed = urlparse(clean)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValidationError(f"{label} 必须为有效的 http:// 或 https:// 网址。")
    return clean


def _validate_smtp_port(port: int) -> int:
    if not (1 <= port <= 65535):
        raise ValidationError("SMTP 端口需在 1–65535 之间。")
    return port


def _apply_smtp_settings(
    settings: InstanceSettings,
    cipher: SecretCipher,
    tracker: _FieldPatchTracker,
    *,
    smtp_host: str | None,
    smtp_port: int | None,
    smtp_username: str | None,
    smtp_password: str | None,
    clear_smtp_password: bool,
    smtp_from: str | None,
    smtp_use_tls: bool | None,
) -> bool:
    changed = False
    if smtp_host is not None:
        changed |= tracker.set_if_changed("smtp_host", smtp_host.strip())
    if smtp_port is not None:
        changed |= tracker.set_if_changed("smtp_port", _validate_smtp_port(smtp_port))
    if smtp_username is not None:
        changed |= tracker.set_if_changed("smtp_username", smtp_username.strip())
    if clear_smtp_password:
        changed |= tracker.set_if_changed("smtp_password_encrypted", "", field_name="smtp_password")
    elif smtp_password is not None and smtp_password.strip():
        settings.smtp_password_encrypted = cipher.encrypt(smtp_password.strip())
        tracker.changed.append("smtp_password")
        changed = True
    if smtp_from is not None:
        changed |= tracker.set_if_changed("smtp_from", smtp_from.strip())
    if smtp_use_tls is not None:
        changed |= tracker.set_if_changed("smtp_use_tls", smtp_use_tls)
    return changed


def _apply_site_settings(
    tracker: _FieldPatchTracker,
    summary_parts: list[str],
    patch: InstanceSettingsPatch,
) -> bool:
    site_changed = False
    if patch.public_base_url is not None and tracker.set_if_changed(
        "public_base_url",
        validate_http_url(patch.public_base_url, "站点公开域名 / 访问地址"),
    ):
        summary_parts.append("更新站点公开域名")
    if patch.site_name is not None:
        site_changed |= tracker.set_if_changed("site_name", (patch.site_name.strip() or "OnCue")[:40])
    if patch.site_subtitle is not None:
        cleaned_subtitle = patch.site_subtitle.strip()[:80]
        if is_builtin_default_subtitle(cleaned_subtitle):
            cleaned_subtitle = ""
        site_changed |= tracker.set_if_changed("site_subtitle", cleaned_subtitle)
    if patch.announcement_banner is not None:
        site_changed |= tracker.set_if_changed("announcement_banner", patch.announcement_banner.strip()[:240])
    if patch.footer_text is not None:
        site_changed |= tracker.set_if_changed("footer_text", patch.footer_text.strip()[:160])
    if patch.icp_number is not None:
        site_changed |= tracker.set_if_changed("icp_number", patch.icp_number.strip()[:64])
    if patch.icp_url is not None:
        site_changed |= tracker.set_if_changed(
            "icp_url", validate_http_url(patch.icp_url, "备案跳转链接", max_len=200)
        )
    if patch.default_timezone is not None:
        clean_tz = patch.default_timezone.strip() or "Asia/Shanghai"
        validate_timezone(clean_tz, message_prefix="无效的默认 IANA 时区")
        site_changed |= tracker.set_if_changed("default_timezone", clean_tz)
    if patch.default_locale is not None:
        raw_locale = patch.default_locale.strip()
        if not raw_locale:
            normalized_loc = "en"
        else:
            parsed_loc = normalize_locale(raw_locale)
            if parsed_loc is None:
                raise ValidationError(
                    t(
                        "error.invalid_locale",
                        locale=raw_locale,
                        supported=", ".join(SUPPORTED_LOCALES),
                    )
                )
            normalized_loc = parsed_loc
        site_changed |= tracker.set_if_changed("default_locale", normalized_loc)
    return site_changed


def _apply_llm_settings(
    settings: InstanceSettings,
    cipher: SecretCipher,
    tracker: _FieldPatchTracker,
    summary_parts: list[str],
    patch: InstanceSettingsPatch,
) -> bool:
    llm_changed = False
    if patch.llm_base_url is not None:
        llm_changed |= tracker.set_if_changed(
            "llm_base_url", validate_http_url(patch.llm_base_url, "模型 Base URL")
        )
    if patch.llm_model is not None:
        llm_changed |= tracker.set_if_changed("llm_model", patch.llm_model.strip())
    if patch.llm_planning_model is not None:
        llm_changed |= tracker.set_if_changed("llm_planning_model", patch.llm_planning_model.strip())
    if patch.llm_negotiation_model is not None:
        llm_changed |= tracker.set_if_changed("llm_negotiation_model", patch.llm_negotiation_model.strip())
    if patch.clear_llm_api_key:
        llm_changed |= tracker.set_if_changed("llm_api_key_encrypted", "", field_name="llm_api_key")
    elif patch.llm_api_key is not None and patch.llm_api_key.strip():
        settings.llm_api_key_encrypted = cipher.encrypt(patch.llm_api_key.strip())
        tracker.changed.append("llm_api_key")
        llm_changed = True
    if patch.allow_user_byok is not None and tracker.set_if_changed("allow_user_byok", patch.allow_user_byok):
        summary_parts.append(
            "开放客户端个人 API Key" if patch.allow_user_byok else "关闭个人 API Key（仅服务端托管）"
        )
    if patch.free_daily_ai_limit is not None:
        if not (0 <= patch.free_daily_ai_limit <= 100000):
            raise ValidationError("免费版每日 AI 额度需在 0–100000 之间。")
        llm_changed |= tracker.set_if_changed("free_daily_ai_limit", patch.free_daily_ai_limit)
    if patch.pro_daily_ai_limit is not None:
        if not (0 <= patch.pro_daily_ai_limit <= 1000000):
            raise ValidationError("专业版每日 AI 额度需在 0–1000000 之间。")
        llm_changed |= tracker.set_if_changed("pro_daily_ai_limit", patch.pro_daily_ai_limit)
    return llm_changed


def _broadcast_announcement(
    uow: UnitOfWork,
    id_gen: IdGenerator,
    actor: User,
    settings: InstanceSettings,
    now: datetime,
) -> None:
    active_users = [u for u in uow.users.list_all() if not u.is_disabled]
    uow.notifications.create_user_notifications_bulk(
        [
            UserNotification(
                notif_id=id_gen.new_id("unot"),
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


class AdminSettingsMixin:
    """Admin step-up sessions, overview, settings, and SMTP probe mixed into AdminService."""

    _uow_factory: UoWFactory
    _clock: Clock
    _id_gen: IdGenerator
    _hasher: PasswordHasher
    _cipher: SecretCipher
    _mailer: EmailSender
    _db_path: Path | None
    _session_ttl_minutes: int

    def create_admin_session(self, *, user_id: str, password: str) -> tuple[User, str, datetime]:
        if not password:
            raise UnauthorizedError("请输入当前管理员密码进行二次验证。")
        with self._uow_factory() as uow:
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
            append_audit_log(
                uow,
                self._id_gen,
                self._clock,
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
        with self._uow_factory() as uow:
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
        with self._uow_factory() as uow:
            uow.admin.delete_admin_session(hash_token_sha256(raw_token))
            uow.commit()

    def get_overview(self) -> tuple[InstanceStats, InstanceSettings, bool]:
        now = self._clock.now()
        with self._uow_factory() as uow:
            stats = uow.admin.collect_stats(now, self._db_path)
            settings = uow.admin.get_settings()
        return stats, settings, self._mailer.is_configured(settings)

    def get_settings(self) -> tuple[InstanceSettings, bool]:
        with self._uow_factory() as uow:
            settings = uow.admin.get_settings()
        return settings, self._mailer.is_configured(settings)

    def update_settings(
        self,
        actor: User,
        patch: InstanceSettingsPatch | None = None,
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
        default_locale: str | None = None,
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
    ) -> tuple[InstanceSettings, bool, list[DomainEvent]]:
        if patch is None:
            patch = InstanceSettingsPatch(
                registration_mode=registration_mode,
                email_verification_required=email_verification_required,
                smtp_host=smtp_host,
                smtp_port=smtp_port,
                smtp_username=smtp_username,
                smtp_password=smtp_password,
                clear_smtp_password=clear_smtp_password,
                smtp_from=smtp_from,
                smtp_use_tls=smtp_use_tls,
                public_base_url=public_base_url,
                site_name=site_name,
                site_subtitle=site_subtitle,
                announcement_banner=announcement_banner,
                footer_text=footer_text,
                icp_number=icp_number,
                icp_url=icp_url,
                default_timezone=default_timezone,
                default_locale=default_locale,
                notify_users_on_banner=notify_users_on_banner,
                llm_base_url=llm_base_url,
                llm_model=llm_model,
                llm_planning_model=llm_planning_model,
                llm_negotiation_model=llm_negotiation_model,
                llm_api_key=llm_api_key,
                clear_llm_api_key=clear_llm_api_key,
                allow_user_byok=allow_user_byok,
                free_daily_ai_limit=free_daily_ai_limit,
                pro_daily_ai_limit=pro_daily_ai_limit,
            )

        summary_parts: list[str] = []
        now = self._clock.now()
        events: list[DomainEvent] = []

        with self._uow_factory() as uow:
            settings = uow.admin.get_settings()
            tracker = _FieldPatchTracker(settings)

            if patch.registration_mode is not None and tracker.set_if_changed(
                "registration_mode", patch.registration_mode
            ):
                label = _REG_LABELS.get(patch.registration_mode, patch.registration_mode)
                summary_parts.append(f"注册策略改为「{label}」")
            if patch.email_verification_required is not None and tracker.set_if_changed(
                "email_verification_required", patch.email_verification_required
            ):
                summary_parts.append(
                    "开启注册邮箱验证" if patch.email_verification_required else "关闭注册邮箱验证"
                )

            smtp_changed = _apply_smtp_settings(
                settings,
                self._cipher,
                tracker,
                smtp_host=patch.smtp_host,
                smtp_port=patch.smtp_port,
                smtp_username=patch.smtp_username,
                smtp_password=patch.smtp_password,
                clear_smtp_password=patch.clear_smtp_password,
                smtp_from=patch.smtp_from,
                smtp_use_tls=patch.smtp_use_tls,
            )
            site_changed = _apply_site_settings(tracker, summary_parts, patch)
            llm_changed = _apply_llm_settings(settings, self._cipher, tracker, summary_parts, patch)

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

            if tracker.changed:
                settings.updated_at = now
                uow.admin.save_settings(settings)
                banner_announced = (
                    patch.notify_users_on_banner
                    and "announcement_banner" in tracker.changed
                    and bool(settings.announcement_banner)
                )
                if banner_announced:
                    _broadcast_announcement(uow, self._id_gen, actor, settings, now)
                append_audit_log(
                    uow,
                    self._id_gen,
                    self._clock,
                    actor_user_id=actor.user_id,
                    actor_label=f"@{actor.username}",
                    action="settings.updated",
                    target_type="instance_settings",
                    target_id="singleton",
                    summary="、".join(summary_parts),
                    meta={"changed_fields": tracker.changed},
                    now=now,
                )
                events.append(
                    append_broadcast_event(
                        uow,
                        self._id_gen,
                        actor,
                        event_type="instance.settings_updated",
                        now=now,
                        payload={"updated_at": now.isoformat()},
                    )
                )
                if banner_announced:
                    events.append(
                        append_broadcast_event(
                            uow,
                            self._id_gen,
                            actor,
                            event_type="notification.created",
                            now=now,
                            payload={
                                "category": "platform",
                                "kind": "SITE_ANNOUNCEMENT",
                                "title": "全站公告更新",
                                "body": settings.announcement_banner,
                            },
                        )
                    )
                uow.commit()
            return settings, smtp_configured, events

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
        if not EMAIL_RE.fullmatch(clean_to):
            raise ValidationError("请输入有效的测试收件人邮箱。")
        with self._uow_factory() as uow:
            settings = uow.admin.get_settings()

        effective = replace(settings)
        _apply_smtp_settings(
            effective,
            self._cipher,
            _FieldPatchTracker(effective),
            smtp_host=smtp_host,
            smtp_port=smtp_port,
            smtp_username=smtp_username,
            smtp_password=smtp_password,
            clear_smtp_password=clear_smtp_password,
            smtp_from=smtp_from,
            smtp_use_tls=smtp_use_tls,
        )

        if not self._mailer.is_configured(effective):
            raise ValidationError("请先填写 SMTP 服务器地址与发件人邮箱。")
        try:
            latency_ms = self._mailer.send_test_email(effective, to_email=clean_to)
        except Exception as exc:  # noqa: BLE001
            raise ValidationError(f"SMTP 测试发送失败：{exc}") from exc

        with self._uow_factory() as uow:
            append_audit_log(
                uow,
                self._id_gen,
                self._clock,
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
