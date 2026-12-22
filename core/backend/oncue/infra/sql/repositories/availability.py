"""Availability blocks from tasks and external calendars."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from oncue.domain.models import Rigidity, TimeBlock
from oncue.infra.sql.dialect import escape_like_pattern
from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_required_datetime


class SQLAvailabilityRepository(SQLRepository):
    def list_blocks_for_user(
        self,
        user_id: str,
        *,
        from_at: datetime | None = None,
        to_at: datetime | None = None,
    ) -> list[TimeBlock]:
        rows = self._conn.execute(
            "SELECT * FROM global_time_blocks WHERE user_id = ? ORDER BY start_at", (user_id,)
        ).fetchall()
        blocks: list[TimeBlock] = []
        for r in rows:
            s = decode_required_datetime(r["start_at"])
            e = decode_required_datetime(r["end_at"])
            if from_at is not None and e <= from_at:
                continue
            if to_at is not None and s >= to_at:
                continue
            src_type: Literal["task", "external_cal", "rebalance_hold"] = (
                "external_cal"
                if r["source_type"] == "external_cal"
                else ("rebalance_hold" if r["source_type"] == "rebalance_hold" else "task")
            )
            blocks.append(
                TimeBlock(
                    block_id=str(r["block_id"]),
                    user_id=str(r["user_id"]),
                    source_type=src_type,
                    source_id=str(r["source_id"]),
                    start_at=s,
                    end_at=e,
                    rigidity=Rigidity(r["rigidity"]),
                )
            )
        return blocks

    def upsert_task_block(self, block: TimeBlock) -> None:
        self._begin_write()
        sql = self._dialect.upsert_sql(
            "global_time_blocks",
            ("block_id", "user_id", "source_type", "source_id", "start_at", "end_at", "rigidity"),
            ("block_id",),
            ("user_id", "start_at", "end_at", "rigidity"),
        )
        self._conn.execute(
            sql,
            (
                block.block_id,
                block.user_id,
                block.source_type,
                block.source_id,
                block.start_at.isoformat(),
                block.end_at.isoformat(),
                block.rigidity.value,
            ),
        )

    def delete_blocks_by_source(self, source_type: str, source_id: str) -> None:
        self._begin_write()
        self._conn.execute(
            "DELETE FROM global_time_blocks WHERE source_type = ? AND source_id = ?",
            (source_type, source_id),
        )

    def replace_external_calendar_blocks(self, user_id: str, source_prefix: str, blocks: list[TimeBlock]) -> None:
        self._begin_write()
        self._conn.execute(
            "DELETE FROM global_time_blocks WHERE user_id = ? AND source_type = 'external_cal' "
            "AND source_id LIKE ? ESCAPE '!'",
            (user_id, f"{escape_like_pattern(source_prefix)}%"),
        )
        for blk in blocks:
            self.upsert_task_block(blk)

    def reassign_blocks_user(self, block_source_ids: list[str], from_user_id: str, to_user_id: str) -> None:
        if not block_source_ids:
            return
        self._begin_write()
        placeholders = ",".join("?" for _ in block_source_ids)
        self._conn.execute(
            f"UPDATE global_time_blocks SET user_id = ? WHERE user_id = ? AND source_id IN ({placeholders})",
            [to_user_id, from_user_id, *block_source_ids],
        )
