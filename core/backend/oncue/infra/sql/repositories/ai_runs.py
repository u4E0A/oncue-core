"""Durable AI orchestration run state repository (cross-node safe)."""

from __future__ import annotations

import json
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Literal, cast

from oncue.domain.models import AIRunRecord, BotKind
from oncue.infra.sql.dialect import RowMapping
from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_datetime, encode_datetime


class SQLAIRunRepository(SQLRepository):
    def save(self, run: AIRunRecord) -> None:
        self._begin_write()
        now_iso = datetime.now(UTC).isoformat()
        self._upsert_row(
            "ai_runs",
            {
                "run_id": run.run_id,
                "graph_name": run.graph_name,
                "owner_user_id": run.owner_user_id,
                "initiator_principal_type": run.initiator_principal_type,
                "initiator_token_id": run.initiator_token_id,
                "initiator_bot_kind": run.initiator_bot_kind,
                "scope_id": run.scope_id,
                "quota_request_id": run.quota_request_id,
                "charged_units": run.charged_units,
                "status": run.status,
                "stage": run.stage,
                "interrupt_payload_json": (
                    json.dumps(run.interrupt_payload, ensure_ascii=False, default=str)
                    if run.interrupt_payload is not None
                    else None
                ),
                "draft_hash": run.draft_hash,
                "result_json": json.dumps(run.result, ensure_ascii=False, default=str),
                "error_code": run.error_code,
                "error_detail": run.error_detail,
                "created_at": encode_datetime(run.created_at) or now_iso,
                "updated_at": encode_datetime(run.updated_at) or now_iso,
            },
            ("run_id",),
            exclude_update=("created_at", "owner_user_id"),
        )

    def get(self, run_id: str) -> AIRunRecord | None:
        row = self._conn.execute("SELECT * FROM ai_runs WHERE run_id = ?", (run_id,)).fetchone()
        return self._to_run(row) if row else None

    def list_for_owner(
        self,
        owner_user_id: str,
        *,
        status: str | None = None,
        allowed_scope_ids: Sequence[str] | None = None,
        limit: int = 30,
    ) -> list[AIRunRecord]:
        clauses = ["owner_user_id = ?"]
        params: list[object] = [owner_user_id]
        if status:
            clauses.append("status = ?")
            params.append(status)
        if allowed_scope_ids is not None:
            unique_scopes = list(dict.fromkeys(s for s in allowed_scope_ids if s))
            if not unique_scopes:
                return []
            placeholders = self._in_placeholders(len(unique_scopes))
            clauses.append(f"scope_id IN ({placeholders})")
            params.extend(unique_scopes)
        params.append(max(1, min(100, limit)))
        rows = self._conn.execute(
            f"""
            SELECT * FROM ai_runs
            WHERE {' AND '.join(clauses)}
            ORDER BY updated_at DESC LIMIT ?
            """,
            tuple(params),
        ).fetchall()
        return [self._to_run(r) for r in rows]

    def list_stale_running(self, older_than: datetime, *, limit: int = 50) -> list[AIRunRecord]:
        rows = self._conn.execute(
            """
            SELECT * FROM ai_runs
            WHERE status = 'RUNNING' AND updated_at <= ?
            ORDER BY updated_at ASC LIMIT ?
            """,
            (older_than.isoformat(), max(1, limit)),
        ).fetchall()
        return [self._to_run(r) for r in rows]

    def claim_for_resume(
        self,
        run_id: str,
        updated_at: datetime,
        *,
        expected_draft_hash: str | None = None,
    ) -> bool:
        self._begin_write()
        if expected_draft_hash is not None:
            cur = self._conn.execute(
                """
                UPDATE ai_runs
                SET status = 'RUNNING', stage = 'resuming', updated_at = ?
                WHERE run_id = ? AND status = 'WAITING_HUMAN' AND draft_hash = ?
                """,
                (updated_at.isoformat(), run_id, expected_draft_hash),
            )
        else:
            cur = self._conn.execute(
                """
                UPDATE ai_runs
                SET status = 'RUNNING', stage = 'resuming', updated_at = ?
                WHERE run_id = ? AND status = 'WAITING_HUMAN'
                """,
                (updated_at.isoformat(), run_id),
            )
        return cur.rowcount > 0

    def mark_cancelled(self, run_id: str, updated_at: datetime) -> bool:
        self._begin_write()
        cur = self._conn.execute(
            """
            UPDATE ai_runs
            SET status = 'CANCELLED', stage = 'cancelled', updated_at = ?
            WHERE run_id = ? AND status IN ('RUNNING', 'WAITING_HUMAN')
            """,
            (updated_at.isoformat(), run_id),
        )
        return cur.rowcount > 0

    @staticmethod
    def _to_run(row: RowMapping) -> AIRunRecord:
        raw_int = row["interrupt_payload_json"]
        raw_bk = row["initiator_bot_kind"]
        return AIRunRecord(
            run_id=str(row["run_id"]),
            graph_name=cast(Literal["ingest", "planner", "negotiation"], str(row["graph_name"])),
            owner_user_id=str(row["owner_user_id"]),
            initiator_principal_type=cast(
                Literal["user", "pat", "bot", "bridge"],
                str(row["initiator_principal_type"] or "user"),
            ),
            initiator_token_id=str(row["initiator_token_id"]) if row["initiator_token_id"] is not None else None,
            initiator_bot_kind=cast(BotKind, str(raw_bk)) if raw_bk is not None else None,
            scope_id=str(row["scope_id"]) if row["scope_id"] is not None else None,
            quota_request_id=str(row["quota_request_id"]) if row["quota_request_id"] is not None else None,
            charged_units=int(row["charged_units"] or 0),
            status=cast(
                Literal["RUNNING", "WAITING_HUMAN", "COMPLETED", "FAILED", "CANCELLED"],
                str(row["status"]),
            ),
            stage=str(row["stage"]),
            interrupt_payload=json.loads(raw_int) if raw_int is not None else None,
            draft_hash=str(row["draft_hash"]) if row["draft_hash"] is not None else None,
            result=json.loads(row["result_json"] or "{}"),
            error_code=str(row["error_code"]) if row["error_code"] is not None else None,
            error_detail=str(row["error_detail"]) if row["error_detail"] is not None else None,
            created_at=decode_datetime(row["created_at"]),
            updated_at=decode_datetime(row["updated_at"]),
        )
