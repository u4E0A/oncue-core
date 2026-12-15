"""Federation bridges between tasks in separate scopes."""

from __future__ import annotations

from typing import Literal

from oncue.domain.models import FederationBridge
from oncue.infra.sql.dialect import RowMapping
from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_datetime, encode_datetime


class SQLBridgeRepository(SQLRepository):
    def create_bridge(self, bridge: FederationBridge) -> None:
        self._begin_write()
        self._conn.execute(
            """
            INSERT INTO federation_bridges (
              bridge_id, scope_id, contract_task_id, bridge_token_hash,
              peer_endpoint_url, status, created_by, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                bridge.bridge_id,
                bridge.scope_id,
                bridge.contract_task_id,
                bridge.bridge_token_hash,
                bridge.peer_endpoint_url,
                bridge.status,
                bridge.created_by,
                encode_datetime(bridge.created_at) or "",
            ),
        )

    def get_bridge(self, bridge_id: str) -> FederationBridge | None:
        row = self._conn.execute("SELECT * FROM federation_bridges WHERE bridge_id = ?", (bridge_id,)).fetchone()
        return self._to_bridge(row) if row else None

    def get_bridge_by_task(self, task_id: str) -> FederationBridge | None:
        row = self._conn.execute("SELECT * FROM federation_bridges WHERE contract_task_id = ?", (task_id,)).fetchone()
        return self._to_bridge(row) if row else None

    def list_bridges_for_scope(self, scope_id: str) -> list[FederationBridge]:
        rows = self._conn.execute(
            "SELECT * FROM federation_bridges WHERE scope_id = ? ORDER BY created_at DESC",
            (scope_id,),
        ).fetchall()
        return [self._to_bridge(r) for r in rows]

    def revoke_bridge(self, bridge_id: str) -> bool:
        self._begin_write()
        cur = self._conn.execute("UPDATE federation_bridges SET status = 'REVOKED' WHERE bridge_id = ?", (bridge_id,))
        return cur.rowcount > 0

    @staticmethod
    def _to_bridge(row: RowMapping) -> FederationBridge:
        st: Literal["ACTIVE", "REVOKED"] = "REVOKED" if row["status"] == "REVOKED" else "ACTIVE"
        return FederationBridge(
            bridge_id=str(row["bridge_id"]),
            scope_id=str(row["scope_id"]),
            contract_task_id=str(row["contract_task_id"]),
            bridge_token_hash=str(row["bridge_token_hash"]),
            peer_endpoint_url=(str(row["peer_endpoint_url"]) if row["peer_endpoint_url"] is not None else None),
            status=st,
            created_by=str(row["created_by"]),
            created_at=decode_datetime(row["created_at"]),
        )
