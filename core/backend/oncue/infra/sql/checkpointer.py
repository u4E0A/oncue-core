"""Multi-dialect LangGraph BaseCheckpointSaver implementation (SQLite, PostgreSQL, MySQL)."""

from __future__ import annotations

import asyncio
import json
import threading
from collections.abc import AsyncIterator, Callable, Iterator, Sequence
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

from oncue.infra.sql.dialect import DBConnection, SQLDialect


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
        self._lock = threading.Lock()

    def _setup_conn(self, conn: DBConnection) -> None:
        if self._is_setup:
            return
        if self._dialect.backend_id == "postgresql":
            ddl_checkpoints = """
            CREATE TABLE IF NOT EXISTS lg_checkpoints (
                thread_id TEXT NOT NULL,
                checkpoint_ns TEXT NOT NULL DEFAULT '',
                checkpoint_id TEXT NOT NULL,
                parent_checkpoint_id TEXT,
                type TEXT,
                checkpoint BYTEA,
                metadata BYTEA,
                PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
            )
            """
            ddl_writes = """
            CREATE TABLE IF NOT EXISTS lg_checkpoint_writes (
                thread_id TEXT NOT NULL,
                checkpoint_ns TEXT NOT NULL DEFAULT '',
                checkpoint_id TEXT NOT NULL,
                task_id TEXT NOT NULL,
                task_path TEXT NOT NULL DEFAULT '',
                idx INTEGER NOT NULL,
                channel TEXT NOT NULL,
                type TEXT,
                value BYTEA,
                PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
            )
            """
        elif self._dialect.backend_id == "mysql":
            ddl_checkpoints = """
            CREATE TABLE IF NOT EXISTS lg_checkpoints (
                thread_id VARCHAR(191) NOT NULL,
                checkpoint_ns VARCHAR(191) NOT NULL DEFAULT '',
                checkpoint_id VARCHAR(191) NOT NULL,
                parent_checkpoint_id VARCHAR(191) NULL,
                type VARCHAR(128) NULL,
                checkpoint LONGBLOB NULL,
                metadata LONGBLOB NULL,
                PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            """
            ddl_writes = """
            CREATE TABLE IF NOT EXISTS lg_checkpoint_writes (
                thread_id VARCHAR(191) NOT NULL,
                checkpoint_ns VARCHAR(191) NOT NULL DEFAULT '',
                checkpoint_id VARCHAR(191) NOT NULL,
                task_id VARCHAR(128) NOT NULL,
                task_path VARCHAR(255) NOT NULL DEFAULT '',
                idx INT NOT NULL,
                channel VARCHAR(191) NOT NULL,
                type VARCHAR(128) NULL,
                value LONGBLOB NULL,
                PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            """
        else:
            ddl_checkpoints = """
            CREATE TABLE IF NOT EXISTS lg_checkpoints (
                thread_id TEXT NOT NULL,
                checkpoint_ns TEXT NOT NULL DEFAULT '',
                checkpoint_id TEXT NOT NULL,
                parent_checkpoint_id TEXT,
                type TEXT,
                checkpoint BLOB,
                metadata BLOB,
                PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
            )
            """
            ddl_writes = """
            CREATE TABLE IF NOT EXISTS lg_checkpoint_writes (
                thread_id TEXT NOT NULL,
                checkpoint_ns TEXT NOT NULL DEFAULT '',
                checkpoint_id TEXT NOT NULL,
                task_id TEXT NOT NULL,
                task_path TEXT NOT NULL DEFAULT '',
                idx INTEGER NOT NULL,
                channel TEXT NOT NULL,
                type TEXT,
                value BLOB,
                PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
            )
            """
        self._dialect.begin_write(conn)
        try:
            conn.execute(ddl_checkpoints)
            conn.execute(ddl_writes)
            self._dialect.commit_write(conn)
        except Exception:
            self._dialect.rollback_write(conn)
            raise
        self._is_setup = True

    def setup(self) -> None:
        with self._lock:
            if self._is_setup:
                return
            conn = self._conn_factory()
            try:
                self._setup_conn(conn)
            finally:
                conn.close()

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

    def get_tuple(self, config: RunnableConfig) -> CheckpointTuple | None:
        self.setup()
        configurable = config.get("configurable", {})
        thread_id = str(configurable["thread_id"])
        checkpoint_ns = str(configurable.get("checkpoint_ns") or "")
        checkpoint_id = get_checkpoint_id(config)

        conn = self._conn_factory()
        try:
            if checkpoint_id:
                row = conn.execute(
                    """
                    SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id,
                           type, checkpoint, metadata
                    FROM lg_checkpoints
                    WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?
                    """,
                    (thread_id, checkpoint_ns, checkpoint_id),
                ).fetchone()
            else:
                row = conn.execute(
                    """
                    SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id,
                           type, checkpoint, metadata
                    FROM lg_checkpoints
                    WHERE thread_id = ? AND checkpoint_ns = ?
                    ORDER BY checkpoint_id DESC
                    LIMIT 1
                    """,
                    (thread_id, checkpoint_ns),
                ).fetchone()
            if row is None:
                return None

            resolved_id = str(row["checkpoint_id"])
            resolved_cfg: RunnableConfig = {
                "configurable": {
                    "thread_id": str(row["thread_id"]),
                    "checkpoint_ns": str(row["checkpoint_ns"]),
                    "checkpoint_id": resolved_id,
                }
            }
            parent_id = row["parent_checkpoint_id"]
            parent_cfg: RunnableConfig | None = (
                {
                    "configurable": {
                        "thread_id": str(row["thread_id"]),
                        "checkpoint_ns": str(row["checkpoint_ns"]),
                        "checkpoint_id": str(parent_id),
                    }
                }
                if parent_id
                else None
            )
            writes = self._load_writes(
                conn,
                thread_id=str(row["thread_id"]),
                checkpoint_ns=str(row["checkpoint_ns"]),
                checkpoint_id=resolved_id,
            )
            ckpt_obj = self.serde.loads_typed(
                (str(row["type"] or "json"), _to_bytes(row["checkpoint"]))
            )
            meta_obj = _decode_metadata(row["metadata"])
            if self._dialect.backend_id != "sqlite":
                conn.rollback()
            return CheckpointTuple(
                config=resolved_cfg,
                checkpoint=ckpt_obj,
                metadata=meta_obj,
                parent_config=parent_cfg,
                pending_writes=writes,
            )
        finally:
            conn.close()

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
        if before is not None:
            before_id = get_checkpoint_id(before)
            if before_id:
                clauses.append("checkpoint_id < ?")
                params.append(before_id)

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = (
            "SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, "
            "type, checkpoint, metadata "
            f"FROM lg_checkpoints {where_sql} ORDER BY checkpoint_id DESC"
        )
        if limit is not None and not filter:
            sql += " LIMIT ?"
            params.append(limit)

        results: list[CheckpointTuple] = []
        conn = self._conn_factory()
        try:
            rows = conn.execute(sql, tuple(params)).fetchall()
            for row in rows:
                meta_obj = _decode_metadata(row["metadata"])
                if filter and any(meta_obj.get(k) != v for k, v in filter.items()):
                    continue
                tid = str(row["thread_id"])
                ns = str(row["checkpoint_ns"])
                cid = str(row["checkpoint_id"])
                parent_id = row["parent_checkpoint_id"]
                parent_cfg: RunnableConfig | None = (
                    {
                        "configurable": {
                            "thread_id": tid,
                            "checkpoint_ns": ns,
                            "checkpoint_id": str(parent_id),
                        }
                    }
                    if parent_id
                    else None
                )
                writes = self._load_writes(conn, thread_id=tid, checkpoint_ns=ns, checkpoint_id=cid)
                ckpt_obj = self.serde.loads_typed(
                    (str(row["type"] or "json"), _to_bytes(row["checkpoint"]))
                )
                results.append(
                    CheckpointTuple(
                        config={
                            "configurable": {
                                "thread_id": tid,
                                "checkpoint_ns": ns,
                                "checkpoint_id": cid,
                            }
                        },
                        checkpoint=ckpt_obj,
                        metadata=meta_obj,
                        parent_config=parent_cfg,
                        pending_writes=writes,
                    )
                )
                if limit is not None and len(results) >= limit:
                    break
            if self._dialect.backend_id != "sqlite":
                conn.rollback()
        finally:
            conn.close()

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

        with self._lock:
            conn = self._conn_factory()
            try:
                self._dialect.begin_write(conn)
                conn.execute(sql, params)
                self._dialect.commit_write(conn)
            except Exception:
                self._dialect.rollback_write(conn)
                raise
            finally:
                conn.close()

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
        if all(w[0] in WRITES_IDX_MAP for w in writes):
            sql = self._dialect.upsert_sql(
                "lg_checkpoint_writes",
                cols,
                ("thread_id", "checkpoint_ns", "checkpoint_id", "task_id", "idx"),
                ("task_path", "channel", "type", "value"),
            )
        else:
            sql = self._dialect.insert_ignore_sql("lg_checkpoint_writes", cols)

        batch: list[tuple[Any, ...]] = []
        for idx, (channel, value) in enumerate(writes):
            val_type, val_bytes = self.serde.dumps_typed(value)
            batch.append(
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
            )

        with self._lock:
            conn = self._conn_factory()
            try:
                self._dialect.begin_write(conn)
                conn.executemany(sql, batch)
                self._dialect.commit_write(conn)
            except Exception:
                self._dialect.rollback_write(conn)
                raise
            finally:
                conn.close()

    def delete_thread(self, thread_id: str) -> None:
        self.setup()
        with self._lock:
            conn = self._conn_factory()
            try:
                self._dialect.begin_write(conn)
                conn.execute("DELETE FROM lg_checkpoint_writes WHERE thread_id = ?", (thread_id,))
                conn.execute("DELETE FROM lg_checkpoints WHERE thread_id = ?", (thread_id,))
                self._dialect.commit_write(conn)
            except Exception:
                self._dialect.rollback_write(conn)
                raise
            finally:
                conn.close()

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


ManagedSQLCheckpointer = ManagedDatabaseCheckpointer
