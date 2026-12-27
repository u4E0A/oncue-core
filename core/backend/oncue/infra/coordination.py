"""Pluggable single-process (in-memory) vs multi-instance (Redis) coordination backends."""

from __future__ import annotations

import asyncio
import contextlib
import importlib
import inspect
import json
import logging
import threading
import time
from collections.abc import Awaitable, Callable, Sequence
from typing import Any, Literal, Protocol

from oncue.domain.errors import DomainError, RateLimitedError
from oncue.domain.i18n import t
from oncue.infra.net_guard import SlidingWindowRateLimiter

logger = logging.getLogger(__name__)

WakeHandler = Callable[..., Awaitable[None]]
RevocationHandler = Callable[[dict[str, Any]], Awaitable[None]]
RunCancelHandler = Callable[[str], Awaitable[None]]


class CoordinationUnavailableError(DomainError):
    """Raised when explicit multi-instance Redis coordination cannot be reached (no silent fallback)."""

    def __init__(self, detail: str = "Coordination backend unavailable; retry shortly.") -> None:
        super().__init__(
            detail,
            code="COORDINATION_UNAVAILABLE",
            http_status=503,
            title="Multi-instance coordination unavailable",
            meta={"retry_after_seconds": 3},
        )


class CoordinationBackend(Protocol):
    mode: Literal["memory", "redis"]
    node_id: str

    def register_handlers(
        self,
        *,
        on_wake: WakeHandler | None = None,
        on_revocation: RevocationHandler | None = None,
        on_run_cancel: RunCancelHandler | None = None,
    ) -> None: ...

    async def start(self) -> None: ...
    async def stop(self) -> None: ...
    async def ping(self) -> bool: ...

    def check_rate_limit(
        self,
        bucket: str,
        key: str,
        *,
        limit: int,
        window_seconds: int = 60,
        detail: str | None = None,
    ) -> None: ...

    def assert_not_rate_limited(
        self,
        bucket: str,
        key: str,
        *,
        limit: int,
        window_seconds: int = 60,
        detail: str | None = None,
    ) -> None: ...

    def acquire_slot(
        self,
        namespace: str,
        key: str,
        *,
        holder_id: str,
        limit: int,
        ttl_seconds: int = 120,
    ) -> bool: ...

    def renew_slot(
        self,
        namespace: str,
        key: str,
        *,
        holder_id: str,
        ttl_seconds: int = 120,
    ) -> bool: ...

    def release_slot(self, namespace: str, key: str, *, holder_id: str) -> None: ...

    async def publish_wake(
        self, scope_id: str | None = None, *, min_event_id: int | None = None
    ) -> None: ...
    async def publish_revocation(
        self,
        *,
        user_id: str | None = None,
        token_id: str | None = None,
        session_id: str | None = None,
        exclude_session_id: str | None = None,
        scope_ids: Sequence[str] | None = None,
    ) -> None: ...
    async def publish_run_cancel(self, run_id: str) -> None: ...

    def bump_config_version(self, namespace: str) -> int: ...
    def get_config_version(self, namespace: str) -> int: ...
    def publish_config_invalidation_sync(self, namespace: str) -> None: ...
    async def publish_config_invalidation(self, namespace: str) -> None: ...
    def add_config_invalidation_listener(self, callback: Callable[[str], None]) -> None: ...


class InMemoryCoordinationBackend:
    """Default zero-dependency single-process coordination backend."""

    mode: Literal["memory", "redis"] = "memory"

    def __init__(self, *, node_id: str, rate_limiter: SlidingWindowRateLimiter | None = None) -> None:
        self.node_id = node_id
        self._limiter = rate_limiter or SlidingWindowRateLimiter()
        self._lock = threading.Lock()
        self._slots: dict[tuple[str, str], dict[str, float]] = {}
        self._config_versions: dict[str, int] = {}
        self._config_listeners: list[Callable[[str], None]] = []

    def register_handlers(
        self,
        *,
        on_wake: WakeHandler | None = None,
        on_revocation: RevocationHandler | None = None,
        on_run_cancel: RunCancelHandler | None = None,
    ) -> None:
        del on_wake, on_revocation, on_run_cancel

    async def start(self) -> None:
        return None

    async def stop(self) -> None:
        return None

    async def ping(self) -> bool:
        return True

    def check_rate_limit(
        self,
        bucket: str,
        key: str,
        *,
        limit: int,
        window_seconds: int = 60,
        detail: str | None = None,
    ) -> None:
        self._limiter.check_or_raise(
            bucket,
            key,
            limit=limit,
            window_seconds=window_seconds,
            detail=detail or t("error.rate_limited"),
        )

    def assert_not_rate_limited(
        self,
        bucket: str,
        key: str,
        *,
        limit: int,
        window_seconds: int = 60,
        detail: str | None = None,
    ) -> None:
        self._limiter.assert_not_limited(
            bucket,
            key,
            limit=limit,
            window_seconds=window_seconds,
            detail=detail or t("error.rate_limited"),
        )

    def acquire_slot(
        self,
        namespace: str,
        key: str,
        *,
        holder_id: str,
        limit: int,
        ttl_seconds: int = 120,
    ) -> bool:
        now = time.monotonic()
        with self._lock:
            holders = self._slots.setdefault((namespace, key), {})
            expired = [h for h, exp in holders.items() if exp <= now]
            for h in expired:
                holders.pop(h, None)
            if holder_id in holders:
                holders[holder_id] = now + ttl_seconds
                return True
            if len(holders) >= max(1, limit):
                return False
            holders[holder_id] = now + ttl_seconds
            return True

    def renew_slot(
        self,
        namespace: str,
        key: str,
        *,
        holder_id: str,
        ttl_seconds: int = 120,
    ) -> bool:
        now = time.monotonic()
        with self._lock:
            holders = self._slots.get((namespace, key))
            if not holders:
                return False
            expired = [h for h, exp in holders.items() if exp <= now]
            for h in expired:
                holders.pop(h, None)
            if holder_id not in holders:
                return False
            holders[holder_id] = now + ttl_seconds
            return True

    def release_slot(self, namespace: str, key: str, *, holder_id: str) -> None:
        with self._lock:
            holders = self._slots.get((namespace, key))
            if holders is None:
                return
            holders.pop(holder_id, None)
            if not holders:
                self._slots.pop((namespace, key), None)

    async def publish_wake(
        self, scope_id: str | None = None, *, min_event_id: int | None = None
    ) -> None:
        del scope_id, min_event_id

    async def publish_revocation(
        self,
        *,
        user_id: str | None = None,
        token_id: str | None = None,
        session_id: str | None = None,
        exclude_session_id: str | None = None,
        scope_ids: Sequence[str] | None = None,
    ) -> None:
        del user_id, token_id, session_id, exclude_session_id, scope_ids

    async def publish_run_cancel(self, run_id: str) -> None:
        del run_id

    def bump_config_version(self, namespace: str) -> int:
        with self._lock:
            nxt = self._config_versions.get(namespace, 0) + 1
            self._config_versions[namespace] = nxt
            return nxt

    def get_config_version(self, namespace: str) -> int:
        with self._lock:
            return self._config_versions.get(namespace, 0)

    def publish_config_invalidation_sync(self, namespace: str) -> None:
        del namespace

    async def publish_config_invalidation(self, namespace: str) -> None:
        del namespace

    def add_config_invalidation_listener(self, callback: Callable[[str], None]) -> None:
        with self._lock:
            self._config_listeners.append(callback)


_ACQUIRE_SLOT_LUA = """
if redis.replicate_commands then redis.replicate_commands() end
local t = redis.call('TIME')
local now = tonumber(t[1]) + tonumber(t[2]) / 1000000
local holder = ARGV[1]
local ttl = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
local existing = redis.call('ZSCORE', KEYS[1], holder)
local current = redis.call('ZCARD', KEYS[1])
if (not existing) and (current >= limit) then
  return 0
end
redis.call('ZADD', KEYS[1], now + ttl, holder)
redis.call('EXPIRE', KEYS[1], math.max(math.floor(ttl * 2), 60))
return 1
"""

_RENEW_SLOT_LUA = """
if redis.replicate_commands then redis.replicate_commands() end
local t = redis.call('TIME')
local now = tonumber(t[1]) + tonumber(t[2]) / 1000000
local holder = ARGV[1]
local ttl = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
local existing = redis.call('ZSCORE', KEYS[1], holder)
if not existing then
  return 0
end
redis.call('ZADD', KEYS[1], now + ttl, holder)
redis.call('EXPIRE', KEYS[1], math.max(math.floor(ttl * 2), 60))
return 1
"""

_RATE_LIMIT_INCR_LUA = """
if redis.replicate_commands then redis.replicate_commands() end
local t = redis.call('TIME')
local now_s = tonumber(t[1])
local window = tonumber(ARGV[1])
local bucket_id = math.floor(now_s / window)
local wkey = KEYS[1] .. ':' .. tostring(bucket_id)
local cnt = redis.call('INCR', wkey)
if cnt == 1 then
  redis.call('EXPIRE', wkey, math.max(2, window * 2))
end
return {cnt, now_s}
"""


class RedisCoordinationBackend:
    """Multi-instance coordination backed by Redis Pub/Sub, shared counters, and TTL slots.

    Never falls back to local memory on outage; raises `CoordinationUnavailableError` (503).
    """

    mode: Literal["memory", "redis"] = "redis"

    def __init__(
        self,
        *,
        redis_url: str,
        key_prefix: str = "oncue",
        node_id: str,
        sync_client: Any = None,
        async_client: Any = None,
    ) -> None:
        self.node_id = node_id
        self._redis_url = redis_url
        self._prefix = (key_prefix or "oncue").strip(":")
        self._sync_client = sync_client
        self._async_client = async_client
        self._on_wake: WakeHandler | None = None
        self._on_revocation: RevocationHandler | None = None
        self._on_run_cancel: RunCancelHandler | None = None
        self._config_listeners: list[Callable[[str], None]] = []
        self._sub_task: asyncio.Task[None] | None = None
        self._stop_event = asyncio.Event()

    @property
    def events_channel(self) -> str:
        return f"{self._prefix}:events"

    @property
    def revocations_channel(self) -> str:
        return f"{self._prefix}:revocations"

    @property
    def run_cancel_channel(self) -> str:
        return f"{self._prefix}:run_cancel"

    @property
    def config_invalidation_channel(self) -> str:
        return f"{self._prefix}:config_invalidation"

    def _ensure_sync_client(self) -> Any:
        if self._sync_client is not None:
            return self._sync_client
        try:
            redis = importlib.import_module("redis")
        except ImportError as exc:
            raise RuntimeError(
                "ONCUE_REDIS_URL is configured but the optional 'redis' package is not installed. "
                "Install it with `pip install 'oncue[redis]'`."
            ) from exc
        self._sync_client = redis.Redis.from_url(self._redis_url, decode_responses=True, socket_timeout=3.0)
        return self._sync_client

    def _ensure_async_client(self) -> Any:
        if self._async_client is not None:
            return self._async_client
        try:
            aioredis = importlib.import_module("redis.asyncio")
        except ImportError as exc:
            raise RuntimeError(
                "ONCUE_REDIS_URL is configured but the optional 'redis' package is not installed. "
                "Install it with `pip install 'oncue[redis]'`."
            ) from exc
        self._async_client = aioredis.from_url(self._redis_url, decode_responses=True, socket_timeout=3.0)
        return self._async_client

    def register_handlers(
        self,
        *,
        on_wake: WakeHandler | None = None,
        on_revocation: RevocationHandler | None = None,
        on_run_cancel: RunCancelHandler | None = None,
    ) -> None:
        if on_wake is not None:
            self._on_wake = on_wake
            sig = inspect.signature(on_wake)
            params = list(sig.parameters.values())
            self._on_wake_accepts_min_id = (
                len(params) >= 2
                or any(p.kind in (inspect.Parameter.VAR_POSITIONAL, inspect.Parameter.VAR_KEYWORD) for p in params)
            )
        if on_revocation is not None:
            self._on_revocation = on_revocation
        if on_run_cancel is not None:
            self._on_run_cancel = on_run_cancel

    async def start(self) -> None:
        client = self._ensure_async_client()
        self._stop_event.clear()
        if hasattr(client, "pubsub"):
            self._sub_task = asyncio.create_task(self._listen_loop(client))

    async def stop(self) -> None:
        self._stop_event.set()
        if self._sub_task is not None:
            self._sub_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._sub_task
            self._sub_task = None
        if self._async_client is not None and hasattr(self._async_client, "aclose"):
            with contextlib.suppress(Exception):
                await self._async_client.aclose()

    async def ping(self) -> bool:
        try:
            client = self._ensure_async_client()
            res = await client.ping()
            return bool(res)
        except Exception:
            logger.warning("Redis ping failed", exc_info=True)
            return False

    async def _listen_loop(self, client: Any) -> None:
        while not self._stop_event.is_set():
            pubsub = client.pubsub()
            try:
                await pubsub.subscribe(
                    self.events_channel,
                    self.revocations_channel,
                    self.run_cancel_channel,
                    self.config_invalidation_channel,
                )
                while not self._stop_event.is_set():
                    msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=1.0)
                    if not msg:
                        continue
                    channel = str(msg.get("channel") or "")
                    raw_data = msg.get("data")
                    if not isinstance(raw_data, (str, bytes)):
                        continue
                    try:
                        payload = json.loads(raw_data)
                    except Exception:
                        continue
                    if payload.get("origin") == self.node_id:
                        continue
                    if channel == self.events_channel and self._on_wake is not None:
                        if getattr(self, "_on_wake_accepts_min_id", False):
                            await self._on_wake(payload.get("scope_id"), payload.get("min_event_id"))
                        else:
                            await self._on_wake(payload.get("scope_id"))
                    elif channel == self.revocations_channel and self._on_revocation is not None:
                        await self._on_revocation(payload)
                    elif channel == self.run_cancel_channel and self._on_run_cancel is not None:
                        rid = str(payload.get("run_id") or "")
                        if rid:
                            await self._on_run_cancel(rid)
                    elif channel == self.config_invalidation_channel:
                        ns = str(payload.get("namespace") or "")
                        if ns:
                            for cb in list(self._config_listeners):
                                try:
                                    cb(ns)
                                except Exception:
                                    logger.warning(
                                        "Config invalidation listener failed for namespace %s",
                                        ns,
                                        exc_info=True,
                                    )
            except asyncio.CancelledError:
                break
            except Exception:
                logger.warning("Redis Pub/Sub listener error; retrying in 1s", exc_info=True)
                await asyncio.sleep(1.0)
            finally:
                with contextlib.suppress(Exception):
                    await pubsub.unsubscribe()
                    if hasattr(pubsub, "aclose"):
                        await pubsub.aclose()
                    else:
                        await pubsub.close()

    def check_rate_limit(
        self,
        bucket: str,
        key: str,
        *,
        limit: int,
        window_seconds: int = 60,
        detail: str | None = None,
    ) -> None:
        rkey = f"{self._prefix}:rl:{bucket}:{key}"
        window = max(1, window_seconds)
        try:
            client = self._ensure_sync_client()
            res = client.eval(_RATE_LIMIT_INCR_LUA, 1, rkey, window)
            count = int(res[0])
            now_s = int(res[1])
        except Exception as exc:
            raise CoordinationUnavailableError() from exc
        if count > max(1, limit):
            raise RateLimitedError(
                detail or t("error.rate_limited"),
                meta={
                    "limit": limit,
                    "window_seconds": window_seconds,
                    "retry_after_seconds": max(1, window - (now_s % window)),
                },
            )

    def assert_not_rate_limited(
        self,
        bucket: str,
        key: str,
        *,
        limit: int,
        window_seconds: int = 60,
        detail: str | None = None,
    ) -> None:
        rkey = f"{self._prefix}:rl:{bucket}:{key}"
        try:
            client = self._ensure_sync_client()
            now_s = int(time.time())
            window_key = f"{rkey}:{now_s // max(1, window_seconds)}"
            raw = client.get(window_key)
            count = int(raw) if raw is not None else 0
        except Exception as exc:
            raise CoordinationUnavailableError() from exc
        if count >= max(1, limit):
            raise RateLimitedError(
                detail or t("error.rate_limited"),
                meta={
                    "limit": limit,
                    "window_seconds": window_seconds,
                    "retry_after_seconds": max(1, window_seconds - (now_s % max(1, window_seconds))),
                },
            )

    def acquire_slot(
        self,
        namespace: str,
        key: str,
        *,
        holder_id: str,
        limit: int,
        ttl_seconds: int = 120,
    ) -> bool:
        skey = f"{self._prefix}:slot:{namespace}:{key}"
        try:
            client = self._ensure_sync_client()
            ok = client.eval(_ACQUIRE_SLOT_LUA, 1, skey, holder_id, max(1, ttl_seconds), max(1, limit))
            return bool(int(ok))
        except Exception as exc:
            raise CoordinationUnavailableError() from exc

    def renew_slot(
        self,
        namespace: str,
        key: str,
        *,
        holder_id: str,
        ttl_seconds: int = 120,
    ) -> bool:
        skey = f"{self._prefix}:slot:{namespace}:{key}"
        try:
            client = self._ensure_sync_client()
            ok = client.eval(_RENEW_SLOT_LUA, 1, skey, holder_id, max(1, ttl_seconds))
            return bool(int(ok))
        except Exception as exc:
            raise CoordinationUnavailableError() from exc

    def release_slot(self, namespace: str, key: str, *, holder_id: str) -> None:
        skey = f"{self._prefix}:slot:{namespace}:{key}"
        try:
            client = self._ensure_sync_client()
            client.zrem(skey, holder_id)
        except Exception:
            logger.warning("Failed to release Redis slot %s", skey, exc_info=True)

    async def publish_wake(
        self, scope_id: str | None = None, *, min_event_id: int | None = None
    ) -> None:
        try:
            client = self._ensure_async_client()
            body: dict[str, Any] = {"origin": self.node_id, "scope_id": scope_id}
            if min_event_id is not None:
                body["min_event_id"] = int(min_event_id)
            await client.publish(self.events_channel, json.dumps(body))
        except Exception:
            logger.warning("Failed to publish Redis wake signal", exc_info=True)

    async def publish_revocation(
        self,
        *,
        user_id: str | None = None,
        token_id: str | None = None,
        session_id: str | None = None,
        exclude_session_id: str | None = None,
        scope_ids: Sequence[str] | None = None,
    ) -> None:
        try:
            client = self._ensure_async_client()
            payload = json.dumps(
                {
                    "origin": self.node_id,
                    "user_id": user_id,
                    "token_id": token_id,
                    "session_id": session_id,
                    "exclude_session_id": exclude_session_id,
                    "scope_ids": list(scope_ids) if scope_ids else None,
                }
            )
            await client.publish(self.revocations_channel, payload)
        except Exception:
            logger.warning("Failed to publish Redis revocation signal", exc_info=True)

    async def publish_run_cancel(self, run_id: str) -> None:
        try:
            client = self._ensure_async_client()
            payload = json.dumps({"origin": self.node_id, "run_id": run_id})
            await client.publish(self.run_cancel_channel, payload)
        except Exception:
            logger.warning("Failed to publish Redis run cancel signal", exc_info=True)

    def bump_config_version(self, namespace: str) -> int:
        ns = (namespace or "").strip()
        if not ns:
            return 0
        try:
            client = self._ensure_sync_client()
            ver = int(client.incr(f"{self._prefix}:cfgver:{ns}"))
            with contextlib.suppress(Exception):
                payload = json.dumps({"origin": self.node_id, "namespace": ns, "version": ver})
                client.publish(self.config_invalidation_channel, payload)
            return ver
        except Exception:
            logger.warning("Failed to bump Redis config version for %s", ns, exc_info=True)
            return 0

    def get_config_version(self, namespace: str) -> int:
        ns = (namespace or "").strip()
        if not ns:
            return 0
        try:
            client = self._ensure_sync_client()
            raw = client.get(f"{self._prefix}:cfgver:{ns}")
            return int(raw) if raw is not None else 0
        except Exception:
            logger.warning("Failed to read Redis config version for %s", ns, exc_info=True)
            return -1

    def publish_config_invalidation_sync(self, namespace: str) -> None:
        ns = (namespace or "").strip()
        if not ns:
            return
        try:
            client = self._ensure_sync_client()
            payload = json.dumps({"origin": self.node_id, "namespace": ns})
            client.publish(self.config_invalidation_channel, payload)
        except Exception:
            logger.warning("Failed to publish sync Redis config invalidation for %s", ns, exc_info=True)

    async def publish_config_invalidation(self, namespace: str) -> None:
        ns = (namespace or "").strip()
        if not ns:
            return
        try:
            client = self._ensure_async_client()
            payload = json.dumps({"origin": self.node_id, "namespace": ns})
            await client.publish(self.config_invalidation_channel, payload)
        except Exception:
            logger.warning("Failed to publish Redis config invalidation for %s", ns, exc_info=True)

    def add_config_invalidation_listener(self, callback: Callable[[str], None]) -> None:
        self._config_listeners.append(callback)
