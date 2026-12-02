"""PostgreSQL StorageBackendFactory registered via entry-point `oncue.storage.backend`."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from oncue.domain.ports import UnitOfWork
from oncue.infra.postgres.connection import PostgreSQLConnectionPool
from oncue.infra.postgres.migrator import apply_postgres_migrations
from oncue.infra.sql.checkpointer import ManagedDatabaseCheckpointer
from oncue.infra.sql.dialect import DBConnection, PostgreSQLDialect, SQLDialect
from oncue.infra.sql.uow import SQLUnitOfWork


class PostgreSQLStorageBackendFactory:
    backend_id = "postgresql"

    def initialize(self, **options: Any) -> None:
        dsn = str(options["dsn"])
        apply_postgres_migrations(dsn)

    def create_uow_factory(self, **options: Any) -> Callable[[], UnitOfWork]:
        pool = PostgreSQLConnectionPool(
            str(options["dsn"]),
            pool_size=int(options.get("pool_size", 10)),
            timeout=float(options.get("timeout", 30.0)),
        )
        dialect = PostgreSQLDialect()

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
        uow_factory, checkpointer_mgr, close_fn, _, _ = self.create_runtime_bundle(
            dsn=dsn, pool_size=pool_size, timeout=timeout
        )
        return uow_factory, checkpointer_mgr, close_fn

    def create_runtime_bundle(
        self,
        *,
        dsn: str,
        pool_size: int = 10,
        timeout: float = 30.0,
    ) -> tuple[
        Callable[[], UnitOfWork],
        ManagedDatabaseCheckpointer,
        Callable[[], None],
        Callable[[], DBConnection],
        SQLDialect,
    ]:
        pool = PostgreSQLConnectionPool(dsn, pool_size=pool_size, timeout=timeout)
        dialect = PostgreSQLDialect()

        def _factory() -> UnitOfWork:
            uow: UnitOfWork = SQLUnitOfWork(pool.acquire, dialect)
            return uow

        checkpointer_mgr = ManagedDatabaseCheckpointer(pool.acquire, dialect)
        return _factory, checkpointer_mgr, pool.close, pool.acquire, dialect
