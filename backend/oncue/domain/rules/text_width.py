"""Unicode East-Asian visual width helpers (pure stdlib, zero external imports)."""

from __future__ import annotations

import unicodedata


def char_visual_width(ch: str) -> int:
    """Return 2 for wide/fullwidth characters (CJK/hiragana/katakana/fullwidth), 1 otherwise."""
    return 2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1


def visual_width(text: str) -> int:
    """Compute terminal/display visual width units for multilingual strings."""
    return sum(char_visual_width(ch) for ch in text)


def truncate_visual_width(text: str, max_units: int) -> str:
    """Truncate text so its visual_width never exceeds max_units."""
    if max_units <= 0:
        return ""
    used = 0
    out: list[str] = []
    for ch in text:
        w = char_visual_width(ch)
        if used + w > max_units:
            break
        out.append(ch)
        used += w
    return "".join(out).rstrip()
