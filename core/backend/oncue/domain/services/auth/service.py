"""Unified AuthService facade delegating to auth workflow submodules."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from typing import Any, Literal

from oncue.domain.commercial import BillingProvider
from oncue.domain.errors import ForbiddenScopeError, NotFoundError
from oncue.domain.models import (
    AIQuotaSnapshot,
    ApiToken,
    InstanceSettings,
    LLMConfigRecord,
    Principal,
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
from oncue.domain.services.auth.credentials import (
    RegisterOutcome,
    authenticate_bearer_or_session_impl,
    change_password_impl,
    login_impl,
    register_user_with_policy_impl,
    update_profile_impl,
    validate_timezone,
)
from oncue.domain.services.auth.email_flows import (
    build_email_action_url,
    prepare_verification_record,
    request_email_verification_impl,
    request_password_reset_impl,
    reset_password_with_token_impl,
    verify_email_token_impl,
)
from oncue.domain.services.auth.preferences import (
    compute_quota_snapshot,
    consume_ai_quota_or_raise_impl,
    delete_llm_config_impl,
    get_ai_quota_snapshot_impl,
    refund_ai_quota_impl,
    save_llm_config_impl,
    update_preferences_impl,
)
from oncue.domain.services.auth.tokens import (
    create_api_token_impl,
    list_sessions_impl,
    logout_all_impl,
    revoke_session_impl,
    revoke_token_impl,
)
from oncue.domain.services.common import hash_token_sha256
from oncue.domain.services.types import SessionSummaryDict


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
        return build_email_action_url(settings, "/verify-email", raw_token, base_url_fallback)

    @staticmethod
    def _build_password_reset_url(settings: InstanceSettings, raw_token: str, base_url_fallback: str) -> str:
        return build_email_action_url(settings, "/reset-password", raw_token, base_url_fallback)

    def _prepare_verification_record(self, uow: UnitOfWork, user: User, now: datetime) -> str:
        return prepare_verification_record(uow, self._id_gen, user, now)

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
        return register_user_with_policy_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            self._hasher,
            self._mailer,
            username=username,
            display_name=display_name,
            password=password,
            confirm_password=confirm_password,
            email=email,
            timezone=timezone,
            create_default_workspace=create_default_workspace,
            has_valid_invite=has_valid_invite,
            base_url_fallback=base_url_fallback,
        )

    def login(self, *, username_or_email: str, password: str) -> tuple[User, str]:
        return login_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            self._hasher,
            self._mailer,
            username_or_email=username_or_email,
            password=password,
        )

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
        return authenticate_bearer_or_session_impl(self._uow_factory, self._clock, raw_token)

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
        return update_profile_impl(
            self._uow_factory,
            user_id,
            username=username,
            display_name=display_name,
            email=email,
            clear_email=clear_email,
        )

    def verify_email_token(self, raw_token: str) -> User:
        return verify_email_token_impl(self._uow_factory, self._clock, raw_token)

    def request_email_verification(
        self,
        username_or_email: str,
        *,
        base_url_fallback: str = "",
    ) -> dict[str, Any]:
        return request_email_verification_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            self._mailer,
            username_or_email,
            base_url_fallback=base_url_fallback,
        )

    def request_password_reset(
        self,
        username_or_email: str,
        *,
        base_url_fallback: str = "",
    ) -> dict[str, Any]:
        return request_password_reset_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            self._mailer,
            username_or_email,
            base_url_fallback=base_url_fallback,
        )

    def reset_password_with_token(self, *, raw_token: str, new_password: str) -> User:
        return reset_password_with_token_impl(
            self._uow_factory,
            self._clock,
            self._hasher,
            raw_token=raw_token,
            new_password=new_password,
        )

    def change_password(
        self,
        user_id: str,
        *,
        current_password: str,
        new_password: str,
        keep_session_id: str | None = None,
        revoke_other_sessions: bool = True,
    ) -> int:
        return change_password_impl(
            self._uow_factory,
            self._hasher,
            user_id,
            current_password=current_password,
            new_password=new_password,
            keep_session_id=keep_session_id,
            revoke_other_sessions=revoke_other_sessions,
        )

    def list_sessions(
        self,
        user_id: str,
        *,
        current_session_id: str | None = None,
    ) -> list[SessionSummaryDict]:
        return list_sessions_impl(
            self._uow_factory,
            self._clock,
            user_id,
            current_session_id=current_session_id,
        )

    def revoke_session(self, user_id: str, session_id: str) -> None:
        revoke_session_impl(self._uow_factory, user_id, session_id)

    def logout_all(self, user_id: str, *, keep_session_id: str | None = None) -> int:
        return logout_all_impl(self._uow_factory, user_id, keep_session_id=keep_session_id)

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
        return update_preferences_impl(
            self._uow_factory,
            validate_timezone,
            user_id,
            display_name=display_name,
            work_preset=work_preset,
            work_start_min=work_start_min,
            work_end_min=work_end_min,
            timezone=timezone,
            quiet_start_min=quiet_start_min,
            quiet_end_min=quiet_end_min,
            clear_quiet_hours=clear_quiet_hours,
            cooldown_minutes=cooldown_minutes,
            due_soon_minutes=due_soon_minutes,
        )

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
        return create_api_token_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            principal,
            token_type=token_type,
            name=name,
            permissions=permissions,
            allowed_scope_ids=allowed_scope_ids,
            expires_days=expires_days,
        )

    def list_tokens(self, user_id: str) -> list[ApiToken]:
        with self._uow() as uow:
            return uow.tokens.list_for_user(user_id)

    def revoke_token(self, token_id: str, owner_user_id: str) -> None:
        revoke_token_impl(self._uow_factory, self._clock, token_id, owner_user_id)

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
        return save_llm_config_impl(
            self._uow_factory,
            self._clock,
            self._cipher,
            self._url_validator,
            user_id,
            base_url=base_url,
            model=model,
            api_key=api_key,
            planning_model=planning_model,
            negotiation_model=negotiation_model,
        )

    def get_llm_config(self, user_id: str) -> LLMConfigRecord | None:
        with self._uow() as uow:
            return uow.users.get_llm_config(user_id)

    def delete_llm_config(self, user_id: str) -> None:
        delete_llm_config_impl(self._uow_factory, user_id)

    def _compute_quota_snapshot(
        self,
        uow: UnitOfWork,
        user: User,
        inst: InstanceSettings,
        usage_date: str,
    ) -> AIQuotaSnapshot:
        return compute_quota_snapshot(
            uow,
            user,
            inst,
            usage_date,
            quota_enforcement_enabled=self._quota_enforcement_enabled,
            billing_provider=self._billing_provider,
        )

    def get_ai_quota_snapshot(self, user_id: str) -> AIQuotaSnapshot:
        return get_ai_quota_snapshot_impl(
            self._uow_factory,
            self._clock,
            user_id,
            quota_enforcement_enabled=self._quota_enforcement_enabled,
            billing_provider=self._billing_provider,
        )

    def consume_ai_quota_or_raise(self, user_id: str, *, units: int = 1) -> AIQuotaSnapshot:
        return consume_ai_quota_or_raise_impl(
            self._uow_factory,
            self._clock,
            user_id,
            units=units,
            quota_enforcement_enabled=self._quota_enforcement_enabled,
            billing_provider=self._billing_provider,
        )

    def refund_ai_quota(self, user_id: str, *, units: int = 1) -> None:
        refund_ai_quota_impl(
            self._uow_factory,
            self._clock,
            user_id,
            units=units,
            quota_enforcement_enabled=self._quota_enforcement_enabled,
            billing_provider=self._billing_provider,
        )

    @staticmethod
    def _validate_timezone(tz_name: str) -> None:
        validate_timezone(tz_name)
