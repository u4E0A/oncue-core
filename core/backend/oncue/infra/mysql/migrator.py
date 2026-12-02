"""Advisory-locked MySQL / MariaDB forward migration runner."""

from __future__ import annotations

import contextlib
from datetime import UTC, datetime
from pathlib import Path

from oncue.infra.mysql.connection import open_mysql_connection
from oncue.infra.sql.dialect import split_sql_statements

_MIGRATION_LOCK_NAME = "oncue_migrations"


def apply_mysql_migrations(dsn: str) -> None:
    migrations_dir = Path(__file__).resolve().parent / "migrations"
    sql_files = sorted(migrations_dir.glob("*.sql"))
    conn = open_mysql_connection(dsn)
    lock_acquired = False
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT GET_LOCK(%s, %s) AS acquired", (_MIGRATION_LOCK_NAME, 30))
            lock_row = cur.fetchone()
            if not lock_row or int(lock_row["acquired"] or 0) != 1:
                raise RuntimeError("Failed to acquire MySQL migration lock 'oncue_migrations' within 30s.")
            lock_acquired = True

            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS schema_migrations (
                    version VARCHAR(128) NOT NULL PRIMARY KEY,
                    applied_at VARCHAR(64) NOT NULL
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                """
            )
            conn.commit()
            cur.execute("SELECT version FROM schema_migrations")
            applied = {str(r["version"]) for r in cur.fetchall()}

            for sql_file in sql_files:
                ver = sql_file.stem
                if ver in applied:
                    continue
                script = sql_file.read_text(encoding="utf-8")
                statements = split_sql_statements(script)
                try:
                    for stmt in statements:
                        cur.execute(stmt)
                    cur.execute(
                        "INSERT INTO schema_migrations (version, applied_at) VALUES (%s, %s)",
                        (ver, datetime.now(UTC).isoformat()),
                    )
                    conn.commit()
                except Exception:
                    with contextlib.suppress(Exception):
                        conn.rollback()
                    raise
    finally:
        if lock_acquired:
            with contextlib.suppress(Exception), conn.cursor() as cur:
                cur.execute("SELECT RELEASE_LOCK(%s)", (_MIGRATION_LOCK_NAME,))
        with contextlib.suppress(Exception):
            conn.close()
