"""Multi-dialect SQL helpers, connection adapters, and placeholder translators."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal, Protocol, runtime_checkable

BackendKind = Literal["sqlite", "postgresql", "mysql"]


@runtime_checkable
class RowMapping(Protocol):
    """Minimal mapping contract satisfied by sqlite3.Row and dict rows."""

    def __getitem__(self, key: str) -> Any: ...

    def keys(self) -> Iterable[str]: ...

    def __contains__(self, key: object) -> bool: ...


class CursorResult(Protocol):
    @property
    def rowcount(self) -> int: ...

    @property
    def lastrowid(self) -> int | None: ...

    def fetchone(self) -> RowMapping | None: ...

    def fetchall(self) -> list[RowMapping]: ...


class DBConnection(Protocol):
    def execute(self, sql: str, params: Sequence[Any] = ()) -> CursorResult: ...

    def executemany(self, sql: str, params_seq: Sequence[Sequence[Any]]) -> CursorResult: ...

    def commit(self) -> None: ...

    def rollback(self) -> None: ...

    def close(self) -> None: ...


class _CursorWrapper:
    def __init__(self, cursor: Any) -> None:
        self._cur = cursor

    @property
    def rowcount(self) -> int:
        return int(self._cur.rowcount)

    @property
    def lastrowid(self) -> int | None:
        val = getattr(self._cur, "lastrowid", None)
        return int(val) if val is not None else None

    def fetchone(self) -> RowMapping | None:
        row = self._cur.fetchone()
        return row  # type: ignore[no-any-return]

    def fetchall(self) -> list[RowMapping]:
        return list(self._cur.fetchall())


class DBAPIConnectionAdapter:
    """Wrap sqlite3, psycopg, or pymysql connections behind one uniform DBConnection contract."""

    def __init__(
        self,
        raw_conn: Any,
        *,
        paramstyle: Literal["qmark", "pyformat"],
        release_fn: Callable[[Any], None] | None = None,
    ) -> None:
        self._raw = raw_conn
        self._paramstyle = paramstyle
        self._release_fn = release_fn
        self._closed = False

    @property
    def raw(self) -> Any:
        return self._raw

    def _prepare_sql(self, sql: str) -> str:
        if self._paramstyle == "pyformat":
            return translate_qmark_placeholders(sql)
        return sql

    def execute(self, sql: str, params: Sequence[Any] = ()) -> CursorResult:
        cur = self._raw.cursor()
        if params:
            cur.execute(self._prepare_sql(sql), tuple(params))
        else:
            cur.execute(sql)
        return _CursorWrapper(cur)

    def executemany(self, sql: str, params_seq: Sequence[Sequence[Any]]) -> CursorResult:
        cur = self._raw.cursor()
        rows = [tuple(p) for p in params_seq]
        if not rows:
            return _CursorWrapper(cur)
        prepared = self._prepare_sql(sql) if any(rows) else sql
        cur.executemany(prepared, rows)
        return _CursorWrapper(cur)

    def commit(self) -> None:
        self._raw.commit()

    def rollback(self) -> None:
        self._raw.rollback()

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        if self._release_fn is not None:
            self._release_fn(self._raw)
        else:
            self._raw.close()


def escape_like_pattern(raw: str) -> str:
    """Escape LIKE metacharacters cleanly for `LIKE ? ESCAPE '!'` across all engines."""
    return raw.replace("!", "!!").replace("%", "!%").replace("_", "!_")


@lru_cache(maxsize=512)
def translate_qmark_placeholders(sql: str) -> str:
    """Convert `?` parameter markers to `%s` outside quotes/comments, escaping all `%` to `%%`."""
    out: list[str] = []
    i = 0
    n = len(sql)
    in_single = False
    in_line_comment = False
    in_block_comment = False

    while i < n:
        ch = sql[i]
        nxt = sql[i + 1] if i + 1 < n else ""

        if in_line_comment:
            out.append("%%" if ch == "%" else ch)
            if ch == "\n":
                in_line_comment = False
            i += 1
            continue

        if in_block_comment:
            out.append("%%" if ch == "%" else ch)
            if ch == "*" and nxt == "/":
                out.append(nxt)
                in_block_comment = False
                i += 2
                continue
            i += 1
            continue

        if in_single:
            out.append("%%" if ch == "%" else ch)
            if ch == "'":
                if nxt == "'":
                    out.append(nxt)
                    i += 2
                    continue
                in_single = False
            i += 1
            continue

        if ch == "-" and nxt == "-":
            out.append("--")
            in_line_comment = True
            i += 2
            continue
        if ch == "/" and nxt == "*":
            out.append("/*")
            in_block_comment = True
            i += 2
            continue
        if ch == "'":
            out.append(ch)
            in_single = True
            i += 1
            continue
        if ch == "?":
            out.append("%s")
            i += 1
            continue
        if ch == "%":
            out.append("%%")
            i += 1
            continue

        out.append(ch)
        i += 1

    return "".join(out)


def split_sql_statements(script: str) -> list[str]:
    """Split a multi-statement SQL script cleanly on `;` outside quotes and comments."""
    statements: list[str] = []
    buf: list[str] = []
    i = 0
    n = len(script)
    in_single = False
    in_double = False
    in_backtick = False
    in_line_comment = False
    in_block_comment = False

    while i < n:
        ch = script[i]
        nxt = script[i + 1] if i + 1 < n else ""

        if in_line_comment:
            if ch == "\n":
                in_line_comment = False
                buf.append(ch)
            i += 1
            continue

        if in_block_comment:
            if ch == "*" and nxt == "/":
                in_block_comment = False
                i += 2
                continue
            i += 1
            continue

        if in_single:
            buf.append(ch)
            if ch == "'" and nxt == "'":
                buf.append(nxt)
                i += 2
                continue
            if ch == "\\" and nxt in {"'", "\\"}:
                buf.append(nxt)
                i += 2
                continue
            if ch == "'":
                in_single = False
            i += 1
            continue

        if in_double:
            buf.append(ch)
            if ch == '"' and nxt == '"':
                buf.append(nxt)
                i += 2
                continue
            if ch == '"':
                in_double = False
            i += 1
            continue

        if in_backtick:
            buf.append(ch)
            if ch == "`" and nxt == "`":
                buf.append(nxt)
                i += 2
                continue
            if ch == "`":
                in_backtick = False
            i += 1
            continue

        if ch == "-" and nxt == "-":
            in_line_comment = True
            i += 2
            continue
        if ch == "/" and nxt == "*":
            in_block_comment = True
            i += 2
            continue
        if ch == "'":
            in_single = True
            buf.append(ch)
            i += 1
            continue
        if ch == '"':
            in_double = True
            buf.append(ch)
            i += 1
            continue
        if ch == "`":
            in_backtick = True
            buf.append(ch)
            i += 1
            continue
        if ch == ";":
            stmt = "".join(buf).strip()
            if stmt:
                statements.append(stmt)
            buf = []
            i += 1
            continue

        buf.append(ch)
        i += 1

    tail = "".join(buf).strip()
    if tail:
        statements.append(tail)
    return statements


class SQLDialect(Protocol):
    backend_id: BackendKind
    paramstyle: Literal["qmark", "pyformat"]
    supports_fts5: bool

    def upsert_sql(
        self,
        table: str,
        columns: Sequence[str],
        conflict_cols: Sequence[str],
        update_cols: Sequence[str],
        *,
        expr_overrides: Mapping[str, str] | None = None,
    ) -> str: ...

    def insert_ignore_sql(self, table: str, columns: Sequence[str]) -> str: ...

    def increment_column_expr(self, table: str, column: str) -> str: ...

    def lock_row_suffix(self) -> str: ...

    def insert_returning_id(
        self,
        conn: DBConnection,
        sql: str,
        params: Sequence[Any],
        *,
        id_column: str = "event_id",
    ) -> int: ...

    def begin_write(self, conn: DBConnection) -> None: ...

    def commit_write(self, conn: DBConnection) -> None: ...

    def rollback_write(self, conn: DBConnection) -> None: ...

    def query_db_size_bytes(self, conn: DBConnection, db_path: Path | None = None) -> int: ...


class _BaseSQLDialect:
    """Shared SQL template helpers across SQLite, PostgreSQL, and MySQL dialects."""

    backend_id: BackendKind
    paramstyle: Literal["qmark", "pyformat"] = "pyformat"
    supports_fts5: bool = False
    _lock_suffix: str = " FOR UPDATE"
    _insert_ignore_prefix: str = "INSERT INTO"
    _insert_ignore_suffix: str = ""
    _excluded_qualifier: str = "EXCLUDED"

    def _excluded_col(self, col: str) -> str:
        return f"{self._excluded_qualifier}.{col}"

    def _upsert_conflict_clause(self, conflict_cols: Sequence[str], assigns: str) -> str:
        return f"ON CONFLICT ({', '.join(conflict_cols)}) DO UPDATE SET {assigns}"

    def upsert_sql(
        self,
        table: str,
        columns: Sequence[str],
        conflict_cols: Sequence[str],
        update_cols: Sequence[str],
        *,
        expr_overrides: Mapping[str, str] | None = None,
    ) -> str:
        if not update_cols:
            return self.insert_ignore_sql(table, columns)
        overrides = expr_overrides or {}
        cols_sql = ", ".join(columns)
        vals_sql = ", ".join("?" for _ in columns)
        assigns = ", ".join(f"{col} = {overrides.get(col, self._excluded_col(col))}" for col in update_cols)
        return (
            f"INSERT INTO {table} ({cols_sql}) VALUES ({vals_sql}) "
            f"{self._upsert_conflict_clause(conflict_cols, assigns)}"
        )

    def insert_ignore_sql(self, table: str, columns: Sequence[str]) -> str:
        cols_sql = ", ".join(columns)
        vals_sql = ", ".join("?" for _ in columns)
        return f"{self._insert_ignore_prefix} {table} ({cols_sql}) VALUES ({vals_sql}){self._insert_ignore_suffix}"

    def increment_column_expr(self, table: str, column: str) -> str:
        return f"{table}.{column} + {self._excluded_col(column)}"

    def lock_row_suffix(self) -> str:
        return self._lock_suffix

    def insert_returning_id(
        self,
        conn: DBConnection,
        sql: str,
        params: Sequence[Any],
        *,
        id_column: str = "event_id",
    ) -> int:
        del id_column
        cur = conn.execute(sql, params)
        return int(cur.lastrowid or 0)

    def begin_write(self, conn: DBConnection) -> None:
        del conn

    def commit_write(self, conn: DBConnection) -> None:
        conn.commit()

    def rollback_write(self, conn: DBConnection) -> None:
        conn.rollback()


class SQLiteDialect(_BaseSQLDialect):
    backend_id: BackendKind = "sqlite"
    paramstyle: Literal["qmark", "pyformat"] = "qmark"
    supports_fts5: bool = True
    _lock_suffix: str = ""
    _insert_ignore_prefix: str = "INSERT OR IGNORE INTO"
    _excluded_qualifier: str = "excluded"

    def _upsert_conflict_clause(self, conflict_cols: Sequence[str], assigns: str) -> str:
        return f"ON CONFLICT({', '.join(conflict_cols)}) DO UPDATE SET {assigns}"

    def begin_write(self, conn: DBConnection) -> None:
        conn.execute("BEGIN IMMEDIATE")

    def commit_write(self, conn: DBConnection) -> None:
        conn.execute("COMMIT")

    def rollback_write(self, conn: DBConnection) -> None:
        conn.execute("ROLLBACK")

    def query_db_size_bytes(self, conn: DBConnection, db_path: Path | None = None) -> int:
        del conn
        if db_path is None or not db_path.exists():
            return 0
        size_bytes = db_path.stat().st_size
        wal = db_path.with_name(f"{db_path.name}-wal")
        if wal.exists():
            size_bytes += wal.stat().st_size
        return size_bytes


class PostgreSQLDialect(_BaseSQLDialect):
    backend_id: BackendKind = "postgresql"
    _insert_ignore_suffix: str = " ON CONFLICT DO NOTHING"

    def insert_returning_id(
        self,
        conn: DBConnection,
        sql: str,
        params: Sequence[Any],
        *,
        id_column: str = "event_id",
    ) -> int:
        cur = conn.execute(f"{sql.rstrip('; ')} RETURNING {id_column}", params)
        row = cur.fetchone()
        return int(row[id_column]) if row else 0

    def query_db_size_bytes(self, conn: DBConnection, db_path: Path | None = None) -> int:
        del db_path
        row = conn.execute("SELECT pg_database_size(current_database()) AS size_bytes").fetchone()
        return int(row["size_bytes"]) if row and row["size_bytes"] is not None else 0


class MySQLDialect(_BaseSQLDialect):
    backend_id: BackendKind = "mysql"
    _insert_ignore_prefix: str = "INSERT IGNORE INTO"

    def _excluded_col(self, col: str) -> str:
        return f"VALUES({col})"

    def _upsert_conflict_clause(self, conflict_cols: Sequence[str], assigns: str) -> str:
        del conflict_cols
        return f"ON DUPLICATE KEY UPDATE {assigns}"

    def query_db_size_bytes(self, conn: DBConnection, db_path: Path | None = None) -> int:
        del db_path
        row = conn.execute(
            "SELECT COALESCE(SUM(data_length + index_length), 0) AS size_bytes "
            "FROM information_schema.tables WHERE table_schema = DATABASE()"
        ).fetchone()
        return int(row["size_bytes"]) if row and row["size_bytes"] is not None else 0
