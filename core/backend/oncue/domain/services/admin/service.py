"""Composed AdminService built from cohesive administration mixins."""

from __future__ import annotations

from pathlib import Path

from oncue.domain.ports import (
    Clock,
    EmailSender,
    IdGenerator,
    PasswordHasher,
    SecretCipher,
    UnitOfWork,
    UoWFactory,
)
from oncue.domain.services.admin.audit import AdminAuditMixin
from oncue.domain.services.admin.prompts import AdminPromptsMixin
from oncue.domain.services.admin.settings import AdminSettingsMixin
from oncue.domain.services.admin.users import AdminUsersMixin


class AdminService(
    AdminSettingsMixin,
    AdminUsersMixin,
    AdminPromptsMixin,
    AdminAuditMixin,
):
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
