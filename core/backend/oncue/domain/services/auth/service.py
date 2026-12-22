"""Composed AuthService built from cohesive auth workflow mixins."""

from __future__ import annotations

from collections.abc import Callable

from oncue.domain.commercial import BillingProvider
from oncue.domain.models import InstanceSettings
from oncue.domain.ports import (
    Clock,
    EmailSender,
    IdGenerator,
    PasswordHasher,
    SecretCipher,
    UnitOfWork,
    UoWFactory,
)
from oncue.domain.services.auth.credentials import AuthCredentialsMixin
from oncue.domain.services.auth.email_flows import AuthEmailFlowsMixin
from oncue.domain.services.auth.preferences import AuthPreferencesMixin
from oncue.domain.services.auth.tokens import AuthTokensMixin


class AuthService(
    AuthCredentialsMixin,
    AuthEmailFlowsMixin,
    AuthPreferencesMixin,
    AuthTokensMixin,
):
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
