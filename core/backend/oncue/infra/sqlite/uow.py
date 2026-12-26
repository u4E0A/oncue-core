"""SQLite WAL UnitOfWork wrapper delegating to the shared multi-dialect SQL repositories."""

from __future__ import annotations

from pathlib import Path

from oncue.infra.sql.dialect import DBAPIConnectionAdapter, SQLiteDialect
from oncue.infra.sql.uow import (
    SQLAdminRepository,
    SQLAIRunRepository,
    SQLAttachmentRepository,
    SQLAvailabilityRepository,
    SQLBridgeRepository,
    SQLEventRepository,
    SQLFactRepository,
    SQLIdempotencyRepository,
    SQLNotificationRepository,
    SQLOrganizationRepository,
    SQLRebalanceRepository,
    SQLScopeRepository,
    SQLTaskNegotiationRepository,
    SQLTaskRepository,
    SQLTokenRepository,
    SQLUnitOfWork,
    SQLUserRepository,
    SQLWebhookRepository,
)
from oncue.infra.sqlite.migrator import open_sqlite_connection

SQLiteUserRepository = SQLUserRepository
SQLiteTokenRepository = SQLTokenRepository
SQLiteScopeRepository = SQLScopeRepository
SQLiteFactRepository = SQLFactRepository
SQLiteTaskRepository = SQLTaskRepository
SQLiteAvailabilityRepository = SQLAvailabilityRepository
SQLiteRebalanceRepository = SQLRebalanceRepository
SQLiteTaskNegotiationRepository = SQLTaskNegotiationRepository
SQLiteEventRepository = SQLEventRepository
SQLiteNotificationRepository = SQLNotificationRepository
SQLiteWebhookRepository = SQLWebhookRepository
SQLiteBridgeRepository = SQLBridgeRepository
SQLiteIdempotencyRepository = SQLIdempotencyRepository
SQLiteAdminRepository = SQLAdminRepository
SQLiteAIRunRepository = SQLAIRunRepository
SQLiteAttachmentRepository = SQLAttachmentRepository
SQLiteOrganizationRepository = SQLOrganizationRepository


class SQLiteUnitOfWork(SQLUnitOfWork):
    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path
        super().__init__(
            conn_factory=lambda: DBAPIConnectionAdapter(
                open_sqlite_connection(db_path),
                paramstyle="qmark",
            ),
            dialect=SQLiteDialect(),
            pool_key=db_path.resolve(),
        )
