"""Persistent Notification Center service for schedule, platform, and security alerts."""

from __future__ import annotations

from typing import Any

from oncue.domain.errors import NotFoundError, ValidationError
from oncue.domain.models import DomainEvent, NotificationCategory, User, UserNotification
from oncue.domain.ports import Clock, IdGenerator, UnitOfWork


class NotificationService:
    """Manages persistent per-user notification history and admin platform broadcasts."""

    def __init__(
        self,
        uow_factory: type[UnitOfWork] | object,
        clock: Clock,
        id_gen: IdGenerator,
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_gen = id_gen

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()  # type: ignore[operator, no-any-return]

    def list_notifications(
        self,
        user_id: str,
        *,
        category: NotificationCategory | None = None,
        unread_only: bool = False,
        limit: int = 30,
        offset: int = 0,
    ) -> tuple[list[UserNotification], int, int]:
        with self._uow() as uow:
            items, total = uow.notifications.list_user_notifications(
                user_id,
                category=category,
                unread_only=unread_only,
                limit=limit,
                offset=offset,
            )
            unread_count = uow.notifications.count_unread_user_notifications(user_id)
        return items, unread_count, total

    def mark_read(self, user_id: str, notif_id: str) -> int:
        now = self._clock.now()
        with self._uow() as uow:
            ok = uow.notifications.mark_user_notification_read(user_id, notif_id, now)
            if not ok:
                raise NotFoundError("未找到该通知消息。")
            unread = uow.notifications.count_unread_user_notifications(user_id)
            uow.commit()
        return unread

    def mark_all_read(
        self,
        user_id: str,
        *,
        category: NotificationCategory | None = None,
    ) -> tuple[int, int]:
        now = self._clock.now()
        with self._uow() as uow:
            updated = uow.notifications.mark_all_user_notifications_read(
                user_id, now, category=category
            )
            unread = uow.notifications.count_unread_user_notifications(user_id)
            uow.commit()
        return updated, unread

    def broadcast_platform_notification(
        self,
        actor: User,
        *,
        title: str,
        body: str,
        category: NotificationCategory = "platform",
        detail: dict[str, Any] | None = None,
    ) -> tuple[int, DomainEvent]:
        clean_title = title.strip()[:80]
        if not clean_title:
            raise ValidationError("通知标题不能为空。")
        clean_body = body.strip()[:1000]
        now = self._clock.now()
        payload_detail = {**(detail or {}), "sender": f"@{actor.username}"}

        with self._uow() as uow:
            active_users = [u for u in uow.users.list_all() if not u.is_disabled]
            records = [
                UserNotification(
                    notif_id=self._id_gen.new_id("unot"),
                    user_id=u.user_id,
                    category=category,
                    kind="PLATFORM_NOTICE",
                    title=clean_title,
                    body=clean_body,
                    detail=payload_detail,
                    action_type=None,
                    action_target_id=None,
                    created_at=now,
                )
                for u in active_users
            ]
            uow.notifications.create_user_notifications_bulk(records)

            from oncue.domain.models import AdminAuditLog  # local import keeps file lean

            uow.admin.append_audit_log(
                AdminAuditLog(
                    log_id=self._id_gen.new_id("adm"),
                    actor_user_id=actor.user_id,
                    actor_label=f"@{actor.username}",
                    action="admin.notification_broadcast",
                    target_type="user_notifications",
                    target_id=category,
                    summary=f"向 {len(records)} 位成员发送平台通知「{clean_title}」",
                    meta={"count": len(records), "category": category, "title": clean_title},
                    created_at=now,
                )
            )
            ev = uow.events.append_event(
                event_uid=self._id_gen.new_id("evt"),
                event_type="notification.created",
                occurred_at=now,
                scope_id=None,
                actor_id=actor.user_id,
                target_user_ids=("*",),
                payload={
                    "category": category,
                    "kind": "PLATFORM_NOTICE",
                    "title": clean_title,
                    "body": clean_body,
                },
            )
            uow.commit()
        return len(records), ev
