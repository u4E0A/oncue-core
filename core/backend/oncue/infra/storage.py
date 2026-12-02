"""Unified storage runtime resolver across SQLite, PostgreSQL, and MySQL."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from oncue.domain.ports import UnitOfWork
from oncue.infra.config import Settings
from oncue.infra.mysql.factory import MySQLStorageBackendFactory
from oncue.infra.postgres.factory import PostgreSQLStorageBackendFactory
from oncue.infra.sql.checkpointer import ManagedCheckpointer
from oncue.infra.sql.dialect import BackendKind, DBConnection, SQLDialect, SQLiteDialect
from oncue.infra.sqlite.checkpointer import ManagedSQLiteCheckpointer
from oncue.infra.sqlite.factory import SQLiteStorageBackendFactory


def _noop_close() -> None:
    return None


@dataclass(slots=True)
class StorageRuntime:
    backend_id: BackendKind
    uow_factory: Callable[[], UnitOfWork]
    checkpointer_mgr: ManagedCheckpointer
    close: Callable[[], None] = _noop_close
    conn_factory: Callable[[], DBConnection] | None = None
    dialect: SQLDialect | None = None


def create_storage_runtime(settings: Settings) -> StorageRuntime:
    backend = settings.storage_backend
    if backend == "postgresql":
        dsn = settings.normalized_database_url
        pg_factory = PostgreSQLStorageBackendFactory()
        pg_factory.initialize(dsn=dsn)
        uow_factory, ckpt_mgr, close_fn, conn_factory, dialect = pg_factory.create_runtime_bundle(
            dsn=dsn,
            pool_size=settings.database_pool_size,
            timeout=settings.database_pool_timeout,
        )
        return StorageRuntime(
            backend_id="postgresql",
            uow_factory=uow_factory,
            checkpointer_mgr=ckpt_mgr,
            close=close_fn,
            conn_factory=conn_factory,
            dialect=dialect,
        )

    if backend == "mysql":
        dsn = settings.normalized_database_url
        my_factory = MySQLStorageBackendFactory()
        my_factory.initialize(dsn=dsn)
        uow_factory, ckpt_mgr, close_fn, conn_factory, dialect = my_factory.create_runtime_bundle(
            dsn=dsn,
            pool_size=settings.database_pool_size,
            timeout=settings.database_pool_timeout,
        )
        return StorageRuntime(
            backend_id="mysql",
            uow_factory=uow_factory,
            checkpointer_mgr=ckpt_mgr,
            close=close_fn,
            conn_factory=conn_factory,
            dialect=dialect,
        )

    db_path = settings.resolved_sqlite_path
    sqlite_factory = SQLiteStorageBackendFactory()
    sqlite_factory.initialize(db_path=db_path)
    return StorageRuntime(
        backend_id="sqlite",
        uow_factory=sqlite_factory.create_uow_factory(db_path=db_path),
        checkpointer_mgr=ManagedSQLiteCheckpointer(settings.checkpoints_path),
        conn_factory=sqlite_factory.create_connection_factory(db_path=db_path),
        dialect=SQLiteDialect(),
    )
