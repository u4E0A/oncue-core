"""Domain event log and ordered stream replay."""

from __future__ import annotations

import json
from datetime import datetime
from typing import Any

from oncue.domain.models import DomainEvent
from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_required_datetime


class SQLEventRepository(SQLRepository):
    def append_event(
        self,
        *,
        event_uid: str,
        event_type: str,
        occurred_at: datetime,
        scope_id: str | None,
        actor_id: str | None,
        target_user_ids: tuple[str, ...],
        payload: dict[str, Any],
    ) -> DomainEvent:
        self._begin_write()
        eid = self._dialect.insert_returning_id(
            self._conn,
            """
            INSERT INTO domain_events (
              event_uid, event_type, schema_version, occurred_at,
              scope_id, actor_id, target_user_ids_json, payload_json
            ) VALUES (?, ?, 1, ?, ?, ?, ?, ?)
            """,
            (
                event_uid,
                event_type,
                occurred_at.isoformat(),
                scope_id,
                actor_id,
                json.dumps(list(target_user_ids)),
                json.dumps(payload, ensure_ascii=False, default=str),
            ),
            id_column="event_id",
        )
        return DomainEvent(
            event_id=eid,
            event_uid=event_uid,
            event_type=event_type,
            schema_version=1,
            occurred_at=occurred_at,
            scope_id=scope_id,
            actor_id=actor_id,
            target_user_ids=target_user_ids,
            payload=payload,
        )

    def list_events_after(
        self,
        after_event_id: int,
        *,
        user_id: str | None = None,
        scope_id: str | None = None,
        limit: int = 200,
    ) -> list[DomainEvent]:
        query = "SELECT * FROM domain_events WHERE event_id > ?"
        params: list[object] = [after_event_id]
        if scope_id is not None:
            query += " AND scope_id = ?"
            params.append(scope_id)
        rows = self._conn.execute(query + " ORDER BY event_id ASC LIMIT ?", (*params, limit)).fetchall()
        events: list[DomainEvent] = []
        for r in rows:
            event = DomainEvent(
                event_id=int(r["event_id"]),
                event_uid=str(r["event_uid"]),
                event_type=str(r["event_type"]),
                schema_version=int(r["schema_version"]),
                occurred_at=decode_required_datetime(r["occurred_at"]),
                scope_id=str(r["scope_id"]) if r["scope_id"] is not None else None,
                actor_id=str(r["actor_id"]) if r["actor_id"] is not None else None,
                target_user_ids=tuple(json.loads(r["target_user_ids_json"])),
                payload=json.loads(r["payload_json"]),
            )
            if (user_id is None and scope_id is None) or event.matches_stream(user_id=user_id, scope_id=scope_id):
                events.append(event)
        return events
