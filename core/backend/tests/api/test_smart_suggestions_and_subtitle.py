"""Tests for two-tier smart suggestions (deterministic + on-demand AI) and formal default site subtitle."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest
from oncue.api.app import create_app
from oncue.infra.config import Settings
from oncue.infra.sqlite.migrator import apply_sqlite_migrations, open_sqlite_connection
from oncue.orchestrator.schemas import (
    AINegotiationSuggestionItem,
    AINegotiationSuggestionsOutput,
    AITaskSuggestionItem,
    AITaskSuggestionsOutput,
)


async def _register(client: httpx.AsyncClient, username: str, display_name: str) -> tuple[str, dict[str, str]]:
    resp = await client.post(
        "/api/v1/auth/register",
        json={
            "username": username,
            "display_name": display_name,
            "password": "password123",
            "email": f"{username}@oncue.dev",
        },
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    hdr = {"Authorization": f"Bearer {data['session_token']}"}
    await client.patch("/api/v1/me/preferences", json={"direct_add_policy": "anyone"}, headers=hdr)
    return data["user"]["user_id"], hdr


def test_default_site_subtitle_and_migration_0008_upgrade(tmp_path: Path) -> None:
    db_path = tmp_path / "subtitle_upgrade.db"
    apply_sqlite_migrations(db_path)
    # Simulate an existing instance upgraded from pre-0008 defaults
    conn_init = open_sqlite_connection(db_path)
    conn_init.execute("DELETE FROM schema_migrations WHERE version = '0008_update_default_site_subtitle'")
    conn_init.execute(
        "UPDATE instance_settings SET site_subtitle = '单人 / 团队统一排期工作台' WHERE singleton_id = 1"
    )
    conn_init.commit()
    conn_init.close()

    # Re-applying applies 0008 automatically and updates untouched legacy default subtitle
    apply_sqlite_migrations(db_path)
    conn_upgraded = open_sqlite_connection(db_path)
    row = conn_upgraded.execute("SELECT site_subtitle FROM instance_settings WHERE singleton_id = 1").fetchone()
    assert row is not None
    assert row["site_subtitle"] == "团队协作与日程协调系统"

    # Custom subtitle must NOT be overwritten
    conn_upgraded.execute(
        "UPDATE instance_settings SET site_subtitle = 'Acme Lab 研发协作中心' WHERE singleton_id = 1"
    )
    conn_upgraded.execute("DELETE FROM schema_migrations WHERE version = '0008_update_default_site_subtitle'")
    conn_upgraded.commit()
    conn_upgraded.close()

    apply_sqlite_migrations(db_path)
    conn_check = open_sqlite_connection(db_path)
    row2 = conn_check.execute("SELECT site_subtitle FROM instance_settings WHERE singleton_id = 1").fetchone()
    assert row2 is not None
    assert row2["site_subtitle"] == "Acme Lab 研发协作中心"
    conn_check.close()


@dataclass
class _FakeSuggestClient:
    neg_out: AINegotiationSuggestionsOutput
    assign_out: AITaskSuggestionsOutput

    def is_configured(self, role: str = "extraction") -> bool:
        del role
        return True

    async def generate_structured(self, *, output_schema: type[Any], **kwargs: Any) -> Any:
        if output_schema is AINegotiationSuggestionsOutput:
            return self.neg_out
        if output_schema is AITaskSuggestionsOutput:
            return self.assign_out
        raise AssertionError(f"Unexpected schema {output_schema}")


class _FakeSuggestProvider:
    def __init__(
        self,
        neg_out: AINegotiationSuggestionsOutput,
        assign_out: AITaskSuggestionsOutput,
    ) -> None:
        self._client = _FakeSuggestClient(neg_out=neg_out, assign_out=assign_out)

    def for_user(self, user_id: str | None) -> _FakeSuggestClient:
        return self._client

    def for_principal(self, principal: Any, *, scope_id: str | None = None) -> _FakeSuggestClient:
        del principal, scope_id
        return self._client


@pytest.mark.asyncio
async def test_two_tier_suggestions_for_negotiation_decline_and_assignment(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "smart_suggest"))
    async with app.router.lifespan_context(app):
        container = app.state.container
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # 0. Capabilities reports localized default subtitle cleanly (default en + zh-CN)
            caps = await client.get("/api/v1/capabilities")
            assert caps.status_code == 200
            assert caps.json()["site"]["site_subtitle"] == "Team scheduling and coordination"
            assert caps.headers.get("Content-Language") == "en"
            caps_zh = await client.get("/api/v1/capabilities", headers={"Accept-Language": "zh-CN"})
            assert caps_zh.status_code == 200
            assert caps_zh.json()["site"]["site_subtitle"] == "团队协作与日程协调系统"
            assert caps_zh.headers.get("Content-Language") == "zh-CN"

            _, leader_hdr = await _register(client, "boss", "张组长")
            dev_id, dev_hdr = await _register(client, "dev1", "李研发")
            peer_id, _ = await _register(client, "peer1", "王测试")

            sc_resp = await client.post("/api/v1/scopes", json={"name": "平台工程组"}, headers=leader_hdr)
            scope_id = sc_resp.json()["scope"]["scope_id"]
            await client.post(
                f"/api/v1/scopes/{scope_id}/members/add-user",
                json={"target_username": "dev1"},
                headers=leader_hdr,
            )
            await client.post(
                f"/api/v1/scopes/{scope_id}/members/add-user",
                json={"target_username": "peer1"},
                headers=leader_hdr,
            )

            # Give dev1 a HARD_LOCK blocking task so free_slots advances past it, and give dev1 1 active load vs peer1 0
            t1_resp = await client.post(
                f"/api/v1/scopes/{scope_id}/tasks",
                json={
                    "title": "网关鉴权改造",
                    "assignee_id": dev_id,
                    "due_at": "2026-12-03T10:00:00+08:00",
                    "duration_minutes": 90,
                    "time_mode": "EXACT",
                    "deliverable": "完整网关鉴权模块",
                    "checklist": ["Token 校验", "限流策略"],
                },
                headers=leader_hdr,
            )
            assert t1_resp.status_code == 201
            t1_id = t1_resp.json()["task"]["task_id"]

            # 1. Layer 1 Scope Task Assignment Suggestions (zero LLM required)
            sc_sug = await client.get(
                f"/api/v1/scopes/{scope_id}/suggestions?assignee_id={peer_id}",
                headers=leader_hdr,
            )
            assert sc_sug.status_code == 200, sc_sug.text
            sc_data = sc_sug.json()
            assert sc_data["assignee_id"] == peer_id
            assert len(sc_data["assignee_free_slots"]) >= 1
            assert len(sc_data["member_loads"]) == 3
            assert any("Review: 网关鉴权改造" in item["title"] for item in sc_data["task_suggestions"])
            sc_sug_zh = await client.get(
                f"/api/v1/scopes/{scope_id}/suggestions?assignee_id={peer_id}",
                headers={**leader_hdr, "Accept-Language": "zh-CN"},
            )
            assert any("验收：网关鉴权改造" in item["title"] for item in sc_sug_zh.json()["task_suggestions"])

            # 1b. Personal scope uses personal presets, never team meeting presets
            personal_sug = await client.get(
                f"/api/v1/scopes/personal/{dev_id}/suggestions",
                headers=dev_hdr,
            )
            assert personal_sug.status_code == 200, personal_sug.text
            personal_titles = {item["title"] for item in personal_sug.json()["task_suggestions"]}
            assert "Plan today's priorities" in personal_titles
            assert "Weekly team sync" not in personal_titles
            personal_sug_zh = await client.get(
                f"/api/v1/scopes/personal/{dev_id}/suggestions",
                headers={**dev_hdr, "Accept-Language": "zh-CN"},
            )
            personal_titles_zh = {item["title"] for item in personal_sug_zh.json()["task_suggestions"]}
            assert "整理今日核心待办" in personal_titles_zh
            assert "组织本周需求进度对齐" not in personal_titles_zh

            # 2. Layer 1 Task Negotiation & Decline Suggestions (zero LLM required)
            neg_sug = await client.get(f"/api/v1/tasks/{t1_id}/negotiations/suggestions", headers=dev_hdr)
            assert neg_sug.status_code == 200, neg_sug.text
            neg_data = neg_sug.json()
            assert len(neg_data["decline_reasons"]) >= 3
            presets = neg_data["negotiation_presets"]
            assert any(p["stance"] == "COUNTER_TERMS" and p["source"] == "deterministic" for p in presets)
            # Lowest-load active peer (王测试 has 0 active tasks vs 李研发) appears cleanly
            assert any(
                p["stance"] == "REQUEST_REASSIGN"
                and p["proposed_changes"].get("suggested_assignee_id") == peer_id
                for p in presets
            )

            # 3. Layer 2 AI suggestion endpoints fail explicitly with 503 when LLM is unconfigured
            no_llm_neg = await client.post(
                f"/api/v1/tasks/{t1_id}/negotiations/suggestions/ai",
                headers=dev_hdr,
            )
            assert no_llm_neg.status_code == 503
            assert no_llm_neg.json()["code"] == "LLM_NOT_CONFIGURED"

            no_llm_sc = await client.post(
                f"/api/v1/scopes/{scope_id}/suggestions/ai",
                json={"assignee_id": peer_id, "hint": "压测准备"},
                headers=leader_hdr,
            )
            assert no_llm_sc.status_code == 503
            assert no_llm_sc.json()["code"] == "LLM_NOT_CONFIGURED"

            # 4. With configured LLM (stubbed in test), Layer 2 returns reconciled & width-clamped suggestions
            container.llm_provider = _FakeSuggestProvider(  # type: ignore[assignment]
                neg_out=AINegotiationSuggestionsOutput(
                    items=[
                        AINegotiationSuggestionItem(
                            label="先交 Token 核心",
                            description="优先打通登录链路",
                            stance="PROPOSE_CHANGES",
                            proposed_duration_minutes=60,
                            proposed_deliverable="Token 校验接口与单测",
                            proposed_checklist=["JWT 验签", "单元测试"],
                            raw_message="建议先交付 Token 校验接口与单测，限流放下一轮。",
                            summary_for_recipient="先交付 Token 校验核心接口，工时缩至 60 分钟",
                        ),
                        AINegotiationSuggestionItem(
                            label="转交王测试协同",
                            stance="REQUEST_REASSIGN",
                            suggested_assignee_id="王测试",
                            summary_for_recipient="建议转交王测试并行处理",
                        ),
                    ]
                ),
                assign_out=AITaskSuggestionsOutput(
                    items=[
                        AITaskSuggestionItem(
                            title="编写鉴权压测用例并执行回归验证测试确认通过上线标准",  # > 30 units -> clamped!
                            checklist=["准备 1k QPS 压测脚本", "确认 P99 延迟指标"],
                            deliverable="压测评估报告",
                            suggested_assignee_id="王测试",
                            time_mode="EXACT",
                            proposed_due_at="2026-12-04T15:00:00+08:00",
                            duration_minutes=90,
                            description="AI 结合网关鉴权任务推荐",
                        )
                    ]
                ),
            )

            ai_neg = await client.post(
                f"/api/v1/tasks/{t1_id}/negotiations/suggestions/ai",
                headers=dev_hdr,
            )
            assert ai_neg.status_code == 200, ai_neg.text
            ai_neg_items = ai_neg.json()["items"]
            assert len(ai_neg_items) == 2
            assert ai_neg_items[0]["source"] == "llm"
            assert ai_neg_items[1]["proposed_changes"]["suggested_assignee_id"] == peer_id

            ai_sc = await client.post(
                f"/api/v1/scopes/{scope_id}/suggestions/ai",
                json={"assignee_id": peer_id, "hint": "压测准备"},
                headers=leader_hdr,
            )
            assert ai_sc.status_code == 200, ai_sc.text
            ai_sc_items = ai_sc.json()["items"]
            assert len(ai_sc_items) == 1
            assert ai_sc_items[0]["source"] == "llm"
            assert ai_sc_items[0]["assignee_id"] == peer_id
            assert len(ai_sc_items[0]["title"]) <= 15
