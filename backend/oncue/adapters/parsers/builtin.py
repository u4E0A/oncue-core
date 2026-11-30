"""Built-in PlainTextParser and MarkdownMinutesParser implementing IngestionParser SPI."""

from __future__ import annotations

import hashlib
import re
from datetime import datetime

from oncue.domain.ports import NormalizedDocument, UtteranceSegment

_SPEAKER_LINE = re.compile(
    r"^\s*(?:\*\*|【|\[)?([A-Za-z0-9_\u4e00-\u9fff]{1,20})(?:\*\*|】|\])?\s*"
    r"(?:\(?(\d{1,2}:\d{2})\)?)?\s*[:：]\s*(.+)$"
)
_DATE_HEADER = re.compile(r"(\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?)")


class PlainTextParser:
    parser_id = "plain_text"
    supported_extensions: tuple[str, ...] = (".txt", ".log")

    def can_parse(self, *, filename: str | None, content_type: str | None, sample_text: str) -> float:
        if filename and filename.lower().endswith(self.supported_extensions):
            return 0.9
        if content_type and "text/plain" in content_type:
            return 0.8
        return 0.4

    def parse(self, raw_bytes: bytes, *, filename: str | None = None) -> NormalizedDocument:
        text = raw_bytes.decode("utf-8", errors="replace").strip()
        segments = _parse_lines_to_segments(text)
        return NormalizedDocument(
            doc_id=hashlib.sha256(raw_bytes).hexdigest()[:16],
            source_filename=filename,
            detected_format="plain_text",
            document_date=_extract_doc_date(text),
            segments=segments,
            raw_text=text,
        )


class MarkdownMinutesParser:
    parser_id = "markdown_minutes"
    supported_extensions: tuple[str, ...] = (".md", ".markdown", ".vtt")

    def can_parse(self, *, filename: str | None, content_type: str | None, sample_text: str) -> float:
        if filename and filename.lower().endswith(self.supported_extensions):
            return 0.95
        if sample_text.lstrip().startswith("#") or _SPEAKER_LINE.search(sample_text):
            return 0.85
        return 0.3

    def parse(self, raw_bytes: bytes, *, filename: str | None = None) -> NormalizedDocument:
        text = raw_bytes.decode("utf-8", errors="replace").strip()
        segments = _parse_lines_to_segments(text)
        return NormalizedDocument(
            doc_id=hashlib.sha256(raw_bytes).hexdigest()[:16],
            source_filename=filename,
            detected_format="markdown_minutes",
            document_date=_extract_doc_date(text),
            segments=segments,
            raw_text=text,
        )


def _extract_doc_date(text: str) -> datetime | None:
    m = _DATE_HEADER.search(text[:500])
    if not m:
        return None
    normalized = m.group(1).replace("年", "-").replace("月", "-").replace("日", "").replace("/", "-")
    try:
        return datetime.fromisoformat(normalized)
    except ValueError:
        return None


def _parse_lines_to_segments(text: str) -> tuple[UtteranceSegment, ...]:
    segs: list[UtteranceSegment] = []
    for idx, line in enumerate(text.splitlines()):
        stripped = line.strip()
        if not stripped:
            continue
        m = _SPEAKER_LINE.match(stripped)
        if m:
            segs.append(
                UtteranceSegment(
                    segment_index=idx,
                    speaker_name=m.group(1),
                    timestamp_hint=None,
                    text=m.group(3).strip(),
                )
            )
        else:
            segs.append(
                UtteranceSegment(
                    segment_index=idx,
                    speaker_name=None,
                    timestamp_hint=None,
                    text=stripped,
                )
            )
    return tuple(segs)
