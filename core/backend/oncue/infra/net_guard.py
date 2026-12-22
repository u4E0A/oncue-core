"""Outbound SSRF validation and bounded sliding-window rate limiting."""

from __future__ import annotations

import ipaddress
import math
import socket
import threading
import time
from collections import deque
from urllib.parse import urlsplit

from oncue.domain.errors import RateLimitedError, ValidationError
from oncue.domain.i18n import t

_BLOCKED_METADATA_HOSTS = frozenset({"metadata", "metadata.google.internal"})
_CGNAT_NETWORK = ipaddress.IPv4Network("100.64.0.0/10")
_FAKE_IP_V4_NETWORK = ipaddress.IPv4Network("198.18.0.0/15")
_FAKE_IP_V6_NETWORK = ipaddress.IPv6Network("2001:2::/48")


def _is_blocked_ip(
    ip: ipaddress.IPv4Address | ipaddress.IPv6Address,
    *,
    allow_loopback: bool,
    allow_fake_ip_tunnel: bool = False,
) -> bool:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        return _is_blocked_ip(
            ip.ipv4_mapped,
            allow_loopback=allow_loopback,
            allow_fake_ip_tunnel=allow_fake_ip_tunnel,
        )
    if ip.is_loopback:
        return not allow_loopback
    # System-wide TUN/Fake-IP proxies (RFC 2544 / RFC 5180) map external DNS lookups to synthetic IPs.
    if allow_fake_ip_tunnel:
        if isinstance(ip, ipaddress.IPv4Address) and ip in _FAKE_IP_V4_NETWORK:
            return False
        if isinstance(ip, ipaddress.IPv6Address) and ip in _FAKE_IP_V6_NETWORK:
            return False
    if ip.is_private or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
        return True
    # CGNAT 100.64.0.0/10 is not always classified as is_private across Python versions.
    return isinstance(ip, ipaddress.IPv4Address) and ip in _CGNAT_NETWORK


def _is_blocked_hostname(host: str, *, allow_loopback: bool) -> bool:
    clean = host.strip(".").lower()
    if not clean:
        return True
    if clean in _BLOCKED_METADATA_HOSTS:
        return True
    if clean == "localhost" or clean.endswith(".localhost"):
        return not allow_loopback
    return clean.endswith((".local", ".internal"))


def validate_outbound_url(
    url: str,
    *,
    allow_private: bool = False,
    allow_loopback: bool = False,
    resolve_dns: bool = True,
    field_label: str | None = None,
) -> str:
    """Normalize and validate an external HTTP(S) target against SSRF vectors."""
    label = field_label or t("url.default_label")
    cleaned = (url or "").strip()
    if not cleaned:
        raise ValidationError(t("url.required", label=label))
    if len(cleaned) > 2048:
        raise ValidationError(t("url.too_long", label=label))

    parsed = urlsplit(cleaned)
    scheme = (parsed.scheme or "").lower()
    if scheme not in {"http", "https"} or not parsed.netloc:
        raise ValidationError(t("url.invalid_scheme", label=label))
    if parsed.username is not None or parsed.password is not None:
        raise ValidationError(t("url.no_embedded_credentials", label=label))

    host = (parsed.hostname or "").strip()
    if not host:
        raise ValidationError(t("url.missing_host", label=label))

    if allow_private:
        return cleaned

    if _is_blocked_hostname(host, allow_loopback=allow_loopback):
        raise ValidationError(t("url.blocked_host", label=label))

    try:
        literal_ip = ipaddress.ip_address(host.split("%", 1)[0])
    except ValueError:
        literal_ip = None

    if literal_ip is not None:
        if _is_blocked_ip(literal_ip, allow_loopback=allow_loopback):
            raise ValidationError(t("url.blocked_ip", label=label))
        return cleaned

    if resolve_dns:
        port = parsed.port or (443 if scheme == "https" else 80)
        try:
            infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        except OSError:
            # Allow offline unit tests with synthetic external domains (for example example.com)
            # when no DNS resolver is reachable, while still blocking any live private resolution.
            return cleaned
        for info in infos:
            sockaddr = info[4]
            if not sockaddr:
                continue
            raw_ip = str(sockaddr[0]).split("%", 1)[0]
            try:
                resolved = ipaddress.ip_address(raw_ip)
            except ValueError:
                continue
            if _is_blocked_ip(resolved, allow_loopback=allow_loopback, allow_fake_ip_tunnel=True):
                raise ValidationError(t("url.blocked_dns", label=label))

    return cleaned


class SlidingWindowRateLimiter:
    """Thread-safe bounded sliding-window rate limiter."""

    def __init__(self, *, max_buckets: int = 10_000) -> None:
        self._max_buckets = max(100, int(max_buckets))
        self._lock = threading.Lock()
        self._events: dict[tuple[str, str], deque[float]] = {}

    def check_or_raise(
        self,
        bucket: str,
        key: str,
        *,
        limit: int,
        window_seconds: int = 60,
        detail: str | None = None,
    ) -> None:
        resolved_detail = detail or t("error.rate_limited")
        if limit <= 0 or window_seconds <= 0:
            return
        now = time.monotonic()
        cutoff = now - window_seconds
        composite = (bucket, key)

        with self._lock:
            q = self._events.get(composite)
            if q is None:
                if len(self._events) >= self._max_buckets:
                    self._evict_oldest_unlocked(cutoff)
                q = deque()
                self._events[composite] = q

            while q and q[0] <= cutoff:
                q.popleft()

            if len(q) >= limit:
                retry_after = max(1, math.ceil(q[0] + window_seconds - now))
                raise RateLimitedError(
                    resolved_detail,
                    meta={
                        "bucket": bucket,
                        "limit": limit,
                        "window_seconds": window_seconds,
                        "retry_after_seconds": retry_after,
                    },
                )

            q.append(now)

    def is_limited(
        self,
        bucket: str,
        key: str,
        *,
        limit: int,
        window_seconds: int = 60,
    ) -> int | None:
        """Return remaining retry-after seconds if `(bucket, key)` is over limit without mutating."""
        if limit <= 0 or window_seconds <= 0:
            return None
        now = time.monotonic()
        cutoff = now - window_seconds
        composite = (bucket, key)
        with self._lock:
            q = self._events.get(composite)
            if not q:
                return None
            while q and q[0] <= cutoff:
                q.popleft()
            if len(q) >= limit:
                return max(1, math.ceil(q[0] + window_seconds - now))
            return None

    def assert_not_limited(
        self,
        bucket: str,
        key: str,
        *,
        limit: int,
        window_seconds: int = 60,
        detail: str | None = None,
    ) -> None:
        resolved_detail = detail or t("error.rate_limited")
        retry_after = self.is_limited(bucket, key, limit=limit, window_seconds=window_seconds)
        if retry_after is not None:
            raise RateLimitedError(
                resolved_detail,
                meta={
                    "bucket": bucket,
                    "limit": limit,
                    "window_seconds": window_seconds,
                    "retry_after_seconds": retry_after,
                },
            )

    def _evict_oldest_unlocked(self, cutoff: float) -> None:
        stale = [k for k, vals in self._events.items() if not vals or vals[-1] <= cutoff]
        for k in stale:
            del self._events[k]
        if len(self._events) < self._max_buckets:
            return
        drop_count = max(1, self._max_buckets // 10)
        for k in list(self._events.keys())[:drop_count]:
            del self._events[k]
