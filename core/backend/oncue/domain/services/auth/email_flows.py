"""Email verification and password reset token workflows."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any, Literal

from oncue.domain.errors import ForbiddenScopeError, NotFoundError, ValidationError
from oncue.domain.i18n import get_request_locale, resolve_locale, t
from oncue.domain.models import (
    EmailVerificationTokenRecord,
    InstanceSettings,
    PasswordResetTokenRecord,
    User,
)
from oncue.domain.ports import Clock, EmailSender, IdGenerator, PasswordHasher, UnitOfWork, UoWFactory
from oncue.domain.services.common import (
    MIN_PASSWORD_LENGTH,
    generate_raw_token,
    hash_token_sha256,
    normalize_handle,
)


def build_email_action_url(
    settings: InstanceSettings,
    path: str,
    raw_token: str,
    base_url_fallback: str,
) -> str:
    base = (settings.public_base_url or base_url_fallback).strip().rstrip("/")
    suffix = f"{path}?token={raw_token}"
    return f"{base}{suffix}" if base else suffix


def prepare_verification_record(
    uow: UnitOfWork,
    id_gen: IdGenerator,
    user: User,
    now: datetime,
) -> str:
    if not user.email:
        raise ValidationError(t("email.no_bound_email"))
    uow.admin.invalidate_pending_email_tokens(user.user_id, now)
    raw_token = generate_raw_token("oc_evf_")
    uow.admin.create_email_verification_token(
        EmailVerificationTokenRecord(
            token_id=id_gen.new_id("evf"),
            user_id=user.user_id,
            email=user.email,
            token_hash=hash_token_sha256(raw_token),
            created_at=now,
            expires_at=now + timedelta(hours=24),
        )
    )
    return raw_token


def send_post_register_verification(
    settings: InstanceSettings,
    mailer: EmailSender | None,
    user: User,
    raw_token: str,
    base_url_fallback: str,
    *,
    locale: str | None = None,
) -> tuple[Literal["none", "smtp", "manual_required"], str | None]:
    if not user.email:
        return "none", None
    loc = resolve_locale(locale, get_request_locale(), settings.default_locale)
    verif_url = build_email_action_url(settings, "/verify-email", raw_token, base_url_fallback)
    sent = False
    if mailer is not None and mailer.is_configured(settings):
        sent, _err = mailer.send_verification_email(
            settings,
            to_email=user.email,
            display_name=user.display_name,
            verification_url=verif_url,
            raw_token=raw_token,
            locale=loc,
        )
    if sent:
        return "smtp", t("email.verif_sent_signup", locale=loc, email=user.email)
    return "manual_required", t("email.verif_manual_required", locale=loc)


class AuthEmailFlowsMixin:
    """Email verification and password reset flows mixed into AuthService."""

    _uow_factory: UoWFactory
    _clock: Clock
    _id_gen: IdGenerator
    _hasher: PasswordHasher
    _mailer: EmailSender | None

    def verify_email_token(self, raw_token: str) -> User:
        token_clean = raw_token.strip()
        if not token_clean:
            raise ValidationError(t("email.verif_token_required"))
        now = self._clock.now()
        token_hash = hash_token_sha256(token_clean)
        with self._uow_factory() as uow:
            rec = uow.admin.get_email_verification_token(token_hash)
            if rec is None:
                raise NotFoundError(t("email.verif_token_invalid"))
            if rec.consumed_at is not None:
                raise ValidationError(t("email.verif_token_used"))
            if rec.expires_at <= now:
                raise ValidationError(t("email.verif_token_expired"))
            user = uow.users.get_by_id(rec.user_id)
            if user is None:
                raise NotFoundError(t("email.account_not_found"))
            if (user.email or "").lower() != rec.email.lower():
                raise ValidationError(t("email.verif_email_changed"))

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
            raise ValidationError(t("auth.handle_required"))
        now = self._clock.now()
        settings_snapshot: InstanceSettings
        raw_token: str | None = None
        target_user: User | None = None
        loc = get_request_locale()

        with self._uow_factory() as uow:
            settings_snapshot = uow.admin.get_settings()
            target_user = uow.users.get_by_username(ident) or uow.users.get_by_email(ident)
            if (
                target_user is not None
                and not target_user.is_disabled
                and target_user.email
                and target_user.email_verified_at is None
            ):
                raw_token = prepare_verification_record(uow, self._id_gen, target_user, now)
                uow.commit()

        if target_user is None or target_user.is_disabled or not target_user.email:
            return {
                "delivery": "ignored",
                "sent": False,
                "message": t("email.verif_neutral", locale=loc),
            }
        if target_user.email_verified_at is not None:
            return {
                "delivery": "already_verified",
                "sent": False,
                "message": t("email.already_verified", locale=loc),
            }
        if raw_token is None:
            return {
                "delivery": "manual_required",
                "sent": False,
                "message": t("email.verif_manual_required", locale=loc),
            }

        verif_url = build_email_action_url(settings_snapshot, "/verify-email", raw_token, base_url_fallback)
        if self._mailer is not None and self._mailer.is_configured(settings_snapshot):
            sent, err = self._mailer.send_verification_email(
                settings_snapshot,
                to_email=target_user.email,
                display_name=target_user.display_name,
                verification_url=verif_url,
                raw_token=raw_token,
                locale=loc,
            )
            if sent:
                return {
                    "delivery": "smtp",
                    "sent": True,
                    "message": t("email.verif_resent", locale=loc),
                }
            return {
                "delivery": "manual_required",
                "sent": False,
                "message": t(
                    "email.verif_manual_required_err",
                    locale=loc,
                    error=err or t("email.unknown_error", locale=loc),
                ),
            }
        return {
            "delivery": "manual_required",
            "sent": False,
            "message": t("email.verif_manual_required", locale=loc),
        }

    def request_password_reset(
        self,
        username_or_email: str,
        *,
        base_url_fallback: str = "",
    ) -> dict[str, Any]:
        ident = normalize_handle(username_or_email)
        if not ident:
            raise ValidationError(t("auth.handle_required"))
        now = self._clock.now()
        settings_snapshot: InstanceSettings
        raw_token: str | None = None
        target_user: User | None = None
        loc = get_request_locale()

        with self._uow_factory() as uow:
            settings_snapshot = uow.admin.get_settings()
            if self._mailer is None or not self._mailer.is_configured(settings_snapshot):
                raise ValidationError(
                    t("email.smtp_required_reset", locale=loc),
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

        neutral_msg = t("email.reset_neutral", locale=loc)
        if target_user is None or target_user.is_disabled or not target_user.email or raw_token is None:
            return {"sent": True, "message": neutral_msg}

        reset_url = build_email_action_url(settings_snapshot, "/reset-password", raw_token, base_url_fallback)
        assert self._mailer is not None
        sent, err = self._mailer.send_password_reset_email(
            settings_snapshot,
            to_email=target_user.email,
            display_name=target_user.display_name,
            reset_url=reset_url,
            raw_token=raw_token,
            locale=loc,
        )
        if sent:
            return {"sent": True, "message": neutral_msg}
        return {
            "sent": False,
            "message": t(
                "email.reset_send_failed",
                locale=loc,
                error=err or t("email.unknown_error", locale=loc),
            ),
        }

    def reset_password_with_token(self, *, raw_token: str, new_password: str) -> User:
        token_clean = raw_token.strip()
        if not token_clean:
            raise ValidationError(t("email.reset_token_required"))
        if len(new_password) < MIN_PASSWORD_LENGTH:
            raise ValidationError(t("auth.new_password_min_length", min_len=MIN_PASSWORD_LENGTH))
        now = self._clock.now()
        token_hash = hash_token_sha256(token_clean)
        with self._uow_factory() as uow:
            rec = uow.admin.get_password_reset_token(token_hash)
            if rec is None:
                raise NotFoundError(t("email.reset_token_invalid"))
            if rec.consumed_at is not None:
                raise ValidationError(t("email.reset_token_used"))
            if rec.expires_at <= now:
                raise ValidationError(t("email.reset_token_expired"))
            user = uow.users.get_by_id(rec.user_id)
            if user is None:
                raise NotFoundError(t("email.account_not_found"))
            if user.is_disabled:
                raise ForbiddenScopeError(t("auth.account_disabled"), code="ACCOUNT_DISABLED")
            if (user.email or "").lower() != rec.email.lower():
                raise ValidationError(t("email.reset_email_changed"))

            user.password_hash = self._hasher.hash_password(new_password)
            uow.users.save(user)
            uow.admin.mark_password_reset_consumed(rec.token_id, now)
            uow.admin.invalidate_pending_password_reset_tokens(user.user_id, now)
            uow.users.delete_all_sessions(user.user_id)
            uow.admin.delete_admin_sessions_for_user(user.user_id)
            uow.commit()
            return user
