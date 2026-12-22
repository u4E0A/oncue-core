"""Compatibility re-export shim for AuthService, ALL_USER_PERMISSIONS, and RegisterOutcome."""

from __future__ import annotations

from oncue.domain.services.auth import ALL_USER_PERMISSIONS, AuthService, RegisterOutcome

__all__ = ["ALL_USER_PERMISSIONS", "AuthService", "RegisterOutcome"]
