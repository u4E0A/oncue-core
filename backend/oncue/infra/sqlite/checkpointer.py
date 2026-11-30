"""AsyncSqliteSaver lifecycle wrapper confined to infra/."""

from __future__ import annotations

from pathlib import Path

import aiosqlite
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver


class ManagedSQLiteCheckpointer:
    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path
        self._conn: aiosqlite.Connection | None = None
        self.saver: AsyncSqliteSaver | None = None

    async def open(self) -> AsyncSqliteSaver:
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = await aiosqlite.connect(str(self._db_path))
        await self._conn.execute("PRAGMA journal_mode = WAL;")
        await self._conn.execute("PRAGMA busy_timeout = 5000;")
        self.saver = AsyncSqliteSaver(self._conn)
        await self.saver.setup()
        return self.saver

    async def close(self) -> None:
        if self._conn is not None:
            await self._conn.close()
            self._conn = None
            self.saver = None
