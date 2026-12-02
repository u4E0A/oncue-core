"""Advisory-locked PostgreSQL forward migration runner."""

from __future__ import annotations

import contextlib
from datetime import UTC, datetime
from pathlib import Path

from oncue.infra.postgres.connection import open_postgres_connection
from oncue.infra.sql.dialect import split_sql_statements

_MIGRATION_LOCK_KEY = "oncue_migrations"


def apply_postgres_migrations(dsn: str) -> None:
    migrations_dir = Path(__file__).resolve().parent / "migrations"
    sql_files = sorted(migrations_dir.glob("*.sql"))
    conn = open_postgres_connection(dsn, autocommit=True)
    lock_acquired = False
    try:
        conn.execute("SELECT pg_advisory_lock(hashtext(%s))", (_MIGRATION_LOCK_KEY,))
        lock_acquired = True
        with conn.transaction():
            conn.execute(
                "CREATE TABLE IF NOT EXISTS schema_migrations "
                "(version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)"
            )
            rows = conn.execute("SELECT version FROM schema_migrations").fetchall()
            applied = {str(r["version"]) for r in rows}

        for sql_file in sql_files:
            ver = sql_file.stem
            if ver in applied:
                continue
            script = sql_file.read_text(encoding="utf-8")
            statements = split_sql_statements(script)
            with conn.transaction():
                for stmt in statements:
                    conn.execute(stmt)
                conn.execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (%s, %s)",
                    (ver, datetime.now(UTC).isoformat()),
                )
    finally:
        if lock_acquired:
            with contextlib.suppress(Exception):
                conn.execute("SELECT pg_advisory_unlock(hashtext(%s))", (_MIGRATION_LOCK_KEY,))
        with contextlib.suppress(Exception):
            conn.close()
