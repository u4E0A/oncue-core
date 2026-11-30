"""Unified Authentication, Registration, Sessions, Preferences, PAT/Bot Tokens & BYOK LLM."""

from __future__ import annotations

import re
from datetime import timedelta
from typing import Literal
from zoneinfo import ZoneInfo

from oncue.domain.errors import NotFoundError, UnauthorizedError, ValidationError
from oncue.domain.models import (
    ApiToken,
    LLMConfigRecord,
    MemberStatus,
    Principal,
    Scope,
    ScopeMember,
    User,
    UserPreferences,
    WorkPreset,
)
from oncue.domain.ports import Clock, IdGenerator, PasswordHasher, SecretCipher, UnitOfWork
from oncue.domain.rules.time_resolver import preset_bounds
from oncue.domain.services.common import generate_raw_token, hash_token_sha256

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
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class AuthService:
    def __init__(
        self,
        uow_factory: type[UnitOfWork] | object,
        clock: Clock,
        id_gen: IdGenerator,
        password_hasher: PasswordHasher,
        cipher: SecretCipher,
    ) -> None:
        self._uow_factory = uow_factory  # callable returning UnitOfWork
        self._clock = clock
        self._id_gen = id_gen
        self._hasher = password_hasher
        self._cipher = cipher

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()  # type: ignore[operator, no-any-return]

    def has_any_users(self) -> bool:
        with self._uow() as uow:
            return uow.users.count_users() > 0

    def register_user(
        self,
        *,
        username: str | None = None,
        display_name: str,
        password: str,
        confirm_password: str | None = None,
        email: str | None = None,
        timezone: str = "Asia/Shanghai",
        create_default_workspace: bool = True,
    ) -> tuple[User, str]:
        email_clean = email.strip().lower() if email and email.strip() else None
        if email_clean is not None and not _EMAIL_RE.fullmatch(email_clean):
            raise ValidationError("请输入有效的邮箱地址。")

        raw_handle = (username or "").strip().lstrip("@").lower()
        if not raw_handle:
            if email_clean is None:
                raise ValidationError("请填写用户名或绑定邮箱。")
            local_part = re.sub(r"[^a-zA-Z0-9_.-]+", "_", email_clean.split("@", 1)[0]).strip("._-")
            base_handle = (local_part if len(local_part) >= 2 else "member")[:24]
            raw_handle = base_handle
        elif not _USERNAME_RE.fullmatch(raw_handle):
            raise ValidationError("账号 ID 需为 2–32 位字母、数字、下划线、点或连字符。")

        if len(password) < 6:
            raise ValidationError("密码至少需要 6 个字符。")
        if confirm_password is not None and confirm_password != password:
            raise ValidationError("两次输入的密码不一致。")
        self._validate_timezone(timezone)

        with self._uow() as uow:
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
            user = User(
                user_id=self._id_gen.new_id("u"),
                username=username_clean,
                email=email_clean,
                display_name=resolved_display,
                password_hash=self._hasher.hash_password(password),
                created_at=now,
            )
            uow.users.save(user)
            uow.users.save_preferences(UserPreferences(user_id=user.user_id, timezone=timezone))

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

    def login(self, *, username_or_email: str, password: str) -> tuple[User, str]:
        ident = username_or_email.strip().lower()
        with self._uow() as uow:
            user = uow.users.get_by_username(ident) or uow.users.get_by_email(ident)
            if user is None or not user.password_hash:
                raise UnauthorizedError("账号或密码错误。")
            if not self._hasher.verify_password(password, user.password_hash):
                raise UnauthorizedError("账号或密码错误。")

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
                uow.tokens.touch_last_used(tok.token_id, now)
                uow.commit()
                return Principal(
                    principal_type=tok.token_type,
                    user_id=tok.user_id,
                    token_id=tok.token_id,
                    permissions=tok.permissions,
                    allowed_scope_ids=tok.allowed_scope_ids,
                )

        with self._uow() as uow:
            info = uow.users.get_session_info(token_hash, now)
            if info is not None:
                return Principal(
                    principal_type="user",
                    user_id=info[1],
                    token_id=None,
                    permissions=ALL_USER_PERMISSIONS,
                    allowed_scope_ids=None,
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
                cleaned_un = username.strip().lstrip("@").lower()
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
            elif email is not None:
                cleaned_em = email.strip().lower()
                if cleaned_em:
                    if not _EMAIL_RE.fullmatch(cleaned_em):
                        raise ValidationError("请输入有效的邮箱地址。")
                    other = uow.users.get_by_email(cleaned_em)
                    if other is not None and other.user_id != user.user_id:
                        raise ValidationError("该邮箱已被其他账号使用。")
                    user.email = cleaned_em
                else:
                    user.email = None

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
        if len(new_password) < 6:
            raise ValidationError("新密码至少需要 6 个字符。")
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
            raise ValidationError("Bot 令牌必须显式绑定 allowed_scope_ids，且不允许访问私事空间。")
        if token_type == "bot" and allowed_scope_ids:
            for sid in allowed_scope_ids:
                if sid.startswith("personal/"):
                    raise ValidationError("Bot 令牌禁止绑定个人私有空间。")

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
            existing = uow.users.get_llm_config(user_id)
            encrypted_key = (
                self._cipher.encrypt(api_key.strip())
                if api_key.strip()
                else (existing.api_key_encrypted if existing else "")
            )
            cfg = LLMConfigRecord(
                user_id=user_id,
                base_url=base_url.strip().rstrip("/"),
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
            uow.users.delete_llm_config(user_id)
            uow.commit()

    @staticmethod
    def _validate_timezone(tz_name: str) -> None:
        try:
            ZoneInfo(tz_name)
        except Exception as exc:  # pragma: no cover - defensive
            raise ValidationError(f"无效的 IANA 时区: {tz_name}") from exc
