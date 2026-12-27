"""SQL outbox, gap-aware SSE event broadcaster, shared slot limits, instant revocation, and webhook enqueuer."""

from __future__ import annotations

import asyncio
import json
import logging
import time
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

logger = logging.getLogger(__name__)

_REPLAY_PAGE_SIZE = 200
_LOOKBACK_WINDOW = 50
_MAX_SEEN_UIDS = 2000
_MAX_OPEN_GAPS = 64
_GAP_EXPIRE_SECONDS = 60.0
_SSE_SLOT_TTL_SECONDS = 60
_SSE_SLOT_RENEW_INTERVAL_SECONDS = 20.0
_MAX_CONSECUTIVE_OVERFLOWS = 5


@dataclass(frozen=True, slots=True)
class ReplayCursor:
    """Gap-aware SSE cursor emitting plain int when contiguous or `<safe_id>:<csv>` during gaps."""

    safe_id: int
    ack_ids: frozenset[int] = field(default_factory=frozenset)

    def format(self) -> str:
        if not self.ack_ids:
            return str(self.safe_id)
        return f"{self.safe_id}:{','.join(str(i) for i in sorted(self.ack_ids))}"


def parse_replay_cursor(raw: str | int | None) -> ReplayCursor | None:
    if raw is None:
        return None
    if isinstance(raw, int):
        return ReplayCursor(safe_id=max(0, raw))
    cleaned = raw.strip()
    if not cleaned:
        return None
    if ":" not in cleaned:
        if not cleaned.isdigit():
            return None
        return ReplayCursor(safe_id=int(cleaned))
    safe_part, ack_part = cleaned.split(":", 1)
    if not safe_part.isdigit():
        return None
    safe_id = int(safe_part)
    acks: list[int] = []
    for piece in ack_part.split(","):
        p = piece.strip()
        if not p:
            continue
        if not p.isdigit():
            return None
        val = int(p)
        if val > safe_id:
            acks.append(val)
    if len(acks) > _MAX_OPEN_GAPS:
        acks = sorted(set(acks))[-_MAX_OPEN_GAPS:]
    return ReplayCursor(safe_id=safe_id, ack_ids=frozenset(acks))


@dataclass(eq=False)
class _Subscriber:
    queue: asyncio.Queue[DomainEvent]
    user_id: str | None
    token_id: str | None
    scope_id: str | None
    session_id: str | None = None
    principal_type: str = "user"
    bot_kind: BotKind | None = None
    allowed_scope_ids: frozenset[str] | None = None
    readable_scope_ids: frozenset[str] | None = None
    closed: asyncio.Event = field(default_factory=asyncio.Event)
    resync_event: asyncio.Event = field(default_factory=asyncio.Event)
    resync_from_id: int | None = None
    consecutive_overflows: int = 0
    seen_uids: deque[str] = field(default_factory=lambda: deque(maxlen=_MAX_SEEN_UIDS))
    seen_uid_set: set[str] = field(default_factory=set)
    safe_id: int | None = None
    delivered_above: set[int] = field(default_factory=set)
    committed_above: set[int] = field(default_factory=set)
    gap_first_seen: dict[int, float] = field(default_factory=dict)

    def mark_seen(self, uid: str) -> bool:
        if uid in self.seen_uid_set:
            return False
        if len(self.seen_uids) >= _MAX_SEEN_UIDS:
            oldest = self.seen_uids.popleft()
            self.seen_uid_set.discard(oldest)
        self.seen_uids.append(uid)
        self.seen_uid_set.add(uid)
        return True

    def init_cursor(self, cursor: ReplayCursor | None) -> None:
        if cursor is None:
            return
        self.safe_id = cursor.safe_id
        self.delivered_above = set(cursor.ack_ids)
        self.committed_above = set(cursor.ack_ids)

    def update_access(
        self,
        *,
        allowed_scope_ids: frozenset[str] | None,
        readable_scope_ids: frozenset[str] | None,
    ) -> None:
        self.allowed_scope_ids = allowed_scope_ids
        self.readable_scope_ids = readable_scope_ids

    def request_resync(self, event_id: int) -> None:
        candidate = max(0, event_id - 1)
        if self.resync_from_id is None or candidate < self.resync_from_id:
            self.resync_from_id = candidate
        self.resync_event.set()

    def consume_resync_from_id(self) -> int | None:
        val = self.resync_from_id
        self.resync_from_id = None
        self.resync_event.clear()
        return val

    def advance_cursor_for_event(
        self,
        event_id: int,
        *,
        known_committed_ids: set[int] | None = None,
        track_gaps: bool = True,
    ) -> str:
        now = time.monotonic()
        if self.safe_id is None:
            self.safe_id = event_id
            return str(self.safe_id)

        if event_id <= self.safe_id:
            self.gap_first_seen.pop(event_id, None)
        else:
            if not track_gaps:
                self.safe_id = event_id
                self.delivered_above.clear()
                self.committed_above.clear()
                self.gap_first_seen.clear()
                return str(self.safe_id)

            self.delivered_above.add(event_id)
            self.committed_above.add(event_id)
            self.gap_first_seen.pop(event_id, None)
            span = event_id - self.safe_id
            if span > 1 and span <= _MAX_OPEN_GAPS * 4:
                for missing_id in range(self.safe_id + 1, event_id):
                    if missing_id in self.committed_above or missing_id in self.delivered_above:
                        continue
                    if known_committed_ids is not None and missing_id in known_committed_ids:
                        self.committed_above.add(missing_id)
                        continue
                    self.gap_first_seen.setdefault(missing_id, now)
            elif span > _MAX_OPEN_GAPS * 4:
                # Very large jump: avoid tracking unbounded holes; advance safely.
                self.safe_id = event_id
                self.delivered_above.clear()
                self.committed_above.clear()
                self.gap_first_seen.clear()

            # Expire stale gaps (e.g. rolled-back transactions) and cap open gap set.
            expired = [gid for gid, ts in self.gap_first_seen.items() if now - ts >= _GAP_EXPIRE_SECONDS]
            for gid in expired:
                self.gap_first_seen.pop(gid, None)
                self.committed_above.add(gid)
            while len(self.gap_first_seen) > _MAX_OPEN_GAPS:
                oldest_gid = min(self.gap_first_seen)
                self.gap_first_seen.pop(oldest_gid, None)
                self.committed_above.add(oldest_gid)

            # Collapse contiguous committed prefix (both delivered and other-scope committed IDs) into safe_id.
            while (self.safe_id + 1) in self.committed_above or (self.safe_id + 1) in self.delivered_above:
                self.safe_id += 1
                self.committed_above.discard(self.safe_id)
                self.delivered_above.discard(self.safe_id)
                self.gap_first_seen.pop(self.safe_id, None)

            if not self.gap_first_seen:
                max_seen = max(
                    max(self.delivered_above, default=self.safe_id),
                    max(self.committed_above, default=self.safe_id),
                )
                self.safe_id = max_seen
                self.delivered_above.clear()
                self.committed_above.clear()

        if not self.gap_first_seen:
            return str(self.safe_id)
        min_gap = min(self.gap_first_seen)
        if min_gap <= self.safe_id:
            self.gap_first_seen = {g: t for g, t in self.gap_first_seen.items() if g > self.safe_id}
            if not self.gap_first_seen:
                return str(self.safe_id)
            min_gap = min(self.gap_first_seen)
        relevant_acks = {i for i in self.delivered_above if i > self.safe_id and i > min_gap}
        return ReplayCursor(safe_id=self.safe_id, ack_ids=frozenset(relevant_acks)).format()

    def matches_event(self, ev: DomainEvent) -> bool:
        if self.closed.is_set():
            return False
        if self.bot_kind is not None:
            if self.allowed_scope_ids is None or not ev.scope_id or ev.scope_id not in self.allowed_scope_ids:
                return False
            if self.readable_scope_ids is not None and ev.scope_id not in self.readable_scope_ids:
                return False
            if self.bot_kind != "personal" and ev.scope_id.startswith("personal/"):
                return False
        elif (
            self.principal_type == "pat"
            and self.allowed_scope_ids is not None
            and (not ev.scope_id or ev.scope_id not in self.allowed_scope_ids)
        ):
            return False
        if self.scope_id is None and self.readable_scope_ids is not None and ev.scope_id is not None:
            is_self_removal = (
                ev.event_type == "scope.member_removed" and ev.payload.get("user_id") == self.user_id
            )
            if not is_self_removal and ev.scope_id not in self.readable_scope_ids:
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
        self._polled_initialized: bool = False
        self._wake_lock = asyncio.Lock()
        self._wake_seen_uids: deque[str] = deque(maxlen=_MAX_SEEN_UIDS)
        self._wake_seen_uid_set: set[str] = set()
        self._known_committed_ids: deque[int] = deque(maxlen=_MAX_SEEN_UIDS)
        self._known_committed_id_set: set[int] = set()
        if self._coordination is not None:
            self._coordination.register_handlers(
                on_wake=self._on_remote_wake,
                on_revocation=self._on_remote_revocation,
            )

    def _record_committed_id(self, event_id: int) -> None:
        if event_id in self._known_committed_id_set:
            return
        if len(self._known_committed_ids) >= _MAX_SEEN_UIDS:
            oldest = self._known_committed_ids.popleft()
            self._known_committed_id_set.discard(oldest)
        self._known_committed_ids.append(event_id)
        self._known_committed_id_set.add(event_id)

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

    def reserve_connection_slot(self, user_id: str | None) -> str | None:
        if not user_id:
            return None
        if self._coordination is None:
            self.ensure_connection_capacity(user_id)
            return None
        holder_id = self._id_gen.new_id("sse")
        ok = self._coordination.acquire_slot(
            "sse_connections",
            user_id,
            holder_id=holder_id,
            limit=self._max_connections_per_user,
            ttl_seconds=_SSE_SLOT_TTL_SECONDS,
        )
        if not ok:
            raise RateLimitedError(
                t("error.sse_connection_limit"),
                meta={
                    "limit": self._max_connections_per_user,
                    "retry_after_seconds": 5,
                },
            )
        return holder_id

    def release_connection_slot(self, user_id: str | None, holder_id: str | None) -> None:
        if not user_id or not holder_id or self._coordination is None:
            return
        self._coordination.release_slot("sse_connections", user_id, holder_id=holder_id)

    async def _renew_slot_loop(self, user_id: str, holder_id: str, closed: asyncio.Event) -> None:
        assert self._coordination is not None
        while not closed.is_set():
            try:
                await asyncio.wait_for(closed.wait(), timeout=_SSE_SLOT_RENEW_INTERVAL_SECONDS)
                return
            except TimeoutError:
                try:
                    ok = await asyncio.to_thread(
                        self._coordination.renew_slot,
                        "sse_connections",
                        user_id,
                        holder_id=holder_id,
                        ttl_seconds=_SSE_SLOT_TTL_SECONDS,
                    )
                    if not ok:
                        closed.set()
                        return
                except Exception:
                    logger.warning("Failed to renew SSE slot for user %s", user_id, exc_info=True)
                    closed.set()
                    return

    def _deliver_local(self, events: list[DomainEvent], *, wake_dedupe: bool = False) -> None:
        for ev in events:
            self._record_committed_id(ev.event_id)
            if ev.event_id > self._last_polled_id:
                self._last_polled_id = ev.event_id
            seen_before = not self._mark_wake_seen(ev.event_uid)
            if wake_dedupe and seen_before:
                continue
            for sub in list(self._subs):
                if sub.matches_event(ev):
                    try:
                        sub.queue.put_nowait(ev)
                    except asyncio.QueueFull:
                        sub.request_resync(ev.event_id)

    def _seed_cold_start_if_needed(self) -> None:
        if self._polled_initialized:
            return
        latest = self._read_latest_events(limit=_LOOKBACK_WINDOW)
        if latest:
            self._last_polled_id = max(ev.event_id for ev in latest)
            for ev in latest:
                self._record_committed_id(ev.event_id)
                self._mark_wake_seen(ev.event_uid)
        self._polled_initialized = True

    async def _on_remote_wake(self, scope_id: str | None) -> None:
        """Drain all newly committed SQL events globally on wake signal (never re-enqueue webhooks)."""
        del scope_id
        async with self._wake_lock:
            if not self._polled_initialized:
                await asyncio.to_thread(self._seed_cold_start_if_needed)
            scan_cursor = max(0, self._last_polled_id - _LOOKBACK_WINDOW)
            while True:
                page = await asyncio.to_thread(self._read_page, scan_cursor, None)
                if not page:
                    break
                self._deliver_local(page, wake_dedupe=True)
                if len(page) < _REPLAY_PAGE_SIZE:
                    break
                scan_cursor = page[-1].event_id

    def _close_matching_local(
        self,
        *,
        user_id: str | None = None,
        token_id: str | None = None,
        session_id: str | None = None,
        exclude_session_id: str | None = None,
        scope_ids: Sequence[str] | None = None,
    ) -> int:
        scope_set = set(scope_ids) if scope_ids else None
        closed_count = 0
        for sub in list(self._subs):
            if exclude_session_id and sub.session_id == exclude_session_id:
                continue
            matched = (
                bool(token_id and sub.token_id == token_id)
                or bool(session_id and sub.session_id == session_id and (not user_id or sub.user_id == user_id))
                or bool(
                    user_id
                    and not session_id
                    and sub.user_id == user_id
                    and (scope_set is None or sub.scope_id is None or sub.scope_id in scope_set)
                )
                or bool(
                    not user_id
                    and not token_id
                    and not session_id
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
            session_id=payload.get("session_id"),
            exclude_session_id=payload.get("exclude_session_id"),
            scope_ids=payload.get("scope_ids"),
        )

    async def revoke_connections(
        self,
        *,
        user_id: str | None = None,
        token_id: str | None = None,
        session_id: str | None = None,
        exclude_session_id: str | None = None,
        scope_ids: Sequence[str] | None = None,
    ) -> None:
        self._close_matching_local(
            user_id=user_id,
            token_id=token_id,
            session_id=session_id,
            exclude_session_id=exclude_session_id,
            scope_ids=scope_ids,
        )
        if self._coordination is not None:
            await self._coordination.publish_revocation(
                user_id=user_id,
                token_id=token_id,
                session_id=session_id,
                exclude_session_id=exclude_session_id,
                scope_ids=scope_ids,
            )

    async def publish(self, events: list[DomainEvent]) -> None:
        if not events:
            return
        self._polled_initialized = True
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
        after_event_id: int | str | None = None,
        token_id: str | None = None,
        session_id: str | None = None,
        principal_type: str = "user",
        bot_kind: BotKind | None = None,
        allowed_scope_ids: frozenset[str] | None = None,
        readable_scope_ids: frozenset[str] | None = None,
    ) -> AsyncIterator[tuple[AsyncIterator[DomainEvent], asyncio.Queue[DomainEvent]]]:
        async with self.subscribe_stream(
            user_id=user_id,
            scope_id=scope_id,
            after_event_id=after_event_id,
            token_id=token_id,
            session_id=session_id,
            principal_type=principal_type,
            bot_kind=bot_kind,
            allowed_scope_ids=allowed_scope_ids,
            readable_scope_ids=readable_scope_ids,
        ) as (backlog, queue, _closed, _mark_seen):
            yield backlog, queue

    @asynccontextmanager
    async def subscribe_stream(
        self,
        *,
        user_id: str | None,
        scope_id: str | None,
        after_event_id: int | str | None = None,
        token_id: str | None = None,
        session_id: str | None = None,
        principal_type: str = "user",
        bot_kind: BotKind | None = None,
        allowed_scope_ids: frozenset[str] | None = None,
        readable_scope_ids: frozenset[str] | None = None,
        reserved_slot_id: str | None = None,
    ) -> AsyncIterator[
        tuple[AsyncIterator[DomainEvent], asyncio.Queue[DomainEvent], asyncio.Event, Callable[[str], bool]]
    ]:
        async with self.subscribe_managed(
            user_id=user_id,
            scope_id=scope_id,
            after_event_id=after_event_id,
            token_id=token_id,
            session_id=session_id,
            principal_type=principal_type,
            bot_kind=bot_kind,
            allowed_scope_ids=allowed_scope_ids,
            readable_scope_ids=readable_scope_ids,
            reserved_slot_id=reserved_slot_id,
        ) as (backlog, sub):
            yield backlog, sub.queue, sub.closed, sub.mark_seen

    @asynccontextmanager
    async def subscribe_managed(
        self,
        *,
        user_id: str | None,
        scope_id: str | None,
        after_event_id: int | str | None = None,
        token_id: str | None = None,
        session_id: str | None = None,
        principal_type: str = "user",
        bot_kind: BotKind | None = None,
        allowed_scope_ids: frozenset[str] | None = None,
        readable_scope_ids: frozenset[str] | None = None,
        reserved_slot_id: str | None = None,
    ) -> AsyncIterator[tuple[AsyncIterator[DomainEvent], _Subscriber]]:
        slot_id = reserved_slot_id if reserved_slot_id is not None else self.reserve_connection_slot(user_id)
        parsed_cursor = parse_replay_cursor(after_event_id)
        q: asyncio.Queue[DomainEvent] = asyncio.Queue(maxsize=256)
        sub = _Subscriber(
            queue=q,
            user_id=user_id,
            token_id=token_id,
            scope_id=scope_id,
            session_id=session_id,
            principal_type=principal_type,
            bot_kind=bot_kind,
            allowed_scope_ids=allowed_scope_ids,
            readable_scope_ids=readable_scope_ids,
        )
        sub.init_cursor(parsed_cursor)
        if not self._polled_initialized:
            await asyncio.to_thread(self._seed_cold_start_if_needed)
        self._subs.add(sub)
        renew_task: asyncio.Task[None] | None = None
        if user_id and slot_id and self._coordination is not None:
            renew_task = asyncio.create_task(self._renew_slot_loop(user_id, slot_id, sub.closed))
        try:
            yield self._replay(sub, parsed_cursor), sub
        finally:
            sub.closed.set()
            self._subs.discard(sub)
            if renew_task is not None:
                renew_task.cancel()
                with suppress(asyncio.CancelledError):
                    await renew_task
            if slot_id is not None:
                self.release_connection_slot(user_id, slot_id)

    def _load_existing_ids_between(self, low_exclusive: int, high_exclusive: int) -> set[int]:
        with self._uow_factory() as uow:
            return uow.events.list_existing_event_ids_between(low_exclusive, high_exclusive)

    def format_event_cursor(self, sub: _Subscriber, ev: DomainEvent) -> str:
        if sub.safe_id is not None and ev.event_id > sub.safe_id + 1:
            low = max(sub.safe_id, ev.event_id - _LOOKBACK_WINDOW - 1)
            missing_from_cache = any(
                eid not in self._known_committed_id_set
                and eid not in sub.committed_above
                and eid not in sub.delivered_above
                for eid in range(low + 1, ev.event_id)
            )
            if missing_from_cache:
                for eid in self._load_existing_ids_between(low, ev.event_id):
                    self._record_committed_id(eid)
        return sub.advance_cursor_for_event(
            ev.event_id,
            known_committed_ids=self._known_committed_id_set,
            track_gaps=True,
        )

    async def resync_from_sql(self, sub: _Subscriber, from_id: int) -> AsyncIterator[DomainEvent]:
        scan_cursor = max(0, from_id)
        while not sub.closed.is_set():
            page = await asyncio.to_thread(self._read_page, scan_cursor, sub.scope_id)
            for ev in page:
                if sub.closed.is_set():
                    return
                self._record_committed_id(ev.event_id)
                if sub.matches_event(ev) and sub.mark_seen(ev.event_uid):
                    yield ev
            if len(page) < _REPLAY_PAGE_SIZE:
                return
            scan_cursor = page[-1].event_id

    def _read_page(self, cursor: int, scope_id: str | None) -> list[DomainEvent]:
        with self._uow_factory() as uow:
            return uow.events.list_events_after(cursor, scope_id=scope_id, limit=_REPLAY_PAGE_SIZE)

    def _read_latest_events(self, *, limit: int = _LOOKBACK_WINDOW) -> list[DomainEvent]:
        with self._uow_factory() as uow:
            return uow.events.get_latest_events(limit=limit)

    async def _replay(self, sub: _Subscriber, cursor: ReplayCursor | None) -> AsyncIterator[DomainEvent]:
        if cursor is None:
            return
        scan_cursor = cursor.safe_id
        # On bare integer reconnect without open gaps, scan forward cleanly from safe_id.
        # When composite `safe_id:ack1,ack2` is supplied, every ID strictly > safe_id NOT in ack_ids is replayed.
        while not sub.closed.is_set():
            page = await asyncio.to_thread(self._read_page, scan_cursor, sub.scope_id)
            for event in page:
                if sub.closed.is_set():
                    return
                self._record_committed_id(event.event_id)
                if event.event_id <= cursor.safe_id:
                    continue
                if event.event_id in cursor.ack_ids:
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
