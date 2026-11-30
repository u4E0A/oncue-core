"""Authentication, personal preferences, API tokens (PAT/Bot), and local_single bootstrap."""

from __future__ import annotations

from datetime import timedelta
from typing import Literal
from zoneinfo import ZoneInfo

from oncue.domain.errors import NotFoundError, UnauthorizedError, ValidationError
from oncue.domain.models import (
    ApiToken,
    AuthMode,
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


class AuthService:
    def __init__(
        self,
        uow_factory: type[UnitOfWork] | object,
        clock: Clock,
        id_gen: IdGenerator,
        password_hasher: PasswordHasher,
        cipher: SecretCipher,
        auth_mode: AuthMode,
    ) -> None:
        self._uow_factory = uow_factory  # callable returning UnitOfWork
        self._clock = clock
        self._id_gen = id_gen
        self._hasher = password_hasher
        self._cipher = cipher
        self._auth_mode = auth_mode

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()  # type: ignore[operator, no-any-return]

    def ensure_local_single_owner(self) -> User:
        """Idempotently initialize local_single owner, personal scope, and `default` workspace."""
        with self._uow() as uow:
            owner = uow.users.get_local_owner()
            if owner is not None:
                return owner

            now = self._clock.now()
            user = User(
                user_id="u_local",
                username="owner",
                email=None,
                display_name="我",
                password_hash=None,
                is_local_owner=True,
                created_at=now,
            )
            uow.users.save(user)
            uow.users.save_preferences(UserPreferences(user_id=user.user_id))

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
                    display_name=user.display_name,
                    unique_aliases=["我"],
                    status=MemberStatus.ACTIVE,
                    role="OWNER",
                )
            )

            default_scope = Scope(
                scope_id="default",
                name="默认空间",
                parent_scope_id=None,
                liaison_user_id=user.user_id,
                accent_color="#4F46E5",
                created_at=now,
            )
            uow.scopes.save_scope(default_scope)
            uow.scopes.save_member(
                ScopeMember(
                    scope_id=default_scope.scope_id,
                    user_id=user.user_id,
                    display_name=user.display_name,
                    unique_aliases=["我"],
                    status=MemberStatus.ACTIVE,
                    role="OWNER",
                )
            )
            uow.commit()
            return user

    def register_user(
        self,
        *,
        username: str,
        display_name: str,
        password: str,
        email: str | None = None,
        timezone: str = "Asia/Shanghai",
    ) -> tuple[User, str]:
        username_clean = username.strip().lower()
        if not username_clean or len(username_clean) < 2:
            raise ValidationError("用户名至少需要 2 个字符。")
        if len(password) < 6:
            raise ValidationError("密码至少需要 6 个字符。")
        self._validate_timezone(timezone)

        with self._uow() as uow:
            if uow.users.get_by_username(username_clean) is not None:
                raise ValidationError(f"用户名 '{username_clean}' 已被注册。")
            if email and uow.users.get_by_email(email.strip().lower()) is not None:
                raise ValidationError("该邮箱已被注册。")

            now = self._clock.now()
            user = User(
                user_id=self._id_gen.new_id("u"),
                username=username_clean,
                email=email.strip().lower() if email else None,
                display_name=display_name.strip() or username_clean,
                password_hash=self._hasher.hash_password(password),
                is_local_owner=False,
                created_at=now,
            )
            uow.users.save(user)
            uow.users.save_preferences(UserPreferences(user_id=user.user_id, timezone=timezone))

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
                    display_name=user.display_name,
                    unique_aliases=["我"],
                    status=MemberStatus.ACTIVE,
                    role="OWNER",
                )
            )

            raw_session = generate_raw_token("oc_ses_")
            uow.users.create_session(
                session_id=self._id_gen.new_id("ses"),
                user_id=user.user_id,
                token_hash=hash_token_sha256(raw_session),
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
                expires_at=now + timedelta(days=30),
            )
            uow.commit()
            return user, raw_session

    def logout(self, raw_session: str) -> None:
        with self._uow() as uow:
            uow.users.delete_session(hash_token_sha256(raw_session))
            uow.commit()

    def authenticate_bearer_or_session(self, raw_token: str | None) -> Principal:
        if raw_token:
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
                uid = uow.users.get_session_user_id(token_hash, now)
                if uid is not None:
                    return Principal(
                        principal_type="user",
                        user_id=uid,
                        token_id=None,
                        permissions=ALL_USER_PERMISSIONS,
                        allowed_scope_ids=None,
                    )
            if self._auth_mode == AuthMode.MULTI_USER:
                raise UnauthorizedError("会话已失效，请重新登录。")

        if self._auth_mode == AuthMode.LOCAL_SINGLE:
            owner = self.ensure_local_single_owner()
            return Principal(
                principal_type="user",
                user_id=owner.user_id,
                token_id=None,
                permissions=ALL_USER_PERMISSIONS,
                allowed_scope_ids=None,
            )

        raise UnauthorizedError("请先登录或提供有效访问令牌。")

    def get_user_and_prefs(self, user_id: str) -> tuple[User, UserPreferences]:
        with self._uow() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None:
                raise NotFoundError("用户不存在。")
            prefs = uow.users.get_preferences(user_id) or UserPreferences(user_id=user_id)
            return user, prefs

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
            user_id=principal.user_id if token_type == "pat" else principal.user_id,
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
