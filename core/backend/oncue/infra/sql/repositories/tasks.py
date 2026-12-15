"""Task cards, dependencies, search and audit history."""

from __future__ import annotations

import json
import re
from datetime import datetime, timedelta
from typing import Any

from oncue.domain.errors import VersionConflictError
from oncue.domain.models import (
    MissingSlot,
    Rigidity,
    SourceSpan,
    SubstantiveFieldDiff,
    TaskAuditEntry,
    TaskCard,
    TaskState,
    TimeMode,
)
from oncue.infra.sql.dialect import RowMapping, escape_like_pattern
from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_datetime, encode_datetime


def _fts_safe_query(raw: str) -> str:
    tokens = re.findall(r"[\w\u4e00-\u9fff]+", raw)
    if not tokens:
        return ""
    return " AND ".join(f'"{t}"*' for t in tokens[:6])


class SQLTaskRepository(SQLRepository):
    def get_task(self, task_id: str) -> TaskCard | None:
        row = self._conn.execute("SELECT * FROM tasks WHERE task_id = ?", (task_id,)).fetchone()
        return self._hydrate_task(row) if row else None

    def get_tasks_by_ids(self, task_ids: list[str]) -> dict[str, TaskCard]:
        unique_ids = list(dict.fromkeys(tid for tid in task_ids if tid))
        if not unique_ids:
            return {}
        rows: list[RowMapping] = []
        for idx in range(0, len(unique_ids), 400):
            chunk = unique_ids[idx : idx + 400]
            placeholders = ",".join("?" for _ in chunk)
            rows.extend(
                self._conn.execute(
                    f"SELECT * FROM tasks WHERE task_id IN ({placeholders})",
                    tuple(chunk),
                ).fetchall()
            )
        return {task.task_id: task for task in self._hydrate_tasks(rows)}

    def get_by_external_ref(self, system: str, external_id: str, scope_ids: list[str]) -> TaskCard | None:
        if not scope_ids:
            return None
        placeholders = ",".join("?" for _ in scope_ids)
        row = self._conn.execute(
            f"""
            SELECT t.* FROM tasks t
            JOIN task_external_refs r ON t.task_id = r.task_id
            WHERE r.system_name = ? AND r.external_id = ? AND r.scope_id IN ({placeholders})
            LIMIT 1
            """,
            [system, external_id, *scope_ids],
        ).fetchone()
        return self._hydrate_task(row) if row else None

    def list_tasks_in_scope(self, scope_id: str, *, include_done: bool = False) -> list[TaskCard]:
        sql = "SELECT * FROM tasks WHERE scope_id = ?"
        if not include_done:
            sql += " AND state != 'DONE'"
        sql += " ORDER BY COALESCE(due_at, '9999'), created_at"
        rows = self._conn.execute(sql, (scope_id,)).fetchall()
        return self._hydrate_tasks(rows)

    def list_tasks_for_assignee(self, user_id: str, *, include_done: bool = False) -> list[TaskCard]:
        sql = "SELECT * FROM tasks WHERE assignee_id = ?"
        if not include_done:
            sql += " AND state != 'DONE'"
        sql += " ORDER BY COALESCE(due_at, '9999'), created_at"
        rows = self._conn.execute(sql, (user_id,)).fetchall()
        return self._hydrate_tasks(rows)

    def list_due_soon_candidates(self, now: datetime, max_horizon_minutes: int = 1440) -> list[TaskCard]:
        rows = self._conn.execute(
            """
            SELECT * FROM tasks
            WHERE state IN ('READY', 'PENDING_CONFIRM')
              AND time_mode = 'EXACT'
              AND due_at IS NOT NULL
              AND assignee_id != 'UNASSIGNED'
            ORDER BY due_at ASC
            """
        ).fetchall()
        horizon = now + timedelta(minutes=max_horizon_minutes)
        candidates: list[TaskCard] = []
        for task in self._hydrate_tasks(rows):
            if task.due_at is None:
                continue
            due = task.due_at if task.due_at.tzinfo is not None else task.due_at.replace(tzinfo=now.tzinfo)
            if now < due <= horizon:
                candidates.append(task)
        return candidates

    def list_downstream_tasks(self, upstream_task_id: str, *, include_done: bool = False) -> list[TaskCard]:
        sql = """
            SELECT t.* FROM tasks t
            JOIN task_dependencies d ON t.task_id = d.task_id
            WHERE d.depends_on_task_id = ?
        """
        if not include_done:
            sql += " AND t.state != 'DONE'"
        rows = self._conn.execute(sql, (upstream_task_id,)).fetchall()
        return self._hydrate_tasks(rows)

    def list_tasks_referencing_fact(self, fact_id: str, *, include_done: bool = False) -> list[TaskCard]:
        sql = """
            SELECT t.* FROM tasks t
            JOIN task_fact_refs r ON t.task_id = r.task_id
            WHERE r.fact_id = ?
        """
        if not include_done:
            sql += " AND t.state != 'DONE'"
        rows = self._conn.execute(sql, (fact_id,)).fetchall()
        return self._hydrate_tasks(rows)

    def search_tasks(
        self,
        query: str,
        scope_ids: list[str],
        *,
        include_archive: bool = False,
        limit: int = 30,
    ) -> list[TaskCard]:
        if not scope_ids or not query.strip():
            return []
        placeholders = ",".join("?" for _ in scope_ids)
        state_clause = "" if include_archive else " AND t.state != 'DONE'"
        fts_q = _fts_safe_query(query)
        rows: list[RowMapping] = []
        if fts_q and self._dialect.supports_fts5:
            try:
                rows = self._conn.execute(
                    f"""
                    SELECT t.* FROM tasks t
                    JOIN tasks_fts f ON t.task_id = f.task_id
                    WHERE f.tasks_fts MATCH ? AND t.scope_id IN ({placeholders}){state_clause}
                    LIMIT ?
                    """,
                    [fts_q, *scope_ids, limit],
                ).fetchall()
            except Exception:
                rows = []
        if not rows:
            like = f"%{escape_like_pattern(query.strip().lower())}%"
            rows = self._conn.execute(
                f"""
                SELECT * FROM tasks t
                WHERE t.scope_id IN ({placeholders}){state_clause}
                  AND (
                    LOWER(t.title) LIKE ? ESCAPE '!'
                    OR LOWER(t.checklist_json) LIKE ? ESCAPE '!'
                    OR LOWER(COALESCE(t.deliverable, '')) LIKE ? ESCAPE '!'
                    OR LOWER(COALESCE(t.source_text, '')) LIKE ? ESCAPE '!'
                  )
                LIMIT ?
                """,
                [*scope_ids, like, like, like, like, limit],
            ).fetchall()
        return self._hydrate_tasks(rows)

    def create_task(self, task: TaskCard) -> None:
        self._begin_write()
        self._conn.execute(
            """
            INSERT INTO tasks (
              task_id, scope_id, creator_id, assignee_id, pending_handoff_to, state,
              title, checklist_json, deliverable, due_at, duration_minutes, time_mode,
              flex_window_end, rigidity, locked_fields_json, pending_diff_json,
              source_spans_json, source_text, missing_slots_json, contract_bridge_id,
              upstream_cancelled, last_notified_at, external_refs_json, extensions_json,
              version, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            self._task_params(task),
        )
        self._sync_relations(task)

    def update_task(self, task: TaskCard, expected_version: int) -> None:
        self._begin_write()
        cur = self._conn.execute(
            """
            UPDATE tasks SET
              scope_id = ?, creator_id = ?, assignee_id = ?, pending_handoff_to = ?, state = ?,
              title = ?, checklist_json = ?, deliverable = ?, due_at = ?, duration_minutes = ?,
              time_mode = ?, flex_window_end = ?, rigidity = ?, locked_fields_json = ?,
              pending_diff_json = ?, source_spans_json = ?, source_text = ?, missing_slots_json = ?,
              contract_bridge_id = ?, upstream_cancelled = ?, last_notified_at = ?,
              external_refs_json = ?, extensions_json = ?, version = ?, created_at = ?, updated_at = ?
            WHERE task_id = ? AND version = ?
            """,
            (*self._task_params(task)[1:], task.task_id, expected_version),
        )
        if cur.rowcount == 0:
            latest = self.get_task(task.task_id)
            raise VersionConflictError(
                "任务状态已被其他操作更新，请刷新后重试。",
                meta={
                    "current_version": latest.version if latest else None,
                    "current_etag": f'"v{latest.version}"' if latest else None,
                },
            )
        self._sync_relations(task)

    def touch_last_notified(self, task_id: str, notified_at: datetime) -> None:
        self._begin_write()
        self._conn.execute(
            "UPDATE tasks SET last_notified_at = ? WHERE task_id = ?",
            (notified_at.isoformat(), task_id),
        )

    def reassign_user_references(self, scope_id: str, from_user_id: str, to_user_id: str) -> int:
        self._begin_write()
        cur = self._conn.execute(
            "UPDATE tasks SET assignee_id = ? WHERE scope_id = ? AND assignee_id = ?",
            (to_user_id, scope_id, from_user_id),
        )
        return cur.rowcount

    def append_audit(self, entry: TaskAuditEntry) -> None:
        self._begin_write()
        self._conn.execute(
            "INSERT INTO task_events_audit (audit_id, task_id, actor_id, action, diff_json, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (
                entry.audit_id,
                entry.task_id,
                entry.actor_id,
                entry.action,
                json.dumps(entry.diff, ensure_ascii=False, default=str),
                entry.created_at.isoformat(),
            ),
        )

    def list_audits(self, task_id: str) -> list[TaskAuditEntry]:
        rows = self._conn.execute(
            "SELECT * FROM task_events_audit WHERE task_id = ? ORDER BY created_at DESC", (task_id,)
        ).fetchall()
        return [
            TaskAuditEntry(
                audit_id=str(r["audit_id"]),
                task_id=str(r["task_id"]),
                actor_id=str(r["actor_id"]) if r["actor_id"] is not None else None,
                action=str(r["action"]),
                diff=json.loads(r["diff_json"]),
                created_at=datetime.fromisoformat(str(r["created_at"])),
            )
            for r in rows
        ]

    def _sync_relations(self, task: TaskCard) -> None:
        self._conn.execute("DELETE FROM task_dependencies WHERE task_id = ?", (task.task_id,))
        dep_sql = self._dialect.insert_ignore_sql("task_dependencies", ("task_id", "depends_on_task_id"))
        for dep_id in task.depends_on:
            self._conn.execute(dep_sql, (task.task_id, dep_id))

        self._conn.execute("DELETE FROM task_fact_refs WHERE task_id = ?", (task.task_id,))
        fact_sql = self._dialect.insert_ignore_sql("task_fact_refs", ("task_id", "fact_id", "ack_semantic_version"))
        for fid in task.fact_refs:
            ack_v = task.fact_ack_versions.get(fid, 0)
            self._conn.execute(fact_sql, (task.task_id, fid, ack_v))

        self._conn.execute("DELETE FROM task_external_refs WHERE task_id = ?", (task.task_id,))
        ext_sql = self._dialect.upsert_sql(
            "task_external_refs",
            ("system_name", "external_id", "scope_id", "task_id"),
            ("system_name", "external_id", "scope_id"),
            ("task_id",),
        )
        for sys_name, ext_id in task.external_refs.items():
            self._conn.execute(ext_sql, (sys_name, ext_id, task.scope_id, task.task_id))

        if self._dialect.supports_fts5:
            self._conn.execute("DELETE FROM tasks_fts WHERE task_id = ?", (task.task_id,))
            self._conn.execute(
                "INSERT INTO tasks_fts (task_id, scope_id, title, checklist_text, deliverable, source_text) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (
                    task.task_id,
                    task.scope_id,
                    task.title,
                    " ".join(task.checklist),
                    task.deliverable or "",
                    task.source_text or "",
                ),
            )

    def _hydrate_tasks(self, rows: list[RowMapping]) -> list[TaskCard]:
        if not rows:
            return []
        task_ids = list(dict.fromkeys(str(r["task_id"]) for r in rows))
        deps_by_task: dict[str, list[str]] = {tid: [] for tid in task_ids}
        refs_by_task: dict[str, list[str]] = {tid: [] for tid in task_ids}
        ack_by_task: dict[str, dict[str, int]] = {tid: {} for tid in task_ids}

        for idx in range(0, len(task_ids), 400):
            chunk = task_ids[idx : idx + 400]
            placeholders = ",".join("?" for _ in chunk)
            for dep_row in self._conn.execute(
                f"SELECT task_id, depends_on_task_id FROM task_dependencies WHERE task_id IN ({placeholders})",
                tuple(chunk),
            ).fetchall():
                deps_by_task[str(dep_row["task_id"])].append(str(dep_row["depends_on_task_id"]))
            for fact_row in self._conn.execute(
                f"SELECT task_id, fact_id, ack_semantic_version FROM task_fact_refs WHERE task_id IN ({placeholders})",
                tuple(chunk),
            ).fetchall():
                tid = str(fact_row["task_id"])
                fid = str(fact_row["fact_id"])
                refs_by_task[tid].append(fid)
                ack_by_task[tid][fid] = int(fact_row["ack_semantic_version"])

        return [
            self._build_task_card(
                r,
                deps=deps_by_task[str(r["task_id"])],
                fact_refs=refs_by_task[str(r["task_id"])],
                fact_ack=ack_by_task[str(r["task_id"])],
            )
            for r in rows
        ]

    def _hydrate_task(self, row: RowMapping) -> TaskCard:
        tid = str(row["task_id"])
        deps = [
            str(r["depends_on_task_id"])
            for r in self._conn.execute(
                "SELECT depends_on_task_id FROM task_dependencies WHERE task_id = ?", (tid,)
            ).fetchall()
        ]
        fact_rows = self._conn.execute(
            "SELECT fact_id, ack_semantic_version FROM task_fact_refs WHERE task_id = ?", (tid,)
        ).fetchall()
        fact_refs = [str(r["fact_id"]) for r in fact_rows]
        fact_ack = {str(r["fact_id"]): int(r["ack_semantic_version"]) for r in fact_rows}
        return self._build_task_card(row, deps=deps, fact_refs=fact_refs, fact_ack=fact_ack)

    @staticmethod
    def _build_task_card(
        row: RowMapping,
        *,
        deps: list[str],
        fact_refs: list[str],
        fact_ack: dict[str, int],
    ) -> TaskCard:
        tid = str(row["task_id"])

        slots = [
            MissingSlot(
                slot_id=s["slot_id"],
                label=s["label"],
                requested=bool(s.get("requested", False)),
                requested_at=decode_datetime(s.get("requested_at")),
            )
            for s in json.loads(row["missing_slots_json"])
        ]
        diffs = [
            SubstantiveFieldDiff(field_name=d["field_name"], before=d["before"], after=d["after"])
            for d in json.loads(row["pending_diff_json"])
        ]
        spans = [
            SourceSpan(
                span_id=sp["span_id"],
                start_char=sp["start_char"],
                end_char=sp["end_char"],
                excerpt=sp["excerpt"],
                speaker=sp.get("speaker"),
            )
            for sp in json.loads(row["source_spans_json"])
        ]

        return TaskCard(
            task_id=tid,
            scope_id=str(row["scope_id"]),
            creator_id=str(row["creator_id"]),
            assignee_id=str(row["assignee_id"]),
            pending_handoff_to=(str(row["pending_handoff_to"]) if row["pending_handoff_to"] is not None else None),
            state=TaskState(row["state"]),
            title=str(row["title"]),
            checklist=json.loads(row["checklist_json"]),
            deliverable=str(row["deliverable"]) if row["deliverable"] is not None else None,
            due_at=decode_datetime(row["due_at"]),
            duration_minutes=int(row["duration_minutes"]),
            time_mode=TimeMode(row["time_mode"]),
            flex_window_end=decode_datetime(row["flex_window_end"]),
            rigidity=Rigidity(row["rigidity"]),
            depends_on=deps,
            fact_refs=fact_refs,
            fact_ack_versions=fact_ack,
            missing_slots=slots,
            locked_fields=set(json.loads(row["locked_fields_json"])),
            pending_diff=diffs,
            source_spans=spans,
            source_text=str(row["source_text"]) if row["source_text"] is not None else None,
            contract_bridge_id=(str(row["contract_bridge_id"]) if row["contract_bridge_id"] is not None else None),
            upstream_cancelled=bool(row["upstream_cancelled"]),
            last_notified_at=decode_datetime(row["last_notified_at"]),
            external_refs=json.loads(row["external_refs_json"]),
            extensions=json.loads(row["extensions_json"]),
            version=int(row["version"]),
            created_at=decode_datetime(row["created_at"]),
            updated_at=decode_datetime(row["updated_at"]),
        )

    @staticmethod
    def _task_params(task: TaskCard) -> tuple[Any, ...]:
        return (
            task.task_id,
            task.scope_id,
            task.creator_id,
            task.assignee_id,
            task.pending_handoff_to,
            task.state.value,
            task.title,
            json.dumps(task.checklist, ensure_ascii=False),
            task.deliverable,
            encode_datetime(task.due_at),
            task.duration_minutes,
            task.time_mode.value,
            encode_datetime(task.flex_window_end),
            task.rigidity.value,
            json.dumps(sorted(task.locked_fields)),
            json.dumps(
                [{"field_name": d.field_name, "before": d.before, "after": d.after} for d in task.pending_diff],
                ensure_ascii=False,
                default=str,
            ),
            json.dumps(
                [
                    {
                        "span_id": sp.span_id,
                        "start_char": sp.start_char,
                        "end_char": sp.end_char,
                        "excerpt": sp.excerpt,
                        "speaker": sp.speaker,
                    }
                    for sp in task.source_spans
                ],
                ensure_ascii=False,
            ),
            task.source_text,
            json.dumps(
                [
                    {
                        "slot_id": s.slot_id,
                        "label": s.label,
                        "requested": s.requested,
                        "requested_at": encode_datetime(s.requested_at),
                    }
                    for s in task.missing_slots
                ],
                ensure_ascii=False,
            ),
            task.contract_bridge_id,
            1 if task.upstream_cancelled else 0,
            encode_datetime(task.last_notified_at),
            json.dumps(task.external_refs, ensure_ascii=False),
            json.dumps(task.extensions, ensure_ascii=False),
            task.version,
            encode_datetime(task.created_at) or "",
            encode_datetime(task.updated_at) or "",
        )
