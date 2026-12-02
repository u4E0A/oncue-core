"""MySQL / MariaDB StorageBackendFactory registered via entry-point `oncue.storage.backend`."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from oncue.domain.ports import UnitOfWork
from oncue.infra.mysql.connection import MySQLConnectionPool
from oncue.infra.mysql.migrator import apply_mysql_migrations
from oncue.infra.sql.checkpointer import ManagedDatabaseCheckpointer
from oncue.infra.sql.dialect import MySQLDialect
from oncue.infra.sql.uow import SQLUnitOfWork


class MySQLStorageBackendFactory:
    backend_id = "mysql"

    def initialize(self, **options: Any) -> None:
        dsn = str(options["dsn"])
        apply_mysql_migrations(dsn)

    def create_uow_factory(self, **options: Any) -> Callable[[], UnitOfWork]:
        pool = MySQLConnectionPool(
            str(options["dsn"]),
            pool_size=int(options.get("pool_size", 10)),
            timeout=float(options.get("timeout", 30.0)),
        )
        dialect = MySQLDialect()

        def _factory() -> UnitOfWork:
            uow: UnitOfWork = SQLUnitOfWork(pool.acquire, dialect)
            return uow

        return _factory

    def create_runtime_parts(
        self,
        *,
        dsn: str,
        pool_size: int = 10,
        timeout: float = 30.0,
    ) -> tuple[Callable[[], UnitOfWork], ManagedDatabaseCheckpointer, Callable[[], None]]:
        pool = MySQLConnectionPool(dsn, pool_size=pool_size, timeout=timeout)
        dialect = MySQLDialect()

        def _factory() -> UnitOfWork:
            uow: UnitOfWork = SQLUnitOfWork(pool.acquire, dialect)
            return uow

        checkpointer_mgr = ManagedDatabaseCheckpointer(pool.acquire, dialect)
        return _factory, checkpointer_mgr, pool.close
