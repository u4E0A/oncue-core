"""Transaction lifecycle and repository wiring for SQLite, PostgreSQL and MySQL."""

from __future__ import annotations

from collections.abc import Callable
from contextvars import ContextVar, Token
from typing import Any

from oncue.infra.sql.dialect import DBConnection, SQLDialect
from oncue.infra.sql.repositories.admin import SQLAdminRepository
from oncue.infra.sql.repositories.ai_runs import SQLAIRunRepository
from oncue.infra.sql.repositories.attachments import SQLAttachmentRepository
from oncue.infra.sql.repositories.availability import SQLAvailabilityRepository
from oncue.infra.sql.repositories.bridges import SQLBridgeRepository
from oncue.infra.sql.repositories.events import SQLEventRepository
from oncue.infra.sql.repositories.facts import SQLFactRepository
from oncue.infra.sql.repositories.idempotency import SQLIdempotencyRepository
from oncue.infra.sql.repositories.negotiations import SQLTaskNegotiationRepository
from oncue.infra.sql.repositories.notifications import SQLNotificationRepository
from oncue.infra.sql.repositories.organizations import SQLOrganizationRepository
from oncue.infra.sql.repositories.rebalances import SQLRebalanceRepository
from oncue.infra.sql.repositories.scopes import SQLScopeRepository
from oncue.infra.sql.repositories.tasks import SQLTaskRepository
from oncue.infra.sql.repositories.tokens import SQLTokenRepository
from oncue.infra.sql.repositories.users import SQLUserRepository
from oncue.infra.sql.repositories.webhooks import SQLWebhookRepository

# Preserve the original imports used by the SQLite adapter and downstream callers.
__all__ = [
    "SQLAIRunRepository",
    "SQLAdminRepository",
    "SQLAttachmentRepository",
    "SQLAvailabilityRepository",
    "SQLBridgeRepository",
    "SQLEventRepository",
    "SQLFactRepository",
    "SQLIdempotencyRepository",
    "SQLNotificationRepository",
    "SQLOrganizationRepository",
    "SQLRebalanceRepository",
    "SQLScopeRepository",
    "SQLTaskNegotiationRepository",
    "SQLTaskRepository",
    "SQLTokenRepository",
    "SQLUnitOfWork",
    "SQLUserRepository",
    "SQLWebhookRepository",
    "current_uow_connection",
]

_ACTIVE_UOW_CONNS: ContextVar[tuple[tuple[object, DBConnection], ...]] = ContextVar(
    "_oncue_active_uow_conns",
    default=(),
)


def current_uow_connection(pool_key: object | None = None) -> DBConnection | None:
    """Return the innermost active DBConnection on this context, optionally matching `pool_key`."""
    entries = _ACTIVE_UOW_CONNS.get()
    for entry_key, conn in reversed(entries):
        if pool_key is None or entry_key == pool_key:
            return conn
    return None


class SQLUnitOfWork:
    """Bind all repositories to one connection and roll back uncommitted work on exit."""

    def __init__(
        self,
        conn_factory: Callable[[], DBConnection],
        dialect: SQLDialect,
        *,
        pool_key: object | None = None,
    ) -> None:
        self._conn_factory = conn_factory
        self._dialect = dialect
        self._pool_key: object = conn_factory if pool_key is None else pool_key
        self._conn: DBConnection | None = None
        self._in_tx = False
        self._ctx_token: Token[tuple[tuple[object, DBConnection], ...]] | None = None

    def __enter__(self) -> SQLUnitOfWork:
        self._conn = self._conn_factory()
        self._in_tx = False
        self._ctx_token = _ACTIVE_UOW_CONNS.set((*_ACTIVE_UOW_CONNS.get(), (self._pool_key, self._conn)))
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
        self.organizations = SQLOrganizationRepository(*repo_args)
        self.ai_runs = SQLAIRunRepository(*repo_args)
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
            if self._ctx_token is not None:
                _ACTIVE_UOW_CONNS.reset(self._ctx_token)
                self._ctx_token = None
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
