"""AdminService facade delegating to isolated administration submodules."""

from __future__ import annotations

from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from oncue.domain.models import (
    AdminAuditLog,
    DomainEvent,
    InstanceSettings,
    InstanceStats,
    PlanTier,
    PromptTemplateRecord,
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
    UoWFactory,
)
from oncue.domain.prompts import PromptSpec
from oncue.domain.services.admin.audit import (
    append_audit_log,
    emit_broadcast_event_impl,
    list_audit_logs_impl,
    record_audit_log_impl,
    record_backup_audit_impl,
    record_llm_test_audit_impl,
)
from oncue.domain.services.admin.prompts import (
    build_prompt_view,
    list_prompts_impl,
    rollback_prompt_impl,
    update_prompt_impl,
    validate_prompt_key,
)
from oncue.domain.services.admin.settings import (
    authenticate_admin_session_impl,
    create_admin_session_impl,
    get_overview_impl,
    get_settings_impl,
    revoke_admin_session_impl,
    test_smtp_impl,
    update_settings_impl,
    validate_http_url,
)
from oncue.domain.services.admin.users import (
    cli_reset_password_impl,
    cli_set_admin_impl,
    cli_set_disabled_impl,
    cli_set_email_verification_impl,
    cli_set_registration_mode_impl,
    cli_verify_email_impl,
    ensure_not_last_active_admin,
    force_reset_password_impl,
    list_users_impl,
    resolve_cli_user,
    revoke_user_sessions_impl,
    update_user_admin_flags_impl,
)
from oncue.domain.services.types import PromptViewDict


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
        ensure_not_last_active_admin(uow, target, message)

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
        append_audit_log(
            uow,
            self._id_gen,
            self._clock,
            actor_user_id=actor_user_id,
            actor_label=actor_label,
            action=action,
            target_type=target_type,
            target_id=target_id,
            summary=summary,
            meta=meta,
            now=now,
        )

    def create_admin_session(self, *, user_id: str, password: str) -> tuple[User, str, datetime]:
        return create_admin_session_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            self._hasher,
            session_ttl_minutes=self._session_ttl_minutes,
            user_id=user_id,
            password=password,
        )

    def authenticate_admin_session(self, raw_token: str | None) -> User:
        return authenticate_admin_session_impl(self._uow_factory, self._clock, raw_token)

    def revoke_admin_session(self, raw_token: str | None) -> None:
        revoke_admin_session_impl(self._uow_factory, raw_token)

    def get_overview(self) -> tuple[InstanceStats, InstanceSettings, bool]:
        return get_overview_impl(self._uow_factory, self._clock, self._mailer, self._db_path)

    def get_settings(self) -> tuple[InstanceSettings, bool]:
        return get_settings_impl(self._uow_factory, self._mailer)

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
        return update_settings_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            self._cipher,
            self._mailer,
            actor,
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

    def emit_broadcast_event(
        self,
        actor: User | None,
        *,
        event_type: str,
        target_user_ids: tuple[str, ...] = ("*",),
        payload: dict[str, Any] | None = None,
    ) -> DomainEvent:
        return emit_broadcast_event_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            actor,
            event_type=event_type,
            target_user_ids=target_user_ids,
            payload=payload,
        )

    @staticmethod
    def _validate_http_url(raw: str, label: str, *, max_len: int = 240) -> str:
        return validate_http_url(raw, label, max_len=max_len)

    def record_backup_audit(self, actor: User, *, filename: str, size_bytes: int) -> None:
        record_backup_audit_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            actor,
            filename=filename,
            size_bytes=size_bytes,
        )

    def record_llm_test_audit(
        self,
        actor: User,
        *,
        ok: bool,
        summary: str,
        meta: dict[str, Any] | None = None,
    ) -> None:
        record_llm_test_audit_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            actor,
            ok=ok,
            summary=summary,
            meta=meta,
        )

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
        return test_smtp_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            self._cipher,
            self._mailer,
            actor,
            to_email=to_email,
            smtp_host=smtp_host,
            smtp_port=smtp_port,
            smtp_username=smtp_username,
            smtp_password=smtp_password,
            clear_smtp_password=clear_smtp_password,
            smtp_from=smtp_from,
            smtp_use_tls=smtp_use_tls,
        )

    def list_users(
        self,
        *,
        query: str = "",
        status_filter: Literal["all", "active", "disabled", "unverified", "admin"] = "all",
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[User], int]:
        return list_users_impl(
            self._uow_factory,
            query=query,
            status_filter=status_filter,
            limit=limit,
            offset=offset,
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
        return update_user_admin_flags_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            actor,
            target_user_id,
            is_disabled=is_disabled,
            is_instance_admin=is_instance_admin,
            email_verified=email_verified,
            plan_tier=plan_tier,
        )

    def force_reset_password(self, actor: User, target_user_id: str, new_password: str) -> int:
        return force_reset_password_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            self._hasher,
            actor,
            target_user_id,
            new_password,
        )

    def revoke_user_sessions(self, actor: User, target_user_id: str) -> int:
        return revoke_user_sessions_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            actor,
            target_user_id,
        )

    def list_audit_logs(
        self,
        *,
        action: str | None = None,
        query: str = "",
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[AdminAuditLog], int]:
        return list_audit_logs_impl(
            self._uow_factory,
            action=action,
            query=query,
            limit=limit,
            offset=offset,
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
        record_audit_log_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            actor,
            action=action,
            target_type=target_type,
            target_id=target_id,
            summary=summary,
            meta=meta,
        )

    @staticmethod
    def _validate_prompt_key(prompt_key: str) -> PromptSpec:
        return validate_prompt_key(prompt_key)

    @staticmethod
    def _prompt_view(
        spec: PromptSpec,
        active: PromptTemplateRecord | None,
        versions: list[PromptTemplateRecord],
    ) -> PromptViewDict:
        return build_prompt_view(spec, active, versions)

    def list_prompts(self) -> list[PromptViewDict]:
        return list_prompts_impl(self._uow_factory)

    def update_prompt(
        self,
        actor: User,
        prompt_key: str,
        *,
        content: str,
        change_note: str = "",
    ) -> PromptViewDict:
        return update_prompt_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            actor,
            prompt_key,
            content=content,
            change_note=change_note,
        )

    def rollback_prompt(
        self,
        actor: User,
        prompt_key: str,
        *,
        version: int | None = None,
    ) -> PromptViewDict:
        return rollback_prompt_impl(
            self._uow_factory,
            self._clock,
            self._id_gen,
            actor,
            prompt_key,
            version=version,
        )

    @staticmethod
    def _resolve_cli_user(uow: UnitOfWork, ident: str) -> User:
        return resolve_cli_user(uow, ident)

    def cli_set_admin(self, ident: str, *, is_admin: bool) -> User:
        return cli_set_admin_impl(self._uow_factory, self._clock, self._id_gen, ident, is_admin=is_admin)

    def cli_set_disabled(self, ident: str, *, disabled: bool) -> User:
        return cli_set_disabled_impl(self._uow_factory, self._clock, self._id_gen, ident, disabled=disabled)

    def cli_reset_password(self, ident: str, *, new_password: str) -> User:
        return cli_reset_password_impl(
            self._uow_factory, self._clock, self._id_gen, self._hasher, ident, new_password=new_password
        )

    def cli_set_registration_mode(self, mode: RegistrationMode) -> InstanceSettings:
        return cli_set_registration_mode_impl(self._uow_factory, self._clock, self._id_gen, mode)

    def cli_set_email_verification(self, *, required: bool) -> InstanceSettings:
        return cli_set_email_verification_impl(self._uow_factory, self._clock, self._id_gen, required=required)

    def cli_verify_email(self, ident: str) -> User:
        return cli_verify_email_impl(self._uow_factory, self._clock, self._id_gen, ident)
