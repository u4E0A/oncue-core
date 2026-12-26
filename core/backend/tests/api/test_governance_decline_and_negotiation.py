"""API & governance tests for 3-tier roles, FLAT/HIERARCHICAL policy, Direct Decline, and AI Bargaining."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest
from oncue.api.app import create_app
from oncue.infra.config import Settings
from oncue.orchestrator.schemas import TaskNegotiationParseOutput


async def _register(client: httpx.AsyncClient, username: str, display_name: str) -> tuple[str, str, dict[str, str]]:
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
    tok = data["session_token"]
    hdr = {"Authorization": f"Bearer {tok}"}
    await client.patch("/api/v1/me/preferences", json={"direct_add_policy": "anyone"}, headers=hdr)
    return tok, data["user"]["user_id"], hdr


@pytest.mark.asyncio
async def test_scope_governance_presets_switches_and_role_hierarchy(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "gov_roles"))
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            _, owner_id, owner_hdr = await _register(client, "boss", "老板")
            _, lead_id, lead_hdr = await _register(client, "lead", "主管")
            _, dev_id, dev_hdr = await _register(client, "dev", "小王")
            _, peer_id, _ = await _register(client, "peer", "小李")

            sc_resp = await client.post("/api/v1/scopes", json={"name": "研发一组"}, headers=owner_hdr)
            assert sc_resp.status_code == 201
            scope = sc_resp.json()["scope"]
            scope_id = scope["scope_id"]
            assert scope["governance"] == {
                "mode": "FLAT",
                "allow_subordinate_direct_decline": True,
                "allow_member_assign_others": True,
                "allow_subordinate_cancel_superior_task": True,
            }

            for uname in ("lead", "dev", "peer"):
                add = await client.post(
                    f"/api/v1/scopes/{scope_id}/members/add-user",
                    json={"target_username": uname},
                    headers=owner_hdr,
                )
                assert add.status_code == 200

            # MEMBER cannot modify role or scope governance
            bad_role = await client.patch(
                f"/api/v1/scopes/{scope_id}/members/{dev_id}/role",
                json={"role": "ADMIN"},
                headers=dev_hdr,
            )
            assert bad_role.status_code == 403

            bad_gov = await client.patch(
                f"/api/v1/scopes/{scope_id}",
                json={"governance_mode": "HIERARCHICAL"},
                headers=dev_hdr,
            )
            assert bad_gov.status_code == 403

            # Sole OWNER cannot demote self
            sole_owner_demote = await client.patch(
                f"/api/v1/scopes/{scope_id}/members/{owner_id}/role",
                json={"role": "ADMIN"},
                headers=owner_hdr,
            )
            assert sole_owner_demote.status_code == 422

            # OWNER promotes lead -> ADMIN
            promote_lead = await client.patch(
                f"/api/v1/scopes/{scope_id}/members/{lead_id}/role",
                json={"role": "ADMIN"},
                headers=owner_hdr,
            )
            assert promote_lead.status_code == 200
            assert promote_lead.json()["member"]["role"] == "ADMIN"

            # ADMIN cannot modify OWNER or grant OWNER
            admin_touch_owner = await client.patch(
                f"/api/v1/scopes/{scope_id}/members/{owner_id}/role",
                json={"role": "MEMBER"},
                headers=lead_hdr,
            )
            assert admin_touch_owner.status_code == 403

            admin_grant_owner = await client.patch(
                f"/api/v1/scopes/{scope_id}/members/{dev_id}/role",
                json={"role": "OWNER"},
                headers=lead_hdr,
            )
            assert admin_grant_owner.status_code == 403

            # Switching to HIERARCHICAL applies strict defaults automatically
            hier = await client.patch(
                f"/api/v1/scopes/{scope_id}",
                json={"governance_mode": "HIERARCHICAL"},
                headers=lead_hdr,
            )
            assert hier.status_code == 200
            assert hier.json()["scope"]["governance"] == {
                "mode": "HIERARCHICAL",
                "allow_subordinate_direct_decline": False,
                "allow_member_assign_others": False,
                "allow_subordinate_cancel_superior_task": False,
            }

            # Under HIERARCHICAL: MEMBER cannot assign peer; ADMIN cannot assign OWNER; OWNER can assign dev
            mem_assign = await client.post(
                f"/api/v1/scopes/{scope_id}/tasks",
                json={"title": "越权指派", "assignee_id": peer_id},
                headers=dev_hdr,
            )
            assert mem_assign.status_code == 403

            admin_assign_owner = await client.post(
                f"/api/v1/scopes/{scope_id}/tasks",
                json={"title": "指派给老板", "assignee_id": owner_id},
                headers=lead_hdr,
            )
            assert admin_assign_owner.status_code == 403

            owner_assign_dev = await client.post(
                f"/api/v1/scopes/{scope_id}/tasks",
                json={"title": "老板派发接口设计", "assignee_id": dev_id},
                headers=owner_hdr,
            )
            assert owner_assign_dev.status_code == 201
            tid = owner_assign_dev.json()["task"]["task_id"]

            # MEMBER cannot cancel OWNER task under HIERARCHICAL strict defaults
            mem_cancel = await client.post(
                f"/api/v1/tasks/{tid}/actions",
                json={"action": "cancel"},
                headers=dev_hdr,
            )
            assert mem_cancel.status_code == 403

            # Toggle individual switch while staying HIERARCHICAL
            override = await client.patch(
                f"/api/v1/scopes/{scope_id}",
                json={"allow_subordinate_direct_decline": True},
                headers=owner_hdr,
            )
            assert override.status_code == 200
            assert override.json()["scope"]["governance"] == {
                "mode": "HIERARCHICAL",
                "allow_subordinate_direct_decline": True,
                "allow_member_assign_others": False,
                "allow_subordinate_cancel_superior_task": False,
            }

            # Switch back to FLAT restores permissive defaults
            flat = await client.patch(
                f"/api/v1/scopes/{scope_id}",
                json={"governance_mode": "FLAT"},
                headers=owner_hdr,
            )
            assert flat.status_code == 200
            assert flat.json()["scope"]["governance"] == {
                "mode": "FLAT",
                "allow_subordinate_direct_decline": True,
                "allow_member_assign_others": True,
                "allow_subordinate_cancel_superior_task": True,
            }


@pytest.mark.asyncio
async def test_direct_decline_vs_handoff_decline_and_inbox_flow(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "direct_decline"))
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            _, owner_id, owner_hdr = await _register(client, "leader", "组长")
            _, dev_id, dev_hdr = await _register(client, "member1", "小张")
            _, peer_id, peer_hdr = await _register(client, "member2", "小陈")

            sc_resp = await client.post("/api/v1/scopes", json={"name": "协作小组"}, headers=owner_hdr)
            scope_id = sc_resp.json()["scope"]["scope_id"]
            await client.post(
                f"/api/v1/scopes/{scope_id}/members/add-user",
                json={"target_username": "member1"},
                headers=owner_hdr,
            )
            await client.post(
                f"/api/v1/scopes/{scope_id}/members/add-user",
                json={"target_username": "member2"},
                headers=owner_hdr,
            )

            # 1. Under default FLAT mode, member1 sees can_direct_decline=True and can decline directly
            t1_resp = await client.post(
                f"/api/v1/scopes/{scope_id}/tasks",
                json={
                    "title": "梳理回归测试脚本",
                    "assignee_id": dev_id,
                    "due_at": "2026-12-04T14:00:00+08:00",
                    "duration_minutes": 60,
                    "time_mode": "EXACT",
                },
                headers=owner_hdr,
            )
            assert t1_resp.status_code == 201
            t1_id = t1_resp.json()["task"]["task_id"]

            dev_t1 = await client.get(f"/api/v1/tasks/{t1_id}", headers=dev_hdr)
            assert dev_t1.json()["task"]["permissions"]["can_direct_decline"] is True

            dec_resp = await client.post(
                f"/api/v1/tasks/{t1_id}/actions",
                json={"action": "decline", "payload": {"reason": "本周已有两个上线发布任务"}},
                headers=dev_hdr,
            )
            assert dec_resp.status_code == 200
            dec_task = dec_resp.json()["task"]
            assert dec_task["assignee_id"] == "UNASSIGNED"
            assert dec_task["state"] == "CONFLICT"

            # Leader Inbox receives a structured direct_decline notice and notification bell entry
            inbox_leader = await client.get("/api/v1/me/inbox", headers=owner_hdr)
            assert inbox_leader.status_code == 200
            negs = inbox_leader.json()["task_negotiations"]
            assert len(negs) == 1
            assert negs[0]["kind"] == "direct_decline"
            assert negs[0]["task_id"] == t1_id
            assert "已有两个上线发布任务" in negs[0]["raw_message"]

            notifs_leader = await client.get("/api/v1/me/notifications?unread_only=true", headers=owner_hdr)
            assert notifs_leader.status_code == 200
            assert any(n["kind"] == "task.declined" for n in notifs_leader.json()["items"])

            # Leader reassigning via PATCH auto-closes the open direct_decline card
            reassign_resp = await client.patch(
                f"/api/v1/tasks/{t1_id}",
                json={"assignee_id": peer_id},
                headers=owner_hdr,
            )
            assert reassign_resp.status_code == 200
            assert reassign_resp.json()["task"]["assignee_id"] == peer_id
            assert reassign_resp.json()["task"]["state"] == "PENDING_CONFIRM"
            inbox_after_reassign = await client.get("/api/v1/me/inbox", headers=owner_hdr)
            assert inbox_after_reassign.json()["task_negotiations"] == []

            # 2. Under HIERARCHICAL mode: direct decline is blocked for member2, EXCEPT incoming handoff decline works
            await client.patch(
                f"/api/v1/scopes/{scope_id}",
                json={"governance_mode": "HIERARCHICAL"},
                headers=owner_hdr,
            )
            peer_t1 = await client.get(f"/api/v1/tasks/{t1_id}", headers=peer_hdr)
            assert peer_t1.json()["task"]["permissions"]["can_direct_decline"] is False
            assert peer_t1.json()["task"]["permissions"]["can_negotiate"] is True

            blocked_decline = await client.post(
                f"/api/v1/tasks/{t1_id}/actions",
                json={"action": "decline", "payload": {"reason": "不接"}},
                headers=peer_hdr,
            )
            assert blocked_decline.status_code == 403

            # Owner creates self-task, starts handoff to peer -> peer CAN decline the incoming handoff
            t2_resp = await client.post(
                f"/api/v1/scopes/{scope_id}/tasks",
                json={"title": "接口文档汇总", "assignee_id": owner_id},
                headers=owner_hdr,
            )
            t2_id = t2_resp.json()["task"]["task_id"]
            ho = await client.post(
                f"/api/v1/tasks/{t2_id}/actions",
                json={"action": "handoff", "payload": {"to_user_id": peer_id}},
                headers=owner_hdr,
            )
            assert ho.status_code == 200
            assert ho.json()["task"]["pending_handoff_to"] == peer_id

            decline_ho = await client.post(
                f"/api/v1/tasks/{t2_id}/actions",
                json={"action": "decline", "payload": {"reason": "手头接口联调中，暂无法接手"}},
                headers=peer_hdr,
            )
            assert decline_ho.status_code == 200
            assert decline_ho.json()["task"]["pending_handoff_to"] is None
            assert decline_ho.json()["task"]["assignee_id"] == owner_id
            assert decline_ho.json()["task"]["state"] == "READY"


@dataclass
class _StubLLMClient:
    output: TaskNegotiationParseOutput

    def is_configured(self, role: str = "extraction") -> bool:
        del role
        return True

    async def generate_structured(self, **kwargs: Any) -> Any:
        return self.output


class _StubProvider:
    def __init__(self, output: TaskNegotiationParseOutput) -> None:
        self._client = _StubLLMClient(output)

    def for_user(self, user_id: str | None) -> _StubLLMClient:
        return self._client

    def for_principal(self, principal: Any, *, scope_id: str | None = None) -> _StubLLMClient:
        del principal, scope_id
        return self._client


@pytest.mark.asyncio
async def test_ai_bargain_parse_preview_ripple_and_leader_decisions(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "bargain_flow"))
    async with app.router.lifespan_context(app):
        container = app.state.container
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            _, owner_id, owner_hdr = await _register(client, "pm", "产品经理")
            _, dev_id, dev_hdr = await _register(client, "eng", "前端小陈")

            sc_resp = await client.post("/api/v1/scopes", json={"name": "上线项目组"}, headers=owner_hdr)
            scope_id = sc_resp.json()["scope"]["scope_id"]
            await client.post(
                f"/api/v1/scopes/{scope_id}/members/add-user",
                json={"target_username": "eng"},
                headers=owner_hdr,
            )
            await client.patch(
                f"/api/v1/scopes/{scope_id}",
                json={"governance_mode": "HIERARCHICAL"},
                headers=owner_hdr,
            )

            # Upstream task assigned to dev, and downstream task depending on it at 2026-12-08T16:00+08:00
            t_up = await client.post(
                f"/api/v1/scopes/{scope_id}/tasks",
                json={
                    "title": "完成登录重构",
                    "assignee_id": dev_id,
                    "due_at": "2026-12-05T10:00:00+08:00",
                    "duration_minutes": 60,
                    "time_mode": "EXACT",
                    "deliverable": "完整登录页+单测",
                },
                headers=owner_hdr,
            )
            assert t_up.status_code == 201
            up_id = t_up.json()["task"]["task_id"]

            t_down = await client.post(
                f"/api/v1/scopes/{scope_id}/tasks",
                json={
                    "title": "全流程验收",
                    "assignee_id": owner_id,
                    "due_at": "2026-12-08T15:30:00+08:00",
                    "duration_minutes": 60,
                    "time_mode": "EXACT",
                    "depends_on": [up_id],
                },
                headers=owner_hdr,
            )
            assert t_down.status_code == 201

            # 1. Without configured LLM, parse endpoint fails cleanly with 503 LLM_NOT_CONFIGURED (no mock fallback)
            no_llm = await client.post(
                f"/api/v1/tasks/{up_id}/negotiations/parse",
                json={"message": "周五赶不完，改成下周二下午三点交一个半小时，先交核心登录页。"},
                headers=dev_hdr,
            )
            assert no_llm.status_code == 503
            assert no_llm.json()["code"] == "LLM_NOT_CONFIGURED"

            # 2. With LLM configured (stubbed in test), parse returns structured proposal + cascade impact BEFORE send
            container.llm_provider = _StubProvider(  # type: ignore[assignment]
                TaskNegotiationParseOutput(
                    stance="COUNTER_TERMS",
                    proposed_due_at="2026-12-08T15:00:00+08:00",
                    proposed_duration_minutes=90,
                    proposed_time_mode="EXACT",
                    proposed_deliverable="先交付核心登录页，单测顺延一天",
                    proposed_checklist=["登录表单改造", "Token 刷新联调"],
                    summary_for_recipient="建议顺延至 12/08 15:00（90分钟），先交付核心登录页。",
                )
            )
            parsed = await client.post(
                f"/api/v1/tasks/{up_id}/negotiations/parse",
                json={"message": "周五赶不完，改成下周二下午三点交一个半小时，先交付核心登录页，单测顺延一天。"},
                headers=dev_hdr,
            )
            assert parsed.status_code == 200, parsed.text
            p_data = parsed.json()
            assert p_data["parse_source"] == "llm"
            assert p_data["stance"] == "COUNTER_TERMS"
            assert p_data["proposed_changes"]["duration_minutes"] == 90
            assert p_data["proposed_changes"]["deliverable"] == "先交付核心登录页，单测顺延一天"
            # 15:00 + 90m = 16:30 > downstream 15:30 -> triggers deterministic cascade alert
            assert p_data["impact_summary"]["causes_cascade"] is True
            assert "全流程验收" in p_data["impact_summary"]["downstream_titles"]

            # Must not persist until member submits
            pre_list = await client.get(f"/api/v1/tasks/{up_id}/negotiations", headers=dev_hdr)
            assert pre_list.json()["items"] == []

            # 3. Member tweets preview (adjusts duration to 60m after seeing cascade warning) and submits
            edited_changes = dict(p_data["proposed_changes"])
            edited_changes["duration_minutes"] = 60
            edited_changes["due_at"] = "2026-12-08T14:00:00+08:00"
            sub = await client.post(
                f"/api/v1/tasks/{up_id}/negotiations",
                json={
                    "raw_message": "周二下午两点一个小时内交核心登录页，单测后补。",
                    "stance": "COUNTER_TERMS",
                    "summary_for_recipient": "调整为 12/08 14:00（60分钟），避开下游全流程验收时段。",
                    "proposed_changes": edited_changes,
                    "parse_source": "llm",
                },
                headers=dev_hdr,
            )
            assert sub.status_code == 201, sub.text
            neg_id = sub.json()["negotiation"]["negotiation_id"]
            assert sub.json()["negotiation"]["status"] == "OPEN"
            assert sub.json()["negotiation"]["impact_summary"]["causes_cascade"] is False

            # PM sees structured decision card in Inbox + notification bell
            pm_inbox = await client.get("/api/v1/me/inbox", headers=owner_hdr)
            assert len(pm_inbox.json()["task_negotiations"]) == 1
            assert pm_inbox.json()["task_negotiations"][0]["negotiation_id"] == neg_id

            # 4. PM counters once (back to PENDING_CONFIRM) -> dev submits manual proposal -> PM accepts!
            cnt = await client.post(
                f"/api/v1/tasks/{up_id}/negotiations/{neg_id}/resolve",
                json={
                    "decision": "counter",
                    "reply": "改成 12/07 上午 10:00 可以吗？",
                    "due_at": "2026-12-07T10:00:00+08:00",
                    "duration_minutes": 60,
                    "time_mode": "EXACT",
                },
                headers=owner_hdr,
            )
            assert cnt.status_code == 200
            assert cnt.json()["negotiation"]["status"] == "COUNTERED"
            assert cnt.json()["task"]["state"] == "PENDING_CONFIRM"

            sub2 = await client.post(
                f"/api/v1/tasks/{up_id}/negotiations",
                json={
                    "raw_message": "好，12/07 10:00 确认没问题，但只先交登录核心页。",
                    "stance": "PROPOSE_CHANGES",
                    "summary_for_recipient": "同意 12/07 10:00，范围收敛为核心登录页。",
                    "proposed_changes": {
                        "due_at": "2026-12-07T10:00:00+08:00",
                        "duration_minutes": 60,
                        "time_mode": "EXACT",
                        "deliverable": "核心登录页（含单测）",
                    },
                    "parse_source": "manual",
                },
                headers=dev_hdr,
            )
            assert sub2.status_code == 201
            neg2_id = sub2.json()["negotiation"]["negotiation_id"]

            acc = await client.post(
                f"/api/v1/tasks/{up_id}/negotiations/{neg2_id}/resolve",
                json={"decision": "accept", "reply": "成交，按新方案推进。"},
                headers=owner_hdr,
            )
            assert acc.status_code == 200
            acc_task = acc.json()["task"]
            assert acc_task["deliverable"] == "核心登录页（含单测）"
            assert acc_task["due_at"].startswith("2026-12-07T10:00:00")
            assert acc_task["state"] == "READY"
            assert acc.json()["negotiation"]["status"] == "ACCEPTED"

            # Dev receives task.negotiation_resolved bell notification
            dev_notifs = await client.get("/api/v1/me/notifications", headers=dev_hdr)
            assert dev_notifs.status_code == 200
            assert any(n["kind"] == "task.negotiation_resolved" for n in dev_notifs.json()["items"])

            # 5. Cover reject, release_unassigned, reassign, and cancel_task leader decisions
            t_extra = await client.post(
                f"/api/v1/scopes/{scope_id}/tasks",
                json={"title": "清理缓存脚本", "assignee_id": dev_id},
                headers=owner_hdr,
            )
            extra_id = t_extra.json()["task"]["task_id"]
            sub_r = await client.post(
                f"/api/v1/tasks/{extra_id}/negotiations",
                json={"raw_message": "先跳过这个脚本？", "stance": "SUGGEST_CANCEL"},
                headers=dev_hdr,
            )
            neg_r = sub_r.json()["negotiation"]["negotiation_id"]
            rej = await client.post(
                f"/api/v1/tasks/{extra_id}/negotiations/{neg_r}/resolve",
                json={"decision": "reject", "reply": "本周必须保留，按原范围执行"},
                headers=owner_hdr,
            )
            assert rej.status_code == 200
            assert rej.json()["negotiation"]["status"] == "REJECTED"

            sub_rel = await client.post(
                f"/api/v1/tasks/{extra_id}/negotiations",
                json={"raw_message": "请释放给其他空闲同事处理", "stance": "REQUEST_REASSIGN"},
                headers=dev_hdr,
            )
            neg_rel = sub_rel.json()["negotiation"]["negotiation_id"]
            rel = await client.post(
                f"/api/v1/tasks/{extra_id}/negotiations/{neg_rel}/resolve",
                json={"decision": "release_unassigned"},
                headers=owner_hdr,
            )
            assert rel.status_code == 200
            assert rel.json()["task"]["assignee_id"] == "UNASSIGNED"
            assert rel.json()["task"]["state"] == "CONFLICT"

            t_cancel_neg = await client.post(
                f"/api/v1/scopes/{scope_id}/tasks",
                json={"title": "旧版导出适配", "assignee_id": dev_id},
                headers=owner_hdr,
            )
            cancel_id = t_cancel_neg.json()["task"]["task_id"]
            sub_c = await client.post(
                f"/api/v1/tasks/{cancel_id}/negotiations",
                json={"raw_message": "新接口已废弃此适配，建议取消", "stance": "SUGGEST_CANCEL"},
                headers=dev_hdr,
            )
            neg_c = sub_c.json()["negotiation"]["negotiation_id"]
            cancelled = await client.post(
                f"/api/v1/tasks/{cancel_id}/negotiations/{neg_c}/resolve",
                json={"decision": "cancel_task", "reply": "确认废弃"},
                headers=owner_hdr,
            )
            assert cancelled.status_code == 200
            assert cancelled.json()["task"]["state"] == "DONE"
