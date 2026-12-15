"""Task negotiations and pending decisions."""

from __future__ import annotations

import json
from datetime import datetime
from typing import Any, cast

from oncue.domain.models import (
    TaskNegotiation,
    TaskNegotiationKind,
    TaskNegotiationLeaderDecision,
    TaskNegotiationParseSource,
    TaskNegotiationStance,
    TaskNegotiationStatus,
)
from oncue.infra.sql.dialect import RowMapping
from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_datetime, encode_datetime


class SQLTaskNegotiationRepository(SQLRepository):
    def get(self, negotiation_id: str) -> TaskNegotiation | None:
        row = self._conn.execute(
            "SELECT * FROM task_negotiations WHERE negotiation_id = ?",
            (negotiation_id,),
        ).fetchone()
        return self._to_neg(row) if row else None

    def create(self, item: TaskNegotiation) -> None:
        self._begin_write()
        self._conn.execute(
            """
            INSERT INTO task_negotiations (
              negotiation_id, task_id, scope_id, initiator_id, recipient_id,
              kind, status, stance, raw_message, summary_for_recipient,
              proposed_changes_json, impact_summary_json, parse_source,
              leader_decision, leader_reply, decided_by, decided_at,
              created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                item.negotiation_id,
                item.task_id,
                item.scope_id,
                item.initiator_id,
                item.recipient_id,
                item.kind,
                item.status,
                item.stance,
                item.raw_message,
                item.summary_for_recipient,
                json.dumps(item.proposed_changes, ensure_ascii=False),
                json.dumps(item.impact_summary, ensure_ascii=False),
                item.parse_source,
                item.leader_decision,
                item.leader_reply,
                item.decided_by,
                encode_datetime(item.decided_at),
                encode_datetime(item.created_at) or "",
                encode_datetime(item.updated_at) or "",
            ),
        )

    def update(self, item: TaskNegotiation) -> None:
        self._begin_write()
        self._conn.execute(
            """
            UPDATE task_negotiations SET
              status = ?,
              leader_decision = ?,
              leader_reply = ?,
              decided_by = ?,
              decided_at = ?,
              updated_at = ?
            WHERE negotiation_id = ?
            """,
            (
                item.status,
                item.leader_decision,
                item.leader_reply,
                item.decided_by,
                encode_datetime(item.decided_at),
                encode_datetime(item.updated_at) or "",
                item.negotiation_id,
            ),
        )

    def list_for_task(self, task_id: str) -> list[TaskNegotiation]:
        rows = self._conn.execute(
            """
            SELECT * FROM task_negotiations
            WHERE task_id = ?
            ORDER BY created_at DESC
            """,
            (task_id,),
        ).fetchall()
        return [self._to_neg(r) for r in rows]

    def list_open_inbox_for_user(self, user_id: str) -> list[TaskNegotiation]:
        rows = self._conn.execute(
            """
            SELECT * FROM task_negotiations
            WHERE recipient_id = ? AND status = 'OPEN'
            ORDER BY updated_at DESC
            """,
            (user_id,),
        ).fetchall()
        return [self._to_neg(r) for r in rows]

    def close_open_for_task(
        self,
        task_id: str,
        *,
        status: TaskNegotiationStatus,
        decision: TaskNegotiationLeaderDecision,
        actor_id: str | None,
        decided_at: datetime,
        kinds: tuple[str, ...] | None = None,
        initiator_id: str | None = None,
    ) -> int:
        self._begin_write()
        clauses = ["task_id = ?", "status = 'OPEN'"]
        params: list[Any] = [status, decision, actor_id, decided_at.isoformat(), decided_at.isoformat(), task_id]
        if kinds:
            placeholders = ",".join("?" for _ in kinds)
            clauses.append(f"kind IN ({placeholders})")
            params.extend(kinds)
        if initiator_id is not None:
            clauses.append("initiator_id = ?")
            params.append(initiator_id)
        where_sql = " AND ".join(clauses)
        cur = self._conn.execute(
            f"""
            UPDATE task_negotiations SET
              status = ?,
              leader_decision = ?,
              decided_by = ?,
              decided_at = ?,
              updated_at = ?
            WHERE {where_sql}
            """,
            tuple(params),
        )
        return int(cur.rowcount)

    @staticmethod
    def _to_neg(row: RowMapping) -> TaskNegotiation:
        return TaskNegotiation(
            negotiation_id=str(row["negotiation_id"]),
            task_id=str(row["task_id"]),
            scope_id=str(row["scope_id"]),
            initiator_id=str(row["initiator_id"]),
            recipient_id=str(row["recipient_id"]),
            kind=cast(TaskNegotiationKind, row["kind"]),
            status=cast(TaskNegotiationStatus, row["status"]),
            stance=cast(TaskNegotiationStance, row["stance"]),
            raw_message=str(row["raw_message"]),
            summary_for_recipient=str(row["summary_for_recipient"]),
            proposed_changes=json.loads(row["proposed_changes_json"]),
            impact_summary=json.loads(row["impact_summary_json"]),
            parse_source=cast(TaskNegotiationParseSource, row["parse_source"]),
            leader_decision=(
                cast(TaskNegotiationLeaderDecision, row["leader_decision"])
                if row["leader_decision"] is not None
                else None
            ),
            leader_reply=str(row["leader_reply"]),
            decided_by=str(row["decided_by"]) if row["decided_by"] is not None else None,
            decided_at=decode_datetime(row["decided_at"]),
            created_at=decode_datetime(row["created_at"]),
            updated_at=decode_datetime(row["updated_at"]),
        )
