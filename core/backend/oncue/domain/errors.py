"""Typed domain errors mapped to RFC 7807 Problem Details and standard machine codes."""

from __future__ import annotations

from typing import Any


class DomainError(Exception):
    """Base class for all deterministic domain errors."""

    code: str = "DOMAIN_ERROR"
    http_status: int = 400
    title: str = "Domain operation failed"

    def __init__(
        self,
        detail: str,
        *,
        meta: dict[str, Any] | None = None,
        code: str | None = None,
        http_status: int | None = None,
        title: str | None = None,
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.meta: dict[str, Any] = meta or {}
        if code is not None:
            self.code = code
        if http_status is not None:
            self.http_status = http_status
        if title is not None:
            self.title = title


class ValidationError(DomainError):
    code = "VALIDATION_ERROR"
    http_status = 422
    title = "Request validation failed"


class UnauthorizedError(DomainError):
    code = "UNAUTHORIZED"
    http_status = 401
    title = "Authentication credentials missing or invalid"


class ForbiddenScopeError(DomainError):
    code = "FORBIDDEN_SCOPE"
    http_status = 403
    title = "Insufficient permissions or forbidden scope access"


class NotFoundError(DomainError):
    code = "NOT_FOUND"
    http_status = 404
    title = "Requested resource was not found"


class VersionConflictError(DomainError):
    code = "VERSION_CONFLICT"
    http_status = 409
    title = "Resource version conflict (optimistic lock mismatch)"


class IdempotencyConflictError(DomainError):
    code = "IDEMPOTENCY_CONFLICT"
    http_status = 409
    title = "Idempotency key reused with a different request payload"


class InvalidStateTransitionError(DomainError):
    code = "INVALID_STATE_TRANSITION"
    http_status = 409
    title = "State transition or action is not allowed in the current state"


class HardLockConflictError(DomainError):
    code = "HARD_LOCK_CONFLICT"
    http_status = 409
    title = "Target time slot conflicts with a hard-locked schedule block"


class CycleDetectedError(DomainError):
    code = "CYCLE_DETECTED"
    http_status = 422
    title = "Dependency edge would introduce a cycle in the task DAG"


class LLMNotConfiguredError(DomainError):
    code = "LLM_NOT_CONFIGURED"
    http_status = 503
    title = "No live LLM provider is configured (no mock fallback is permitted)"


class LLMUpstreamError(DomainError):
    code = "LLM_UPSTREAM_ERROR"
    http_status = 502
    title = "Upstream LLM provider request failed or returned invalid structured output"


class RateLimitedError(DomainError):
    code = "RATE_LIMITED"
    http_status = 429
    title = "Rate limit exceeded"


class AIQuotaExceededError(DomainError):
    code = "AI_QUOTA_EXCEEDED"
    http_status = 429
    title = "Daily AI orchestration quota exceeded"


class PlanLimitExceededError(DomainError):
    code = "PLAN_LIMIT_EXCEEDED"
    http_status = 403
    title = "Subscription plan limit exceeded"


class BridgeSignatureInvalidError(DomainError):
    code = "BRIDGE_SIGNATURE_INVALID"
    http_status = 401
    title = "Federation bridge or webhook signature verification failed"
