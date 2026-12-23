"""Locale normalization, RFC 9110 Accept-Language parsing, and request ContextVar."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar, Token
from typing import Literal

SupportedLocale = Literal["en", "zh-CN"]
SUPPORTED_LOCALES: tuple[SupportedLocale, ...] = ("en", "zh-CN")
DEFAULT_LOCALE: SupportedLocale = "en"

BUILTIN_DEFAULT_SUBTITLE_EN = "Team scheduling and coordination"
BUILTIN_DEFAULT_SUBTITLE_LEGACY_EN = "Team collaboration and schedule coordination"
BUILTIN_DEFAULT_SUBTITLE_ZH = "团队协作与日程协调系统"
BUILTIN_DEFAULT_SUBTITLE_LEGACY_ZH = "单人 / 团队统一排期工作台"
BUILTIN_DEFAULT_SUBTITLES: frozenset[str] = frozenset(
    {
        "",
        BUILTIN_DEFAULT_SUBTITLE_EN,
        BUILTIN_DEFAULT_SUBTITLE_LEGACY_EN,
        BUILTIN_DEFAULT_SUBTITLE_ZH,
        BUILTIN_DEFAULT_SUBTITLE_LEGACY_ZH,
    }
)

_REQUEST_LOCALE: ContextVar[SupportedLocale] = ContextVar("oncue_request_locale", default=DEFAULT_LOCALE)


def normalize_locale(raw: str | None) -> SupportedLocale | None:
    """Normalize a BCP-47 locale tag into a supported OnCue locale, or None if unsupported."""
    if raw is None:
        return None
    cleaned = raw.strip().replace("_", "-")
    if not cleaned:
        return None
    lower = cleaned.lower()
    if lower in ("*", "default"):
        return None
    if lower == "en" or lower.startswith("en-"):
        return "en"
    # Map Simplified Chinese and (until zh-TW is registered) Traditional Chinese to zh-CN.
    # When adding zh-TW to SUPPORTED_LOCALES, branch tw/hk/mo/hant before this fallback.
    if lower == "zh" or lower.startswith("zh-"):
        return "zh-CN"
    return None


def parse_accept_language(header: str | None) -> SupportedLocale | None:
    """Parse an HTTP Accept-Language header honoring RFC 9110 quality weights (q=)."""
    if not header or not header.strip():
        return None
    candidates: list[tuple[float, int, str]] = []
    for idx, part in enumerate(header.split(",")):
        token = part.strip()
        if not token:
            continue
        pieces = [p.strip() for p in token.split(";")]
        tag = pieces[0]
        if not tag:
            continue
        quality = 1.0
        invalid_q = False
        for param in pieces[1:]:
            if param.lower().startswith("q="):
                raw_q = param[2:].strip()
                try:
                    quality = float(raw_q)
                except ValueError:
                    invalid_q = True
                    break
                if quality < 0.0 or quality > 1.0:
                    invalid_q = True
                    break
        if invalid_q or quality <= 0.0:
            continue
        candidates.append((quality, idx, tag))

    candidates.sort(key=lambda item: (-item[0], item[1]))
    for _, _, tag in candidates:
        matched = normalize_locale(tag)
        if matched is not None:
            return matched
    return None


def resolve_locale(*candidates: str | None, default: SupportedLocale = DEFAULT_LOCALE) -> SupportedLocale:
    """Return the first supported locale among candidates, falling back to default."""
    for candidate in candidates:
        if not candidate:
            continue
        # Support either single tags or comma-separated Accept-Language strings.
        if "," in candidate or ";" in candidate:
            matched = parse_accept_language(candidate)
        else:
            matched = normalize_locale(candidate)
        if matched is not None:
            return matched
    return normalize_locale(default) or DEFAULT_LOCALE


def get_request_locale() -> SupportedLocale:
    """Return the active locale for the current execution context."""
    return _REQUEST_LOCALE.get()


def set_request_locale(locale: str | None) -> Token[SupportedLocale]:
    """Set the active locale for the current execution context and return its reset token."""
    resolved = resolve_locale(locale, default=DEFAULT_LOCALE)
    return _REQUEST_LOCALE.set(resolved)


def reset_request_locale(token: Token[SupportedLocale]) -> None:
    """Restore the active locale to its previous ContextVar state."""
    _REQUEST_LOCALE.reset(token)


@contextmanager
def locale_scope(locale: str | None) -> Iterator[SupportedLocale]:
    """Temporarily override the active locale within a block (restores on exit)."""
    resolved = resolve_locale(locale, default=DEFAULT_LOCALE)
    token = _REQUEST_LOCALE.set(resolved)
    try:
        yield resolved
    finally:
        _REQUEST_LOCALE.reset(token)


def is_builtin_default_subtitle(value: str | None) -> bool:
    """Return True if value matches empty or any known built-in default site subtitle."""
    return (value or "").strip() in BUILTIN_DEFAULT_SUBTITLES


def resolve_site_subtitle(raw: str | None, *, locale: str | None = None) -> str:
    """Return the localized default subtitle when raw is empty or a built-in default, else raw."""
    cleaned = (raw or "").strip()
    if is_builtin_default_subtitle(cleaned):
        active = resolve_locale(locale, get_request_locale(), default=DEFAULT_LOCALE)
        return BUILTIN_DEFAULT_SUBTITLE_ZH if active == "zh-CN" else BUILTIN_DEFAULT_SUBTITLE_EN
    return cleaned
