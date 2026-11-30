"""Reference ChannelAdapter SPI implementation (no mock LLM; deterministic webhook payload mapping)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal

from oncue.domain.ports import AdapterCapabilities, InboundEvent, OutboundAction


class WebSimChannelAdapter:
    channel_name = "web_sim"
    capabilities = AdapterCapabilities(
        supports_interactive_cards=True,
        supports_in_place_update=True,
        supports_threads=True,
        supports_direct_message=True,
        max_text_length=4000,
        supported_action_buttons=frozenset({"accept", "complete", "request_reschedule", "ack_cancel"}),
    )

    def __init__(self) -> None:
        self.dispatched: list[OutboundAction] = []

    async def verify_inbound(self, headers: dict[str, str], raw_body: bytes) -> bool:
        return bool(raw_body)

    async def parse_inbound(self, raw_payload: dict[str, Any]) -> InboundEvent:
        chat_type: Literal["dm", "group"] = "dm" if raw_payload.get("chat_type") == "dm" else "group"
        kind_raw = raw_payload.get("event_kind", "message")
        event_kind: Literal["message", "card_action", "command"] = (
            "card_action" if kind_raw == "card_action" else ("command" if kind_raw == "command" else "message")
        )
        return InboundEvent(
            channel_name=self.channel_name,
            external_event_id=str(raw_payload.get("event_id", "ext_0")),
            event_kind=event_kind,
            channel_chat_type=chat_type,
            external_sender_id=str(raw_payload["sender_uid"]),
            external_receiver_id=(str(raw_payload["receiver_uid"]) if raw_payload.get("receiver_uid") else None),
            external_channel_id=str(raw_payload.get("channel_id", "default")),
            received_at=datetime.now(UTC),
            text=raw_payload.get("text"),
            action_name=raw_payload.get("action_name"),
            action_task_id=raw_payload.get("action_task_id"),
            action_payload=dict(raw_payload.get("action_payload", {})),
            raw_metadata=dict(raw_payload),
        )

    async def dispatch_action(self, action: OutboundAction) -> str | None:
        self.dispatched.append(action)
        return f"websim_msg_{len(self.dispatched)}"

    async def update_message(self, external_message_id: str, action: OutboundAction) -> None:
        self.dispatched.append(action)
