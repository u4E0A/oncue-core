"""Adapter & SPI tests: entry-point plugin discovery, parsers, and WebSimChannelAdapter."""

from __future__ import annotations

import pytest
from oncue.adapters.channels.web_sim import WebSimChannelAdapter
from oncue.adapters.parsers.builtin import MarkdownMinutesParser, PlainTextParser
from oncue.adapters.registry import discover_plugins
from oncue.domain.ports import OutboundAction


def test_entry_point_plugin_discovery_and_parsers() -> None:
    reg = discover_plugins()
    snap = reg.snapshot_names()
    assert "plain_text" in snap["parsers"]
    assert "markdown_minutes" in snap["parsers"]
    assert "web_sim" in snap["channels"]
    assert "sqlite" in snap["storage_backends"]
    assert "postgresql" in snap["storage_backends"]
    assert "mysql" in snap["storage_backends"]
    assert "local" in snap["blob_storages"]
    assert "s3" in snap["blob_storages"]
    assert "openai_compatible" in snap["llm_providers"]
    assert "commercial_extensions" in snap
    assert discover_plugins(include_commercial=False).snapshot_names()["commercial_extensions"] == []

    md_parser = MarkdownMinutesParser()
    doc = md_parser.parse(
        "2026-12-03 项目例会\n老陈 14:20: 小王明天测投影仪\n小王: 收到".encode(),
        filename="notes.md",
    )
    assert doc.detected_format == "markdown_minutes"
    assert doc.document_date is not None
    assert doc.segments[1].speaker_name == "老陈"

    txt = PlainTextParser().parse(b"plain note line")
    assert txt.detected_format == "plain_text"
    assert len(txt.segments) == 1


@pytest.mark.asyncio
async def test_channel_adapter_spi_contract() -> None:
    adapter = WebSimChannelAdapter()
    assert adapter.capabilities.supports_interactive_cards is True
    assert await adapter.verify_inbound({}, b'{"hello":1}') is True

    inbound = await adapter.parse_inbound(
        {
            "chat_type": "dm",
            "sender_uid": "ext_chen",
            "receiver_uid": "ext_wang",
            "text": "你明天交一下接口文档",
        }
    )
    assert inbound.channel_chat_type == "dm"
    assert inbound.external_receiver_id == "ext_wang"

    msg_id = await adapter.dispatch_action(
        OutboundAction(
            recipient_external_uid="ext_wang",
            recipient_channel_id=None,
            thread_id=None,
            card=None,
            fallback_text="前置任务已完成",
            correlation_id="corr_1",
        )
    )
    assert msg_id == "websim_msg_1"
