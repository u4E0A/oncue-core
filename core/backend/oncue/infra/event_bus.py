"""SQL outbox, asyncio SSE event broadcaster and webhook job enqueuer."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
from typing import Any

from oncue.domain.errors import RateLimitedError
from oncue.domain.i18n import t
from oncue.domain.models import DomainEvent, WebhookDelivery
from oncue.domain.ports import Clock, DomainEventHook, IdGenerator, UnitOfWork

_REPLAY_PAGE_SIZE = 200


@dataclass(eq=False)
class _Subscriber:
    queue: asyncio.Queue[DomainEvent]
    user_id: str | None
    scope_id: str | None


class HybridEventBus:
    def __init__(
        self,
        uow_factory: Callable[[], UnitOfWork],
        clock: Clock,
        id_gen: IdGenerator,
        hooks: list[DomainEventHook] | None = None,
        *,
        max_connections_per_user: int = 10,
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._hooks: list[DomainEventHook] = hooks or []
        self._max_connections_per_user = max(1, int(max_connections_per_user))
        self._subs: set[_Subscriber] = set()

    def ensure_connection_capacity(self, user_id: str | None) -> None:
        if not user_id:
            return
        active = sum(1 for sub in self._subs if sub.user_id == user_id)
        if active >= self._max_connections_per_user:
            raise RateLimitedError(
                t("error.sse_connection_limit"),
                meta={
                    "limit": self._max_connections_per_user,
                    "retry_after_seconds": 5,
                },
            )

    async def publish(self, events: list[DomainEvent]) -> None:
        if not events:
            return
        self._enqueue_webhook_deliveries(events)
        for ev in events:
            for sub in list(self._subs):
                if ev.matches_stream(user_id=sub.user_id, scope_id=sub.scope_id):
                    with suppress(asyncio.QueueFull):
                        sub.queue.put_nowait(ev)
            for hook in self._hooks:
                with suppress(Exception):
                    await hook.on_event(ev)

    @asynccontextmanager
    async def subscribe(
        self,
        *,
        user_id: str | None,
        scope_id: str | None,
        after_event_id: int | None = None,
    ) -> AsyncIterator[tuple[AsyncIterator[DomainEvent], asyncio.Queue[DomainEvent]]]:
        self.ensure_connection_capacity(user_id)
        q: asyncio.Queue[DomainEvent] = asyncio.Queue(maxsize=256)
        sub = _Subscriber(queue=q, user_id=user_id, scope_id=scope_id)
        # Start buffering live events before the first asynchronous database read.
        self._subs.add(sub)
        try:
            yield self._replay(sub, after_event_id), q
        finally:
            self._subs.discard(sub)

    def _read_page(self, cursor: int, scope_id: str | None) -> list[DomainEvent]:
        with self._uow_factory() as uow:
            return uow.events.list_events_after(cursor, scope_id=scope_id, limit=_REPLAY_PAGE_SIZE)

    async def _replay(self, sub: _Subscriber, cursor: int | None) -> AsyncIterator[DomainEvent]:
        while cursor is not None:
            page = await asyncio.to_thread(self._read_page, cursor, sub.scope_id)
            for event in page:
                if event.matches_stream(user_id=sub.user_id, scope_id=sub.scope_id):
                    yield event
            if len(page) < _REPLAY_PAGE_SIZE:
                return
            # Advance even if this entire page belonged to other recipients.
            cursor = page[-1].event_id

    def _enqueue_webhook_deliveries(self, events: list[DomainEvent]) -> None:
        now = self._clock.now()
        with self._uow_factory() as uow:
            all_subs = uow.webhooks.list_subscriptions(None)
            if not all_subs:
                return
            admin_cache: dict[str, bool] = {}
            member_cache: dict[tuple[str, str], bool] = {}

            def _is_admin(uid: str) -> bool:
                if uid not in admin_cache:
                    u = uow.users.get_by_id(uid)
                    admin_cache[uid] = bool(u is not None and u.is_instance_admin and not u.is_disabled)
                return admin_cache[uid]

            def _can_receive_unscoped_sub(creator_uid: str, ev: DomainEvent) -> bool:
                if _is_admin(creator_uid):
                    return True
                if ev.scope_id is not None:
                    key = (ev.scope_id, creator_uid)
                    if key not in member_cache:
                        member_cache[key] = uow.scopes.get_member(ev.scope_id, creator_uid) is not None
                    return member_cache[key]
                return creator_uid in ev.target_user_ids or ev.actor_id == creator_uid

            for ev in events:
                if ev.event_type in {"instance.settings_updated", "notification.created"}:
                    continue
                if ev.scope_id and ev.scope_id.startswith("personal/"):
                    continue
                for sub in all_subs:
                    if sub.scope_id is not None:
                        if sub.scope_id != ev.scope_id:
                            continue
                    elif not _can_receive_unscoped_sub(sub.created_by, ev):
                        continue
                    if "*" not in sub.events and ev.event_type not in sub.events:
                        continue
                    body: dict[str, Any] = {
                        "event_id": ev.event_id,
                        "event_uid": ev.event_uid,
                        "event_type": ev.event_type,
                        "schema_version": ev.schema_version,
                        "occurred_at": ev.occurred_at.isoformat(),
                        "scope_id": ev.scope_id,
                        "payload": ev.payload,
                    }
                    uow.webhooks.enqueue_delivery(
                        WebhookDelivery(
                            delivery_id=self._id_gen.new_id("whd"),
                            webhook_id=sub.webhook_id,
                            event_id=ev.event_id,
                            event_uid=ev.event_uid,
                            status="PENDING",
                            attempt_count=0,
                            next_retry_at=now,
                            last_status_code=None,
                            last_error=None,
                            payload_json=json.dumps(body, ensure_ascii=False, default=str),
                            created_at=now,
                            updated_at=now,
                        )
                    )
            uow.commit()
