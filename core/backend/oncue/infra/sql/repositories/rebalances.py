"""Cross-team scheduling requests and decisions."""

from __future__ import annotations

import json
from datetime import datetime

from oncue.domain.errors import VersionConflictError
from oncue.domain.i18n import t
from oncue.domain.models import RebalanceStatus, RebalanceTransaction
from oncue.infra.sql.dialect import RowMapping
from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_datetime, encode_datetime


class SQLRebalanceRepository(SQLRepository):
    def get(self, rebalance_id: str) -> RebalanceTransaction | None:
        row = self._conn.execute(
            "SELECT * FROM rebalance_transactions WHERE rebalance_id = ?", (rebalance_id,)
        ).fetchone()
        return self._to_tx(row) if row else None

    def list_for_user(self, user_id: str) -> list[RebalanceTransaction]:
        rows = self._conn.execute(
            "SELECT * FROM rebalance_transactions "
            "WHERE user_id = ? AND status IN ('PENDING_USER', 'AWAITING_TEAM_A') ORDER BY created_at DESC",
            (user_id,),
        ).fetchall()
        return [self._to_tx(r) for r in rows]

    def list_awaiting_team_a_for_creator(self, creator_id: str) -> list[RebalanceTransaction]:
        rows = self._conn.execute(
            """
            SELECT r.* FROM rebalance_transactions r
            JOIN tasks t ON r.team_a_task_id = t.task_id
            WHERE r.status = 'AWAITING_TEAM_A' AND t.creator_id = ?
            ORDER BY r.created_at DESC
            """,
            (creator_id,),
        ).fetchall()
        return [self._to_tx(r) for r in rows]

    def save(self, tx: RebalanceTransaction, expected_version: int | None = None) -> None:
        self._begin_write()
        if expected_version is None:
            self._conn.execute(
                """
                INSERT INTO rebalance_transactions (
                  rebalance_id, user_id, team_a_task_id, team_b_scope_id, team_b_creator_id,
                  team_b_title, team_b_checklist_json, team_b_start_at, team_b_duration_minutes,
                  proposed_new_start_at, proposed_new_end_at, slack_summary, status,
                  attempt_count, last_rejection_reason, version, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    tx.rebalance_id,
                    tx.user_id,
                    tx.team_a_task_id,
                    tx.team_b_scope_id,
                    tx.team_b_creator_id,
                    tx.team_b_title,
                    json.dumps(tx.team_b_checklist, ensure_ascii=False),
                    tx.team_b_start_at.isoformat(),
                    tx.team_b_duration_minutes,
                    tx.proposed_new_start_at.isoformat(),
                    tx.proposed_new_end_at.isoformat(),
                    tx.slack_summary,
                    tx.status.value,
                    tx.attempt_count,
                    tx.last_rejection_reason,
                    tx.version,
                    encode_datetime(tx.created_at) or "",
                    encode_datetime(tx.updated_at) or "",
                ),
            )
        else:
            cur = self._conn.execute(
                """
                UPDATE rebalance_transactions SET
                  status = ?, attempt_count = ?, last_rejection_reason = ?,
                  proposed_new_start_at = ?, proposed_new_end_at = ?, slack_summary = ?,
                  version = ?, updated_at = ?
                WHERE rebalance_id = ? AND version = ?
                """,
                (
                    tx.status.value,
                    tx.attempt_count,
                    tx.last_rejection_reason,
                    tx.proposed_new_start_at.isoformat(),
                    tx.proposed_new_end_at.isoformat(),
                    tx.slack_summary,
                    tx.version,
                    encode_datetime(tx.updated_at) or "",
                    tx.rebalance_id,
                    expected_version,
                ),
            )
            if cur.rowcount == 0:
                latest = self.get(tx.rebalance_id)
                raise VersionConflictError(
                    t("error.version_conflict.rebalance"),
                    meta={"current_version": latest.version if latest else None},
                )

    @staticmethod
    def _to_tx(row: RowMapping) -> RebalanceTransaction:
        return RebalanceTransaction(
            rebalance_id=str(row["rebalance_id"]),
            user_id=str(row["user_id"]),
            team_a_task_id=str(row["team_a_task_id"]),
            team_b_scope_id=str(row["team_b_scope_id"]),
            team_b_creator_id=str(row["team_b_creator_id"]),
            team_b_title=str(row["team_b_title"]),
            team_b_checklist=json.loads(row["team_b_checklist_json"]),
            team_b_start_at=datetime.fromisoformat(str(row["team_b_start_at"])),
            team_b_duration_minutes=int(row["team_b_duration_minutes"]),
            proposed_new_start_at=datetime.fromisoformat(str(row["proposed_new_start_at"])),
            proposed_new_end_at=datetime.fromisoformat(str(row["proposed_new_end_at"])),
            slack_summary=str(row["slack_summary"]),
            status=RebalanceStatus(row["status"]),
            attempt_count=int(row["attempt_count"]),
            last_rejection_reason=(
                str(row["last_rejection_reason"]) if row["last_rejection_reason"] is not None else None
            ),
            version=int(row["version"]),
            created_at=decode_datetime(row["created_at"]),
            updated_at=decode_datetime(row["updated_at"]),
        )
