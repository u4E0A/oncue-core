"""SQLite StorageBackendFactory registered via entry-point `oncue.storage.backend`."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

from oncue.domain.ports import UnitOfWork
from oncue.infra.sql.dialect import DBAPIConnectionAdapter, DBConnection
from oncue.infra.sqlite.migrator import apply_sqlite_migrations, open_sqlite_connection
from oncue.infra.sqlite.uow import SQLiteUnitOfWork


class SQLiteStorageBackendFactory:
    backend_id = "sqlite"

    def initialize(self, **options: Any) -> None:
        db_path = Path(options["db_path"])
        apply_sqlite_migrations(db_path)

    def create_uow_factory(self, **options: Any) -> Callable[[], UnitOfWork]:
        db_path = Path(options["db_path"])

        def _factory() -> UnitOfWork:
            uow: UnitOfWork = SQLiteUnitOfWork(db_path)
            return uow

        return _factory

    def create_connection_factory(self, *, db_path: Path) -> Callable[[], DBConnection]:
        resolved = Path(db_path)

        def _conn_factory() -> DBConnection:
            return DBAPIConnectionAdapter(
                open_sqlite_connection(resolved),
                paramstyle="qmark",
            )

        _conn_factory._oncue_pool_key = resolved.resolve()  # type: ignore[attr-defined]
        return _conn_factory
