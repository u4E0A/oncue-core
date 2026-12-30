"""SQL outbox, gap-aware SSE event broadcaster, shared slot limits, instant revocation, and webhook enqueuer."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import deque
from collections.abc import AsyncIterator, Callable, Iterable, Iterator, Sequence
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from oncue.domain.errors import RateLimitedError
from oncue.domain.i18n import t
from oncue.domain.models import BotKind, DomainEvent, WebhookDelivery
from oncue.domain.ports import Clock, DomainEventHook, IdGenerator, UnitOfWork
from oncue.infra.coordination import CoordinationBackend

logger = logging.getLogger(__name__)

_REPLAY_PAGE_SIZE = 200
_LOOKBACK_WINDOW = 50
_MAX_SCAN_WINDOW = 500
_MAX_TRACKED_GAP_SPAN = 2000
_WAKE_LOOKBACK_WINDOW = 200
_MAX_SEEN_UIDS = 2000
_MAX_OPEN_GAPS = 64
_GAP_EXPIRE_SECONDS = 60.0
_SSE_SLOT_TTL_SECONDS = 60
_SSE_SLOT_RENEW_INTERVAL_SECONDS = 20.0
_MAX_CONSECUTIVE_OVERFLOWS = 5


def _merge_ranges(ranges: Sequence[tuple[int, int]]) -> tuple[tuple[int, int], ...]:
    valid = sorted((lo, hi) for lo, hi in ranges if lo <= hi)
    if not valid:
        return ()
    merged: list[tuple[int, int]] = [valid[0]]
    for lo, hi in valid[1:]:
        prev_lo, prev_hi = merged[-1]
        if lo <= prev_hi + 1:
            if hi > prev_hi:
                merged[-1] = (prev_lo, hi)
        else:
            merged.append((lo, hi))
    return tuple(merged)


def _ranges_from_ids(ids: Iterable[int]) -> tuple[tuple[int, int], ...]:
    ordered = sorted(set(ids))
    if not ordered:
        return ()
    ranges: list[tuple[int, int]] = []
    start = prev = ordered[0]
    for val in ordered[1:]:
        if val == prev + 1:
            prev = val
        else:
            ranges.append((start, prev))
            start = prev = val
    ranges.append((start, prev))
    return tuple(ranges)


class _AckRangeView:
    """Compact membership and iteration view over merged inclusive ack ranges."""

    __slots__ = ("_ranges",)

    def __init__(self, ranges: tuple[tuple[int, int], ...]) -> None:
        self._ranges = ranges

    def __contains__(self, item: object) -> bool:
        if not isinstance(item, int):
            return False
        for lo, hi in self._ranges:
            if item < lo:
                return False
            if item <= hi:
                return True
        return False

    def __len__(self) -> int:
        return sum(hi - lo + 1 for lo, hi in self._ranges)

    def __iter__(self) -> Iterator[int]:
        for lo, hi in self._ranges:
            yield from range(lo, hi + 1)

    def __bool__(self) -> bool:
        return bool(self._ranges)

    def __repr__(self) -> str:
        return f"_AckRangeView({self._ranges!r})"


@dataclass(frozen=True, slots=True)
class ReplayCursor:
    """Gap-aware SSE cursor emitting plain int when contiguous or `<safe_id>:<ranges>` during gaps."""

    safe_id: int
    ack_ranges: tuple[tuple[int, int], ...] = ()

    @property
    def ack_ids(self) -> _AckRangeView:
        return _AckRangeView(self.ack_ranges)

    def format(self) -> str:
        if not self.ack_ranges:
            return str(self.safe_id)
        parts = [f"{lo}" if lo == hi else f"{lo}-{hi}" for lo, hi in self.ack_ranges]
        return f"{self.safe_id}:{','.join(parts)}"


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
    ranges: list[tuple[int, int]] = []
    for piece in ack_part.split(","):
        p = piece.strip()
        if not p:
            continue
        if "-" in p:
            bounds = p.split("-")
            if len(bounds) != 2 or not bounds[0].isdigit() or not bounds[1].isdigit():
                return None
            lo, hi = int(bounds[0]), int(bounds[1])
            if lo > hi:
                return None
        else:
            if not p.isdigit():
                return None
            lo = hi = int(p)
        if hi <= safe_id:
            continue
        lo = max(lo, safe_id + 1)
        ranges.append((lo, hi))
    merged = _merge_ranges(ranges)
    if len(merged) > _MAX_OPEN_GAPS + 1:
        merged = merged[-(_MAX_OPEN_GAPS + 1) :]
    return ReplayCursor(safe_id=safe_id, ack_ranges=merged)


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
    snapshot_resync_event: asyncio.Event = field(default_factory=asyncio.Event)
    resync_from_id: int | None = None
    consecutive_overflows: int = 0
    seen_uids: deque[str] = field(default_factory=lambda: deque(maxlen=_MAX_SEEN_UIDS))
    seen_uid_set: set[str] = field(default_factory=set)
    safe_id: int | None = None
    high_water_id: int = 0
    snapshot_resync_reason: str | None = None
    delivered_above: set[int] = field(default_factory=set)
    skipped_above: set[int] = field(default_factory=set)
    gap_first_seen: dict[int, float] = field(default_factory=dict)

    def _record_resync_reason(self, reason: str) -> None:
        if self.snapshot_resync_reason is None:
            self.snapshot_resync_reason = reason
        self.snapshot_resync_event.set()

    def consume_snapshot_resync_reason(self) -> str | None:
        reason = self.snapshot_resync_reason
        self.snapshot_resync_reason = None
        self.snapshot_resync_event.clear()
        return reason

    def expire_stale_gaps(self, latest_known_id: int) -> None:
        if not self.gap_first_seen or self.safe_id is None:
            return
        self._collapse_and_bound_gaps(max(latest_known_id, self.high_water_id), time.monotonic())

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
        now = time.monotonic()
        self.safe_id = cursor.safe_id
        self.high_water_id = cursor.safe_id
        self.snapshot_resync_reason = None
        self.delivered_above = set()
        self.skipped_above = set()
        self.gap_first_seen = {}
        if cursor.ack_ranges:
            max_ack = max(hi for _, hi in cursor.ack_ranges)
            self.high_water_id = max_ack
            effective_ranges = cursor.ack_ranges
            if max_ack - cursor.safe_id > _MAX_TRACKED_GAP_SPAN:
                self._record_resync_reason("gap_window_exceeded")
                new_floor = max_ack - _MAX_TRACKED_GAP_SPAN
                self.safe_id = new_floor
                effective_ranges = tuple(
                    (max(lo, new_floor + 1), hi) for lo, hi in cursor.ack_ranges if hi > new_floor
                )
            for lo, hi in effective_ranges:
                self.delivered_above.update(range(lo, hi + 1))
            missing_ids: list[int] = []
            prev_hi = self.safe_id
            for lo, hi in effective_ranges:
                if lo > prev_hi + 1:
                    missing_ids.extend(range(prev_hi + 1, lo))
                prev_hi = hi
            if len(missing_ids) > _MAX_OPEN_GAPS:
                self._record_resync_reason("gap_limit_exceeded")
                for dropped_gid in missing_ids[:-_MAX_OPEN_GAPS]:
                    self.skipped_above.add(dropped_gid)
                missing_ids = missing_ids[-_MAX_OPEN_GAPS:]
            for gid in missing_ids:
                self.gap_first_seen[gid] = now

    def init_fresh_cursor(self, latest_events: Sequence[DomainEvent], now_dt: datetime) -> None:
        """Seed a newly opened stream cursor while preserving recent uncommitted ID holes."""
        self.delivered_above.clear()
        self.skipped_above.clear()
        self.gap_first_seen.clear()
        self.snapshot_resync_reason = None
        if not latest_events:
            self.safe_id = 0
            self.high_water_id = 0
            return
        now_mono = time.monotonic()
        cutoff = now_dt - timedelta(seconds=_GAP_EXPIRE_SECONDS)
        ordered = sorted(latest_events, key=lambda e: e.event_id)
        latest_id = ordered[-1].event_id
        self.high_water_id = latest_id
        recent_ids: list[int] = []
        id_set = {e.event_id for e in ordered}
        for ev in reversed(ordered):
            if ev.occurred_at < cutoff:
                break
            recent_ids.append(ev.event_id)
        if not recent_ids:
            self.safe_id = latest_id
            return
        earliest_recent = min(recent_ids)
        window_floor = max(0, latest_id - _LOOKBACK_WINDOW)
        scan_start = max(window_floor, earliest_recent - 1) if earliest_recent > 1 else 0
        # Walk upward from scan_start to find the earliest missing ID among recent events.
        missing = [
            gid
            for gid in range(scan_start + 1, latest_id)
            if gid not in id_set
        ]
        if not missing:
            self.safe_id = latest_id
            return
        first_gap = missing[0]
        self.safe_id = first_gap - 1
        for gid in missing[:_MAX_OPEN_GAPS]:
            self.gap_first_seen[gid] = now_mono
        for eid in id_set:
            if eid > self.safe_id:
                self.delivered_above.add(eid)

    def _collapse_and_bound_gaps(self, event_id: int, now: float) -> None:
        if self.safe_id is None:
            return
        if event_id - self.safe_id > _MAX_TRACKED_GAP_SPAN + 1:
            new_floor = event_id - _MAX_TRACKED_GAP_SPAN - 1
            self._record_resync_reason("gap_window_exceeded")
            self.safe_id = new_floor
            self.delivered_above = {i for i in self.delivered_above if i > new_floor}
            self.skipped_above = {i for i in self.skipped_above if i > new_floor}
            self.gap_first_seen = {g: ts for g, ts in self.gap_first_seen.items() if g > new_floor}

        # Expire stale gaps (e.g. rolled-back transactions) and cap open gap set with explicit resync.
        expired = [gid for gid, ts in self.gap_first_seen.items() if now - ts >= _GAP_EXPIRE_SECONDS]
        if expired:
            self._record_resync_reason("gap_expired")
            for gid in expired:
                self.gap_first_seen.pop(gid, None)
                self.skipped_above.add(gid)
        while len(self.gap_first_seen) > _MAX_OPEN_GAPS:
            self._record_resync_reason("gap_limit_exceeded")
            oldest_gid = min(self.gap_first_seen)
            self.gap_first_seen.pop(oldest_gid, None)
            self.skipped_above.add(oldest_gid)

        # Collapse only truly contiguous delivered or confirmed non-matching IDs into safe_id.
        while (self.safe_id + 1) in self.delivered_above or (self.safe_id + 1) in self.skipped_above:
            self.safe_id += 1
            self.skipped_above.discard(self.safe_id)
            self.delivered_above.discard(self.safe_id)
            self.gap_first_seen.pop(self.safe_id, None)
        if self.safe_id > self.high_water_id:
            self.high_water_id = self.safe_id

    def record_non_matching(self, event_id: int, *, track_unseen_gaps: bool = False) -> None:
        if self.safe_id is None or event_id <= self.safe_id or event_id in self.delivered_above:
            return
        now = time.monotonic()
        if track_unseen_gaps:
            prev_hw = max(self.safe_id, self.high_water_id)
            if event_id > prev_hw + 1:
                if event_id - prev_hw - 1 > _MAX_SCAN_WINDOW:
                    self._record_resync_reason("scan_window_exceeded")
                for missing_id in range(max(prev_hw + 1, event_id - _MAX_SCAN_WINDOW), event_id):
                    if missing_id not in self.delivered_above and missing_id not in self.skipped_above:
                        self.gap_first_seen.setdefault(missing_id, now)
            if event_id > self.high_water_id:
                self.high_water_id = event_id
        self.gap_first_seen.pop(event_id, None)
        self.skipped_above.add(event_id)
        self._collapse_and_bound_gaps(event_id, now)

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
        if not self.resync_event.is_set() and self.resync_from_id is None:
            return None
        min_queued_id: int | None = None
        while True:
            try:
                queued_ev = self.queue.get_nowait()
            except asyncio.QueueEmpty:
                break
            if min_queued_id is None or queued_ev.event_id < min_queued_id:
                min_queued_id = queued_ev.event_id
        fallback = self.resync_from_id
        self.resync_from_id = None
        self.resync_event.clear()
        candidates = [
            c
            for c in (
                self.safe_id,
                (min_queued_id - 1) if min_queued_id is not None else None,
                fallback,
            )
            if c is not None
        ]
        if not candidates:
            return 0
        return max(0, min(candidates))

    def advance_cursor_for_event(
        self,
        event_id: int,
        *,
        skippable_ids: set[int] | None = None,
        track_gaps: bool = True,
        scan_truncated: bool = False,
    ) -> str:
        now = time.monotonic()
        if self.safe_id is None:
            self.safe_id = 0

        if event_id <= self.safe_id:
            self.gap_first_seen.pop(event_id, None)
        else:
            if not track_gaps:
                self.safe_id = event_id
                self.high_water_id = max(self.high_water_id, event_id)
                self.delivered_above.clear()
                self.skipped_above.clear()
                self.gap_first_seen.clear()
                return str(self.safe_id)

            if scan_truncated:
                self._record_resync_reason("scan_window_exceeded")

            self.delivered_above.add(event_id)
            self.gap_first_seen.pop(event_id, None)
            prev_hw = max(self.safe_id, self.high_water_id)
            if event_id > self.high_water_id:
                self.high_water_id = event_id

            if event_id > prev_hw + 1:
                scan_start = max(prev_hw + 1, event_id - _MAX_SCAN_WINDOW)
                for missing_id in range(scan_start, event_id):
                    if missing_id in self.delivered_above or missing_id in self.skipped_above:
                        continue
                    if skippable_ids is not None and missing_id in skippable_ids:
                        self.skipped_above.add(missing_id)
                        continue
                    self.gap_first_seen.setdefault(missing_id, now)

            if skippable_ids:
                for gid in list(self.gap_first_seen):
                    if gid in skippable_ids:
                        self.gap_first_seen.pop(gid, None)
                        self.skipped_above.add(gid)

            self._collapse_and_bound_gaps(event_id, now)

        self.gap_first_seen = {g: t for g, t in self.gap_first_seen.items() if g > self.safe_id}
        if not self.gap_first_seen:
            if not self.delivered_above:
                return str(self.safe_id)
            self.gap_first_seen[self.safe_id + 1] = now
        min_gap = min(self.gap_first_seen)
        relevant_acks = [i for i in (self.delivered_above | self.skipped_above) if i > self.safe_id and i > min_gap]
        return ReplayCursor(safe_id=self.safe_id, ack_ranges=_ranges_from_ids(relevant_acks)).format()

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
            is_self_membership_notice = (
                ev.event_type in {"scope.member_removed", "member.added", "member.shadow_promoted"}
                and ev.payload.get("user_id") == self.user_id
            )
            if not is_self_membership_notice and ev.scope_id not in self.readable_scope_ids:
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
        self._recent_events_by_id: dict[int, DomainEvent] = {}
        if self._coordination is not None:
            self._coordination.register_handlers(
                on_wake=self._on_remote_wake,
                on_revocation=self._on_remote_revocation,
            )

    def _record_committed_event(self, ev: DomainEvent) -> None:
        eid = ev.event_id
        self._recent_events_by_id[eid] = ev
        if eid in self._known_committed_id_set:
            return
        if len(self._known_committed_ids) >= _MAX_SEEN_UIDS:
            oldest = self._known_committed_ids.popleft()
            self._known_committed_id_set.discard(oldest)
            self._recent_events_by_id.pop(oldest, None)
        self._known_committed_ids.append(eid)
        self._known_committed_id_set.add(eid)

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

    @property
    def last_polled_id(self) -> int:
        return self._last_polled_id

    def _deliver_local(self, events: list[DomainEvent], *, wake_dedupe: bool = False) -> None:
        for ev in events:
            self._record_committed_event(ev)
            if ev.event_id > self._last_polled_id:
                self._last_polled_id = ev.event_id
            seen_before = not self._mark_wake_seen(ev.event_uid)
            if wake_dedupe and seen_before:
                continue
            for sub in list(self._subs):
                if wake_dedupe:
                    if ev.event_id in sub.delivered_above:
                        continue
                    if (
                        sub.safe_id is not None
                        and ev.event_id <= sub.safe_id
                        and ev.event_id not in sub.gap_first_seen
                    ):
                        continue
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
                self._record_committed_event(ev)
                self._mark_wake_seen(ev.event_uid)
        self._polled_initialized = True

    def _read_events_by_ids(self, event_ids: list[int]) -> list[DomainEvent]:
        if not event_ids:
            return []
        with self._uow_factory() as uow:
            return uow.events.list_events_by_ids(event_ids)

    async def _on_remote_wake(
        self,
        scope_id: str | None,
        min_event_id: int | None = None,
    ) -> None:
        """Drain newly committed SQL events and probe delayed commits on wake (never re-enqueue webhooks)."""
        del scope_id
        async with self._wake_lock:
            if not self._polled_initialized:
                await asyncio.to_thread(self._seed_cold_start_if_needed)
            base_cursor = max(0, self._last_polled_id - _WAKE_LOOKBACK_WINDOW - 1)
            covered_ids: set[int] = set()
            if min_event_id is not None and 0 < min_event_id <= base_cursor:
                late_page = await asyncio.to_thread(self._read_page, min_event_id - 1, None)
                if late_page:
                    covered_ids.update(ev.event_id for ev in late_page)
                    self._deliver_local(late_page, wake_dedupe=True)

            # Probe any open subscriber gaps older than the rolling wake window via PK lookup.
            gap_candidates: set[int] = set()
            floor_cap = max(0, self._last_polled_id - _MAX_TRACKED_GAP_SPAN)
            for sub in list(self._subs):
                for gid in sub.gap_first_seen:
                    if floor_cap < gid <= base_cursor and gid not in covered_ids:
                        gap_candidates.add(gid)
            if gap_candidates:
                gap_events = await asyncio.to_thread(self._read_events_by_ids, sorted(gap_candidates))
                if gap_events:
                    self._deliver_local(gap_events, wake_dedupe=True)

            scan_cursor = base_cursor
            while True:
                page = await asyncio.to_thread(self._read_page, scan_cursor, None)
                if not page:
                    break
                self._deliver_local(page, wake_dedupe=True)
                if len(page) < _REPLAY_PAGE_SIZE:
                    break
                scan_cursor = page[-1].event_id

            for sub in list(self._subs):
                sub.expire_stale_gaps(self._last_polled_id)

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
            min_ev_id = min(ev.event_id for ev in events)
            await self._coordination.publish_wake(None, min_event_id=min_ev_id)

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
        if parsed_cursor is not None:
            sub.init_cursor(parsed_cursor)
            if not self._polled_initialized:
                await asyncio.to_thread(self._seed_cold_start_if_needed)
        else:
            latest = await asyncio.to_thread(self._read_latest_events, limit=_LOOKBACK_WINDOW)
            if latest:
                max_latest = max(ev.event_id for ev in latest)
                if max_latest > self._last_polled_id:
                    self._last_polled_id = max_latest
                for ev in latest:
                    self._record_committed_event(ev)
                    if not self._polled_initialized:
                        self._mark_wake_seen(ev.event_uid)
            self._polled_initialized = True
            sub.init_fresh_cursor(latest, self._clock.now())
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

    def _load_events_between(self, low_exclusive: int, high_exclusive: int) -> list[DomainEvent]:
        with self._uow_factory() as uow:
            return uow.events.list_events_between(low_exclusive, high_exclusive)

    def format_event_cursor(self, sub: _Subscriber, ev: DomainEvent) -> str:
        self._record_committed_event(ev)
        if sub.safe_id is None:
            if ev.event_id <= 1:
                sub.safe_id = 0
                sub.high_water_id = 0
            else:
                low_init = max(0, ev.event_id - _LOOKBACK_WINDOW - 1)
                between_init = self._load_events_between(low_init, ev.event_id)
                for row in between_init:
                    self._record_committed_event(row)
                existing_init = {row.event_id for row in between_init}
                missing_init = [eid for eid in range(low_init + 1, ev.event_id) if eid not in existing_init]
                sub.safe_id = (missing_init[0] - 1) if missing_init else low_init
                sub.high_water_id = sub.safe_id
        scan_truncated = False
        skippable_ids: set[int] = set()
        if sub.safe_id is not None:
            scan_floor = max(sub.safe_id, sub.high_water_id)
            if ev.event_id > scan_floor + 1:
                if ev.event_id - scan_floor - 1 > _MAX_SCAN_WINDOW:
                    scan_truncated = True
                    low = ev.event_id - _MAX_SCAN_WINDOW - 1
                else:
                    low = scan_floor
                missing_from_cache = any(
                    eid not in self._recent_events_by_id
                    and eid not in sub.delivered_above
                    and eid not in sub.skipped_above
                    for eid in range(low + 1, ev.event_id)
                )
                if missing_from_cache:
                    for row in self._load_events_between(low, ev.event_id):
                        self._record_committed_event(row)
                for eid in range(low + 1, ev.event_id):
                    if eid in sub.delivered_above or eid in sub.skipped_above:
                        continue
                    cached = self._recent_events_by_id.get(eid)
                    if cached is not None and not sub.matches_event(cached):
                        skippable_ids.add(eid)
            for gid in sub.gap_first_seen:
                cached_gap = self._recent_events_by_id.get(gid)
                if cached_gap is not None and not sub.matches_event(cached_gap):
                    skippable_ids.add(gid)
        return sub.advance_cursor_for_event(
            ev.event_id,
            skippable_ids=skippable_ids,
            track_gaps=True,
            scan_truncated=scan_truncated,
        )

    async def resync_from_sql(self, sub: _Subscriber, from_id: int) -> AsyncIterator[DomainEvent]:
        scan_cursor = max(0, from_id)
        while not sub.closed.is_set():
            page = await asyncio.to_thread(self._read_page, scan_cursor, sub.scope_id)
            for ev in page:
                if sub.closed.is_set():
                    return
                self._record_committed_event(ev)
                if ev.event_id in sub.delivered_above:
                    continue
                if sub.matches_event(ev):
                    if sub.mark_seen(ev.event_uid):
                        yield ev
                else:
                    sub.record_non_matching(ev.event_id, track_unseen_gaps=(sub.scope_id is None))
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
                self._record_committed_event(event)
                if event.event_id <= cursor.safe_id:
                    continue
                if event.event_id in cursor.ack_ids:
                    continue
                if sub.matches_event(event):
                    if sub.mark_seen(event.event_uid):
                        yield event
                else:
                    sub.record_non_matching(event.event_id, track_unseen_gaps=(sub.scope_id is None))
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
            user_active_cache: dict[str, bool] = {}
            member_cache: dict[tuple[str, str], bool] = {}

            def _is_user_active(uid: str) -> bool:
                if uid not in user_active_cache:
                    u = uow.users.get_by_id(uid)
                    user_active_cache[uid] = bool(u is not None and not u.is_disabled)
                    admin_cache[uid] = bool(u is not None and u.is_instance_admin and not u.is_disabled)
                return user_active_cache[uid]

            def _is_admin(uid: str) -> bool:
                if uid not in admin_cache:
                    _is_user_active(uid)
                return admin_cache[uid]

            def _is_active_scope_member(scope_id: str, uid: str) -> bool:
                key = (scope_id, uid)
                if key not in member_cache:
                    m = uow.scopes.get_member(scope_id, uid)
                    if m is not None and m.status.value == "ACTIVE":
                        member_cache[key] = True
                    else:
                        sc = uow.scopes.get_scope(scope_id)
                        if sc is not None and sc.organization_id:
                            org = uow.organizations.get(sc.organization_id)
                            org_mem = (
                                uow.organizations.get_member(sc.organization_id, uid)
                                if org is not None and org.status == "active"
                                else None
                            )
                            member_cache[key] = bool(
                                org_mem is not None
                                and org_mem.status == "active"
                                and org_mem.role in {"OWNER", "ADMIN"}
                            )
                        else:
                            member_cache[key] = False
                return member_cache[key]

            def _can_receive_unscoped_sub(creator_uid: str, ev: DomainEvent) -> bool:
                if _is_admin(creator_uid):
                    return True
                if ev.scope_id is not None:
                    return _is_active_scope_member(ev.scope_id, creator_uid)
                return creator_uid in ev.target_user_ids or ev.actor_id == creator_uid

            for ev in events:
                if ev.event_type in {"instance.settings_updated", "notification.created"}:
                    continue
                if ev.scope_id and ev.scope_id.startswith("personal/"):
                    continue
                for sub in all_subs:
                    if not _is_user_active(sub.created_by):
                        continue
                    if sub.scope_id is not None:
                        if sub.scope_id != ev.scope_id:
                            continue
                        if not _is_active_scope_member(sub.scope_id, sub.created_by):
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
