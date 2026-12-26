"""SQL outbox, lookback+dedupe SSE event broadcaster, instant revocation, and webhook enqueuer."""

from __future__ import annotations

import asyncio
import json
from collections import deque
from collections.abc import AsyncIterator, Callable, Sequence
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, field
from typing import Any

from oncue.domain.errors import RateLimitedError
from oncue.domain.i18n import t
from oncue.domain.models import BotKind, DomainEvent, WebhookDelivery
from oncue.domain.ports import Clock, DomainEventHook, IdGenerator, UnitOfWork
from oncue.infra.coordination import CoordinationBackend

_REPLAY_PAGE_SIZE = 200
_LOOKBACK_WINDOW = 50
_MAX_SEEN_UIDS = 2000


@dataclass(eq=False)
class _Subscriber:
    queue: asyncio.Queue[DomainEvent]
    user_id: str | None
    token_id: str | None
    scope_id: str | None
    bot_kind: BotKind | None = None
    allowed_scope_ids: frozenset[str] | None = None
    closed: asyncio.Event = field(default_factory=asyncio.Event)
    seen_uids: deque[str] = field(default_factory=lambda: deque(maxlen=_MAX_SEEN_UIDS))
    seen_uid_set: set[str] = field(default_factory=set)

    def mark_seen(self, uid: str) -> bool:
        if uid in self.seen_uid_set:
            return False
        if len(self.seen_uids) >= _MAX_SEEN_UIDS:
            oldest = self.seen_uids.popleft()
            self.seen_uid_set.discard(oldest)
        self.seen_uids.append(uid)
        self.seen_uid_set.add(uid)
        return True

    def matches_event(self, ev: DomainEvent) -> bool:
        if self.closed.is_set():
            return False
        if self.bot_kind is not None:
            if self.allowed_scope_ids is None or not ev.scope_id or ev.scope_id not in self.allowed_scope_ids:
                return False
            if self.bot_kind != "personal" and ev.scope_id.startswith("personal/"):
                return False
        return ev.matches_stream(user_id=self.user_id, scope_id=self.scope_id)


class HybridEventBus:
    def __init__(
        self,
        uow_factory: Callable[[], UnitOfWork],
        clock: Clock,
        id_gen: IdGenerator,
        hooks: list[DomainEventHook] | None = None,
        *,
        max_connections_per_user: int = 10,
        coordination: CoordinationBackend | None = None,
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._hooks: list[DomainEventHook] = hooks or []
        self._max_connections_per_user = max(1, int(max_connections_per_user))
        self._coordination = coordination
        self._subs: set[_Subscriber] = set()
        self._last_polled_id: int = 0
        self._wake_seen_uids: deque[str] = deque(maxlen=_MAX_SEEN_UIDS)
        self._wake_seen_uid_set: set[str] = set()
        if self._coordination is not None:
            self._coordination.register_handlers(
                on_wake=self._on_remote_wake,
                on_revocation=self._on_remote_revocation,
            )

    def _mark_wake_seen(self, uid: str) -> bool:
        if uid in self._wake_seen_uid_set:
            return False
        if len(self._wake_seen_uids) >= _MAX_SEEN_UIDS:
            oldest = self._wake_seen_uids.popleft()
            self._wake_seen_uid_set.discard(oldest)
        self._wake_seen_uids.append(uid)
        self._wake_seen_uid_set.add(uid)
        return True

    def ensure_connection_capacity(self, user_id: str | None) -> None:
        if not user_id:
            return
        active = sum(1 for sub in self._subs if sub.user_id == user_id and not sub.closed.is_set())
        if active >= self._max_connections_per_user:
            raise RateLimitedError(
                t("error.sse_connection_limit"),
                meta={
                    "limit": self._max_connections_per_user,
                    "retry_after_seconds": 5,
                },
            )

    def _deliver_local(self, events: list[DomainEvent], *, wake_dedupe: bool = False) -> None:
        for ev in events:
            if ev.event_id > self._last_polled_id:
                self._last_polled_id = ev.event_id
            seen_before = not self._mark_wake_seen(ev.event_uid)
            if wake_dedupe and seen_before:
                continue
            for sub in list(self._subs):
                if sub.matches_event(ev):
                    with suppress(asyncio.QueueFull):
                        sub.queue.put_nowait(ev)

    async def _on_remote_wake(self, scope_id: str | None) -> None:
        """Fetch newly committed SQL events on wake signal. Never re-enqueue webhooks or run hooks!"""
        lookback_cursor = max(0, self._last_polled_id - _LOOKBACK_WINDOW)
        page = await asyncio.to_thread(self._read_page, lookback_cursor, scope_id)
        if page:
            self._deliver_local(page, wake_dedupe=True)

    def _close_matching_local(
        self,
        *,
        user_id: str | None = None,
        token_id: str | None = None,
        scope_ids: Sequence[str] | None = None,
    ) -> int:
        scope_set = set(scope_ids) if scope_ids else None
        closed_count = 0
        for sub in list(self._subs):
            matched = (
                bool(token_id and sub.token_id == token_id)
                or bool(
                    user_id
                    and sub.user_id == user_id
                    and (scope_set is None or sub.scope_id is None or sub.scope_id in scope_set)
                )
                or bool(
                    not user_id
                    and not token_id
                    and scope_set is not None
                    and sub.scope_id in scope_set
                )
            )
            if matched and not sub.closed.is_set():
                sub.closed.set()
                closed_count += 1
        return closed_count

    async def _on_remote_revocation(self, payload: dict[str, Any]) -> None:
        self._close_matching_local(
            user_id=payload.get("user_id"),
            token_id=payload.get("token_id"),
            scope_ids=payload.get("scope_ids"),
        )

    async def revoke_connections(
        self,
        *,
        user_id: str | None = None,
        token_id: str | None = None,
        scope_ids: Sequence[str] | None = None,
    ) -> None:
        self._close_matching_local(user_id=user_id, token_id=token_id, scope_ids=scope_ids)
        if self._coordination is not None:
            await self._coordination.publish_revocation(
                user_id=user_id,
                token_id=token_id,
                scope_ids=scope_ids,
            )

    async def publish(self, events: list[DomainEvent]) -> None:
        if not events:
            return
        self._enqueue_webhook_deliveries(events)
        self._deliver_local(events)
        for ev in events:
            for hook in self._hooks:
                with suppress(Exception):
                    await hook.on_event(ev)
        if self._coordination is not None:
            await self._coordination.publish_wake(None)

    @asynccontextmanager
    async def subscribe(
        self,
        *,
        user_id: str | None,
        scope_id: str | None,
        after_event_id: int | None = None,
        token_id: str | None = None,
        bot_kind: BotKind | None = None,
        allowed_scope_ids: frozenset[str] | None = None,
    ) -> AsyncIterator[tuple[AsyncIterator[DomainEvent], asyncio.Queue[DomainEvent]]]:
        async with self.subscribe_stream(
            user_id=user_id,
            scope_id=scope_id,
            after_event_id=after_event_id,
            token_id=token_id,
            bot_kind=bot_kind,
            allowed_scope_ids=allowed_scope_ids,
        ) as (backlog, queue, _closed, _mark_seen):
            yield backlog, queue

    @asynccontextmanager
    async def subscribe_stream(
        self,
        *,
        user_id: str | None,
        scope_id: str | None,
        after_event_id: int | None = None,
        token_id: str | None = None,
        bot_kind: BotKind | None = None,
        allowed_scope_ids: frozenset[str] | None = None,
    ) -> AsyncIterator[
        tuple[AsyncIterator[DomainEvent], asyncio.Queue[DomainEvent], asyncio.Event, Callable[[str], bool]]
    ]:
        self.ensure_connection_capacity(user_id)
        q: asyncio.Queue[DomainEvent] = asyncio.Queue(maxsize=256)
        sub = _Subscriber(
            queue=q,
            user_id=user_id,
            token_id=token_id,
            scope_id=scope_id,
            bot_kind=bot_kind,
            allowed_scope_ids=allowed_scope_ids,
        )
        self._subs.add(sub)
        try:
            yield self._replay(sub, after_event_id), q, sub.closed, sub.mark_seen
        finally:
            sub.closed.set()
            self._subs.discard(sub)

    def _read_page(self, cursor: int, scope_id: str | None) -> list[DomainEvent]:
        with self._uow_factory() as uow:
            return uow.events.list_events_after(cursor, scope_id=scope_id, limit=_REPLAY_PAGE_SIZE)

    async def _replay(self, sub: _Subscriber, cursor: int | None) -> AsyncIterator[DomainEvent]:
        if cursor is None:
            return
        # Short lookback window + event_uid deduplication guards late-committing transactions,
        # while skipping event_id <= cursor so explicit reconnects never re-emit acknowledged IDs.
        scan_cursor = max(0, cursor - _LOOKBACK_WINDOW)
        while not sub.closed.is_set():
            page = await asyncio.to_thread(self._read_page, scan_cursor, sub.scope_id)
            for event in page:
                if sub.closed.is_set():
                    return
                if event.event_id <= cursor:
                    continue
                if sub.matches_event(event) and sub.mark_seen(event.event_uid):
                    yield event
            if len(page) < _REPLAY_PAGE_SIZE:
                return
            scan_cursor = page[-1].event_id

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
                    # UNIQUE(webhook_id, event_uid) + INSERT IGNORE guarantees at-most-once enqueue.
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
