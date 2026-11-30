"""SQLite StorageBackendFactory registered via entry-point `oncue.storage.backend`."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

from oncue.domain.ports import UnitOfWork
from oncue.infra.sqlite.migrator import apply_sqlite_migrations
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
