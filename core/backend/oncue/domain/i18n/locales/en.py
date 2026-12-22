"""English message catalog (canonical default locale for OnCue backend)."""

from __future__ import annotations

MESSAGES_EN: dict[str, str] = {
    "site.default_subtitle": "Team collaboration and schedule coordination",
    "scope.default_workspace": "Default Workspace",
    "scope.my_workspace": "My Workspace",
    "scope.personal_name": "Personal Space",
    "error.request_too_large": "Request body exceeds the maximum size ({max_bytes} bytes).",
    "error.invalid_content_length": "Invalid Content-Length header.",
    "error.idempotency_conflict": "Idempotency-Key was reused with a different request payload. Refresh and try again.",
    "error.validation_failed": "Request validation failed.",
    "error.endpoint_not_found": "Endpoint {path} not found.",
    "error.invalid_locale": "Unsupported locale '{locale}'. Supported values: {supported}.",
    "error.invalid_timezone": "{prefix}: {timezone}",
}
