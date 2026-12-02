"""Multi-dialect SQL infrastructure (SQLite, PostgreSQL, MySQL)."""

from oncue.infra.sql.checkpointer import (
    ManagedCheckpointer,
    ManagedDatabaseCheckpointer,
    ManagedSQLCheckpointer,
    SQLCheckpointer,
)
from oncue.infra.sql.dialect import (
    BackendKind,
    CursorResult,
    DBAPIConnectionAdapter,
    DBConnection,
    MySQLDialect,
    PostgreSQLDialect,
    RowMapping,
    SQLDialect,
    SQLiteDialect,
    escape_like_pattern,
    split_sql_statements,
    translate_qmark_placeholders,
)
from oncue.infra.sql.uow import SQLUnitOfWork

__all__ = [
    "BackendKind",
    "CursorResult",
    "DBAPIConnectionAdapter",
    "DBConnection",
    "ManagedCheckpointer",
    "ManagedDatabaseCheckpointer",
    "ManagedSQLCheckpointer",
    "MySQLDialect",
    "PostgreSQLDialect",
    "RowMapping",
    "SQLCheckpointer",
    "SQLDialect",
    "SQLUnitOfWork",
    "SQLiteDialect",
    "escape_like_pattern",
    "split_sql_statements",
    "translate_qmark_placeholders",
]
