"""Unified Authentication, Registration, Sessions, Preferences, PAT/Bot Tokens & BYOK LLM."""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from oncue.domain.commercial import BillingProvider
from oncue.domain.errors import (
    AIQuotaExceededError,
    ForbiddenScopeError,
    NotFoundError,
    UnauthorizedError,
    ValidationError,
)
from oncue.domain.models import (
    AIQuotaSnapshot,
    ApiToken,
    EmailVerificationTokenRecord,
    InstanceSettings,
    LLMConfigRecord,
    MemberStatus,
    PasswordResetTokenRecord,
    Principal,
    Scope,
    ScopeMember,
    User,
    UserPreferences,
    WorkPreset,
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
from oncue.domain.rules.time_resolver import preset_bounds
from oncue.domain.services.common import (
    EMAIL_RE,
    MIN_PASSWORD_LENGTH,
    generate_raw_token,
    hash_token_sha256,
    normalize_handle,
)

ALL_USER_PERMISSIONS: frozenset[str] = frozenset(
    {
        "schedule:read",
        "tasks:read",
        "tasks:write",
        "tasks:act",
        "facts:read",
        "facts:write",
        "radar:read",
        "ingest:run",
        "rebalance:act",
        "scopes:admin",
        "webhooks:manage",
        "bridges:manage",
    }
)

_USERNAME_RE = re.compile(r"^[a-zA-Z0-9_.-]{2,32}$")
_EMAIL_RE = EMAIL_RE


@dataclass(slots=True)
class RegisterOutcome:
    user: User
    session_token: str | None
    verification_required: bool
    verification_delivery: Literal["none", "smtp", "manual_required"] = "none"
    message: str | None = None


class AuthService:
    def __init__(
        self,
        uow_factory: UoWFactory,
        clock: Clock,
        id_gen: IdGenerator,
        password_hasher: PasswordHasher,
        cipher: SecretCipher,
        mailer: EmailSender | None = None,
        *,
        quota_enforcement_enabled: bool = False,
        billing_provider: BillingProvider | None = None,
        url_validator: Callable[[str], str] | None = None,
    ) -> None:
        self._uow_factory: UoWFactory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._hasher = password_hasher
        self._cipher = cipher
        self._mailer = mailer
        self._quota_enforcement_enabled = quota_enforcement_enabled
        self._billing_provider = billing_provider
        self._url_validator = url_validator

    def set_billing_provider(self, provider: BillingProvider | None) -> None:
        self._billing_provider = provider

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()

    def has_any_users(self) -> bool:
        with self._uow() as uow:
            return uow.users.count_users() > 0

    def get_instance_policy_summary(self) -> tuple[InstanceSettings, bool]:
        with self._uow() as uow:
            settings = uow.admin.get_settings()
        smtp_ok = bool(self._mailer is not None and self._mailer.is_configured(settings))
        return settings, smtp_ok

    @staticmethod
    def _build_verification_url(settings: InstanceSettings, raw_token: str, base_url_fallback: str) -> str:
        base = (settings.public_base_url or base_url_fallback).strip().rstrip("/")
        return f"{base}/verify-email?token={raw_token}" if base else f"/verify-email?token={raw_token}"

    @staticmethod
    def _build_password_reset_url(settings: InstanceSettings, raw_token: str, base_url_fallback: str) -> str:
        base = (settings.public_base_url or base_url_fallback).strip().rstrip("/")
        return f"{base}/reset-password?token={raw_token}" if base else f"/reset-password?token={raw_token}"

    def _prepare_verification_record(
        self,
        uow: UnitOfWork,
        user: User,
        now: datetime,
    ) -> str:
        if not user.email:
            raise ValidationError("该账号尚未绑定邮箱，无法发送验证邮件。")
        uow.admin.invalidate_pending_email_tokens(user.user_id, now)
        raw_token = generate_raw_token("oc_evf_")
        uow.admin.create_email_verification_token(
            EmailVerificationTokenRecord(
                token_id=self._id_gen.new_id("evf"),
                user_id=user.user_id,
                email=user.email,
                token_hash=hash_token_sha256(raw_token),
                created_at=now,
                expires_at=now + timedelta(hours=24),
            )
        )
        return raw_token

    def register_user(
        self,
        *,
        username: str | None = None,
        display_name: str,
        password: str,
        confirm_password: str | None = None,
        email: str | None = None,
        timezone: str | None = None,
        create_default_workspace: bool = True,
    ) -> tuple[User, str]:
        outcome = self.register_user_with_policy(
            username=username,
            display_name=display_name,
            password=password,
            confirm_password=confirm_password,
            email=email,
            timezone=timezone,
            create_default_workspace=create_default_workspace,
        )
        if outcome.session_token is None:
            raise ForbiddenScopeError(
                outcome.message or "需要完成邮箱验证后才能登录。",
                code="EMAIL_NOT_VERIFIED",
            )
        return outcome.user, outcome.session_token

    def register_user_with_policy(
        self,
        *,
        username: str | None = None,
        display_name: str,
        password: str,
        confirm_password: str | None = None,
        email: str | None = None,
        timezone: str | None = None,
        create_default_workspace: bool = True,
        has_valid_invite: bool = False,
        base_url_fallback: str = "",
    ) -> RegisterOutcome:
        email_clean = email.strip().lower() if email and email.strip() else None
        if email_clean is not None and not _EMAIL_RE.fullmatch(email_clean):
            raise ValidationError("请输入有效的邮箱地址。")

        raw_handle = normalize_handle(username)
        if not raw_handle:
            if email_clean is None:
                raise ValidationError("请填写用户名或绑定邮箱。")
            local_part = re.sub(r"[^a-zA-Z0-9_.-]+", "_", email_clean.split("@", 1)[0]).strip("._-")
            base_handle = (local_part if len(local_part) >= 2 else "member")[:24]
            raw_handle = base_handle
        elif not _USERNAME_RE.fullmatch(raw_handle):
            raise ValidationError("账号 ID 需为 2–32 位字母、数字、下划线、点或连字符。")

        if len(password) < MIN_PASSWORD_LENGTH:
            raise ValidationError(f"密码至少需要 {MIN_PASSWORD_LENGTH} 个字符。")
        if confirm_password is not None and confirm_password != password:
            raise ValidationError("两次输入的密码不一致。")
        explicit_tz = timezone.strip() if timezone and timezone.strip() else None
        if explicit_tz is not None:
            self._validate_timezone(explicit_tz)

        settings_snapshot: InstanceSettings
        pending_verif_token: str | None = None
        verification_required = False
        raw_session: str | None = None

        with self._uow() as uow:
            settings_snapshot = uow.admin.get_settings()
            resolved_tz = explicit_tz or settings_snapshot.default_timezone or "Asia/Shanghai"
            self._validate_timezone(resolved_tz)
            is_first_user = uow.users.count_users() == 0

            if not is_first_user:
                if settings_snapshot.registration_mode == "closed":
                    raise ForbiddenScopeError(
                        "当前站点已关闭新用户注册，请联系管理员。",
                        code="REGISTRATION_CLOSED",
                    )
                if settings_snapshot.registration_mode == "invite_only" and not has_valid_invite:
                    raise ForbiddenScopeError("当前实例仅允许通过有效邀请链接注册。", code="INVITE_REQUIRED")
                if settings_snapshot.email_verification_required and email_clean is None:
                    raise ValidationError("当前站点开启了邮箱验证，注册时请填写邮箱。")

            if not (username or "").strip():
                candidate = raw_handle
                suffix = 1
                while uow.users.get_by_username(candidate) is not None:
                    suffix += 1
                    candidate = f"{raw_handle[:26]}_{suffix}"
                username_clean = candidate
            else:
                username_clean = raw_handle
                if uow.users.get_by_username(username_clean) is not None:
                    raise ValidationError(f"账号 ID '@{username_clean}' 已被使用。")
            if email_clean is not None and uow.users.get_by_email(email_clean) is not None:
                raise ValidationError("该邮箱已被注册。")

            now = self._clock.now()
            resolved_display = (display_name.strip() or username_clean)[:30]
            email_verified_at = now if (is_first_user and email_clean is not None) else None
            user = User(
                user_id=self._id_gen.new_id("u"),
                username=username_clean,
                email=email_clean,
                display_name=resolved_display,
                password_hash=self._hasher.hash_password(password),
                created_at=now,
                is_instance_admin=is_first_user,
                is_disabled=False,
                email_verified_at=email_verified_at,
            )
            uow.users.save(user)
            uow.users.save_preferences(UserPreferences(user_id=user.user_id, timezone=resolved_tz))

            # Always create personal private scope ("私事")
            personal = Scope(
                scope_id=user.personal_scope_id,
                name="私事",
                parent_scope_id=None,
                liaison_user_id=user.user_id,
                accent_color="#7C3AED",
                created_at=now,
            )
            uow.scopes.save_scope(personal)
            uow.scopes.save_member(
                ScopeMember(
                    scope_id=personal.scope_id,
                    user_id=user.user_id,
                    display_name=resolved_display,
                    unique_aliases=["我"],
                    status=MemberStatus.ACTIVE,
                    role="OWNER",
                    username=username_clean,
                )
            )

            # Create initial working workspace when user registers standalone (not solely joining via invite)
            if create_default_workspace:
                default_exists = uow.scopes.get_scope("default") is not None
                ws_id = f"ws_{user.user_id}" if default_exists else "default"
                ws_name = "我的工作区" if default_exists else "默认工作区"
                ws = Scope(
                    scope_id=ws_id,
                    name=ws_name,
                    parent_scope_id=None,
                    liaison_user_id=user.user_id,
                    accent_color="#4F46E5",
                    created_at=now,
                )
                uow.scopes.save_scope(ws)
                uow.scopes.save_member(
                    ScopeMember(
                        scope_id=ws.scope_id,
                        user_id=user.user_id,
                        display_name=resolved_display,
                        unique_aliases=[],
                        status=MemberStatus.ACTIVE,
                        role="OWNER",
                        username=username_clean,
                    )
                )

            if settings_snapshot.email_verification_required and not is_first_user:
                verification_required = True
                pending_verif_token = self._prepare_verification_record(uow, user, now)
            else:
                raw_session = generate_raw_token("oc_ses_")
                uow.users.create_session(
                    session_id=self._id_gen.new_id("ses"),
                    user_id=user.user_id,
                    token_hash=hash_token_sha256(raw_session),
                    created_at=now,
                    expires_at=now + timedelta(days=30),
                )
            uow.commit()

        delivery: Literal["none", "smtp", "manual_required"] = "none"
        message: str | None = None
        if verification_required and pending_verif_token and user.email:
            verif_url = self._build_verification_url(
                settings_snapshot, pending_verif_token, base_url_fallback
            )
            sent = False
            if self._mailer is not None and self._mailer.is_configured(settings_snapshot):
                sent, _err = self._mailer.send_verification_email(
                    settings_snapshot,
                    to_email=user.email,
                    display_name=user.display_name,
                    verification_url=verif_url,
                    raw_token=pending_verif_token,
                )
            if sent:
                delivery = "smtp"
                message = f"验证邮件已发送至 {user.email}，请前往邮箱点击验证链接激活账号。"
            else:
                delivery = "manual_required"
                message = "验证邮件暂未发出，请稍后重试或联系管理员核实邮箱状态。"

        return RegisterOutcome(
            user=user,
            session_token=raw_session,
            verification_required=verification_required,
            verification_delivery=delivery,
            message=message,
        )

    def login(self, *, username_or_email: str, password: str) -> tuple[User, str]:
        ident = normalize_handle(username_or_email)
        with self._uow() as uow:
            user = uow.users.get_by_username(ident) or uow.users.get_by_email(ident)
            if user is None or not user.password_hash:
                raise UnauthorizedError("账号或密码错误。")
            if not self._hasher.verify_password(password, user.password_hash):
                raise UnauthorizedError("账号或密码错误。")
            if user.is_disabled:
                raise ForbiddenScopeError("该账号已被管理员禁用，请联系系统管理员。", code="ACCOUNT_DISABLED")

            settings = uow.admin.get_settings()
            if (
                settings.email_verification_required
                and not user.is_instance_admin
                and user.email_verified_at is None
            ):
                smtp_ok = bool(self._mailer is not None and self._mailer.is_configured(settings))
                raise ForbiddenScopeError(
                    "当前站点开启了邮箱验证，请先验证邮箱后再登录。",
                    code="EMAIL_NOT_VERIFIED",
                    meta={"email": user.email or "", "smtp_configured": smtp_ok},
                )

            now = self._clock.now()
            raw_session = generate_raw_token("oc_ses_")
            uow.users.create_session(
                session_id=self._id_gen.new_id("ses"),
                user_id=user.user_id,
                token_hash=hash_token_sha256(raw_session),
                created_at=now,
                expires_at=now + timedelta(days=30),
            )
            uow.commit()
            return user, raw_session

    def logout(self, raw_session: str) -> None:
        with self._uow() as uow:
            uow.users.delete_session(hash_token_sha256(raw_session))
            uow.commit()

    def get_current_session_id(self, raw_token: str | None) -> str | None:
        if not raw_token or raw_token.startswith(("oc_pat_", "oc_bot_")):
            return None
        now = self._clock.now()
        with self._uow() as uow:
            info = uow.users.get_session_info(hash_token_sha256(raw_token), now)
            return info[0] if info is not None else None

    def authenticate_bearer_or_session(self, raw_token: str | None) -> Principal:
        if not raw_token:
            raise UnauthorizedError("请先登录或提供有效访问令牌。")

        token_hash = hash_token_sha256(raw_token)
        now = self._clock.now()
        if raw_token.startswith(("oc_pat_", "oc_bot_")):
            with self._uow() as uow:
                tok = uow.tokens.get_by_hash(token_hash)
                if tok is None or tok.revoked_at is not None:
                    raise UnauthorizedError("访问令牌无效或已吊销。")
                if tok.expires_at is not None and tok.expires_at <= now:
                    raise UnauthorizedError("访问令牌已过期。")
                if tok.user_id:
                    owner = uow.users.get_by_id(tok.user_id)
                    if owner is None or owner.is_disabled:
                        raise UnauthorizedError("所属账号已被禁用。", code="ACCOUNT_DISABLED")
                uow.tokens.touch_last_used(tok.token_id, now)
                uow.commit()
                return Principal(
                    principal_type=tok.token_type,
                    user_id=tok.user_id,
                    token_id=tok.token_id,
                    permissions=tok.permissions,
                    allowed_scope_ids=tok.allowed_scope_ids,
                    is_instance_admin=False,
                )

        with self._uow() as uow:
            info = uow.users.get_session_info(token_hash, now)
            if info is not None:
                user = uow.users.get_by_id(info[1])
                if user is None or user.is_disabled:
                    raise UnauthorizedError("该账号已被管理员禁用。", code="ACCOUNT_DISABLED")
                return Principal(
                    principal_type="user",
                    user_id=info[1],
                    token_id=None,
                    permissions=ALL_USER_PERMISSIONS,
                    allowed_scope_ids=None,
                    is_instance_admin=user.is_instance_admin,
                )
        raise UnauthorizedError("会话已失效，请重新登录。")

    def get_user_and_prefs(self, user_id: str) -> tuple[User, UserPreferences]:
        with self._uow() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None:
                raise NotFoundError("用户不存在。")
            prefs = uow.users.get_preferences(user_id) or UserPreferences(user_id=user_id)
            return user, prefs

    def search_directory(self, query: str, *, limit: int = 10) -> list[User]:
        cleaned = query.strip()
        if not cleaned:
            return []
        with self._uow() as uow:
            return uow.users.search_users(cleaned, limit=limit)

    def update_profile(
        self,
        user_id: str,
        *,
        username: str | None = None,
        display_name: str | None = None,
        email: str | None = None,
        clear_email: bool = False,
    ) -> tuple[User, UserPreferences]:
        with self._uow() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None:
                raise NotFoundError("用户不存在。")

            if username is not None:
                cleaned_un = normalize_handle(username)
                if not _USERNAME_RE.fullmatch(cleaned_un):
                    raise ValidationError("账号 ID 需为 2–32 位字母、数字、下划线、点或连字符。")
                other_un = uow.users.get_by_username(cleaned_un)
                if other_un is not None and other_un.user_id != user.user_id:
                    raise ValidationError(f"账号 ID '@{cleaned_un}' 已被其他账号占用。")
                user.username = cleaned_un

            if display_name is not None:
                cleaned_dn = display_name.strip()
                if not cleaned_dn:
                    raise ValidationError("显示名称不能为空。")
                user.display_name = cleaned_dn[:30]
                uow.scopes.update_active_member_display_name(user.user_id, user.display_name)

            if clear_email:
                user.email = None
                user.email_verified_at = None
            elif email is not None:
                cleaned_em = email.strip().lower()
                if cleaned_em:
                    if not _EMAIL_RE.fullmatch(cleaned_em):
                        raise ValidationError("请输入有效的邮箱地址。")
                    other = uow.users.get_by_email(cleaned_em)
                    if other is not None and other.user_id != user.user_id:
                        raise ValidationError("该邮箱已被其他账号使用。")
                    if cleaned_em != (user.email or ""):
                        user.email = cleaned_em
                        user.email_verified_at = None
                else:
                    user.email = None
                    user.email_verified_at = None

            uow.users.save(user)
            prefs = uow.users.get_preferences(user_id) or UserPreferences(user_id=user_id)
            uow.commit()
            return user, prefs

    def verify_email_token(self, raw_token: str) -> User:
        token_clean = raw_token.strip()
        if not token_clean:
            raise ValidationError("请提供邮箱验证令牌。")
        now = self._clock.now()
        token_hash = hash_token_sha256(token_clean)
        with self._uow() as uow:
            rec = uow.admin.get_email_verification_token(token_hash)
            if rec is None:
                raise NotFoundError("验证链接无效或不存在。")
            if rec.consumed_at is not None:
                raise ValidationError("该验证链接已使用，请直接登录或重新发送。")
            if rec.expires_at <= now:
                raise ValidationError("该验证链接已过期，请重新获取。")
            user = uow.users.get_by_id(rec.user_id)
            if user is None:
                raise NotFoundError("账号不存在。")
            if (user.email or "").lower() != rec.email.lower():
                raise ValidationError("绑定邮箱已变更，该验证链接已失效。")
            user.email_verified_at = now
            uow.users.save(user)
            uow.admin.mark_email_verification_consumed(rec.token_id, now)
            uow.admin.invalidate_pending_email_tokens(user.user_id, now)
            uow.commit()
            return user

    def request_email_verification(
        self,
        username_or_email: str,
        *,
        base_url_fallback: str = "",
    ) -> dict[str, Any]:
        ident = normalize_handle(username_or_email)
        if not ident:
            raise ValidationError("请输入账号 ID 或绑定邮箱。")
        now = self._clock.now()
        settings_snapshot: InstanceSettings
        raw_token: str | None = None
        target_user: User | None = None

        with self._uow() as uow:
            settings_snapshot = uow.admin.get_settings()
            target_user = uow.users.get_by_username(ident) or uow.users.get_by_email(ident)
            if (
                target_user is not None
                and not target_user.is_disabled
                and target_user.email
                and target_user.email_verified_at is None
            ):
                raw_token = self._prepare_verification_record(uow, target_user, now)
                uow.commit()

        if target_user is None or target_user.is_disabled or not target_user.email:
            return {
                "delivery": "ignored",
                "sent": False,
                "message": "若该账号存在且已绑定未验证邮箱，将按实例配置处理验证。",
            }
        if target_user.email_verified_at is not None:
            return {
                "delivery": "already_verified",
                "sent": False,
                "message": "该账号邮箱已完成验证，可直接登录。",
            }
        if raw_token is None:
            return {
                "delivery": "manual_required",
                "sent": False,
                "message": "验证邮件暂未发出，请稍后重试或联系管理员核实邮箱状态。",
            }

        verif_url = self._build_verification_url(settings_snapshot, raw_token, base_url_fallback)
        if self._mailer is not None and self._mailer.is_configured(settings_snapshot):
            sent, err = self._mailer.send_verification_email(
                settings_snapshot,
                to_email=target_user.email,
                display_name=target_user.display_name,
                verification_url=verif_url,
                raw_token=raw_token,
            )
            if sent:
                return {
                    "delivery": "smtp",
                    "sent": True,
                    "message": "验证邮件已重新发送，请查收邮箱。",
                }
            return {
                "delivery": "manual_required",
                "sent": False,
                "message": f"验证邮件暂未发出（{err or '未知错误'}），请稍后重试或联系管理员核实邮箱状态。",
            }
        return {
            "delivery": "manual_required",
            "sent": False,
            "message": "验证邮件暂未发出，请稍后重试或联系管理员核实邮箱状态。",
        }

    def request_password_reset(
        self,
        username_or_email: str,
        *,
        base_url_fallback: str = "",
    ) -> dict[str, Any]:
        ident = normalize_handle(username_or_email)
        if not ident:
            raise ValidationError("请输入账号 ID 或绑定邮箱。")
        mailer = self._mailer
        now = self._clock.now()
        settings_snapshot: InstanceSettings
        raw_token: str | None = None
        target_user: User | None = None

        with self._uow() as uow:
            settings_snapshot = uow.admin.get_settings()
            if mailer is None or not mailer.is_configured(settings_snapshot):
                raise ValidationError(
                    "当前站点未配置邮件服务，请联系管理员协助重置密码。",
                    code="SMTP_REQUIRED",
                )
            target_user = uow.users.get_by_username(ident) or uow.users.get_by_email(ident)
            if target_user is not None and not target_user.is_disabled and target_user.email:
                uow.admin.invalidate_pending_password_reset_tokens(target_user.user_id, now)
                raw_token = generate_raw_token("oc_rst_")
                uow.admin.create_password_reset_token(
                    PasswordResetTokenRecord(
                        token_id=self._id_gen.new_id("rst"),
                        user_id=target_user.user_id,
                        email=target_user.email,
                        token_hash=hash_token_sha256(raw_token),
                        created_at=now,
                        expires_at=now + timedelta(hours=1),
                    )
                )
                uow.commit()

        neutral_msg = "若该账号存在且已绑定邮箱，重置密码邮件已发送，请查收邮箱（1 小时内有效）。"
        if target_user is None or target_user.is_disabled or not target_user.email or raw_token is None:
            return {"sent": True, "message": neutral_msg}

        reset_url = self._build_password_reset_url(settings_snapshot, raw_token, base_url_fallback)
        sent, err = mailer.send_password_reset_email(
            settings_snapshot,
            to_email=target_user.email,
            display_name=target_user.display_name,
            reset_url=reset_url,
            raw_token=raw_token,
        )
        if sent:
            return {"sent": True, "message": neutral_msg}
        return {
            "sent": False,
            "message": f"重置邮件发送失败（{err or '未知错误'}），请稍后重试或联系管理员。",
        }

    def reset_password_with_token(self, *, raw_token: str, new_password: str) -> User:
        token_clean = raw_token.strip()
        if not token_clean:
            raise ValidationError("请提供密码重置令牌。")
        if len(new_password) < MIN_PASSWORD_LENGTH:
            raise ValidationError(f"新密码至少需要 {MIN_PASSWORD_LENGTH} 个字符。")
        now = self._clock.now()
        token_hash = hash_token_sha256(token_clean)
        with self._uow() as uow:
            rec = uow.admin.get_password_reset_token(token_hash)
            if rec is None:
                raise NotFoundError("重置链接无效或不存在。")
            if rec.consumed_at is not None:
                raise ValidationError("该重置链接已使用，请重新申请或直接登录。")
            if rec.expires_at <= now:
                raise ValidationError("该重置链接已过期，请重新申请。")
            user = uow.users.get_by_id(rec.user_id)
            if user is None:
                raise NotFoundError("账号不存在。")
            if user.is_disabled:
                raise ForbiddenScopeError("该账号已被管理员禁用，请联系系统管理员。", code="ACCOUNT_DISABLED")
            if (user.email or "").lower() != rec.email.lower():
                raise ValidationError("绑定邮箱已变更，该重置链接已失效。")

            user.password_hash = self._hasher.hash_password(new_password)
            uow.users.save(user)
            uow.admin.mark_password_reset_consumed(rec.token_id, now)
            uow.admin.invalidate_pending_password_reset_tokens(user.user_id, now)
            uow.users.delete_all_sessions(user.user_id)
            uow.admin.delete_admin_sessions_for_user(user.user_id)
            uow.commit()
            return user

    def change_password(
        self,
        user_id: str,
        *,
        current_password: str,
        new_password: str,
        keep_session_id: str | None = None,
        revoke_other_sessions: bool = True,
    ) -> int:
        if len(new_password) < MIN_PASSWORD_LENGTH:
            raise ValidationError(f"新密码至少需要 {MIN_PASSWORD_LENGTH} 个字符。")
        with self._uow() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None or not user.password_hash:
                raise NotFoundError("用户不存在。")
            if not self._hasher.verify_password(current_password, user.password_hash):
                raise UnauthorizedError("当前密码不正确。")
            user.password_hash = self._hasher.hash_password(new_password)
            uow.users.save(user)

            revoked = 0
            if revoke_other_sessions:
                if keep_session_id:
                    revoked = uow.users.delete_other_sessions(user_id, keep_session_id)
                else:
                    revoked = uow.users.delete_all_sessions(user_id)
            uow.commit()
            return revoked

    def list_sessions(
        self,
        user_id: str,
        *,
        current_session_id: str | None = None,
    ) -> list[dict[str, object]]:
        now = self._clock.now()
        with self._uow() as uow:
            rows = uow.users.list_sessions(user_id, now)
            return [
                {
                    "session_id": s.session_id,
                    "created_at": s.created_at.isoformat(),
                    "expires_at": s.expires_at.isoformat(),
                    "is_current": current_session_id is not None and s.session_id == current_session_id,
                }
                for s in rows
            ]

    def revoke_session(self, user_id: str, session_id: str) -> None:
        with self._uow() as uow:
            ok = uow.users.delete_session_by_id(session_id, user_id)
            if not ok:
                raise NotFoundError("会话不存在或已过期。")
            uow.commit()

    def logout_all(self, user_id: str, *, keep_session_id: str | None = None) -> int:
        with self._uow() as uow:
            if keep_session_id:
                count = uow.users.delete_other_sessions(user_id, keep_session_id)
            else:
                count = uow.users.delete_all_sessions(user_id)
            uow.commit()
            return count

    def update_preferences(
        self,
        user_id: str,
        *,
        display_name: str | None = None,
        work_preset: WorkPreset | None = None,
        work_start_min: int | None = None,
        work_end_min: int | None = None,
        timezone: str | None = None,
        quiet_start_min: int | None = None,
        quiet_end_min: int | None = None,
        clear_quiet_hours: bool = False,
        cooldown_minutes: int | None = None,
        due_soon_minutes: int | None = None,
    ) -> tuple[User, UserPreferences]:
        if timezone is not None:
            self._validate_timezone(timezone)
        with self._uow() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None:
                raise NotFoundError("用户不存在。")
            if display_name is not None and display_name.strip():
                user.display_name = display_name.strip()[:30]
                uow.users.save(user)

            prefs = uow.users.get_preferences(user_id) or UserPreferences(user_id=user_id)
            if work_preset is not None:
                prefs.work_preset = work_preset
                if work_preset != WorkPreset.CUSTOM:
                    s, e = preset_bounds(work_preset, prefs.work_start_min, prefs.work_end_min)
                    prefs.work_start_min = s
                    prefs.work_end_min = e
            if work_start_min is not None:
                prefs.work_start_min = max(0, min(23 * 60 + 45, work_start_min))
            if work_end_min is not None:
                prefs.work_end_min = max(prefs.work_start_min + 30, min(24 * 60, work_end_min))
            if timezone is not None:
                prefs.timezone = timezone
            if clear_quiet_hours:
                prefs.quiet_start_min = None
                prefs.quiet_end_min = None
            else:
                if quiet_start_min is not None:
                    prefs.quiet_start_min = max(0, min(23 * 60 + 59, quiet_start_min))
                if quiet_end_min is not None:
                    prefs.quiet_end_min = max(0, min(23 * 60 + 59, quiet_end_min))
            if cooldown_minutes is not None:
                prefs.cooldown_minutes = max(0, min(24 * 60, cooldown_minutes))
            if due_soon_minutes is not None:
                prefs.due_soon_minutes = 0 if due_soon_minutes <= 0 else max(5, min(24 * 60, due_soon_minutes))
            uow.users.save_preferences(prefs)
            uow.commit()
            return user, prefs

    def create_api_token(
        self,
        principal: Principal,
        *,
        token_type: Literal["pat", "bot"],
        name: str,
        permissions: set[str],
        allowed_scope_ids: set[str] | None = None,
        expires_days: int | None = None,
    ) -> tuple[ApiToken, str]:
        if principal.user_id is None:
            raise UnauthorizedError("需要真实用户身份创建令牌。")
        if token_type == "bot" and not allowed_scope_ids:
            raise ValidationError("服务令牌必须绑定允许的工作区，且不能包含个人私事。")
        if token_type == "bot" and allowed_scope_ids:
            for sid in allowed_scope_ids:
                if sid.startswith("personal/"):
                    raise ValidationError("服务令牌不能绑定个人私事。")

        invalid_perms = permissions - ALL_USER_PERMISSIONS
        if invalid_perms:
            raise ValidationError(f"包含未定义权限点: {sorted(invalid_perms)}")

        now = self._clock.now()
        raw_token = generate_raw_token("oc_pat_" if token_type == "pat" else "oc_bot_")
        tok = ApiToken(
            token_id=self._id_gen.new_id("tok"),
            token_type=token_type,
            user_id=principal.user_id,
            name=name.strip() or f"{token_type}-token",
            token_prefix=raw_token[:12],
            token_hash=hash_token_sha256(raw_token),
            permissions=frozenset(permissions),
            allowed_scope_ids=frozenset(allowed_scope_ids) if allowed_scope_ids else None,
            created_at=now,
            expires_at=now + timedelta(days=expires_days) if expires_days else None,
        )
        with self._uow() as uow:
            uow.tokens.create(tok)
            uow.commit()
        return tok, raw_token

    def list_tokens(self, user_id: str) -> list[ApiToken]:
        with self._uow() as uow:
            return uow.tokens.list_for_user(user_id)

    def revoke_token(self, token_id: str, owner_user_id: str) -> None:
        with self._uow() as uow:
            ok = uow.tokens.revoke(token_id, owner_user_id, self._clock.now())
            if not ok:
                raise NotFoundError("令牌不存在。")
            uow.commit()

    def save_llm_config(
        self,
        user_id: str,
        *,
        base_url: str,
        model: str,
        api_key: str,
        planning_model: str | None = None,
        negotiation_model: str | None = None,
    ) -> LLMConfigRecord:
        if not base_url.strip() or not model.strip():
            raise ValidationError("请填写有效的 Base URL 与模型名称。")
        with self._uow() as uow:
            inst = uow.admin.get_settings()
            if not inst.allow_user_byok:
                raise ForbiddenScopeError(
                    "当前站点使用统一 AI 服务，不支持个人自定义 API Key。",
                    code="USER_BYOK_DISABLED",
                )
            clean_base_url = (
                self._url_validator(base_url).rstrip("/")
                if self._url_validator is not None
                else base_url.strip().rstrip("/")
            )
            existing = uow.users.get_llm_config(user_id)
            encrypted_key = (
                self._cipher.encrypt(api_key.strip())
                if api_key.strip()
                else (existing.api_key_encrypted if existing else "")
            )
            cfg = LLMConfigRecord(
                user_id=user_id,
                base_url=clean_base_url,
                model=model.strip(),
                api_key_encrypted=encrypted_key,
                planning_model=planning_model.strip() if planning_model else None,
                negotiation_model=negotiation_model.strip() if negotiation_model else None,
                updated_at=self._clock.now(),
            )
            uow.users.save_llm_config(cfg)
            uow.commit()
            return cfg

    def get_llm_config(self, user_id: str) -> LLMConfigRecord | None:
        with self._uow() as uow:
            return uow.users.get_llm_config(user_id)

    def delete_llm_config(self, user_id: str) -> None:
        with self._uow() as uow:
            inst = uow.admin.get_settings()
            if not inst.allow_user_byok:
                raise ForbiddenScopeError(
                    "当前站点使用统一 AI 服务，不支持个人自定义 API Key。",
                    code="USER_BYOK_DISABLED",
                )
            uow.users.delete_llm_config(user_id)
            uow.commit()

    def _compute_quota_snapshot(
        self, uow: UnitOfWork, user: User, inst: InstanceSettings, usage_date: str
    ) -> AIQuotaSnapshot:
        used_today = uow.admin.get_daily_ai_usage(user.user_id, usage_date)
        if not self._quota_enforcement_enabled and self._billing_provider is None:
            return AIQuotaSnapshot(
                plan_tier=user.plan_tier,
                daily_limit=None,
                used_today=used_today,
                remaining_today=None,
                unlimited_reason="community_edition",
            )
        has_byok = bool(inst.allow_user_byok and uow.users.get_llm_config(user.user_id) is not None)
        if has_byok:
            return AIQuotaSnapshot(
                plan_tier=user.plan_tier,
                daily_limit=None,
                used_today=used_today,
                remaining_today=None,
                unlimited_reason="user_byok",
            )
        if user.is_instance_admin:
            return AIQuotaSnapshot(
                plan_tier=user.plan_tier,
                daily_limit=None,
                used_today=used_today,
                remaining_today=None,
                unlimited_reason="admin",
            )
        if self._billing_provider is not None:
            ent = self._billing_provider.resolve_entitlement(user, inst)
            remaining = max(0, ent.daily_limit - used_today) if ent.daily_limit is not None else None
            return AIQuotaSnapshot(
                plan_tier=ent.plan_tier,
                daily_limit=ent.daily_limit,
                used_today=used_today,
                remaining_today=remaining,
                unlimited_reason=ent.unlimited_reason,
            )
        if user.plan_tier == "unlimited":
            return AIQuotaSnapshot(
                plan_tier=user.plan_tier,
                daily_limit=None,
                used_today=used_today,
                remaining_today=None,
                unlimited_reason="unlimited_plan",
            )
        daily_limit = inst.pro_daily_ai_limit if user.plan_tier == "pro" else inst.free_daily_ai_limit
        remaining = max(0, daily_limit - used_today)
        return AIQuotaSnapshot(
            plan_tier=user.plan_tier,
            daily_limit=daily_limit,
            used_today=used_today,
            remaining_today=remaining,
            unlimited_reason=None,
        )

    def get_ai_quota_snapshot(self, user_id: str) -> AIQuotaSnapshot:
        usage_date = self._clock.now().strftime("%Y-%m-%d")
        with self._uow() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None:
                raise NotFoundError("用户不存在。")
            inst = uow.admin.get_settings()
            return self._compute_quota_snapshot(uow, user, inst, usage_date)

    def consume_ai_quota_or_raise(self, user_id: str, *, units: int = 1) -> AIQuotaSnapshot:
        required = max(1, int(units))
        now = self._clock.now()
        usage_date = now.strftime("%Y-%m-%d")
        with self._uow() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None:
                raise NotFoundError("用户不存在。")
            inst = uow.admin.get_settings()
            snap = self._compute_quota_snapshot(uow, user, inst, usage_date)
            if snap.daily_limit is not None:
                consumed, current_used = uow.admin.consume_daily_ai_usage_if_within_limit(
                    user_id,
                    usage_date,
                    now,
                    limit=snap.daily_limit,
                    delta=required,
                )
                if not consumed:
                    remaining = max(0, snap.daily_limit - current_used)
                    detail = (
                        f"今日 AI 使用次数已达上限（{current_used}/{snap.daily_limit} 次），"
                        "可通过「直接创建」快速录入任务，或等待明日额度重置。"
                        if required == 1
                        else (
                            f"本次长文本拆解预计消耗 {required} 次 AI 调用，"
                            f"当前今日剩余额度仅 {remaining} 次（已用 {current_used}/{snap.daily_limit} 次）。"
                        )
                    )
                    raise AIQuotaExceededError(
                        detail,
                        meta={
                            "plan_tier": snap.plan_tier,
                            "daily_limit": snap.daily_limit,
                            "used_today": current_used,
                            "remaining_today": remaining,
                            "required_units": required,
                        },
                    )
                uow.commit()
                return AIQuotaSnapshot(
                    plan_tier=snap.plan_tier,
                    daily_limit=snap.daily_limit,
                    used_today=current_used,
                    remaining_today=max(0, snap.daily_limit - current_used),
                    unlimited_reason=None,
                )
            return snap

    def refund_ai_quota(self, user_id: str, *, units: int = 1) -> None:
        if not self._quota_enforcement_enabled and self._billing_provider is None:
            return
        step = max(1, int(units))
        now = self._clock.now()
        usage_date = now.strftime("%Y-%m-%d")
        with self._uow() as uow:
            uow.admin.refund_daily_ai_usage(user_id, usage_date, now, delta=step)
            uow.commit()

    @staticmethod
    def _validate_timezone(tz_name: str) -> None:
        try:
            ZoneInfo(tz_name)
        except (ZoneInfoNotFoundError, KeyError, ValueError) as exc:
            raise ValidationError(f"无效的 IANA 时区: {tz_name}") from exc
