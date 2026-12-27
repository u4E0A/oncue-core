"""Multi-database backend tests (SQLite, PostgreSQL, MySQL): config, schema parity, dialect SQL, checkpointer."""

from __future__ import annotations

import os
import re
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal, TypedDict

import pytest
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt
from oncue.domain.models import (
    ApiToken,
    InstanceSettings,
    Scope,
    TaskCard,
    TaskState,
    User,
    WorkPreset,
)
from oncue.infra.config import Settings
from oncue.infra.mysql.connection import parse_mysql_dsn
from oncue.infra.sql.checkpointer import SQLCheckpointer
from oncue.infra.sql.dialect import (
    DBAPIConnectionAdapter,
    MySQLDialect,
    PostgreSQLDialect,
    SQLiteDialect,
    escape_like_pattern,
    split_sql_statements,
    translate_qmark_placeholders,
)
from oncue.infra.sql.uow import SQLUnitOfWork
from oncue.infra.sqlite.migrator import apply_sqlite_migrations, open_sqlite_connection
from oncue.infra.storage import create_storage_runtime

MIGRATIONS_ROOT = Path(__file__).resolve().parents[2] / "oncue" / "infra"


def _extract_tables_and_columns(sql_text: str) -> tuple[dict[str, list[str]], dict[str, str]]:
    """Parse sequential CREATE/ALTER/DROP/RENAME statements into {table: [col, ...]} and {table: body_sql}."""
    tables: dict[str, list[str]] = {}
    bodies: dict[str, str] = {}
    create_pattern = re.compile(
        r"CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)\s*\(",
        re.IGNORECASE,
    )
    alter_add_pattern = re.compile(
        r"^ALTER\s+TABLE\s+([a-zA-Z0-9_]+)\s+ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)\s+(.+)$",
        re.IGNORECASE | re.DOTALL,
    )
    drop_pattern = re.compile(
        r"^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([a-zA-Z0-9_]+)\b",
        re.IGNORECASE,
    )
    alter_rename_pattern = re.compile(
        r"^ALTER\s+TABLE\s+([a-zA-Z0-9_]+)\s+RENAME\s+TO\s+([a-zA-Z0-9_]+)\b",
        re.IGNORECASE,
    )
    mysql_rename_pattern = re.compile(
        r"^RENAME\s+TABLE\s+([a-zA-Z0-9_]+)\s+TO\s+([a-zA-Z0-9_]+)\b",
        re.IGNORECASE,
    )

    for stmt in split_sql_statements(sql_text):
        cleaned = stmt.strip()
        if not cleaned:
            continue
        match = create_pattern.match(cleaned)
        if match:
            tbl = match.group(1).lower()
            start = match.end()
            depth = 1
            i = start
            in_single = False
            while i < len(cleaned) and depth > 0:
                ch = cleaned[i]
                nxt = cleaned[i + 1] if i + 1 < len(cleaned) else ""
                if in_single:
                    if ch == "'" and nxt == "'":
                        i += 2
                        continue
                    if ch == "'":
                        in_single = False
                else:
                    if ch == "'":
                        in_single = True
                    elif ch == "(":
                        depth += 1
                    elif ch == ")":
                        depth -= 1
                i += 1
            body = cleaned[start : i - 1]
            bodies[tbl] = body
            cols: list[str] = []
            parts: list[str] = []
            buf: list[str] = []
            p_depth = 0
            s_quote = False
            idx_c = 0
            while idx_c < len(body):
                ch = body[idx_c]
                nxt = body[idx_c + 1] if idx_c + 1 < len(body) else ""
                if s_quote:
                    buf.append(ch)
                    if ch == "'" and nxt == "'":
                        buf.append(nxt)
                        idx_c += 2
                        continue
                    if ch == "'":
                        s_quote = False
                else:
                    if ch == "'":
                        s_quote = True
                    elif ch == "(":
                        p_depth += 1
                    elif ch == ")":
                        p_depth -= 1
                    elif ch == "," and p_depth == 0:
                        parts.append("".join(buf).strip())
                        buf = []
                        idx_c += 1
                        continue
                    buf.append(ch)
                idx_c += 1
            if buf:
                parts.append("".join(buf).strip())

            for item in parts:
                line = item.strip()
                if not line:
                    continue
                head = re.split(r"\s+", line, maxsplit=1)[0].strip('"`').upper()
                if head in {"PRIMARY", "CONSTRAINT", "CHECK", "UNIQUE", "FOREIGN", "INDEX", "KEY"}:
                    continue
                col_name = re.split(r"\s+", line, maxsplit=1)[0].strip('"`').lower()
                cols.append(col_name)
            tables[tbl] = cols
            continue

        m_alt = alter_add_pattern.match(cleaned)
        if m_alt:
            tbl = m_alt.group(1).lower()
            col = m_alt.group(2).strip('"`').lower()
            col_def = m_alt.group(3).strip()
            if tbl in tables and col not in tables[tbl]:
                tables[tbl].append(col)
            if tbl in bodies:
                bodies[tbl] = f"{bodies[tbl]}\n{col} {col_def}"
            continue

        m_drop = drop_pattern.match(cleaned)
        if m_drop:
            dropped = m_drop.group(1).lower()
            tables.pop(dropped, None)
            bodies.pop(dropped, None)
            continue

        m_ren = alter_rename_pattern.match(cleaned) or mysql_rename_pattern.match(cleaned)
        if m_ren:
            src, dst = m_ren.group(1).lower(), m_ren.group(2).lower()
            if src in tables:
                tables[dst] = tables.pop(src)
            if src in bodies:
                bodies[dst] = bodies.pop(src)
            continue

    return tables, bodies


def test_settings_database_url_parsing_and_redaction(tmp_path: Path) -> None:
    default_cfg = Settings(data_dir=tmp_path)
    assert default_cfg.storage_backend == "sqlite"
    assert default_cfg.resolved_sqlite_path == tmp_path / "oncue.db"
    assert "sqlite:///" in default_cfg.sanitized_database_url

    sqlite_url_cfg = Settings(data_dir=tmp_path, database_url=f"sqlite:///{(tmp_path / 'sub.db').as_posix()}")
    assert sqlite_url_cfg.storage_backend == "sqlite"
    assert sqlite_url_cfg.resolved_sqlite_path == tmp_path / "sub.db"

    pg_cfg = Settings(database_url="postgres://alice:s3cr3t%21@pg.internal:5433/oncue")
    assert pg_cfg.storage_backend == "postgresql"
    assert pg_cfg.normalized_database_url == "postgresql://alice:s3cr3t%21@pg.internal:5433/oncue"
    assert pg_cfg.sanitized_database_url == "postgres://alice:***@pg.internal:5433/oncue"

    pg2 = Settings(database_url="postgresql+psycopg://u:p@localhost/oncue")
    assert pg2.storage_backend == "postgresql"
    assert pg2.normalized_database_url == "postgresql://u:p@localhost/oncue"

    my_cfg = Settings(database_url="mariadb://root:pw%401@mysql.local:3307/oncue?charset=utf8mb4&ssl=true")
    assert my_cfg.storage_backend == "mysql"
    assert my_cfg.normalized_database_url == "mysql://root:pw%401@mysql.local:3307/oncue?charset=utf8mb4&ssl=true"
    assert my_cfg.sanitized_database_url.startswith("mariadb://root:***@mysql.local:3307/oncue")

    parsed_my = parse_mysql_dsn(my_cfg.normalized_database_url)
    assert parsed_my["host"] == "mysql.local"
    assert parsed_my["port"] == 3307
    assert parsed_my["user"] == "root"
    assert parsed_my["password"] == "pw@1"
    assert parsed_my["database"] == "oncue"
    assert parsed_my["ssl"] == {"check_hostname": True}

    bad_cfg = Settings(database_url="mongodb://localhost/oncue")
    with pytest.raises(ValueError, match="Unsupported ONCUE_DATABASE_URL scheme"):
        _ = bad_cfg.storage_backend


def test_sql_dialect_helpers_qmark_like_and_splitter() -> None:
    from psycopg._queries import PostgresQuery
    from psycopg.adapt import Transformer

    raw_sql = (
        "SELECT * FROM tasks WHERE title = ? "
        "AND note = 'keep ? and 100% ''literal''' -- comment ? % ignore\n"
        "AND /* block ? % ignore */ score % 2 = ?"
    )
    translated = translate_qmark_placeholders(raw_sql)
    assert translated == (
        "SELECT * FROM tasks WHERE title = %s "
        "AND note = 'keep ? and 100%% ''literal''' -- comment ? %% ignore\n"
        "AND /* block ? %% ignore */ score %% 2 = %s"
    )
    pg_query = PostgresQuery(Transformer())
    pg_query.convert(translated, ("a", 1))
    assert b"100%" in pg_query.query
    assert b"$1" in pg_query.query and b"$2" in pg_query.query
    formatted = translated % ("a", 1)
    assert "'keep ? and 100% ''literal'''" in formatted
    assert "score % 2 = 1" in formatted

    assert escape_like_pattern("100%_test!path") == "100!%!_test!!path"

    stmts = split_sql_statements(
        """
        -- leading comment
        CREATE TABLE a (id INT);
        /* block; comment; ignored */
        INSERT INTO a VALUES ('hello;world');
        INSERT INTO a VALUES ('x''y;z');
        """
    )
    assert stmts == [
        "CREATE TABLE a (id INT)",
        "INSERT INTO a VALUES ('hello;world')",
        "INSERT INTO a VALUES ('x''y;z')",
    ]


def test_pyformat_adapter_and_scope_queries_escape_percent_literals() -> None:
    from oncue.infra.sql.repositories.scopes import SQLScopeRepository
    from psycopg._queries import PostgresQuery
    from psycopg.adapt import Transformer

    executed: list[tuple[str, tuple[Any, ...] | None]] = []

    class _FakeCursor:
        rowcount = 0
        lastrowid = None

        def execute(self, sql: str, params: tuple[Any, ...] | None = None) -> None:
            executed.append((sql, params))
            if params is not None:
                # Validate against both psycopg (PostgreSQL) and Python % formatting (pymysql).
                pg_q = PostgresQuery(Transformer())
                pg_q.convert(sql, params)
                _ = sql % params

        def executemany(self, sql: str, rows: list[tuple[Any, ...]]) -> None:
            for row in rows:
                self.execute(sql, row)

        def fetchone(self) -> dict[str, Any]:
            return {"max_cnt": 2}

        def fetchall(self) -> list[dict[str, Any]]:
            return [{"user_id": "u_2"}]

    class _FakeRawConn:
        def cursor(self) -> _FakeCursor:
            return _FakeCursor()

        def commit(self) -> None:
            pass

        def rollback(self) -> None:
            pass

        def close(self) -> None:
            pass

    adapter = DBAPIConnectionAdapter(_FakeRawConn(), paramstyle="pyformat")
    no_param_sql = "SELECT DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d'), 'personal/%'"
    adapter.execute(no_param_sql)
    assert executed[-1] == (no_param_sql, None)

    adapter.executemany(
        "SELECT 1 FROM scopes WHERE scope_id NOT LIKE 'personal/%' AND liaison_user_id = ?",
        [("u_1",), ("u_2",)],
    )
    assert "NOT LIKE 'personal/%%'" in executed[-1][0]
    assert executed[-1][1] == ("u_2",)

    scope_repo = SQLScopeRepository(adapter, PostgreSQLDialect(), lambda: None)
    assert scope_repo.max_member_count_for_owned_scopes("u_1") == 2
    assert scope_repo.share_non_personal_scope("u_1", "u_2") is True
    assert scope_repo.shared_peer_user_ids("u_1") == {"u_2"}


def test_schema_parity_across_sqlite_postgres_and_mysql(tmp_path: Path) -> None:
    sqlite_db = tmp_path / "parity.db"
    apply_sqlite_migrations(sqlite_db)
    conn = open_sqlite_connection(sqlite_db)
    try:
        tbl_rows = conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' "
            "AND name NOT LIKE 'tasks_fts%'"
        ).fetchall()
        sqlite_tables: dict[str, set[str]] = {}
        for row in tbl_rows:
            tname = str(row["name"])
            col_rows = conn.execute(f"PRAGMA table_info({tname})").fetchall()
            sqlite_tables[tname] = {str(c["name"]).lower() for c in col_rows}
    finally:
        conn.close()

    pg_sql = "\n".join(
        p.read_text(encoding="utf-8")
        for p in sorted((MIGRATIONS_ROOT / "postgres" / "migrations").glob("*.sql"))
    )
    my_sql = "\n".join(
        p.read_text(encoding="utf-8")
        for p in sorted((MIGRATIONS_ROOT / "mysql" / "migrations").glob("*.sql"))
    )

    pg_tables, _ = _extract_tables_and_columns(pg_sql)
    my_tables, my_bodies = _extract_tables_and_columns(my_sql)

    for tbl, expected_cols in sqlite_tables.items():
        assert tbl in pg_tables, f"Table missing from PostgreSQL migration: {tbl}"
        assert tbl in my_tables, f"Table missing from MySQL migration: {tbl}"
        assert set(pg_tables[tbl]) == expected_cols, f"PostgreSQL column mismatch on {tbl}"
        assert set(my_tables[tbl]) == expected_cols, f"MySQL column mismatch on {tbl}"

    for ckpt_tbl in ("lg_checkpoints", "lg_checkpoint_writes"):
        assert ckpt_tbl in pg_tables
        assert ckpt_tbl in my_tables
        assert set(pg_tables[ckpt_tbl]) == set(my_tables[ckpt_tbl])

    # Verify MySQL strict InnoDB constraints: no DEFAULT on TEXT/LONGTEXT/BLOB, utf8mb4 key limits <= 3072B
    for tbl, body in my_bodies.items():
        col_widths: dict[str, int] = {}
        for line in body.splitlines():
            clean = line.strip().rstrip(",")
            if not clean:
                continue
            assert not re.search(
                r"\b(?:TINY|MEDIUM|LONG)?(?:TEXT|BLOB)\b[^,]*\bDEFAULT\b",
                clean,
                re.IGNORECASE,
            ), f"MySQL strict mode forbids DEFAULT on TEXT/BLOB column in {tbl}: {clean}"
            m_var = re.match(r"^([a-zA-Z0-9_]+)\s+VARCHAR\((\d+)\)", clean, re.IGNORECASE)
            if m_var:
                col_widths[m_var.group(1).lower()] = int(m_var.group(2))
            m_int = re.match(r"^([a-zA-Z0-9_]+)\s+(?:BIG)?INT\b", clean, re.IGNORECASE)
            if m_int:
                col_widths[m_int.group(1).lower()] = 1
        pk_match = re.search(r"PRIMARY\s+KEY\s*\(([^)]+)\)", body, re.IGNORECASE)
        if pk_match:
            pk_cols = [c.strip().lower() for c in pk_match.group(1).split(",")]
            byte_len = sum(col_widths.get(c, 255) * 4 for c in pk_cols)
            assert byte_len <= 3072, f"MySQL utf8mb4 PK exceeds 3072B on {tbl}: {byte_len}B"

    assert "default_locale" in pg_tables["instance_settings"]
    assert "default_locale" in my_tables["instance_settings"]
    assert "locale" in pg_tables["user_preferences"]
    assert "locale" in my_tables["user_preferences"]
    assert "DEFAULT 'en'" in pg_sql
    assert "DEFAULT 'en'" in my_sql
    assert "团队协作与日程协调系统" in pg_sql
    assert "团队协作与日程协调系统" in my_sql


class _WorkflowState(TypedDict):
    count: int
    answer: str


@pytest.mark.asyncio
async def test_sql_checkpointer_langgraph_interrupt_and_resume(tmp_path: Path) -> None:
    ckpt_db = tmp_path / "sql_ckpt.db"
    saver = SQLCheckpointer(
        conn_factory=lambda: DBAPIConnectionAdapter(
            open_sqlite_connection(ckpt_db),
            paramstyle="qmark",
        ),
        dialect=SQLiteDialect(),
    )

    def step_one(state: _WorkflowState) -> dict[str, Any]:
        reply = interrupt({"prompt": "confirm", "count": state["count"]})
        return {"count": state["count"] + 1, "answer": str(reply)}

    builder: Any = StateGraph(_WorkflowState)
    builder.add_node("step_one", step_one)
    builder.add_edge(START, "step_one")
    builder.add_edge("step_one", END)
    graph = builder.compile(checkpointer=saver)

    cfg = {"configurable": {"thread_id": "thread_sql_1"}}
    interrupted = await graph.ainvoke({"count": 5, "answer": ""}, config=cfg)
    assert "__interrupt__" in interrupted

    snap = await saver.aget_tuple(cfg)
    assert snap is not None
    assert len(snap.pending_writes or []) >= 1

    resumed = await graph.ainvoke(Command(resume="approved"), config=cfg)
    assert resumed["count"] == 6
    assert resumed["answer"] == "approved"

    listed = [item async for item in saver.alist({"configurable": {"thread_id": "thread_sql_1"}}, limit=5)]
    assert len(listed) >= 1

    await saver.adelete_thread("thread_sql_1")
    assert await saver.aget_tuple(cfg) is None


class _RecordingCursor:
    def __init__(self, row: dict[str, Any] | None = None, rows: list[dict[str, Any]] | None = None) -> None:
        self._row = row
        self._rows = rows or []
        self.rowcount = 1
        self.lastrowid = 99

    def fetchone(self) -> dict[str, Any] | None:
        return self._row

    def fetchall(self) -> list[dict[str, Any]]:
        return self._rows


class _RecordingDBConnection:
    def __init__(self, dialect: PostgreSQLDialect | MySQLDialect) -> None:
        self._dialect = dialect
        self.calls: list[tuple[str, tuple[Any, ...]]] = []
        self.lifecycle: list[str] = []

    def execute(self, sql: str, params: Sequence[Any] = ()) -> _RecordingCursor:
        translated = translate_qmark_placeholders(sql) if params else sql
        self.calls.append((translated, tuple(params)))
        upper = translated.strip().upper()
        if "PG_DATABASE_SIZE" in upper or "INFORMATION_SCHEMA.TABLES" in upper:
            return _RecordingCursor(row={"size_bytes": 4096})
        if "RETURNING EVENT_ID" in upper:
            return _RecordingCursor(row={"event_id": 42})
        if "TOTAL_USERS" in upper:
            return _RecordingCursor(
                row={
                    "total_users": 1,
                    "active_users": 1,
                    "disabled_users": 0,
                    "admin_users": 1,
                    "verified_email_users": 0,
                }
            )
        if "TOTAL_BYTES" in upper and "COUNT(*)" in upper:
            return _RecordingCursor(row={"cnt": 0, "total_bytes": 0})
        if "COUNT(*)" in upper:
            return _RecordingCursor(row={"cnt": 0})
        if "SELECT call_count FROM ai_usage_daily" in translated:
            return _RecordingCursor(row={"call_count": 3})
        return _RecordingCursor(rows=[])

    def executemany(self, sql: str, params_seq: Sequence[Sequence[Any]]) -> _RecordingCursor:
        for p in params_seq:
            self.execute(sql, p)
        return _RecordingCursor()

    def commit(self) -> None:
        self.lifecycle.append("commit")

    def rollback(self) -> None:
        self.lifecycle.append("rollback")

    def close(self) -> None:
        self.lifecycle.append("close")


@pytest.mark.parametrize(
    "dialect,expected_backend",
    [(PostgreSQLDialect(), "postgresql"), (MySQLDialect(), "mysql")],
)
def test_postgres_and_mysql_dialect_sql_generation_and_repo_roundtrip(
    dialect: PostgreSQLDialect | MySQLDialect,
    expected_backend: Literal["postgresql", "mysql"],
) -> None:
    recorded: list[_RecordingDBConnection] = []

    def _conn_factory() -> _RecordingDBConnection:
        c = _RecordingDBConnection(dialect)
        recorded.append(c)
        return c

    now = datetime.now(UTC)
    with SQLUnitOfWork(_conn_factory, dialect) as uow:
        uow.users.save(
            User(
                user_id="u_1",
                username="alice",
                email="alice@example.com",
                display_name="Alice",
                password_hash="h",
                created_at=now,
            )
        )
        uow.scopes.save_scope(
            Scope(
                scope_id="default",
                name="Team",
                parent_scope_id=None,
                liaison_user_id="u_1",
                default_work_preset=WorkPreset.STANDARD_9_18,
                created_at=now,
            )
        )
        uow.tasks.create_task(
            TaskCard(
                task_id="t_1",
                scope_id="default",
                creator_id="u_1",
                assignee_id="u_1",
                state=TaskState.READY,
                title="Deploy DB",
                depends_on=["t_0"],
                fact_refs=["f_1"],
                external_refs={"jira": "OPS-1"},
                created_at=now,
                updated_at=now,
            )
        )
        uow.tasks.search_tasks("100%_check", ["default"])
        ev = uow.events.append_event(
            event_uid="evt_1",
            event_type="task.created",
            occurred_at=now,
            scope_id="default",
            actor_id="u_1",
            target_user_ids=("u_1",),
            payload={"ok": True},
        )
        uow.idempotency.save(
            principal_key="pk",
            method="POST",
            path="/api/v1/scopes/default/tasks",
            idempotency_key="ik1",
            request_sha256="sha",
            response_status=200,
            response_body="{}",
            expires_at=now + timedelta(hours=1),
        )
        uow.admin.save_settings(InstanceSettings(updated_at=now))
        _, usage, _ = uow.admin.consume_daily_ai_usage_if_within_limit(
            owner_type="user",
            owner_id="u_1",
            usage_date="2026-12-02",
            limit=10,
            request_id="req_dial_1",
            delta=1,
            now=now,
        )
        stats = uow.admin.collect_stats(now)
        uow.tokens.create(
            ApiToken(
                token_id="tok_1",
                token_type="pat",
                user_id="u_1",
                name="ci",
                token_prefix="oc_pat_x",
                token_hash="th",
                permissions=frozenset({"tasks:read"}),
                allowed_scope_ids=None,
                created_at=now,
            )
        )
        uow.commit()

    assert len(recorded) == 1
    assert recorded[0].lifecycle.count("commit") == 1
    assert recorded[0].lifecycle[-1] == "close"
    all_sql = "\n".join(sql for sql, _ in recorded[0].calls)
    assert "INSERT OR " not in all_sql
    assert "tasks_fts" not in all_sql
    assert "ESCAPE '!'" in all_sql
    assert stats.db_size_bytes == 4096
    assert usage == 3

    if expected_backend == "postgresql":
        assert ev.event_id == 42
        assert "RETURNING event_id" in all_sql
        assert "ON CONFLICT" in all_sql
        assert "ON DUPLICATE KEY UPDATE" not in all_sql
        assert "pg_database_size" in all_sql
    else:
        assert ev.event_id == 99
        assert "ON DUPLICATE KEY UPDATE" in all_sql
        assert "INSERT IGNORE INTO task_dependencies" in all_sql
        assert "ON CONFLICT" not in all_sql
        assert "information_schema.tables" in all_sql


@pytest.mark.parametrize("dialect", [PostgreSQLDialect(), MySQLDialect()])
@pytest.mark.parametrize("write", [False, True], ids=["read-only", "uncommitted-write"])
def test_server_databases_rollback_before_releasing_connection(
    dialect: PostgreSQLDialect | MySQLDialect, write: bool
) -> None:
    conn = _RecordingDBConnection(dialect)
    with SQLUnitOfWork(lambda: conn, dialect) as uow:
        uow.users.count_users()
        if write:
            uow.admin.save_settings(InstanceSettings(updated_at=datetime.now(UTC)))
    assert conn.lifecycle == ["rollback", "close"]


def test_storage_runtime_resolver_uses_sqlite_url_path(tmp_path: Path) -> None:
    custom_db = tmp_path / "nested" / "custom.db"
    cfg = Settings(data_dir=tmp_path, database_url=f"sqlite:///{custom_db.as_posix()}")
    rt = create_storage_runtime(cfg)
    try:
        assert rt.backend_id == "sqlite"
        assert custom_db.exists()
        with rt.uow_factory() as uow:
            assert uow.admin.get_settings().site_subtitle == "团队协作与日程协调系统"
    finally:
        rt.close()


def _run_live_backend_smoke(db_url: str, expected_backend: Literal["postgresql", "mysql"], tmp_path: Path) -> None:
    from fastapi.testclient import TestClient
    from oncue.api.app import create_app

    cfg = Settings(
        data_dir=tmp_path,
        database_url=db_url,
        admin_enabled=True,
        commercial_extensions_enabled=False,
    )
    app = create_app(cfg)
    with TestClient(app) as client:
        ready = client.get("/readyz")
        assert ready.status_code == 200
        assert ready.json()["storage_backend"] == expected_backend

        caps = client.get("/api/v1/capabilities")
        assert caps.status_code == 200
        assert caps.json()["storage_backend"] == expected_backend

        reg = client.post(
            "/api/v1/auth/register",
            json={
                "username": "dbadmin",
                "display_name": "DB Admin",
                "email": "dbadmin@example.com",
                "password": "Password123!",
            },
        )
        assert reg.status_code == 200, reg.text
        user_id = reg.json()["user"]["user_id"]
        tok = reg.json()["session_token"]
        headers = {"Authorization": f"Bearer {tok}"}

        # Independent workspace + task + attachment (user-owned)
        indep_sc = client.post("/api/v1/scopes", headers=headers, json={"name": "Indep Multi-DB"})
        assert indep_sc.status_code == 201, indep_sc.text
        indep_scope_id = indep_sc.json()["scope"]["scope_id"]

        created = client.post(
            f"/api/v1/scopes/{indep_scope_id}/tasks",
            headers=headers,
            json={
                "title": "Verify Multi-DB",
                "checklist": ["Check task persistence"],
                "time_mode": "TBD",
            },
        )
        assert created.status_code == 201, created.text
        task_id = created.json()["task"]["task_id"]
        assert created.json()["task"]["title"] == "Verify Multi-DB"

        up = client.post(
            f"/api/v1/tasks/{task_id}/attachments",
            headers=headers,
            files={"file": ("smoke.txt", b"hello-multidb", "text/plain")},
        )
        assert up.status_code == 200, up.text
        att = up.json()["attachment"]
        assert att["resource_owner_type"] == "user"
        assert att["resource_owner_id"] == user_id

        # Lightweight organization + org scope + org attachment + usage check
        org_res = client.post("/api/v1/organizations", headers=headers, json={"name": "Live DB Org"})
        assert org_res.status_code == 201, org_res.text
        org_id = org_res.json()["organization"]["org_id"]

        org_sc = client.post(
            f"/api/v1/organizations/{org_id}/scopes",
            headers=headers,
            json={"name": "Org Engineering"},
        )
        assert org_sc.status_code == 201, org_sc.text
        org_scope_id = org_sc.json()["scope"]["scope_id"]

        org_task = client.post(
            f"/api/v1/scopes/{org_scope_id}/tasks",
            headers=headers,
            json={"title": "Org Multi-DB Task", "time_mode": "TBD"},
        )
        assert org_task.status_code == 201, org_task.text
        org_task_id = org_task.json()["task"]["task_id"]

        org_up = client.post(
            f"/api/v1/tasks/{org_task_id}/attachments",
            headers=headers,
            files={"file": ("org_doc.txt", b"org-bytes!", "text/plain")},
        )
        assert org_up.status_code == 200, org_up.text
        org_att = org_up.json()["attachment"]
        assert org_att["resource_owner_type"] == "organization"
        assert org_att["resource_owner_id"] == org_id

        org_usage = client.get(f"/api/v1/organizations/{org_id}/usage", headers=headers)
        assert org_usage.status_code == 200, org_usage.text
        assert org_usage.json()["occupied_seats"] == 1
        assert org_usage.json()["used_storage_bytes"] == len(b"org-bytes!")

        # Idempotent AI usage ledger refund
        container = app.state.container
        _, req_id = container.auth_service.consume_ai_quota_or_raise(user_id, units=1)
        assert container.auth_service.refund_ai_quota_by_request(req_id) is True
        assert container.auth_service.refund_ai_quota_by_request(req_id) is False

        step_up = client.post(
            "/api/v1/admin/auth/step-up",
            headers=headers,
            json={"password": "Password123!"},
        )
        assert step_up.status_code == 200, step_up.text
        adm_hdrs = {**headers, "X-Admin-Token": step_up.json()["admin_token"]}

        ov = client.get("/api/v1/admin/overview", headers=adm_hdrs)
        assert ov.status_code == 200, ov.text
        assert ov.json()["storage_backend"] == expected_backend
        assert ov.json()["stats"]["db_size_bytes"] > 0

        backup = client.get("/api/v1/admin/backup", headers=adm_hdrs)
        assert backup.status_code == 400
        assert backup.json()["code"] == "SQLITE_BACKUP_ONLY"


def _seed_legacy_core_v03x(
    conn: Any,
    dialect: PostgreSQLDialect | MySQLDialect,
    migrations_dir: Path,
) -> None:
    """Apply pre-0005 migrations and seed representative 0.3.x data to test live upgrade to v0.4.0."""
    sql_files = sorted(migrations_dir.glob("*.sql"))
    is_pg = dialect.backend_id == "postgresql"
    if is_pg:
        conn.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations "
            "(version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)"
        )
    else:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version VARCHAR(128) NOT NULL PRIMARY KEY,
                applied_at VARCHAR(64) NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            """
        )
    for sql_file in sql_files:
        if sql_file.name.startswith("0005_"):
            continue
        for stmt in split_sql_statements(sql_file.read_text(encoding="utf-8")):
            conn.execute(stmt)
        conn.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
            (sql_file.stem, "2026-10-01T00:00:00+00:00"),
        )

    conn.execute(
        "INSERT INTO users (user_id, username, email, display_name, password_hash, "
        "platform_uids_json, created_at, is_instance_admin, is_disabled, email_verified_at, plan_tier) "
        "VALUES ('u_leg', 'legacy_user', 'legacy@example.com', 'Legacy', 'h', '{}', "
        "'2026-10-01T00:00:00+00:00', 1, 0, NULL, 'pro')"
    )
    conn.execute(
        "INSERT INTO user_preferences (user_id) VALUES ('u_leg')"
    )
    conn.execute(
        "INSERT INTO scopes (scope_id, parent_scope_id, name, liaison_user_id, extensions_json, created_at) "
        "VALUES ('sc_leg', NULL, 'Legacy Scope', 'u_leg', '{}', '2026-10-01T00:00:00+00:00')"
    )
    conn.execute(
        "INSERT INTO scope_members (scope_id, user_id, display_name, unique_aliases_json, status, role) "
        "VALUES ('sc_leg', 'u_leg', 'Legacy', '[]', 'ACTIVE', 'OWNER')"
    )
    conn.execute(
        "INSERT INTO scope_invites (invite_code_hash, scope_id, created_by, shadow_user_id, "
        "expires_at, accepted_by_user_id, accepted_at) "
        "VALUES ('hash_legacy_0123456789abcdef', 'sc_leg', 'u_leg', NULL, "
        "'2026-12-31T00:00:00+00:00', NULL, NULL)"
    )
    conn.execute(
        "INSERT INTO api_tokens (token_id, token_type, user_id, name, token_prefix, token_hash, "
        "permissions_json, created_at, revoked_at) "
        "VALUES ('tok_leg_bot', 'bot', 'u_leg', 'OldBot', 'oc_bot_old', 'th_old_bot', '[]', "
        "'2026-10-01T00:00:00+00:00', NULL)"
    )
    conn.execute(
        "INSERT INTO tasks (task_id, scope_id, creator_id, assignee_id, state, title, checklist_json, "
        "locked_fields_json, pending_diff_json, source_spans_json, missing_slots_json, "
        "external_refs_json, extensions_json, created_at, updated_at) "
        "VALUES ('t_leg', 'sc_leg', 'u_leg', 'u_leg', 'READY', 'Legacy Task', '[]', "
        "'[]', '[]', '[]', '[]', '{}', '{}', '2026-10-01T00:00:00+00:00', '2026-10-01T00:00:00+00:00')"
    )
    conn.execute(
        "INSERT INTO task_attachments (attachment_id, task_id, scope_id, uploader_id, filename, "
        "content_type, size_bytes, sha256, storage_backend, object_key, created_at) "
        "VALUES ('att_leg', 't_leg', 'sc_leg', 'u_leg', 'old.txt', 'text/plain', 12, "
        "'sha_leg', 'local', 'tasks/sc_leg/att_leg', '2026-10-01T00:00:00+00:00')"
    )
    conn.execute(
        "INSERT INTO ai_usage_daily (user_id, usage_date, call_count, updated_at) "
        "VALUES ('u_leg', '2026-10-01', 7, '2026-10-01T12:00:00+00:00')"
    )
    conn.execute(
        "INSERT INTO webhook_subscriptions (webhook_id, scope_id, url, secret_encrypted, events_json, "
        "created_by, active, created_at) "
        "VALUES ('wh_leg', 'sc_leg', 'https://example.com/hook', 'enc', '[\"*\"]', 'u_leg', 1, "
        "'2026-10-01T00:00:00+00:00')"
    )
    conn.execute(
        "INSERT INTO webhook_deliveries (delivery_id, webhook_id, event_id, event_uid, status, "
        "payload_json, created_at, updated_at) VALUES "
        "('dlv_1', 'wh_leg', 1, 'evt_dup', 'pending', '{}', '2026-10-01T00:00:00+00:00', '2026-10-01T00:00:00+00:00'), "
        "('dlv_2', 'wh_leg', 1, 'evt_dup', 'pending', '{}', '2026-10-01T00:00:01+00:00', '2026-10-01T00:00:01+00:00')"
    )
    conn.commit()


def _assert_upgraded_core_v040(conn: Any) -> None:
    vers = {str(r["version"]) for r in conn.execute("SELECT version FROM schema_migrations").fetchall()}
    assert "0005_v040_orgs_privacy_bots_resources" in vers

    prefs = conn.execute(
        "SELECT search_visibility, direct_add_policy FROM user_preferences WHERE user_id = 'u_leg'"
    ).fetchone()
    assert prefs is not None
    assert prefs["search_visibility"] == "exact_username"
    assert prefs["direct_add_policy"] == "confirm_always"

    inv = conn.execute("SELECT invite_id, invite_kind, status FROM scope_invites").fetchone()
    assert inv is not None
    assert str(inv["invite_id"]).startswith("inv_")
    assert inv["invite_kind"] == "link"

    bot = conn.execute("SELECT revoked_at FROM api_tokens WHERE token_id = 'tok_leg_bot'").fetchone()
    assert bot is not None
    assert bot["revoked_at"] is not None

    att = conn.execute(
        "SELECT resource_owner_type, resource_owner_id FROM task_attachments WHERE attachment_id = 'att_leg'"
    ).fetchone()
    assert att is not None
    assert att["resource_owner_type"] == "user"
    assert att["resource_owner_id"] == "u_leg"

    usage = conn.execute(
        "SELECT owner_type, owner_id, call_count FROM ai_usage_daily WHERE owner_id = 'u_leg'"
    ).fetchone()
    assert usage is not None
    assert usage["owner_type"] == "user"
    assert int(usage["call_count"]) == 7

    dlvs = conn.execute("SELECT delivery_id FROM webhook_deliveries WHERE event_uid = 'evt_dup'").fetchall()
    assert len(dlvs) == 1


@pytest.mark.live_db
def test_live_postgres_end_to_end(tmp_path: Path) -> None:
    pg_url = os.environ.get("ONCUE_TEST_POSTGRES_URL", "").strip()
    if not pg_url:
        pytest.skip("ONCUE_TEST_POSTGRES_URL is not set")
    _run_live_backend_smoke(pg_url, "postgresql", tmp_path)


@pytest.mark.live_db
def test_live_mysql_end_to_end(tmp_path: Path) -> None:
    my_url = os.environ.get("ONCUE_TEST_MYSQL_URL", "").strip()
    if not my_url:
        pytest.skip("ONCUE_TEST_MYSQL_URL is not set")
    _run_live_backend_smoke(my_url, "mysql", tmp_path)


@pytest.mark.live_db
def test_live_postgres_upgrade_v03x_to_v040() -> None:
    pg_url = os.environ.get("ONCUE_TEST_POSTGRES_UPGRADE_URL", "").strip()
    if not pg_url:
        pytest.skip("ONCUE_TEST_POSTGRES_UPGRADE_URL is not set")
    from oncue.infra.postgres.connection import open_postgres_connection
    from oncue.infra.postgres.migrator import apply_postgres_migrations

    raw = open_postgres_connection(pg_url)
    adapter = DBAPIConnectionAdapter(raw, paramstyle="pyformat")
    try:
        _seed_legacy_core_v03x(adapter, PostgreSQLDialect(), MIGRATIONS_ROOT / "postgres" / "migrations")
    finally:
        adapter.close()

    apply_postgres_migrations(pg_url)
    apply_postgres_migrations(pg_url)  # idempotency check

    raw2 = open_postgres_connection(pg_url)
    adapter2 = DBAPIConnectionAdapter(raw2, paramstyle="pyformat")
    try:
        _assert_upgraded_core_v040(adapter2)
    finally:
        adapter2.close()


@pytest.mark.live_db
def test_live_mysql_upgrade_v03x_to_v040() -> None:
    my_url = os.environ.get("ONCUE_TEST_MYSQL_UPGRADE_URL", "").strip()
    if not my_url:
        pytest.skip("ONCUE_TEST_MYSQL_UPGRADE_URL is not set")
    from oncue.infra.mysql.connection import open_mysql_connection
    from oncue.infra.mysql.migrator import apply_mysql_migrations

    raw = open_mysql_connection(my_url)
    adapter = DBAPIConnectionAdapter(raw, paramstyle="pyformat")
    try:
        _seed_legacy_core_v03x(adapter, MySQLDialect(), MIGRATIONS_ROOT / "mysql" / "migrations")
    finally:
        adapter.close()

    apply_mysql_migrations(my_url)
    apply_mysql_migrations(my_url)  # idempotency check

    raw2 = open_mysql_connection(my_url)
    adapter2 = DBAPIConnectionAdapter(raw2, paramstyle="pyformat")
    try:
        _assert_upgraded_core_v040(adapter2)
    finally:
        adapter2.close()


def test_uow_connection_context_rate_limit_peek_and_batch_repos(tmp_path: Path) -> None:
    from datetime import UTC, datetime

    from oncue.domain.errors import RateLimitedError
    from oncue.domain.models import MemberStatus, Scope, ScopeMember, User
    from oncue.infra.net_guard import SlidingWindowRateLimiter
    from oncue.infra.sql.uow import current_uow_connection
    from oncue.infra.sqlite.uow import SQLiteUnitOfWork

    db_path = tmp_path / "infra_helpers.db"
    apply_sqlite_migrations(db_path)

    assert current_uow_connection(db_path.resolve()) is None
    now = datetime.now(UTC)
    with SQLiteUnitOfWork(db_path) as uow:
        assert current_uow_connection(db_path.resolve()) is not None
        assert current_uow_connection(tmp_path / "other.db") is None

        u1 = User("u_1", "u1", None, "U1", None, created_at=now)
        u2 = User("u_2", "u2", None, "U2", None, created_at=now)
        u3 = User("u_3", "u3", None, "U3", None, created_at=now)
        for u in (u1, u2, u3):
            uow.users.save(u)

        uow.scopes.save_scope(Scope("personal/u_1", "私事", None, "u_1", created_at=now))
        uow.scopes.save_member(ScopeMember("personal/u_1", "u_1", "U1", [], MemberStatus.ACTIVE, role="OWNER"))
        uow.scopes.save_scope(Scope("sc_team1", "Team 1", None, "u_1", created_at=now))
        uow.scopes.save_member(ScopeMember("sc_team1", "u_1", "U1", [], MemberStatus.ACTIVE, role="OWNER"))
        uow.scopes.save_member(ScopeMember("sc_team1", "u_2", "U2", [], MemberStatus.ACTIVE, role="MEMBER"))
        uow.scopes.save_scope(Scope("sc_team2", "Team 2", None, "u_1", created_at=now))
        uow.scopes.save_member(ScopeMember("sc_team2", "u_1", "U1", [], MemberStatus.ACTIVE, role="OWNER"))
        uow.scopes.save_member(ScopeMember("sc_team2", "u_2", "U2", [], MemberStatus.ACTIVE, role="MEMBER"))
        uow.scopes.save_member(ScopeMember("sc_team2", "u_3", "U3", [], MemberStatus.ACTIVE, role="MEMBER"))
        uow.commit()

        batch = uow.users.get_by_ids(["u_1", "u_3", "u_1", "", "u_missing"])
        assert set(batch.keys()) == {"u_1", "u_3"}
        assert uow.scopes.max_member_count_for_owned_scopes("u_1") == 3
        assert uow.scopes.max_member_count_for_owned_scopes("u_3") == 0

    assert current_uow_connection(db_path.resolve()) is None

    limiter = SlidingWindowRateLimiter()
    assert limiter.is_limited("b", "k", limit=2) is None
    assert limiter._events == {}
    limiter.check_or_raise("b", "k", limit=2)
    limiter.check_or_raise("b", "k", limit=2)
    assert limiter.is_limited("b", "k", limit=2) is not None
    with pytest.raises(RateLimitedError):
        limiter.assert_not_limited("b", "k", limit=2)
