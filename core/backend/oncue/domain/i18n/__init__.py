"""Pure-stdlib internationalization helpers for OnCue backend and extensions."""

from __future__ import annotations

from oncue.domain.i18n.catalog import CATALOGS, get_catalog, t, t_plural
from oncue.domain.i18n.locale import (
    BUILTIN_DEFAULT_SUBTITLE_EN,
    BUILTIN_DEFAULT_SUBTITLE_LEGACY_ZH,
    BUILTIN_DEFAULT_SUBTITLE_ZH,
    BUILTIN_DEFAULT_SUBTITLES,
    DEFAULT_LOCALE,
    SUPPORTED_LOCALES,
    SupportedLocale,
    get_request_locale,
    is_builtin_default_subtitle,
    locale_scope,
    normalize_locale,
    parse_accept_language,
    reset_request_locale,
    resolve_locale,
    resolve_site_subtitle,
    set_request_locale,
)

__all__ = [
    "BUILTIN_DEFAULT_SUBTITLE_EN",
    "BUILTIN_DEFAULT_SUBTITLE_LEGACY_ZH",
    "BUILTIN_DEFAULT_SUBTITLE_ZH",
    "BUILTIN_DEFAULT_SUBTITLES",
    "CATALOGS",
    "DEFAULT_LOCALE",
    "SUPPORTED_LOCALES",
    "SupportedLocale",
    "get_catalog",
    "get_request_locale",
    "is_builtin_default_subtitle",
    "locale_scope",
    "normalize_locale",
    "parse_accept_language",
    "reset_request_locale",
    "resolve_locale",
    "resolve_site_subtitle",
    "set_request_locale",
    "t",
    "t_plural",
]
