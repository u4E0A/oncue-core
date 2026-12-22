"""Credential validation, registration, login, session issuance, and profile flows."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal

from oncue.domain.errors import ForbiddenScopeError, NotFoundError, UnauthorizedError, ValidationError
from oncue.domain.i18n import SUPPORTED_LOCALES, get_request_locale, normalize_locale, t
from oncue.domain.models import (
    InstanceSettings,
    MemberStatus,
    Principal,
    Scope,
    ScopeMember,
    User,
    UserPreferences,
)
from oncue.domain.ports import (
    Clock,
    EmailSender,
    IdGenerator,
    PasswordHasher,
    UnitOfWork,
    UoWFactory,
)
from oncue.domain.services.auth.email_flows import (
    prepare_verification_record,
    send_post_register_verification,
)
from oncue.domain.services.common import (
    EMAIL_RE,
    MIN_PASSWORD_LENGTH,
    generate_raw_token,
    hash_token_sha256,
    normalize_handle,
    validate_timezone,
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

USERNAME_RE = re.compile(r"^[a-zA-Z0-9_.-]{2,32}$")


@dataclass(slots=True)
class RegisterOutcome:
    user: User
    session_token: str | None
    verification_required: bool
    verification_delivery: Literal["none", "smtp", "manual_required"] = "none"
    message: str | None = None


def issue_user_session(uow: UnitOfWork, id_gen: IdGenerator, user_id: str, now: datetime) -> str:
    raw_session = generate_raw_token("oc_ses_")
    uow.users.create_session(
        session_id=id_gen.new_id("ses"),
        user_id=user_id,
        token_hash=hash_token_sha256(raw_session),
        created_at=now,
        expires_at=now + timedelta(days=30),
    )
    return raw_session


def revoke_user_sessions_in_uow(
    uow: UnitOfWork,
    user_id: str,
    *,
    keep_session_id: str | None,
) -> int:
    if keep_session_id:
        return uow.users.delete_other_sessions(user_id, keep_session_id)
    return uow.users.delete_all_sessions(user_id)


def _derive_handle(username: str | None, email_clean: str | None) -> str:
    raw_handle = normalize_handle(username)
    if not raw_handle:
        if email_clean is None:
            raise ValidationError("请填写用户名或绑定邮箱。")
        local_part = re.sub(r"[^a-zA-Z0-9_.-]+", "_", email_clean.split("@", 1)[0]).strip("._-")
        return (local_part if len(local_part) >= 2 else "member")[:24]
    if not USERNAME_RE.fullmatch(raw_handle):
        raise ValidationError("账号 ID 需为 2–32 位字母、数字、下划线、点或连字符。")
    return raw_handle


def _resolve_unique_username(
    uow: UnitOfWork,
    *,
    username_supplied: bool,
    raw_handle: str,
    email_clean: str | None,
) -> str:
    if not username_supplied:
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
    return username_clean


def _provision_initial_scopes(
    uow: UnitOfWork,
    *,
    user: User,
    display_name: str,
    username: str,
    now: datetime,
    create_default_workspace: bool,
) -> None:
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
            display_name=display_name,
            unique_aliases=["我"],
            status=MemberStatus.ACTIVE,
            role="OWNER",
            username=username,
        )
    )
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
                display_name=display_name,
                unique_aliases=[],
                status=MemberStatus.ACTIVE,
                role="OWNER",
                username=username,
            )
        )


class AuthCredentialsMixin:
    """Registration, login, session auth, profile, and password change methods mixed into AuthService."""

    _uow_factory: UoWFactory
    _clock: Clock
    _id_gen: IdGenerator
    _hasher: PasswordHasher
    _mailer: EmailSender | None

    def register_user(
        self,
        *,
        username: str | None = None,
        display_name: str,
        password: str,
        confirm_password: str | None = None,
        email: str | None = None,
        timezone: str | None = None,
        locale: str | None = None,
        create_default_workspace: bool = True,
    ) -> tuple[User, str]:
        outcome = self.register_user_with_policy(
            username=username,
            display_name=display_name,
            password=password,
            confirm_password=confirm_password,
            email=email,
            timezone=timezone,
            locale=locale,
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
        locale: str | None = None,
        create_default_workspace: bool = True,
        has_valid_invite: bool = False,
        base_url_fallback: str = "",
    ) -> RegisterOutcome:
        email_clean = email.strip().lower() if email and email.strip() else None
        if email_clean is not None and not EMAIL_RE.fullmatch(email_clean):
            raise ValidationError("请输入有效的邮箱地址。")

        raw_handle = _derive_handle(username, email_clean)
        if len(password) < MIN_PASSWORD_LENGTH:
            raise ValidationError(f"密码至少需要 {MIN_PASSWORD_LENGTH} 个字符。")
        if confirm_password is not None and confirm_password != password:
            raise ValidationError("两次输入的密码不一致。")
        explicit_tz = timezone.strip() if timezone and timezone.strip() else None
        if explicit_tz is not None:
            validate_timezone(explicit_tz)
        explicit_locale: str | None = None
        if locale is not None and locale.strip():
            explicit_locale = normalize_locale(locale)
            if explicit_locale is None:
                raise ValidationError(
                    t(
                        "error.invalid_locale",
                        locale=locale.strip(),
                        supported=", ".join(SUPPORTED_LOCALES),
                    )
                )

        settings_snapshot: InstanceSettings
        pending_verif_token: str | None = None
        verification_required = False
        raw_session: str | None = None

        with self._uow_factory() as uow:
            settings_snapshot = uow.admin.get_settings()
            resolved_tz = explicit_tz or settings_snapshot.default_timezone or "Asia/Shanghai"
            validate_timezone(resolved_tz)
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

            username_clean = _resolve_unique_username(
                uow,
                username_supplied=bool((username or "").strip()),
                raw_handle=raw_handle,
                email_clean=email_clean,
            )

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
            resolved_locale = explicit_locale or get_request_locale()
            uow.users.save_preferences(
                UserPreferences(user_id=user.user_id, timezone=resolved_tz, locale=resolved_locale)
            )
            _provision_initial_scopes(
                uow,
                user=user,
                display_name=resolved_display,
                username=username_clean,
                now=now,
                create_default_workspace=create_default_workspace,
            )

            if settings_snapshot.email_verification_required and not is_first_user:
                verification_required = True
                pending_verif_token = prepare_verification_record(uow, self._id_gen, user, now)
            else:
                raw_session = issue_user_session(uow, self._id_gen, user.user_id, now)
            uow.commit()

        delivery, message = (
            send_post_register_verification(
                settings_snapshot,
                self._mailer,
                user,
                pending_verif_token,
                base_url_fallback,
            )
            if verification_required and pending_verif_token and user.email
            else ("none", None)
        )
        return RegisterOutcome(
            user=user,
            session_token=raw_session,
            verification_required=verification_required,
            verification_delivery=delivery,
            message=message,
        )

    def login(self, *, username_or_email: str, password: str) -> tuple[User, str]:
        ident = normalize_handle(username_or_email)
        with self._uow_factory() as uow:
            user = uow.users.get_by_username(ident) or uow.users.get_by_email(ident)
            if user is None or not user.password_hash or not self._hasher.verify_password(password, user.password_hash):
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

            raw_session = issue_user_session(uow, self._id_gen, user.user_id, self._clock.now())
            uow.commit()
            return user, raw_session

    def logout(self, raw_session: str) -> None:
        with self._uow_factory() as uow:
            uow.users.delete_session(hash_token_sha256(raw_session))
            uow.commit()

    def get_current_session_id(self, raw_token: str | None) -> str | None:
        if not raw_token or raw_token.startswith(("oc_pat_", "oc_bot_")):
            return None
        now = self._clock.now()
        with self._uow_factory() as uow:
            info = uow.users.get_session_info(hash_token_sha256(raw_token), now)
            return info[0] if info is not None else None

    def authenticate_bearer_or_session(self, raw_token: str | None) -> Principal:
        if not raw_token:
            raise UnauthorizedError("请先登录或提供有效访问令牌。")

        token_hash = hash_token_sha256(raw_token)
        now = self._clock.now()
        if raw_token.startswith(("oc_pat_", "oc_bot_")):
            with self._uow_factory() as uow:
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

        with self._uow_factory() as uow:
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
        with self._uow_factory() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None:
                raise NotFoundError("用户不存在。")
            prefs = uow.users.get_preferences(user_id) or UserPreferences(user_id=user_id)
            return user, prefs

    def search_directory(self, query: str, *, limit: int = 10) -> list[User]:
        cleaned = query.strip()
        if not cleaned:
            return []
        with self._uow_factory() as uow:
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
        with self._uow_factory() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None:
                raise NotFoundError("用户不存在。")

            if username is not None:
                cleaned_un = normalize_handle(username)
                if not USERNAME_RE.fullmatch(cleaned_un):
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
                    if not EMAIL_RE.fullmatch(cleaned_em):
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
        with self._uow_factory() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None or not user.password_hash:
                raise NotFoundError("用户不存在。")
            if not self._hasher.verify_password(current_password, user.password_hash):
                raise UnauthorizedError("当前密码不正确。")
            user.password_hash = self._hasher.hash_password(new_password)
            uow.users.save(user)

            revoked = (
                revoke_user_sessions_in_uow(uow, user_id, keep_session_id=keep_session_id)
                if revoke_other_sessions
                else 0
            )
            uow.commit()
            return revoked
