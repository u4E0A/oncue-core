"""Connection and dialect shared by the SQL repositories."""

from __future__ import annotations

from collections.abc import Callable, Iterator, Sequence
from typing import Any

from oncue.infra.sql.dialect import DBConnection, RowMapping, SQLDialect

DEFAULT_ID_CHUNK_SIZE = 400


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
