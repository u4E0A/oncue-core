"""Admin step-up session verification, instance overview, settings, and SMTP testing."""

from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from oncue.domain.errors import ForbiddenScopeError, UnauthorizedError, ValidationError
from oncue.domain.models import (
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
from oncue.domain.services.admin.audit import append_audit_log
from oncue.domain.services.common import EMAIL_RE, generate_raw_token, hash_token_sha256

_REG_LABELS = {"open": "开放注册", "invite_only": "仅限邀请", "closed": "关闭注册"}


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


def create_admin_session_impl(
    uow_factory: UoWFactory,
    clock: Clock,
    id_gen: IdGenerator,
    hasher: PasswordHasher,
    *,
    session_ttl_minutes: int,
    user_id: str,
    password: str,
) -> tuple[User, str, datetime]:
    if not password:
        raise UnauthorizedError("请输入当前管理员密码进行二次验证。")
    with uow_factory() as uow:
        user = uow.users.get_by_id(user_id)
        if user is None or not user.password_hash:
            raise UnauthorizedError("账号不存在。")
        if user.is_disabled:
            raise ForbiddenScopeError("账号已被禁用。", code="ACCOUNT_DISABLED")
        if not user.is_instance_admin:
            raise ForbiddenScopeError("当前账号不是系统管理员，无法进入系统后台。", code="ADMIN_REQUIRED")
        if not hasher.verify_password(password, user.password_hash):
            raise UnauthorizedError("管理员二次验证密码不正确。")

        now = clock.now()
        expires_at = now + timedelta(minutes=session_ttl_minutes)
        raw_token = generate_raw_token("oc_adm_")
        uow.admin.create_admin_session(
            admin_session_id=id_gen.new_id("adms"),
            user_id=user.user_id,
            token_hash=hash_token_sha256(raw_token),
            created_at=now,
            expires_at=expires_at,
        )
        append_audit_log(
            uow,
            id_gen,
            clock,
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


def authenticate_admin_session_impl(
    uow_factory: UoWFactory,
    clock: Clock,
    raw_token: str | None,
) -> User:
    if not raw_token or not raw_token.startswith("oc_adm_"):
        raise UnauthorizedError("管理后台会话已过期或未通过二次验证。", code="ADMIN_STEP_UP_REQUIRED")
    now = clock.now()
    with uow_factory() as uow:
        uid = uow.admin.get_admin_session_user_id(hash_token_sha256(raw_token), now)
        if uid is None:
            raise UnauthorizedError("管理后台会话已失效，请重新验证密码。", code="ADMIN_STEP_UP_REQUIRED")
        user = uow.users.get_by_id(uid)
        if user is None or user.is_disabled or not user.is_instance_admin:
            raise ForbiddenScopeError("当前账号不再具备系统管理员权限。", code="ADMIN_REQUIRED")
        return user


def revoke_admin_session_impl(uow_factory: UoWFactory, raw_token: str | None) -> None:
    if not raw_token or not raw_token.startswith("oc_adm_"):
        return
    with uow_factory() as uow:
        uow.admin.delete_admin_session(hash_token_sha256(raw_token))
        uow.commit()


def get_overview_impl(
    uow_factory: UoWFactory,
    clock: Clock,
    mailer: EmailSender,
    db_path: Path | None,
) -> tuple[InstanceStats, InstanceSettings, bool]:
    now = clock.now()
    with uow_factory() as uow:
        stats = uow.admin.collect_stats(now, db_path)
        settings = uow.admin.get_settings()
    return stats, settings, mailer.is_configured(settings)


def get_settings_impl(uow_factory: UoWFactory, mailer: EmailSender) -> tuple[InstanceSettings, bool]:
    with uow_factory() as uow:
        settings = uow.admin.get_settings()
    return settings, mailer.is_configured(settings)


def _apply_smtp_settings(
    settings: InstanceSettings,
    cipher: SecretCipher,
    changed_fields: list[str],
    *,
    smtp_host: str | None,
    smtp_port: int | None,
    smtp_username: str | None,
    smtp_password: str | None,
    clear_smtp_password: bool,
    smtp_from: str | None,
    smtp_use_tls: bool | None,
) -> bool:
    smtp_changed = False
    if smtp_host is not None and (clean_host := smtp_host.strip()) != settings.smtp_host:
        settings.smtp_host = clean_host
        changed_fields.append("smtp_host")
        smtp_changed = True
    if smtp_port is not None and _validate_smtp_port(smtp_port) != settings.smtp_port:
        settings.smtp_port = smtp_port
        changed_fields.append("smtp_port")
        smtp_changed = True
    if smtp_username is not None and (clean_user := smtp_username.strip()) != settings.smtp_username:
        settings.smtp_username = clean_user
        changed_fields.append("smtp_username")
        smtp_changed = True
    if clear_smtp_password:
        if settings.smtp_password_encrypted:
            settings.smtp_password_encrypted = ""
            changed_fields.append("smtp_password")
            smtp_changed = True
    elif smtp_password is not None and smtp_password.strip():
        settings.smtp_password_encrypted = cipher.encrypt(smtp_password.strip())
        changed_fields.append("smtp_password")
        smtp_changed = True
    if smtp_from is not None and (clean_from := smtp_from.strip()) != settings.smtp_from:
        settings.smtp_from = clean_from
        changed_fields.append("smtp_from")
        smtp_changed = True
    if smtp_use_tls is not None and smtp_use_tls != settings.smtp_use_tls:
        settings.smtp_use_tls = smtp_use_tls
        changed_fields.append("smtp_use_tls")
        smtp_changed = True
    return smtp_changed


def _apply_site_settings(
    settings: InstanceSettings,
    changed_fields: list[str],
    summary_parts: list[str],
    *,
    public_base_url: str | None,
    site_name: str | None,
    site_subtitle: str | None,
    announcement_banner: str | None,
    footer_text: str | None,
    icp_number: str | None,
    icp_url: str | None,
    default_timezone: str | None,
) -> bool:
    site_changed = False
    if public_base_url is not None:
        clean_url = validate_http_url(public_base_url, "站点公开域名 / 访问地址")
        if clean_url != settings.public_base_url:
            settings.public_base_url = clean_url
            changed_fields.append("public_base_url")
            summary_parts.append("更新站点公开域名")
    if site_name is not None and (clean_site_name := (site_name.strip() or "OnCue")[:40]) != settings.site_name:
        settings.site_name = clean_site_name
        changed_fields.append("site_name")
        site_changed = True
    if site_subtitle is not None and (clean_sub := site_subtitle.strip()[:80]) != settings.site_subtitle:
        settings.site_subtitle = clean_sub
        changed_fields.append("site_subtitle")
        site_changed = True
    if (
        announcement_banner is not None
        and (clean_banner := announcement_banner.strip()[:240]) != settings.announcement_banner
    ):
        settings.announcement_banner = clean_banner
        changed_fields.append("announcement_banner")
        site_changed = True
    if footer_text is not None and (clean_footer := footer_text.strip()[:160]) != settings.footer_text:
        settings.footer_text = clean_footer
        changed_fields.append("footer_text")
        site_changed = True
    if icp_number is not None and (clean_icp := icp_number.strip()[:64]) != settings.icp_number:
        settings.icp_number = clean_icp
        changed_fields.append("icp_number")
        site_changed = True
    if icp_url is not None:
        clean_icp_url = validate_http_url(icp_url, "备案跳转链接", max_len=200)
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
    return site_changed


def _apply_llm_settings(
    settings: InstanceSettings,
    cipher: SecretCipher,
    changed_fields: list[str],
    summary_parts: list[str],
    *,
    llm_base_url: str | None,
    llm_model: str | None,
    llm_planning_model: str | None,
    llm_negotiation_model: str | None,
    llm_api_key: str | None,
    clear_llm_api_key: bool,
    allow_user_byok: bool | None,
    free_daily_ai_limit: int | None,
    pro_daily_ai_limit: int | None,
) -> bool:
    llm_changed = False
    if llm_base_url is not None:
        clean_llm_url = llm_base_url.strip().rstrip("/")
        if clean_llm_url and not clean_llm_url.startswith(("http://", "https://")):
            raise ValidationError("模型 Base URL 必须以 http:// 或 https:// 开头。")
        if clean_llm_url != settings.llm_base_url:
            settings.llm_base_url = clean_llm_url
            changed_fields.append("llm_base_url")
            llm_changed = True
    if llm_model is not None and (clean_model := llm_model.strip()) != settings.llm_model:
        settings.llm_model = clean_model
        changed_fields.append("llm_model")
        llm_changed = True
    if llm_planning_model is not None and (clean_plan := llm_planning_model.strip()) != settings.llm_planning_model:
        settings.llm_planning_model = clean_plan
        changed_fields.append("llm_planning_model")
        llm_changed = True
    if (
        llm_negotiation_model is not None
        and (clean_neg := llm_negotiation_model.strip()) != settings.llm_negotiation_model
    ):
        settings.llm_negotiation_model = clean_neg
        changed_fields.append("llm_negotiation_model")
        llm_changed = True
    if clear_llm_api_key:
        if settings.llm_api_key_encrypted:
            settings.llm_api_key_encrypted = ""
            changed_fields.append("llm_api_key")
            llm_changed = True
    elif llm_api_key is not None and llm_api_key.strip():
        settings.llm_api_key_encrypted = cipher.encrypt(llm_api_key.strip())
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


def update_settings_impl(
    uow_factory: UoWFactory,
    clock: Clock,
    id_gen: IdGenerator,
    cipher: SecretCipher,
    mailer: EmailSender,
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
    now = clock.now()

    with uow_factory() as uow:
        settings = uow.admin.get_settings()
        if registration_mode is not None and registration_mode != settings.registration_mode:
            settings.registration_mode = registration_mode
            changed_fields.append("registration_mode")
            summary_parts.append(f"注册策略改为「{_REG_LABELS.get(registration_mode, registration_mode)}」")
        if (
            email_verification_required is not None
            and email_verification_required != settings.email_verification_required
        ):
            settings.email_verification_required = email_verification_required
            changed_fields.append("email_verification_required")
            summary_parts.append("开启注册邮箱验证" if email_verification_required else "关闭注册邮箱验证")

        smtp_changed = _apply_smtp_settings(
            settings,
            cipher,
            changed_fields,
            smtp_host=smtp_host,
            smtp_port=smtp_port,
            smtp_username=smtp_username,
            smtp_password=smtp_password,
            clear_smtp_password=clear_smtp_password,
            smtp_from=smtp_from,
            smtp_use_tls=smtp_use_tls,
        )
        site_changed = _apply_site_settings(
            settings,
            changed_fields,
            summary_parts,
            public_base_url=public_base_url,
            site_name=site_name,
            site_subtitle=site_subtitle,
            announcement_banner=announcement_banner,
            footer_text=footer_text,
            icp_number=icp_number,
            icp_url=icp_url,
            default_timezone=default_timezone,
        )
        llm_changed = _apply_llm_settings(
            settings,
            cipher,
            changed_fields,
            summary_parts,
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

        if site_changed:
            summary_parts.append("更新站点品牌与区域设置")
        if smtp_changed:
            summary_parts.append("更新 SMTP 发信配置")
        if llm_changed:
            summary_parts.append("更新官方 AI 模型与额度配置")

        smtp_configured = mailer.is_configured(settings)
        if settings.email_verification_required and not smtp_configured:
            raise ValidationError(
                "开启注册邮箱验证前，请先完成 SMTP 邮件服务配置。",
                code="SMTP_REQUIRED",
            )

        if changed_fields:
            settings.updated_at = now
            uow.admin.save_settings(settings)
            if notify_users_on_banner and "announcement_banner" in changed_fields and settings.announcement_banner:
                _broadcast_announcement(uow, id_gen, actor, settings, now)
            append_audit_log(
                uow,
                id_gen,
                clock,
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


def test_smtp_impl(
    uow_factory: UoWFactory,
    clock: Clock,
    id_gen: IdGenerator,
    cipher: SecretCipher,
    mailer: EmailSender,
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
    with uow_factory() as uow:
        settings = uow.admin.get_settings()

    updates: dict[str, Any] = {}
    if smtp_host is not None:
        updates["smtp_host"] = smtp_host.strip()
    if smtp_port is not None:
        updates["smtp_port"] = _validate_smtp_port(smtp_port)
    if smtp_username is not None:
        updates["smtp_username"] = smtp_username.strip()
    if clear_smtp_password:
        updates["smtp_password_encrypted"] = ""
    elif smtp_password is not None and smtp_password.strip():
        updates["smtp_password_encrypted"] = cipher.encrypt(smtp_password.strip())
    if smtp_from is not None:
        updates["smtp_from"] = smtp_from.strip()
    if smtp_use_tls is not None:
        updates["smtp_use_tls"] = smtp_use_tls
    effective = replace(settings, **updates) if updates else settings

    if not mailer.is_configured(effective):
        raise ValidationError("请先填写 SMTP 服务器地址与发件人邮箱。")
    try:
        latency_ms = mailer.send_test_email(effective, to_email=clean_to)
    except Exception as exc:  # noqa: BLE001
        raise ValidationError(f"SMTP 测试发送失败：{exc}") from exc

    with uow_factory() as uow:
        append_audit_log(
            uow,
            id_gen,
            clock,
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
