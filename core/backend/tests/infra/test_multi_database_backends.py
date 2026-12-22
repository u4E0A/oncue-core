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
    """Parse CREATE TABLE definitions into {table: [col, ...]} and {table: body_sql}."""
    tables: dict[str, list[str]] = {}
    bodies: dict[str, str] = {}
    pattern = re.compile(
        r"CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)\s*\(",
        re.IGNORECASE,
    )
    pos = 0
    while True:
        match = pattern.search(sql_text, pos)
        if not match:
            break
        tbl = match.group(1).lower()
        start = match.end()
        depth = 1
        i = start
        in_single = False
        while i < len(sql_text) and depth > 0:
            ch = sql_text[i]
            nxt = sql_text[i + 1] if i + 1 < len(sql_text) else ""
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
        body = sql_text[start : i - 1]
        bodies[tbl] = body
        cols: list[str] = []
        # Split top-level comma items inside CREATE TABLE (...)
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
        pos = i

    # Apply ALTER TABLE ... ADD [COLUMN] statements so incremental migrations stay in parity.
    alter_pattern = re.compile(
        r"ALTER\s+TABLE\s+([a-zA-Z0-9_]+)\s+ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)\s+([^;]+);",
        re.IGNORECASE,
    )
    for m_alt in alter_pattern.finditer(sql_text):
        tbl = m_alt.group(1).lower()
        col = m_alt.group(2).strip('"`').lower()
        col_def = m_alt.group(3).strip()
        if tbl in tables and col not in tables[tbl]:
            tables[tbl].append(col)
        if tbl in bodies:
            bodies[tbl] = f"{bodies[tbl]}\n{col} {col_def}"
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
    raw_sql = (
        "SELECT * FROM tasks WHERE title = ? "
        "AND note = 'keep ? and 100% ''literal''' -- comment ? % ignore\n"
        "AND score % 2 = ?"
    )
    translated = translate_qmark_placeholders(raw_sql)
    assert translated == (
        "SELECT * FROM tasks WHERE title = %s "
        "AND note = 'keep ? and 100% ''literal''' -- comment ? % ignore\n"
        "AND score %% 2 = %s"
    )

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
        translated = translate_qmark_placeholders(sql)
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
        usage = uow.admin.increment_daily_ai_usage("u_1", "2026-12-02", now)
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
        assert reg.status_code == 200
        tok = reg.json()["access_token"]
        headers = {"Authorization": f"Bearer {tok}"}

        created = client.post(
            "/api/v1/scopes/default/tasks",
            headers=headers,
            json={
                "title": "Verify Multi-DB",
                "checklist": ["Check task persistence"],
                "time_mode": "TBD",
            },
        )
        assert created.status_code == 200
        assert created.json()["task"]["title"] == "Verify Multi-DB"

        step_up = client.post(
            "/api/v1/admin/auth/step-up",
            headers=headers,
            json={"password": "Password123!"},
        )
        assert step_up.status_code == 200
        adm_hdrs = {**headers, "X-Admin-Token": step_up.json()["admin_token"]}

        ov = client.get("/api/v1/admin/overview", headers=adm_hdrs)
        assert ov.status_code == 200
        assert ov.json()["storage_backend"] == expected_backend
        assert ov.json()["stats"]["db_size_bytes"] > 0

        backup = client.get("/api/v1/admin/backup", headers=adm_hdrs)
        assert backup.status_code == 400
        assert backup.json()["code"] == "SQLITE_BACKUP_ONLY"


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
