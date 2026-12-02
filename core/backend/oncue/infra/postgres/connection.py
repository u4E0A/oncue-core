"""PostgreSQL pooled DB-API adapter powered by psycopg 3 and psycopg_pool."""

from __future__ import annotations

import contextlib
from typing import Any

from oncue.infra.sql.dialect import DBAPIConnectionAdapter, DBConnection


def _import_psycopg() -> tuple[Any, Any, Any]:
    try:
        import psycopg
        from psycopg.rows import dict_row
        from psycopg_pool import ConnectionPool
    except ImportError as exc:
        raise RuntimeError(
            "PostgreSQL backend requires psycopg and psycopg_pool. "
            "Install with: pip install 'oncue[postgres]'"
        ) from exc
    return psycopg, dict_row, ConnectionPool


def open_postgres_connection(dsn: str, *, autocommit: bool = False) -> Any:
    psycopg, dict_row, _ = _import_psycopg()
    return psycopg.connect(dsn, autocommit=autocommit, row_factory=dict_row)


class PostgreSQLConnectionPool:
    """Thread-safe connection pool returning multi-dialect DBConnection adapters."""

    def __init__(self, dsn: str, *, pool_size: int = 10, timeout: float = 30.0) -> None:
        _, dict_row, pool_cls = _import_psycopg()
        self._dsn = dsn
        self._pool = pool_cls(
            conninfo=dsn,
            min_size=1,
            max_size=max(1, pool_size),
            timeout=timeout,
            kwargs={"autocommit": False, "row_factory": dict_row},
            open=True,
        )

    def acquire(self) -> DBConnection:
        raw = self._pool.getconn()

        def _release(conn: Any) -> None:
            with contextlib.suppress(Exception):
                conn.rollback()
            self._pool.putconn(conn)

        return DBAPIConnectionAdapter(raw, paramstyle="pyformat", release_fn=_release)

    def close(self) -> None:
        self._pool.close()
