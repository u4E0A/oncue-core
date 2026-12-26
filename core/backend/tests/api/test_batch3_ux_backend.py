"""Regression and integration tests for Batch 3 backend optimizations."""

from __future__ import annotations

from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import pytest
from oncue.api.app import create_app
from oncue.domain.models import Rigidity, TimeBlock, UserPreferences, WorkPreset
from oncue.domain.rules.time_resolver import suggest_free_slots
from oncue.infra.config import Settings
from oncue.infra.sql.dialect import DBAPIConnectionAdapter


@pytest.mark.asyncio
async def test_batched_schedule_hydration_avoids_n_plus_one_queries(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app = create_app(Settings(data_dir=tmp_path / "batch3_hydration"))
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            reg = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "linxi",
                    "display_name": "林希",
                    "password": "password-123",
                },
            )
            assert reg.status_code == 200
            user_id = reg.json()["user"]["user_id"]
            headers = {"Authorization": f"Bearer {reg.json()['session_token']}"}

            fact_resp = await client.post(
                "/api/v1/scopes/default/facts",
                headers=headers,
                json={"label": "接口网关", "definition": "统一域名", "value": "https://api.example.com"},
            )
            assert fact_resp.status_code == 201
            fact_id = fact_resp.json()["fact"]["fact_id"]

            root_resp = await client.post(
                "/api/v1/scopes/default/tasks",
                headers=headers,
                json={
                    "title": "根任务",
                    "assignee_id": user_id,
                    "time_mode": "FLEXIBLE",
                    "fact_refs": [fact_id],
                },
            )
            assert root_resp.status_code == 201
            root_id = root_resp.json()["task"]["task_id"]

            for idx in range(19):
                resp = await client.post(
                    "/api/v1/scopes/default/tasks",
                    headers=headers,
                    json={
                        "title": f"子任务{idx}",
                        "assignee_id": user_id,
                        "time_mode": "FLEXIBLE",
                        "depends_on": [root_id],
                        "fact_refs": [fact_id],
                    },
                )
                assert resp.status_code == 201

            select_queries: list[str] = []
            orig_execute = DBAPIConnectionAdapter.execute

            background_tables = (
                "pending_notifications",
                "webhook_deliveries",
                "webhook_subscriptions",
            )

            def recording_execute(self: Any, sql: str, params: Any = ()) -> Any:
                clean = sql.strip()
                lower = clean.lower()
                if lower.startswith("select") and not any(tbl in lower for tbl in background_tables):
                    select_queries.append(clean)
                return orig_execute(self, sql, params)

            monkeypatch.setattr(DBAPIConnectionAdapter, "execute", recording_execute)

            select_queries.clear()
            my_sched = await client.get("/api/v1/me/schedule", headers=headers)
            assert my_sched.status_code == 200
            flex = my_sched.json()["flex_tasks"]
            assert len(flex) == 20
            child_sample = next(item for item in flex if item["title"] == "子任务0")
            assert child_sample["depends_on"] == [root_id]
            assert child_sample["fact_refs"] == [fact_id]
            assert child_sample["linked_facts"][0]["value"] == "https://api.example.com"
            assert sum(1 for q in select_queries if "task_dependencies" in q) <= 2
            assert sum(1 for q in select_queries if "task_fact_refs" in q) <= 2
            assert sum(1 for q in select_queries if "canonical_facts" in q) <= 1
            # Constant O(1) statement count regardless of task count
            assert len(select_queries) <= 20

            select_queries.clear()
            scope_sched = await client.get("/api/v1/scopes/default/schedule", headers=headers)
            assert scope_sched.status_code == 200
            assert len(scope_sched.json()["items"]) == 20
            assert sum(1 for q in select_queries if "task_dependencies" in q) == 1
            assert sum(1 for q in select_queries if "task_fact_refs" in q) == 1
            assert len(select_queries) <= 20


@pytest.mark.asyncio
async def test_completed_flexible_tasks_follow_schedule_filters(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "flex_schedule"))
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            reg = await client.post(
                "/api/v1/auth/register",
                json={"username": "alice", "display_name": "Alice", "password": "password-123"},
            )
            assert reg.status_code == 200
            headers = {"Authorization": f"Bearer {reg.json()['session_token']}"}
            task = await client.post(
                "/api/v1/scopes/default/tasks",
                headers=headers,
                json={"title": "Review", "assignee_id": reg.json()["user"]["user_id"], "time_mode": "FLEXIBLE"},
            )
            assert task.status_code == 201
            task_id = task.json()["task"]["task_id"]
            done = await client.post(
                f"/api/v1/tasks/{task_id}/actions", headers=headers, json={"action": "complete"}
            )
            assert done.status_code == 200
            for query, visible in [
                ("", False),
                ("?include_done=true", True),
                ("?include_done=true&include_flex=false", False),
            ]:
                schedule = await client.get("/api/v1/me/schedule" + query, headers=headers)
                assert schedule.status_code == 200
                items = schedule.json()["flex_tasks"]
                assert any(item["task_id"] == task_id and item["state"] == "DONE" for item in items) is visible


@pytest.mark.asyncio
async def test_admin_audit_logs_and_users_search_pagination(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "batch3_admin_page"))
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            r_adm = await client.post(
                "/api/v1/auth/register",
                json={"username": "admin1", "display_name": "管理员", "password": "password-123"},
            )
            assert r_adm.status_code == 200
            adm_headers = {"Authorization": f"Bearer {r_adm.json()['session_token']}"}

            for name in ("u_alpha", "u_beta", "u_gamma"):
                r_u = await client.post(
                    "/api/v1/auth/register",
                    json={"username": name, "display_name": name, "password": "password-123"},
                )
                assert r_u.status_code == 200

            step = await client.post(
                "/api/v1/admin/auth/step-up",
                headers=adm_headers,
                json={"password": "password-123"},
            )
            assert step.status_code == 200
            admin_headers = {
                **adm_headers,
                "X-Admin-Token": step.json()["admin_token"],
            }

            users_p1 = await client.get(
                "/api/v1/admin/users",
                headers=admin_headers,
                params={"limit": 2, "offset": 0},
            )
            assert users_p1.status_code == 200
            assert users_p1.json()["total"] == 4
            assert len(users_p1.json()["items"]) == 2

            users_p2 = await client.get(
                "/api/v1/admin/users",
                headers=admin_headers,
                params={"limit": 2, "offset": 2},
            )
            assert users_p2.status_code == 200
            assert len(users_p2.json()["items"]) == 2
            assert {u["username"] for u in users_p1.json()["items"]}.isdisjoint(
                {u["username"] for u in users_p2.json()["items"]}
            )

            # Generate searchable admin audit log entries
            for idx, title in enumerate(("AlphaNotice", "BetaNotice", "AlphaFollowup"), start=1):
                res_b = await client.post(
                    "/api/v1/admin/notifications/broadcast",
                    headers=admin_headers,
                    json={"title": f"{title}_{idx}", "body": f"Body {title}"},
                )
                assert res_b.status_code == 200

            filtered = await client.get(
                "/api/v1/admin/audit-logs",
                headers=admin_headers,
                params={"q": "AlphaNotice", "limit": 10, "offset": 0},
            )
            assert filtered.status_code == 200
            assert filtered.json()["total"] >= 1
            assert all("AlphaNotice" in log["summary"] for log in filtered.json()["items"])

            paged = await client.get(
                "/api/v1/admin/audit-logs",
                headers=admin_headers,
                params={"limit": 2, "offset": 1},
            )
            assert paged.status_code == 200
            assert paged.json()["total"] >= 3
            assert len(paged.json()["items"]) == 2


@pytest.mark.asyncio
async def test_scope_member_remove_and_self_leave_rules(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "batch3_scope_members"))
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            r_owner = await client.post(
                "/api/v1/auth/register",
                json={"username": "owner", "display_name": "Owner", "password": "password-123"},
            )
            owner_id = r_owner.json()["user"]["user_id"]
            personal_scope = r_owner.json()["user"]["personal_scope_id"]
            owner_headers = {"Authorization": f"Bearer {r_owner.json()['session_token']}"}

            r_m1 = await client.post(
                "/api/v1/auth/register",
                json={"username": "member1", "display_name": "Member1", "password": "password-123"},
            )
            m1_id = r_m1.json()["user"]["user_id"]
            m1_headers = {"Authorization": f"Bearer {r_m1.json()['session_token']}"}
            await client.patch("/api/v1/me/preferences", headers=m1_headers, json={"direct_add_policy": "anyone"})

            r_m2 = await client.post(
                "/api/v1/auth/register",
                json={"username": "member2", "display_name": "Member2", "password": "password-123"},
            )
            m2_id = r_m2.json()["user"]["user_id"]
            m2_headers = {"Authorization": f"Bearer {r_m2.json()['session_token']}"}
            await client.patch("/api/v1/me/preferences", headers=m2_headers, json={"direct_add_policy": "anyone"})

            # Personal scope forbids member removal (403)
            r_personal = await client.delete(
                f"/api/v1/scopes/{personal_scope}/members/{owner_id}",
                headers=owner_headers,
            )
            assert r_personal.status_code == 403

            # Sole owner cannot leave default workspace (422)
            r_sole = await client.delete(
                f"/api/v1/scopes/default/members/{owner_id}",
                headers=owner_headers,
            )
            assert r_sole.status_code == 422

            # Add member1 and member2 to default workspace
            assert (
                await client.post(
                    "/api/v1/scopes/default/members/add-user",
                    headers=owner_headers,
                    json={"target_username": "member1"},
                )
            ).status_code == 200
            assert (
                await client.post(
                    "/api/v1/scopes/default/members/add-user",
                    headers=owner_headers,
                    json={"target_username": "member2"},
                )
            ).status_code == 200

            # Create an active task assigned to member1
            t_resp = await client.post(
                "/api/v1/scopes/default/tasks",
                headers=owner_headers,
                json={"title": "待交接任务", "assignee_id": m1_id, "time_mode": "TBD"},
            )
            assert t_resp.status_code == 201
            task_id = t_resp.json()["task"]["task_id"]

            # Ordinary member cannot remove another member (403)
            r_forbid = await client.delete(
                f"/api/v1/scopes/default/members/{m1_id}",
                headers=m2_headers,
            )
            assert r_forbid.status_code == 403

            # Owner removes member1 -> active task resets to UNASSIGNED
            r_remove = await client.delete(
                f"/api/v1/scopes/default/members/{m1_id}",
                headers=owner_headers,
            )
            assert r_remove.status_code == 200
            assert r_remove.json()["removed"] is True
            assert r_remove.json()["unassigned_tasks"] == 1

            task_after = await client.get(f"/api/v1/tasks/{task_id}", headers=owner_headers)
            assert task_after.status_code == 200
            assert task_after.json()["task"]["assignee_id"] == "UNASSIGNED"

            # Member2 can self-leave cleanly
            r_leave = await client.delete(
                f"/api/v1/scopes/default/members/{m2_id}",
                headers=m2_headers,
            )
            assert r_leave.status_code == 200
            assert r_leave.json()["removed"] is True


def test_suggest_free_slots_prefers_weekdays_before_weekend_fallback() -> None:
    tz = ZoneInfo("Asia/Shanghai")
    prefs = UserPreferences(
        user_id="u_work",
        work_preset=WorkPreset.STANDARD_9_18,
        work_start_min=9 * 60,
        work_end_min=18 * 60,
        timezone="Asia/Shanghai",
    )
    # 2026-12-04 is Friday 17:45 (only 15m left -> insufficient for 60m)
    friday_evening = datetime(2026, 12, 4, 17, 45, 0, tzinfo=tz)
    assert friday_evening.weekday() == 4

    slots = suggest_free_slots(
        search_from=friday_evening,
        duration_minutes=60,
        blocks=[],
        prefs=prefs,
        scope=None,
        max_suggestions=1,
    )
    assert len(slots) == 1
    # Skips Saturday (Dec 5) & Sunday (Dec 6) and proposes Monday morning (Dec 7, 09:00)
    assert slots[0].start_at == datetime(2026, 12, 7, 9, 0, 0, tzinfo=tz)

    # When all Mon-Thu/Fri workdays in the horizon are completely blocked, fall back to weekend
    weekday_blocks: list[TimeBlock] = []
    for day_offset in range(7):
        day = (friday_evening + timedelta(days=day_offset)).date()
        if day.weekday() in (0, 1, 2, 3, 4):
            weekday_blocks.append(
                TimeBlock(
                    block_id=f"blk_{day_offset}",
                    user_id="u_work",
                    source_type="task",
                    source_id=f"t_blk_{day_offset}",
                    start_at=datetime.combine(day, datetime.min.time(), tzinfo=tz),
                    end_at=datetime.combine(day, datetime.min.time(), tzinfo=tz) + timedelta(days=1),
                    rigidity=Rigidity.HARD_LOCK,
                )
            )

    weekend_slots = suggest_free_slots(
        search_from=friday_evening,
        duration_minutes=60,
        blocks=weekday_blocks,
        prefs=prefs,
        scope=None,
        max_suggestions=1,
    )
    assert len(weekend_slots) == 1
    assert weekend_slots[0].start_at.weekday() == 5
    assert weekend_slots[0].start_at == datetime(2026, 12, 5, 9, 0, 0, tzinfo=tz)
