"""Lightweight stdlib-only message catalog and formatting helpers."""

from __future__ import annotations

from oncue.domain.i18n.locale import (
    DEFAULT_LOCALE,
    SupportedLocale,
    get_request_locale,
    resolve_locale,
)
from oncue.domain.i18n.locales.en import MESSAGES_EN
from oncue.domain.i18n.locales.zh_cn import MESSAGES_ZH_CN

CATALOGS: dict[SupportedLocale, dict[str, str]] = {
    "en": MESSAGES_EN,
    "zh-CN": MESSAGES_ZH_CN,
}


def get_catalog(locale: SupportedLocale | str | None = None) -> dict[str, str]:
    """Return the message dictionary for a resolved locale."""
    resolved = resolve_locale(locale, get_request_locale(), default=DEFAULT_LOCALE)
    return CATALOGS[resolved]


def t(key: str, *, locale: str | None = None, **params: object) -> str:
    """Translate a message key using explicit locale, request context locale, or default en."""
    resolved = resolve_locale(locale, get_request_locale(), default=DEFAULT_LOCALE)
    template = CATALOGS[resolved].get(key)
    if template is None:
        template = CATALOGS[DEFAULT_LOCALE].get(key, key)
    if not params:
        return template
    try:
        return template.format(**params)
    except (KeyError, ValueError, IndexError):
        return template


def t_plural(key: str, count: int, *, locale: str | None = None, **params: object) -> str:
    """Translate a pluralized message key using `{key}_one` / `{key}_other` variants."""
    resolved = resolve_locale(locale, get_request_locale(), default=DEFAULT_LOCALE)
    form = "one" if (resolved == "en" and count == 1) else "other"
    variant_key = f"{key}_{form}"
    catalog = CATALOGS[resolved]
    fallback = CATALOGS[DEFAULT_LOCALE]
    if variant_key in catalog:
        template = catalog[variant_key]
    elif f"{key}_other" in catalog:
        template = catalog[f"{key}_other"]
    elif variant_key in fallback:
        template = fallback[variant_key]
    else:
        template = fallback.get(f"{key}_other", key)
    merged = {"count": count, **params}
    try:
        return template.format(**merged)
    except (KeyError, ValueError, IndexError):
        return template
