"""Multi-dialect SQL helpers, connection adapters, and placeholder translators."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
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
    def __init__(self, cursor: Any, *, close_on_fetch: bool = False) -> None:
        self._cur = cursor
        self._close_on_fetch = close_on_fetch

    @property
    def rowcount(self) -> int:
        return int(self._cur.rowcount)

    @property
    def lastrowid(self) -> int | None:
        val = getattr(self._cur, "lastrowid", None)
        return int(val) if val is not None else None

    def fetchone(self) -> RowMapping | None:
        try:
            row = self._cur.fetchone()
            return row  # type: ignore[no-any-return]
        finally:
            if self._close_on_fetch:
                self._cur.close()

    def fetchall(self) -> list[RowMapping]:
        try:
            rows = self._cur.fetchall()
            return list(rows)
        finally:
            if self._close_on_fetch:
                self._cur.close()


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
        prepared = self._prepare_sql(sql)
        cur = self._raw.cursor()
        cur.execute(prepared, tuple(params))
        return _CursorWrapper(cur)

    def executemany(self, sql: str, params_seq: Sequence[Sequence[Any]]) -> CursorResult:
        prepared = self._prepare_sql(sql)
        cur = self._raw.cursor()
        cur.executemany(prepared, [tuple(p) for p in params_seq])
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


def translate_qmark_placeholders(sql: str) -> str:
    """Convert `?` parameter markers to `%s` while ignoring SQL string literals and comments."""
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
            out.append(ch)
            if ch == "\n":
                in_line_comment = False
            i += 1
            continue

        if in_block_comment:
            out.append(ch)
            if ch == "*" and nxt == "/":
                out.append(nxt)
                in_block_comment = False
                i += 2
                continue
            i += 1
            continue

        if in_single:
            out.append(ch)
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


class SQLiteDialect:
    backend_id: BackendKind = "sqlite"
    paramstyle: Literal["qmark", "pyformat"] = "qmark"
    supports_fts5: bool = True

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
        conflict_sql = ", ".join(conflict_cols)
        assigns = ", ".join(
            f"{col} = {overrides.get(col, f'excluded.{col}')}"
            for col in update_cols
        )
        return (
            f"INSERT INTO {table} ({cols_sql}) VALUES ({vals_sql}) "
            f"ON CONFLICT({conflict_sql}) DO UPDATE SET {assigns}"
        )

    def insert_ignore_sql(self, table: str, columns: Sequence[str]) -> str:
        cols_sql = ", ".join(columns)
        vals_sql = ", ".join("?" for _ in columns)
        return f"INSERT OR IGNORE INTO {table} ({cols_sql}) VALUES ({vals_sql})"

    def increment_column_expr(self, table: str, column: str) -> str:
        return f"{table}.{column} + excluded.{column}"

    def lock_row_suffix(self) -> str:
        return ""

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


class PostgreSQLDialect:
    backend_id: BackendKind = "postgresql"
    paramstyle: Literal["qmark", "pyformat"] = "pyformat"
    supports_fts5: bool = False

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
        conflict_sql = ", ".join(conflict_cols)
        assigns = ", ".join(
            f"{col} = {overrides.get(col, f'EXCLUDED.{col}')}"
            for col in update_cols
        )
        return (
            f"INSERT INTO {table} ({cols_sql}) VALUES ({vals_sql}) "
            f"ON CONFLICT ({conflict_sql}) DO UPDATE SET {assigns}"
        )

    def insert_ignore_sql(self, table: str, columns: Sequence[str]) -> str:
        cols_sql = ", ".join(columns)
        vals_sql = ", ".join("?" for _ in columns)
        return f"INSERT INTO {table} ({cols_sql}) VALUES ({vals_sql}) ON CONFLICT DO NOTHING"

    def increment_column_expr(self, table: str, column: str) -> str:
        return f"{table}.{column} + EXCLUDED.{column}"

    def lock_row_suffix(self) -> str:
        return " FOR UPDATE"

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

    def begin_write(self, conn: DBConnection) -> None:
        # psycopg runs with autocommit=False and begins transactions implicitly on first DML.
        del conn

    def commit_write(self, conn: DBConnection) -> None:
        conn.commit()

    def rollback_write(self, conn: DBConnection) -> None:
        conn.rollback()

    def query_db_size_bytes(self, conn: DBConnection, db_path: Path | None = None) -> int:
        del db_path
        row = conn.execute("SELECT pg_database_size(current_database()) AS size_bytes").fetchone()
        return int(row["size_bytes"]) if row and row["size_bytes"] is not None else 0


class MySQLDialect:
    backend_id: BackendKind = "mysql"
    paramstyle: Literal["qmark", "pyformat"] = "pyformat"
    supports_fts5: bool = False

    def upsert_sql(
        self,
        table: str,
        columns: Sequence[str],
        conflict_cols: Sequence[str],
        update_cols: Sequence[str],
        *,
        expr_overrides: Mapping[str, str] | None = None,
    ) -> str:
        del conflict_cols
        if not update_cols:
            return self.insert_ignore_sql(table, columns)
        overrides = expr_overrides or {}
        cols_sql = ", ".join(columns)
        vals_sql = ", ".join("?" for _ in columns)
        assigns = ", ".join(
            f"{col} = {overrides.get(col, f'VALUES({col})')}"
            for col in update_cols
        )
        return (
            f"INSERT INTO {table} ({cols_sql}) VALUES ({vals_sql}) "
            f"ON DUPLICATE KEY UPDATE {assigns}"
        )

    def insert_ignore_sql(self, table: str, columns: Sequence[str]) -> str:
        cols_sql = ", ".join(columns)
        vals_sql = ", ".join("?" for _ in columns)
        return f"INSERT IGNORE INTO {table} ({cols_sql}) VALUES ({vals_sql})"

    def increment_column_expr(self, table: str, column: str) -> str:
        return f"{table}.{column} + VALUES({column})"

    def lock_row_suffix(self) -> str:
        return " FOR UPDATE"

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
        # PyMySQL runs with autocommit=False and begins transactions implicitly on first DML.
        del conn

    def commit_write(self, conn: DBConnection) -> None:
        conn.commit()

    def rollback_write(self, conn: DBConnection) -> None:
        conn.rollback()

    def query_db_size_bytes(self, conn: DBConnection, db_path: Path | None = None) -> int:
        del db_path
        row = conn.execute(
            "SELECT COALESCE(SUM(data_length + index_length), 0) AS size_bytes "
            "FROM information_schema.tables WHERE table_schema = DATABASE()"
        ).fetchone()
        return int(row["size_bytes"]) if row and row["size_bytes"] is not None else 0
