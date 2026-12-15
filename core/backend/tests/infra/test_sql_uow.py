"""Integration tests for SQL repositories sharing a unit of work."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import get_type_hints

import pytest
from oncue.domain.models import User
from oncue.domain.ports import UnitOfWork
from oncue.infra.sql import uow as sql
from oncue.infra.sql.dialect import DBAPIConnectionAdapter, SQLiteDialect
from oncue.infra.sqlite import uow as sqlite
from oncue.infra.sqlite.migrator import apply_sqlite_migrations, open_sqlite_connection


def _save_user_and_event(uow: UnitOfWork, user: User, event_uid: str) -> None:
    uow.users.save(user)
    uow.events.append_event(
        event_uid=event_uid,
        event_type="user.updated",
        occurred_at=datetime(2026, 1, 1, tzinfo=UTC),
        scope_id=None,
        actor_id=user.user_id,
        target_user_ids=(user.user_id,),
        payload={"display_name": user.display_name},
    )


def test_user_and_event_share_commit_and_implicit_rollback(sqlite_uow_factory: Callable[[], UnitOfWork]) -> None:
    now = datetime(2026, 1, 1, tzinfo=UTC)
    user = User(
        user_id="u_1",
        username="alice",
        email="alice@example.com",
        display_name="Alice",
        password_hash="",
        created_at=now,
        email_verified_at=now,
        is_instance_admin=True,
        plan_tier="pro",
    )
    with sqlite_uow_factory() as uow:
        _save_user_and_event(uow, user, "committed")
        uow.commit()
        changed = replace(user, display_name="Pending change")
        _save_user_and_event(uow, changed, "pending")
        assert uow.admin.list_users_admin(query="alice") == ([changed], 1)
        assert len(uow.events.list_events_after(0)) == 2

    with sqlite_uow_factory() as uow:
        assert uow.users.get_by_id(user.user_id) == user
        assert uow.admin.list_users_admin(query="alice") == ([user], 1)
        assert [event.event_uid for event in uow.events.list_events_after(0)] == ["committed"]


def test_exception_rolls_back_all_repositories(sqlite_uow_factory: Callable[[], UnitOfWork]) -> None:
    user = User("u_1", "alice", None, "Alice", "", created_at=datetime(2026, 1, 1, tzinfo=UTC))
    with pytest.raises(RuntimeError, match="abort"), sqlite_uow_factory() as uow:
        _save_user_and_event(uow, user, "rolled_back")
        raise RuntimeError("abort")

    with sqlite_uow_factory() as uow:
        assert uow.users.get_by_id(user.user_id) is None
        assert uow.events.list_events_after(0) == []


def test_sqlite_opens_one_write_transaction_on_demand(tmp_path: Path) -> None:
    db_path = tmp_path / "transactions.db"
    apply_sqlite_migrations(db_path)
    statements: list[str] = []

    def connect() -> DBAPIConnectionAdapter:
        conn = open_sqlite_connection(db_path)
        conn.set_trace_callback(statements.append)
        return DBAPIConnectionAdapter(conn, paramstyle="qmark")

    with sql.SQLUnitOfWork(connect, SQLiteDialect()) as uow:
        uow.users.count_users()
        uow.commit()
        assert not any(stmt.startswith("BEGIN") for stmt in statements)
        user = User("u_1", "alice", None, "Alice", "", created_at=datetime(2026, 1, 1, tzinfo=UTC))
        _save_user_and_event(uow, user, "first")
        uow.rollback()
        _save_user_and_event(uow, user, "second")
        uow.commit()

    transactions = [stmt for stmt in statements if stmt.startswith(("BEGIN", "ROLLBACK", "COMMIT"))]
    assert transactions == ["BEGIN IMMEDIATE", "ROLLBACK", "BEGIN IMMEDIATE", "COMMIT"]


def test_sql_and_sqlite_repository_imports_remain_compatible(sqlite_uow_factory: Callable[[], UnitOfWork]) -> None:
    with sqlite_uow_factory() as uow:
        for name, member in vars(UnitOfWork).items():
            if isinstance(member, property):
                port = get_type_hints(member.fget)["return"]
                expected = getattr(sql, f"SQL{port.__name__}")
                assert getattr(sqlite, f"SQLite{port.__name__}") is expected
                assert isinstance(getattr(uow, name), expected)
