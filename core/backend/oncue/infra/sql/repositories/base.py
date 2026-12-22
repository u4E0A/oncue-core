"""Connection, dialect, and dict-based row CRUD helpers shared by SQL repositories."""

from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping, Sequence
from typing import Any

from oncue.infra.sql.dialect import CursorResult, DBConnection, RowMapping, SQLDialect

DEFAULT_ID_CHUNK_SIZE = 400


def row_get(row: RowMapping, cols: set[str], key: str, default: Any = None) -> Any:
    """Return `row[key]` when present in the queried projection, otherwise `default`."""
    return row[key] if key in cols else default


class SQLRepository:
    """Use the connection and lazy write transaction owned by the enclosing unit of work."""

    def __init__(
        self,
        conn: DBConnection,
        begin_write: Callable[[], None],
        dialect: SQLDialect,
    ) -> None:
        self._conn = conn
        self._begin_write = begin_write
        self._dialect = dialect

    @staticmethod
    def _unique_non_empty(ids: Sequence[str]) -> list[str]:
        return list(dict.fromkeys(item for item in ids if item))

    @classmethod
    def _iter_id_chunks(
        cls,
        ids: Sequence[str],
        *,
        chunk_size: int = DEFAULT_ID_CHUNK_SIZE,
    ) -> Iterator[list[str]]:
        unique_ids = cls._unique_non_empty(ids)
        for idx in range(0, len(unique_ids), chunk_size):
            yield unique_ids[idx : idx + chunk_size]

    @staticmethod
    def _in_placeholders(count: int) -> str:
        return ",".join("?" for _ in range(count))

    def _insert_row(self, table: str, values: Mapping[str, Any]) -> CursorResult:
        cols = tuple(values.keys())
        placeholders = ", ".join("?" for _ in cols)
        return self._conn.execute(
            f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({placeholders})",
            tuple(values.values()),
        )

    def _update_row(
        self,
        table: str,
        values: Mapping[str, Any],
        where_sql: str,
        where_params: Sequence[Any],
    ) -> CursorResult:
        assigns = ", ".join(f"{col} = ?" for col in values)
        return self._conn.execute(
            f"UPDATE {table} SET {assigns} WHERE {where_sql}",
            (*values.values(), *where_params),
        )

    def _upsert_row(
        self,
        table: str,
        values: Mapping[str, Any],
        conflict_cols: Sequence[str],
        *,
        exclude_update: Sequence[str] = (),
        expr_overrides: Mapping[str, str] | None = None,
    ) -> CursorResult:
        cols = tuple(values.keys())
        skip_update = set(conflict_cols) | set(exclude_update)
        update_cols = tuple(col for col in cols if col not in skip_update)
        sql = self._dialect.upsert_sql(
            table,
            cols,
            tuple(conflict_cols),
            update_cols,
            expr_overrides=expr_overrides,
        )
        return self._conn.execute(sql, tuple(values.values()))

    def _fetchall_by_ids(
        self,
        sql_template: str,
        ids: Sequence[str],
        *,
        chunk_size: int = DEFAULT_ID_CHUNK_SIZE,
    ) -> list[RowMapping]:
        rows: list[RowMapping] = []
        for chunk in self._iter_id_chunks(ids, chunk_size=chunk_size):
            placeholders = self._in_placeholders(len(chunk))
            rows.extend(self._conn.execute(sql_template.format(placeholders=placeholders), tuple(chunk)).fetchall())
        return rows

    def _fetch_paginated(
        self,
        *,
        count_sql: str,
        rows_sql: str,
        params: Sequence[Any],
        limit: int,
        offset: int,
    ) -> tuple[list[RowMapping], int]:
        cnt_row = self._conn.execute(count_sql, tuple(params)).fetchone()
        total = int(cnt_row["cnt"]) if cnt_row else 0
        rows = self._conn.execute(rows_sql, (*params, limit, offset)).fetchall()
        return rows, total
