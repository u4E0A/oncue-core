# Python Plugin & Adapter Development (SPI)

OnCue discovers adapters and extensions dynamically at runtime using Python standard [`importlib.metadata.entry_points`](https://docs.python.org/3/library/importlib.metadata.html#entry-points) without modifying core code ([`core/backend/oncue/adapters/registry.py`](../../core/backend/oncue/adapters/registry.py)).

---

## 1. Registered SPI Groups (8 Total)

| Entry-Point Group | Domain Protocol | Purpose |
| ----------------- | --------------- | ------- |
| `oncue.adapters.channel` | `ChannelAdapter` (`oncue.domain.ports`) | Two-way IM connectors (Feishu/Lark, Slack, Discord, Telegram) |
| `oncue.adapters.llm` | `LLMProvider` (`oncue.domain.ports`) | Custom or proprietary LLM runtime providers |
| `oncue.adapters.calendar` | `CalendarSyncAdapter` (`oncue.domain.ports`) | External calendar busy-slot importers (Google Calendar, CalDAV) |
| `oncue.parsers.ingest` | `IngestionParser` (`oncue.domain.ports`) | Custom document/transcript preprocessors (`.vtt`, `.docx`, Feishu Minutes) |
| `oncue.hooks.domain` | `DomainEventHook` (`oncue.domain.ports`) | Read-only event observers (audit export, telemetry, custom routing) |
| `oncue.storage.backend` | `StorageBackendFactory` (`oncue.domain.ports`) | Database persistence backends (built-in: `sqlite`, `postgresql`, `mysql`) |
| `oncue.storage.blob` | `BlobStorageFactory` (`oncue.domain.ports`) | Task attachment blob backends (built-in: `local`, `s3` via `boto3`) |
| `oncue.extensions.commercial` | `CommercialExtension` (`spi_version = 2`) & `BillingProvider` (`oncue.domain.commercial`) | Out-of-core paid plans, payment gateways, multi-DB `run_storage_migrations`, and mounted billing routers ([`extensions/README.md`](../../extensions/README.md)) |

All formal `Protocol` definitions and dataclasses live in [`core/backend/oncue/domain/ports.py`](../../core/backend/oncue/domain/ports.py) and [`core/backend/oncue/domain/commercial.py`](../../core/backend/oncue/domain/commercial.py).

> [!NOTE]
> **Runtime wiring status**: `oncue.storage.backend`, `oncue.storage.blob`, and `oncue.extensions.commercial` are actively invoked by the runtime container. The remaining five groups (`adapters.channel`, `adapters.llm`, `adapters.calendar`, `parsers.ingest`, `hooks.domain`) are currently discovered and surfaced in `GET /api/v1/capabilities`; for example, `POST /api/v1/parsers/upload` currently uses the built-in `MarkdownMinutesParser` and `PlainTextParser` directly rather than dispatching third-party `parsers.ingest` entry points.

---

## 2. Example 1: Custom Meeting Transcript Parser (`IngestionParser`)

Implement `can_parse()` and `parse()` returning `NormalizedDocument`:

```python
from __future__ import annotations

import hashlib
from oncue.domain.ports import NormalizedDocument, UtteranceSegment


class VttTranscriptParser:
    parser_id = "vtt_transcript"
    supported_extensions: tuple[str, ...] = (".vtt",)

    def can_parse(
        self,
        *,
        filename: str | None,
        content_type: str | None,
        sample_text: str,
    ) -> float:
        if filename and filename.lower().endswith(".vtt"):
            return 0.98
        if sample_text.lstrip().startswith("WEBVTT"):
            return 0.95
        return 0.0

    def parse(self, raw_bytes: bytes, *, filename: str | None = None) -> NormalizedDocument:
        raw = raw_bytes.decode("utf-8", errors="replace")
        lines = [
            ln.strip()
            for ln in raw.splitlines()
            if ln.strip() and not ln.strip().startswith("WEBVTT") and "-->" not in ln
        ]
        segments = tuple(
            UtteranceSegment(segment_index=i, speaker_name=None, timestamp_hint=None, text=ln)
            for i, ln in enumerate(lines)
        )
        return NormalizedDocument(
            doc_id=hashlib.sha256(raw_bytes).hexdigest()[:16],
            source_filename=filename,
            detected_format="webvtt",
            document_date=None,
            segments=segments,
            raw_text="\n".join(lines),
        )
```

---

## 3. Example 2: IM Channel Adapter (`ChannelAdapter`)

Declare `AdapterCapabilities` and translate `InteractiveCardSpec` payloads (`task_confirm`, `task_unlocked`, `task_conflict`, `task_cancelled`, `rebalance_choice`, `rebalance_team_a`, `slot_fill_request`):

```python
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from oncue.domain.ports import (
    AdapterCapabilities,
    InboundEvent,
    OutboundAction,
)


class CustomWebhookChannelAdapter:
    channel_name = "custom_chat"
    capabilities = AdapterCapabilities(
        supports_interactive_cards=True,
        supports_in_place_update=True,
        supports_threads=False,
        supports_direct_message=True,
        max_text_length=4000,
        supported_action_buttons=frozenset({"accept", "complete", "request_reschedule"}),
    )

    async def verify_inbound(self, headers: dict[str, str], raw_body: bytes) -> bool:
        return "x-chat-signature" in {k.lower() for k in headers}

    async def parse_inbound(self, raw_payload: dict[str, Any]) -> InboundEvent:
        return InboundEvent(
            channel_name=self.channel_name,
            external_event_id=str(raw_payload["event_id"]),
            event_kind="message",
            channel_chat_type="dm" if raw_payload.get("is_dm") else "group",
            external_sender_id=str(raw_payload["sender_uid"]),
            external_receiver_id=raw_payload.get("receiver_uid"),
            external_channel_id=str(raw_payload["channel_id"]),
            received_at=datetime.now(UTC),
            text=raw_payload.get("text"),
        )

    async def dispatch_action(self, action: OutboundAction) -> str | None:
        return f"ext_msg_{action.correlation_id}"

    async def update_message(self, external_message_id: str, action: OutboundAction) -> None:
        return None
```

*(Note: For direct messages, map platform `external_sender_id` and `external_receiver_id` to OnCue user IDs when constructing `PerspectiveMeta(..., input_mode="im_dm")`.)*

---

## 4. Packaging & Verifying Entry Points

Declare your adapters in your plugin package's `pyproject.toml`:

```toml
[project]
name = "oncue-plugin-custom"
version = "0.4.0"
requires-python = ">=3.11"
dependencies = ["oncue>=0.4.0"]

[project.entry-points."oncue.parsers.ingest"]
vtt = "oncue_plugin_custom.parsers:VttTranscriptParser"

[project.entry-points."oncue.adapters.channel"]
custom_chat = "oncue_plugin_custom.channel:CustomWebhookChannelAdapter"
```

Install into OnCue's project `.venv` and verify discovery:

```bash
./.venv/bin/python -m pip install -e /path/to/oncue-plugin-custom
./.venv/bin/python -c "from oncue.adapters.registry import discover_plugins; print(discover_plugins().snapshot_names())"
```

Refer to [`core/backend/oncue/domain/ports.py`](../../core/backend/oncue/domain/ports.py) and [`core/backend/oncue/domain/commercial.py`](../../core/backend/oncue/domain/commercial.py) for live signatures, and [`docs/specs/extensibility-and-api.md`](../specs/extensibility-and-api.md) for the historical design baseline.
