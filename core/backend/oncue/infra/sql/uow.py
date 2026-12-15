"""Transaction lifecycle and repository wiring for SQLite, PostgreSQL and MySQL."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from oncue.infra.sql.dialect import DBConnection, SQLDialect
from oncue.infra.sql.repositories.admin import SQLAdminRepository
from oncue.infra.sql.repositories.attachments import SQLAttachmentRepository
from oncue.infra.sql.repositories.availability import SQLAvailabilityRepository
from oncue.infra.sql.repositories.bridges import SQLBridgeRepository
from oncue.infra.sql.repositories.events import SQLEventRepository
from oncue.infra.sql.repositories.facts import SQLFactRepository
from oncue.infra.sql.repositories.idempotency import SQLIdempotencyRepository
from oncue.infra.sql.repositories.negotiations import SQLTaskNegotiationRepository
from oncue.infra.sql.repositories.notifications import SQLNotificationRepository
from oncue.infra.sql.repositories.rebalances import SQLRebalanceRepository
from oncue.infra.sql.repositories.scopes import SQLScopeRepository
from oncue.infra.sql.repositories.tasks import SQLTaskRepository
from oncue.infra.sql.repositories.tokens import SQLTokenRepository
from oncue.infra.sql.repositories.users import SQLUserRepository
from oncue.infra.sql.repositories.webhooks import SQLWebhookRepository

# Preserve the original imports used by the SQLite adapter and downstream callers.
__all__ = [
    "SQLAdminRepository",
    "SQLAttachmentRepository",
    "SQLAvailabilityRepository",
    "SQLBridgeRepository",
    "SQLEventRepository",
    "SQLFactRepository",
    "SQLIdempotencyRepository",
    "SQLNotificationRepository",
    "SQLRebalanceRepository",
    "SQLScopeRepository",
    "SQLTaskNegotiationRepository",
    "SQLTaskRepository",
    "SQLTokenRepository",
    "SQLUnitOfWork",
    "SQLUserRepository",
    "SQLWebhookRepository",
]


class SQLUnitOfWork:
    """Bind all repositories to one connection and roll back uncommitted work on exit."""

    def __init__(self, conn_factory: Callable[[], DBConnection], dialect: SQLDialect) -> None:
        self._conn_factory = conn_factory
        self._dialect = dialect
        self._conn: DBConnection | None = None
        self._in_tx = False

    def __enter__(self) -> SQLUnitOfWork:
        self._conn = self._conn_factory()
        self._in_tx = False
        repo_args = (self._conn, self._ensure_write_tx, self._dialect)
        self.users = SQLUserRepository(*repo_args)
        self.tokens = SQLTokenRepository(*repo_args)
        self.scopes = SQLScopeRepository(*repo_args)
        self.facts = SQLFactRepository(*repo_args)
        self.tasks = SQLTaskRepository(*repo_args)
        self.availability = SQLAvailabilityRepository(*repo_args)
        self.rebalances = SQLRebalanceRepository(*repo_args)
        self.negotiations = SQLTaskNegotiationRepository(*repo_args)
        self.events = SQLEventRepository(*repo_args)
        self.notifications = SQLNotificationRepository(*repo_args)
        self.webhooks = SQLWebhookRepository(*repo_args)
        self.bridges = SQLBridgeRepository(*repo_args)
        self.idempotency = SQLIdempotencyRepository(*repo_args)
        self.admin = SQLAdminRepository(*repo_args)
        self.attachments = SQLAttachmentRepository(*repo_args)
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        del exc_type, exc_val, exc_tb
        try:
            if self._in_tx:
                self.rollback()
            elif self._conn is not None and self._dialect.backend_id != "sqlite":
                self._conn.rollback()
        finally:
            if self._conn is not None:
                self._conn.close()
                self._conn = None

    def _ensure_write_tx(self) -> None:
        if self._conn is not None and not self._in_tx:
            self._dialect.begin_write(self._conn)
            self._in_tx = True

    def commit(self) -> None:
        if self._conn is not None and self._in_tx:
            self._dialect.commit_write(self._conn)
            self._in_tx = False

    def rollback(self) -> None:
        if self._conn is not None and self._in_tx:
            self._dialect.rollback_write(self._conn)
            self._in_tx = False
