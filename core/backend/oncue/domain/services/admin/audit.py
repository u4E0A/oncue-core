"""Admin audit logging and broadcast event helpers."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from oncue.domain.i18n import t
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


def append_broadcast_event(
    uow: UnitOfWork,
    id_gen: IdGenerator,
    actor: User | None,
    *,
    event_type: str,
    now: datetime,
    target_user_ids: tuple[str, ...] = ("*",),
    payload: dict[str, Any] | None = None,
) -> DomainEvent:
    return uow.events.append_event(
        event_uid=id_gen.new_id("evt"),
        event_type=event_type,
        occurred_at=now,
        scope_id=None,
        actor_id=actor.user_id if actor else None,
        target_user_ids=target_user_ids,
        payload=payload or {},
    )


class AdminAuditMixin:
    """Audit logging and admin broadcast event methods mixed into AdminService."""

    _uow_factory: UoWFactory
    _clock: Clock
    _id_gen: IdGenerator

    def emit_broadcast_event(
        self,
        actor: User | None,
        *,
        event_type: str,
        target_user_ids: tuple[str, ...] = ("*",),
        payload: dict[str, Any] | None = None,
    ) -> DomainEvent:
        now = self._clock.now()
        with self._uow_factory() as uow:
            ev = append_broadcast_event(
                uow,
                self._id_gen,
                actor,
                event_type=event_type,
                now=now,
                target_user_ids=target_user_ids,
                payload=payload,
            )
            uow.commit()
            return ev

    def record_backup_audit(self, actor: User, *, filename: str, size_bytes: int) -> None:
        with self._uow_factory() as uow:
            loc = uow.admin.get_settings().default_locale
        self.record_audit_log(
            actor,
            action="admin.backup_downloaded",
            target_type="database",
            target_id=filename,
            summary=t("admin.backup_audit", locale=loc, filename=filename, size_bytes=size_bytes),
            meta={"filename": filename, "size_bytes": size_bytes},
        )

    def record_llm_test_audit(
        self,
        actor: User,
        *,
        ok: bool,
        summary: str | None = None,
        meta: dict[str, Any] | None = None,
    ) -> None:
        resolved_meta = meta or {}
        if summary is None:
            with self._uow_factory() as uow:
                loc = uow.admin.get_settings().default_locale
            if ok:
                summary_text = t(
                    "admin.llm_test_ok_audit",
                    locale=loc,
                    model=resolved_meta.get("model"),
                    latency_ms=resolved_meta.get("latency_ms"),
                )
            else:
                summary_text = t(
                    "admin.llm_test_fail_audit",
                    locale=loc,
                    error=resolved_meta.get("error", ""),
                )
        else:
            summary_text = summary
        self.record_audit_log(
            actor,
            action="settings.llm_tested" if ok else "settings.llm_test_failed",
            target_type="instance_settings",
            target_id="singleton",
            summary=summary_text,
            meta=resolved_meta,
        )

    def record_audit_log(
        self,
        actor: User,
        *,
        action: str,
        target_type: str,
        target_id: str | None,
        summary: str,
        meta: dict[str, Any] | None = None,
    ) -> None:
        """Append a standalone administrator audit log entry for extension actions."""
        now = self._clock.now()
        with self._uow_factory() as uow:
            append_audit_log(
                uow,
                self._id_gen,
                self._clock,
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

    def list_audit_logs(
        self,
        *,
        action: str | None = None,
        query: str = "",
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[AdminAuditLog], int]:
        with self._uow_factory() as uow:
            return uow.admin.list_audit_logs(action=action, query=query, limit=limit, offset=offset)
