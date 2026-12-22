"""Canonical facts and their visibility across scopes."""

from __future__ import annotations

import json

from oncue.domain.errors import VersionConflictError
from oncue.domain.i18n import t
from oncue.domain.models import CanonicalFact
from oncue.infra.sql.dialect import RowMapping
from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_datetime, encode_datetime


class SQLFactRepository(SQLRepository):
    def get_fact(self, fact_id: str) -> CanonicalFact | None:
        row = self._conn.execute("SELECT * FROM canonical_facts WHERE fact_id = ?", (fact_id,)).fetchone()
        return self._to_fact(row) if row else None

    def get_facts_by_ids(self, fact_ids: list[str]) -> dict[str, CanonicalFact]:
        rows = self._fetchall_by_ids("SELECT * FROM canonical_facts WHERE fact_id IN ({placeholders})", fact_ids)
        return {fact.fact_id: fact for fact in (self._to_fact(r) for r in rows)}

    def list_facts_in_scope(self, scope_id: str, include_parent_scopes: list[str] | None = None) -> list[CanonicalFact]:
        sids = [scope_id, *(include_parent_scopes or [])]
        placeholders = self._in_placeholders(len(sids))
        rows = self._conn.execute(
            f"SELECT * FROM canonical_facts WHERE scope_id IN ({placeholders}) ORDER BY updated_at DESC",
            sids,
        ).fetchall()
        return [self._to_fact(r) for r in rows]

    def list_all_accessible_facts(self, scope_ids: list[str]) -> list[CanonicalFact]:
        if not scope_ids:
            return []
        placeholders = self._in_placeholders(len(scope_ids))
        rows = self._conn.execute(
            f"SELECT * FROM canonical_facts WHERE scope_id IN ({placeholders}) ORDER BY updated_at DESC",
            scope_ids,
        ).fetchall()
        return [self._to_fact(r) for r in rows]

    def save_fact(self, fact: CanonicalFact, expected_version: int | None = None) -> None:
        self._begin_write()
        if expected_version is None:
            self._conn.execute(
                """
                INSERT INTO canonical_facts (
                  fact_id, scope_id, label, definition, value, version, semantic_version, extensions_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    fact.fact_id,
                    fact.scope_id,
                    fact.label,
                    fact.definition,
                    fact.value,
                    fact.version,
                    fact.semantic_version,
                    json.dumps(fact.extensions, ensure_ascii=False),
                    encode_datetime(fact.updated_at) or "",
                ),
            )
        else:
            cur = self._conn.execute(
                """
                UPDATE canonical_facts SET
                  label = ?, definition = ?, value = ?, version = ?, semantic_version = ?,
                  extensions_json = ?, updated_at = ?
                WHERE fact_id = ? AND version = ?
                """,
                (
                    fact.label,
                    fact.definition,
                    fact.value,
                    fact.version,
                    fact.semantic_version,
                    json.dumps(fact.extensions, ensure_ascii=False),
                    encode_datetime(fact.updated_at) or "",
                    fact.fact_id,
                    expected_version,
                ),
            )
            if cur.rowcount == 0:
                latest = self.get_fact(fact.fact_id)
                raise VersionConflictError(
                    t("error.version_conflict.fact"),
                    meta={"current_version": latest.version if latest else None},
                )

    @staticmethod
    def _to_fact(row: RowMapping) -> CanonicalFact:
        return CanonicalFact(
            fact_id=str(row["fact_id"]),
            scope_id=str(row["scope_id"]),
            label=str(row["label"]),
            definition=str(row["definition"]),
            value=str(row["value"]),
            version=int(row["version"]),
            semantic_version=int(row["semantic_version"]),
            extensions=json.loads(row["extensions_json"]),
            updated_at=decode_datetime(row["updated_at"]),
        )
