"""Connection and dialect shared by the SQL repositories."""

from __future__ import annotations

from collections.abc import Callable

from oncue.infra.sql.dialect import DBConnection, SQLDialect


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
