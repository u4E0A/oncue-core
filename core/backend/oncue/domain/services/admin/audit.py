"""Admin audit logging and broadcast event helpers."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from oncue.domain.models import AdminAuditLog, DomainEvent, User
from oncue.domain.ports import Clock, IdGenerator, UnitOfWork, UoWFactory


def append_audit_log(
    uow: UnitOfWork,
    id_gen: IdGenerator,
    clock: Clock,
    *,
    actor_user_id: str,
    actor_label: str,
    action: str,
    target_type: str,
    target_id: str | None,
    summary: str,
    meta: dict[str, Any] | None = None,
    now: datetime | None = None,
) -> None:
    uow.admin.append_audit_log(
        AdminAuditLog(
            log_id=id_gen.new_id("adm"),
            actor_user_id=actor_user_id,
            actor_label=actor_label,
            action=action,
            target_type=target_type,
            target_id=target_id,
            summary=summary,
            meta=meta or {},
            created_at=now or clock.now(),
        )
    )


def emit_broadcast_event_impl(
    uow_factory: UoWFactory,
    clock: Clock,
    id_gen: IdGenerator,
    actor: User | None,
    *,
    event_type: str,
    target_user_ids: tuple[str, ...] = ("*",),
    payload: dict[str, Any] | None = None,
) -> DomainEvent:
    now = clock.now()
    with uow_factory() as uow:
        ev = uow.events.append_event(
            event_uid=id_gen.new_id("evt"),
            event_type=event_type,
            occurred_at=now,
            scope_id=None,
            actor_id=actor.user_id if actor else None,
            target_user_ids=target_user_ids,
            payload=payload or {},
        )
        uow.commit()
        return ev


def record_backup_audit_impl(
    uow_factory: UoWFactory,
    clock: Clock,
    id_gen: IdGenerator,
    actor: User,
    *,
    filename: str,
    size_bytes: int,
) -> None:
    with uow_factory() as uow:
        append_audit_log(
            uow,
            id_gen,
            clock,
            actor_user_id=actor.user_id,
            actor_label=f"@{actor.username}",
            action="admin.backup_downloaded",
            target_type="database",
            target_id=filename,
            summary=f"下载 SQLite 在线热备份 {filename}（{size_bytes} 字节）",
            meta={"filename": filename, "size_bytes": size_bytes},
        )
        uow.commit()


def record_llm_test_audit_impl(
    uow_factory: UoWFactory,
    clock: Clock,
    id_gen: IdGenerator,
    actor: User,
    *,
    ok: bool,
    summary: str,
    meta: dict[str, Any] | None = None,
) -> None:
    with uow_factory() as uow:
        append_audit_log(
            uow,
            id_gen,
            clock,
            actor_user_id=actor.user_id,
            actor_label=f"@{actor.username}",
            action="settings.llm_tested" if ok else "settings.llm_test_failed",
            target_type="instance_settings",
            target_id="singleton",
            summary=summary,
            meta=meta or {},
        )
        uow.commit()


def record_audit_log_impl(
    uow_factory: UoWFactory,
    clock: Clock,
    id_gen: IdGenerator,
    actor: User,
    *,
    action: str,
    target_type: str,
    target_id: str | None,
    summary: str,
    meta: dict[str, Any] | None = None,
) -> None:
    now = clock.now()
    with uow_factory() as uow:
        append_audit_log(
            uow,
            id_gen,
            clock,
            actor_user_id=actor.user_id,
            actor_label=f"@{actor.username}",
            action=action,
            target_type=target_type,
            target_id=target_id,
            summary=summary,
            meta=meta or {},
            now=now,
        )
        uow.commit()


def list_audit_logs_impl(
    uow_factory: UoWFactory,
    *,
    action: str | None = None,
    query: str = "",
    limit: int = 50,
    offset: int = 0,
) -> tuple[list[AdminAuditLog], int]:
    with uow_factory() as uow:
        return uow.admin.list_audit_logs(action=action, query=query, limit=limit, offset=offset)
