"""Multi-dialect LangGraph BaseCheckpointSaver implementation (SQLite, PostgreSQL, MySQL)."""

from __future__ import annotations

import asyncio
import json
import threading
from collections import defaultdict
from collections.abc import AsyncIterator, Callable, Iterator, Sequence
from contextlib import contextmanager
from typing import Any, Protocol, cast

from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import (
    WRITES_IDX_MAP,
    BaseCheckpointSaver,
    ChannelVersions,
    Checkpoint,
    CheckpointMetadata,
    CheckpointTuple,
    PendingWrite,
    get_checkpoint_id,
    get_checkpoint_metadata,
    writes_sort_key,
)

from oncue.infra.sql.dialect import DBConnection, RowMapping, SQLDialect

_CHECKPOINT_SELECT = (
    "SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata "
    "FROM lg_checkpoints"
)

_DDL_DIALECT_TYPES: dict[str, dict[str, str]] = {
    "postgresql": {
        "key": "TEXT NOT NULL",
        "key_null": "TEXT",
        "task_id": "TEXT NOT NULL",
        "task_path": "TEXT NOT NULL DEFAULT ''",
        "idx": "INTEGER NOT NULL",
        "type_col": "TEXT",
        "blob": "BYTEA",
        "table_opt": "",
    },
    "mysql": {
        "key": "VARCHAR(191) NOT NULL",
        "key_null": "VARCHAR(191) NULL",
        "task_id": "VARCHAR(128) NOT NULL",
        "task_path": "VARCHAR(255) NOT NULL DEFAULT ''",
        "idx": "INT NOT NULL",
        "type_col": "VARCHAR(128) NULL",
        "blob": "LONGBLOB NULL",
        "table_opt": " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
    },
    "sqlite": {
        "key": "TEXT NOT NULL",
        "key_null": "TEXT",
        "task_id": "TEXT NOT NULL",
        "task_path": "TEXT NOT NULL DEFAULT ''",
        "idx": "INTEGER NOT NULL",
        "type_col": "TEXT",
        "blob": "BLOB",
        "table_opt": "",
    },
}


class ManagedCheckpointer(Protocol):
    async def open(self) -> BaseCheckpointSaver[Any]: ...

    async def close(self) -> None: ...


def _to_bytes(val: Any) -> bytes:
    if val is None:
        return b""
    if isinstance(val, bytes):
        return val
    if isinstance(val, bytearray | memoryview):
        return bytes(val)
    if isinstance(val, str):
        return val.encode("utf-8")
    return bytes(val)


def _decode_metadata(raw: Any) -> CheckpointMetadata:
    if raw is None:
        return cast(CheckpointMetadata, {})
    data = _to_bytes(raw)
    if not data:
        return cast(CheckpointMetadata, {})
    return cast(CheckpointMetadata, json.loads(data.decode("utf-8")))


class SQLCheckpointer(BaseCheckpointSaver[str]):
    """LangGraph BaseCheckpointSaver backed by SQLite, PostgreSQL, or MySQL."""

    def __init__(
        self,
        conn_factory: Callable[[], DBConnection],
        dialect: SQLDialect,
    ) -> None:
        super().__init__()
        self._conn_factory = conn_factory
        self._dialect = dialect
        self._is_setup = False
        self._lock = threading.RLock()

    @contextmanager
    def _read_conn(self) -> Iterator[DBConnection]:
        conn = self._conn_factory()
        try:
            yield conn
            if self._dialect.backend_id != "sqlite":
                conn.rollback()
        finally:
            conn.close()

    @contextmanager
    def _write_conn(self) -> Iterator[DBConnection]:
        with self._lock:
            conn = self._conn_factory()
            try:
                self._dialect.begin_write(conn)
                yield conn
                self._dialect.commit_write(conn)
            except Exception:
                self._dialect.rollback_write(conn)
                raise
            finally:
                conn.close()

    def _setup_conn(self, conn: DBConnection) -> None:
        if self._is_setup:
            return
        spec = _DDL_DIALECT_TYPES.get(self._dialect.backend_id, _DDL_DIALECT_TYPES["sqlite"])
        ddl_checkpoints = f"""
        CREATE TABLE IF NOT EXISTS lg_checkpoints (
            thread_id {spec["key"]},
            checkpoint_ns {spec["key"]} DEFAULT '',
            checkpoint_id {spec["key"]},
            parent_checkpoint_id {spec["key_null"]},
            type {spec["type_col"]},
            checkpoint {spec["blob"]},
            metadata {spec["blob"]},
            PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
        ){spec["table_opt"]}
        """
        ddl_writes = f"""
        CREATE TABLE IF NOT EXISTS lg_checkpoint_writes (
            thread_id {spec["key"]},
            checkpoint_ns {spec["key"]} DEFAULT '',
            checkpoint_id {spec["key"]},
            task_id {spec["task_id"]},
            task_path {spec["task_path"]},
            idx {spec["idx"]},
            channel {spec["key"]},
            type {spec["type_col"]},
            value {spec["blob"]},
            PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
        ){spec["table_opt"]}
        """
        conn.execute(ddl_checkpoints)
        conn.execute(ddl_writes)
        self._is_setup = True

    def setup(self) -> None:
        with self._lock:
            if self._is_setup:
                return
            with self._write_conn() as conn:
                self._setup_conn(conn)

    def _decode_write_rows(self, rows: Sequence[RowMapping]) -> list[PendingWrite]:
        sorted_rows = sorted(
            rows,
            key=lambda r: writes_sort_key(
                str(r["task_path"] or ""),
                str(r["task_id"]),
                int(r["idx"]),
            ),
        )
        return [
            (
                str(r["task_id"]),
                str(r["channel"]),
                self.serde.loads_typed((str(r["type"] or "null"), _to_bytes(r["value"]))),
            )
            for r in sorted_rows
        ]

    def _load_writes(
        self,
        conn: DBConnection,
        *,
        thread_id: str,
        checkpoint_ns: str,
        checkpoint_id: str,
    ) -> list[PendingWrite]:
        rows = conn.execute(
            """
            SELECT task_id, channel, type, value, task_path, idx
            FROM lg_checkpoint_writes
            WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?
            """,
            (thread_id, checkpoint_ns, checkpoint_id),
        ).fetchall()
        return self._decode_write_rows(rows)

    def _load_writes_batch(
        self,
        conn: DBConnection,
        keys: Sequence[tuple[str, str, str]],
    ) -> dict[tuple[str, str, str], list[PendingWrite]]:
        if not keys:
            return {}
        key_set = set(keys)
        unique_tids = list(dict.fromkeys(tid for tid, _, _ in keys))
        grouped: dict[tuple[str, str, str], list[RowMapping]] = defaultdict(list)
        for i in range(0, len(unique_tids), 200):
            chunk = unique_tids[i : i + 200]
            ph = ",".join("?" for _ in chunk)
            rows = conn.execute(
                "SELECT thread_id, checkpoint_ns, checkpoint_id, task_id, channel, type, value, task_path, idx "
                f"FROM lg_checkpoint_writes WHERE thread_id IN ({ph})",
                tuple(chunk),
            ).fetchall()
            for r in rows:
                k = (str(r["thread_id"]), str(r["checkpoint_ns"]), str(r["checkpoint_id"]))
                if k in key_set:
                    grouped[k].append(r)
        return {k: self._decode_write_rows(v) for k, v in grouped.items()}

    def _row_to_tuple(
        self,
        row: RowMapping,
        writes: list[PendingWrite],
        meta_obj: CheckpointMetadata | None = None,
    ) -> CheckpointTuple:
        tid = str(row["thread_id"])
        ns = str(row["checkpoint_ns"])
        cid = str(row["checkpoint_id"])
        parent_id = row["parent_checkpoint_id"]
        parent_cfg: RunnableConfig | None = (
            {"configurable": {"thread_id": tid, "checkpoint_ns": ns, "checkpoint_id": str(parent_id)}}
            if parent_id
            else None
        )
        return CheckpointTuple(
            config={"configurable": {"thread_id": tid, "checkpoint_ns": ns, "checkpoint_id": cid}},
            checkpoint=self.serde.loads_typed((str(row["type"] or "json"), _to_bytes(row["checkpoint"]))),
            metadata=meta_obj if meta_obj is not None else _decode_metadata(row["metadata"]),
            parent_config=parent_cfg,
            pending_writes=writes,
        )

    def get_tuple(self, config: RunnableConfig) -> CheckpointTuple | None:
        self.setup()
        configurable = config.get("configurable", {})
        thread_id = str(configurable["thread_id"])
        checkpoint_ns = str(configurable.get("checkpoint_ns") or "")
        checkpoint_id = get_checkpoint_id(config)

        with self._read_conn() as conn:
            if checkpoint_id:
                row = conn.execute(
                    f"{_CHECKPOINT_SELECT} WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?",
                    (thread_id, checkpoint_ns, checkpoint_id),
                ).fetchone()
            else:
                row = conn.execute(
                    f"{_CHECKPOINT_SELECT} WHERE thread_id = ? AND checkpoint_ns = ? "
                    "ORDER BY checkpoint_id DESC LIMIT 1",
                    (thread_id, checkpoint_ns),
                ).fetchone()
            if row is None:
                return None
            writes = self._load_writes(
                conn,
                thread_id=str(row["thread_id"]),
                checkpoint_ns=str(row["checkpoint_ns"]),
                checkpoint_id=str(row["checkpoint_id"]),
            )
            return self._row_to_tuple(row, writes)

    def list(
        self,
        config: RunnableConfig | None,
        *,
        filter: dict[str, Any] | None = None,
        before: RunnableConfig | None = None,
        limit: int | None = None,
    ) -> Iterator[CheckpointTuple]:
        self.setup()
        clauses: list[str] = []
        params: list[Any] = []
        if config is not None:
            configurable = config.get("configurable", {})
            if "thread_id" in configurable:
                clauses.append("thread_id = ?")
                params.append(str(configurable["thread_id"]))
            if "checkpoint_ns" in configurable and configurable["checkpoint_ns"] is not None:
                clauses.append("checkpoint_ns = ?")
                params.append(str(configurable["checkpoint_ns"]))
            if cid := get_checkpoint_id(config):
                clauses.append("checkpoint_id = ?")
                params.append(cid)
        if before is not None and (before_id := get_checkpoint_id(before)):
            clauses.append("checkpoint_id < ?")
            params.append(before_id)

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"{_CHECKPOINT_SELECT} {where_sql} ORDER BY checkpoint_id DESC"
        if limit is not None and not filter:
            sql += " LIMIT ?"
            params.append(limit)

        with self._read_conn() as conn:
            rows = conn.execute(sql, tuple(params)).fetchall()
            matched: list[tuple[RowMapping, CheckpointMetadata, tuple[str, str, str]]] = []
            for row in rows:
                meta_obj = _decode_metadata(row["metadata"])
                if filter and any(meta_obj.get(k) != v for k, v in filter.items()):
                    continue
                key = (str(row["thread_id"]), str(row["checkpoint_ns"]), str(row["checkpoint_id"]))
                matched.append((row, meta_obj, key))
                if limit is not None and len(matched) >= limit:
                    break
            writes_by_key = self._load_writes_batch(conn, [k for _, _, k in matched])
            results = [
                self._row_to_tuple(row, writes_by_key.get(key, []), meta_obj)
                for row, meta_obj, key in matched
            ]

        yield from results

    def put(
        self,
        config: RunnableConfig,
        checkpoint: Checkpoint,
        metadata: CheckpointMetadata,
        new_versions: ChannelVersions,
    ) -> RunnableConfig:
        del new_versions
        self.setup()
        configurable = config["configurable"]
        thread_id = str(configurable["thread_id"])
        checkpoint_ns = str(configurable.get("checkpoint_ns") or "")
        parent_checkpoint_id = configurable.get("checkpoint_id")
        type_, serialized_checkpoint = self.serde.dumps_typed(checkpoint)
        serialized_metadata = json.dumps(
            get_checkpoint_metadata(config, metadata), ensure_ascii=False, default=str
        ).encode("utf-8", "ignore")

        sql = self._dialect.upsert_sql(
            "lg_checkpoints",
            (
                "thread_id",
                "checkpoint_ns",
                "checkpoint_id",
                "parent_checkpoint_id",
                "type",
                "checkpoint",
                "metadata",
            ),
            ("thread_id", "checkpoint_ns", "checkpoint_id"),
            ("parent_checkpoint_id", "type", "checkpoint", "metadata"),
        )
        params = (
            thread_id,
            checkpoint_ns,
            checkpoint["id"],
            str(parent_checkpoint_id) if parent_checkpoint_id is not None else None,
            type_,
            _to_bytes(serialized_checkpoint),
            serialized_metadata,
        )
        with self._write_conn() as conn:
            conn.execute(sql, params)

        return {
            "configurable": {
                "thread_id": thread_id,
                "checkpoint_ns": checkpoint_ns,
                "checkpoint_id": checkpoint["id"],
            }
        }

    def put_writes(
        self,
        config: RunnableConfig,
        writes: Sequence[tuple[str, Any]],
        task_id: str,
        task_path: str = "",
    ) -> None:
        if not writes:
            return
        self.setup()
        configurable = config["configurable"]
        thread_id = str(configurable["thread_id"])
        checkpoint_ns = str(configurable.get("checkpoint_ns") or "")
        checkpoint_id = str(configurable["checkpoint_id"])

        cols = (
            "thread_id",
            "checkpoint_ns",
            "checkpoint_id",
            "task_id",
            "task_path",
            "idx",
            "channel",
            "type",
            "value",
        )
        sql = (
            self._dialect.upsert_sql(
                "lg_checkpoint_writes",
                cols,
                ("thread_id", "checkpoint_ns", "checkpoint_id", "task_id", "idx"),
                ("task_path", "channel", "type", "value"),
            )
            if all(w[0] in WRITES_IDX_MAP for w in writes)
            else self._dialect.insert_ignore_sql("lg_checkpoint_writes", cols)
        )
        batch = [
            (
                thread_id,
                checkpoint_ns,
                checkpoint_id,
                task_id,
                task_path,
                WRITES_IDX_MAP.get(channel, idx),
                channel,
                val_type,
                _to_bytes(val_bytes),
            )
            for idx, (channel, value) in enumerate(writes)
            for val_type, val_bytes in (self.serde.dumps_typed(value),)
        ]
        with self._write_conn() as conn:
            conn.executemany(sql, batch)

    def delete_thread(self, thread_id: str) -> None:
        self.setup()
        with self._write_conn() as conn:
            conn.execute("DELETE FROM lg_checkpoint_writes WHERE thread_id = ?", (thread_id,))
            conn.execute("DELETE FROM lg_checkpoints WHERE thread_id = ?", (thread_id,))

    async def aget_tuple(self, config: RunnableConfig) -> CheckpointTuple | None:
        return await asyncio.to_thread(self.get_tuple, config)

    async def alist(
        self,
        config: RunnableConfig | None,
        *,
        filter: dict[str, Any] | None = None,
        before: RunnableConfig | None = None,
        limit: int | None = None,
    ) -> AsyncIterator[CheckpointTuple]:
        items = await asyncio.to_thread(
            lambda: list(self.list(config, filter=filter, before=before, limit=limit))
        )
        for item in items:
            yield item

    async def aput(
        self,
        config: RunnableConfig,
        checkpoint: Checkpoint,
        metadata: CheckpointMetadata,
        new_versions: ChannelVersions,
    ) -> RunnableConfig:
        return await asyncio.to_thread(self.put, config, checkpoint, metadata, new_versions)

    async def aput_writes(
        self,
        config: RunnableConfig,
        writes: Sequence[tuple[str, Any]],
        task_id: str,
        task_path: str = "",
    ) -> None:
        await asyncio.to_thread(self.put_writes, config, writes, task_id, task_path)

    async def adelete_thread(self, thread_id: str) -> None:
        await asyncio.to_thread(self.delete_thread, thread_id)


class ManagedDatabaseCheckpointer:
    """Async lifecycle wrapper for multi-dialect SQLCheckpointer."""

    def __init__(self, conn_factory: Callable[[], DBConnection], dialect: SQLDialect) -> None:
        self._conn_factory = conn_factory
        self._dialect = dialect
        self.saver: SQLCheckpointer | None = None

    async def open(self) -> SQLCheckpointer:
        saver = SQLCheckpointer(self._conn_factory, self._dialect)
        await asyncio.to_thread(saver.setup)
        self.saver = saver
        return saver

    async def close(self) -> None:
        self.saver = None
