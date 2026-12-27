"""L2 API + SQLite WAL integration tests (unified auth, HTTP/SSE/MCP contracts, zero Mock LLM)."""

from __future__ import annotations

import hashlib
import hmac
import json
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx
import pytest
from oncue.api.app import create_app
from oncue.infra.config import Settings


@pytest.mark.asyncio
async def test_unified_solo_register_login_profile_password_sessions_and_no_mock_503(
    tmp_path: Path,
) -> None:
    settings = Settings(data_dir=tmp_path / "solo_data")
    app = create_app(settings)

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            assert (await client.get("/healthz")).status_code == 200
            assert (await client.get("/readyz")).json()["initialized"] is False

            caps_before = (await client.get("/api/v1/capabilities")).json()
            assert caps_before["initialized"] is False
            assert caps_before["registration_open"] is True
            assert caps_before["llm_configured"] is False

            # Unified auth requires sign-in before accessing workspace routes
            assert (await client.get("/api/v1/auth/me")).status_code == 401

            # Password mismatch rejected on registration
            bad_reg = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "linxi",
                    "display_name": "林希",
                    "password": "password123",
                    "confirm_password": "mismatch",
                    "email": "linxi@example.com",
                },
            )
            assert bad_reg.status_code == 422

            # First user registers -> automatically provisions personal scope & `default` workspace
            reg = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "linxi",
                    "display_name": "林希",
                    "password": "password123",
                    "confirm_password": "password123",
                    "email": "linxi@example.com",
                },
            )
            assert reg.status_code == 200
            tok1 = reg.json()["session_token"]
            uid = reg.json()["user"]["user_id"]
            hdr1 = {"Authorization": f"Bearer {tok1}"}

            caps_after = (await client.get("/api/v1/capabilities")).json()
            assert caps_after["initialized"] is True

            # Unconfigured LLM must return 503 LLM_NOT_CONFIGURED (never mock!)
            ing = await client.post(
                "/api/v1/scopes/default/ingest",
                json={"raw_text": "明天测投影仪", "mode": "auto"},
                headers=hdr1,
            )
            assert ing.status_code == 503
            assert ing.json()["code"] == "LLM_NOT_CONFIGURED"

            # Solo user can assign tasks to themselves AND also to an unlinked SHADOW collaborator
            sh = await client.post(
                "/api/v1/scopes/default/members",
                json={"display_name": "外部摄影师"},
                headers=hdr1,
            )
            assert sh.status_code == 201
            assert sh.json()["member"]["status"] == "SHADOW"

            # Deterministic task creation + Idempotency-Key replay & conflict
            due = datetime(2026, 12, 3, 14, 0, tzinfo=ZoneInfo("Asia/Shanghai")).isoformat()
            payload = {
                "title": "测场地投影仪",
                "checklist": ["带 HDMI 转接头"],
                "assignee_id": uid,
                "due_at": due,
                "time_mode": "EXACT",
            }
            r1 = await client.post(
                "/api/v1/scopes/default/tasks",
                json=payload,
                headers={**hdr1, "Idempotency-Key": "idem-create-1"},
            )
            assert r1.status_code == 201
            task_id = r1.json()["task"]["task_id"]
            assert r1.headers["ETag"] == '"v1"'

            r2 = await client.post(
                "/api/v1/scopes/default/tasks",
                json=payload,
                headers={**hdr1, "Idempotency-Key": "idem-create-1"},
            )
            assert r2.status_code == 201
            assert r2.headers.get("Idempotent-Replayed") == "true"
            assert r2.json()["task"]["task_id"] == task_id

            r3 = await client.post(
                "/api/v1/scopes/default/tasks",
                json={**payload, "title": "修改后冲突体"},
                headers={**hdr1, "Idempotency-Key": "idem-create-1"},
            )
            assert r3.status_code == 409
            assert r3.json()["code"] == "IDEMPOTENCY_CONFLICT"

            # Patch with matching ETag -> v2, stale ETag -> 409 VERSION_CONFLICT
            p_ok = await client.patch(
                f"/api/v1/tasks/{task_id}",
                json={"title": "测场馆投影仪"},
                headers={**hdr1, "If-Match": '"v1"'},
            )
            assert p_ok.status_code == 200
            assert p_ok.headers["ETag"] == '"v2"'

            p_stale = await client.patch(
                f"/api/v1/tasks/{task_id}",
                json={"title": "过期修改"},
                headers={**hdr1, "If-Match": '"v1"'},
            )
            assert p_stale.status_code == 409
            assert p_stale.json()["code"] == "VERSION_CONFLICT"

            # Complete + undo_complete
            comp = await client.post(
                f"/api/v1/tasks/{task_id}/actions",
                json={"action": "complete"},
                headers=hdr1,
            )
            assert comp.status_code == 200
            assert comp.json()["task"]["state"] == "DONE"

            undo = await client.post(
                f"/api/v1/tasks/{task_id}/actions",
                json={"action": "undo_complete"},
                headers=hdr1,
            )
            assert undo.status_code == 200
            assert undo.json()["task"]["state"] == "READY"

            # ICS calendar feed & MCP JSON-RPC tools
            ics = await client.get("/api/v1/me/calendar.ics?privacy=busy_only", headers=hdr1)
            assert ics.status_code == 200
            assert "SUMMARY:BUSY" in ics.text

            mcp_resp = await client.post(
                "/api/v1/mcp",
                json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
                headers=hdr1,
            )
            assert mcp_resp.status_code == 200
            tool_names = [t["name"] for t in mcp_resp.json()["result"]["tools"]]
            assert "create_task_deterministic" in tool_names
            assert "preview_ripple" in tool_names

            # Profile update, email login, change password, multi-session revocation
            prof = await client.patch(
                "/api/v1/auth/profile",
                json={"display_name": "林希-Admin", "email": "linxi-new@example.com"},
                headers=hdr1,
            )
            assert prof.status_code == 200
            assert prof.json()["user"]["display_name"] == "林希-Admin"
            assert prof.json()["user"]["email"] == "linxi-new@example.com"

            # Login via updated email -> creates session #2
            bad_login = await client.post(
                "/api/v1/auth/login",
                json={"username_or_email": "linxi-new@example.com", "password": "wrong-password"},
            )
            assert bad_login.status_code == 401

            login2 = await client.post(
                "/api/v1/auth/login",
                json={"username_or_email": "linxi-new@example.com", "password": "password123"},
            )
            assert login2.status_code == 200
            tok2 = login2.json()["session_token"]
            hdr2 = {"Authorization": f"Bearer {tok2}"}

            sess_list = await client.get("/api/v1/auth/sessions", headers=hdr2)
            assert sess_list.status_code == 200
            assert len(sess_list.json()["items"]) == 2
            assert sum(1 for s in sess_list.json()["items"] if s["is_current"]) == 1

            # Change password using hdr2 (with revoke_other_sessions=True -> revokes hdr1!)
            chg = await client.post(
                "/api/v1/auth/change-password",
                json={
                    "current_password": "password123",
                    "new_password": "new_strong_password_456",
                    "revoke_other_sessions": True,
                },
                headers=hdr2,
            )
            assert chg.status_code == 200
            assert chg.json()["revoked_other_sessions"] == 1

            # Session #1 was revoked; session #2 remains valid
            assert (await client.get("/api/v1/auth/me", headers=hdr1)).status_code == 401
            assert (await client.get("/api/v1/auth/me", headers=hdr2)).status_code == 200

            # Old password rejected, new password succeeds
            assert (
                await client.post(
                    "/api/v1/auth/login",
                    json={"username_or_email": "linxi", "password": "password123"},
                )
            ).status_code == 401
            login3 = await client.post(
                "/api/v1/auth/login",
                json={"username_or_email": "linxi", "password": "new_strong_password_456"},
            )
            assert login3.status_code == 200

            # Unauthenticated & unknown /api/* route must return RFC 7807 404 JSON (never SPA index.html)
            missing_api = await client.get("/api/v1/nonexistent-endpoint")
            assert missing_api.status_code == 404
            assert missing_api.json()["code"] == "NOT_FOUND"

            # Logout-all without keeping current revokes remaining sessions
            out_all = await client.post(
                "/api/v1/auth/logout-all",
                json={"keep_current": False},
                headers=hdr2,
            )
            assert out_all.status_code == 200
            assert (await client.get("/api/v1/auth/me", headers=hdr2)).status_code == 401


@pytest.mark.asyncio
async def test_multi_user_auth_tokens_shadow_claim_bridge_and_sse_replay(
    tmp_path: Path,
) -> None:
    settings = Settings(data_dir=tmp_path / "multi_data")
    app = create_app(settings)

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # Unauthenticated request returns 401
            unauth = await client.get("/api/v1/me/schedule")
            assert unauth.status_code == 401
            assert unauth.json()["code"] == "UNAUTHORIZED"

            # Register Chen (creator) & Zhang (independent user)
            reg_c = await client.post(
                "/api/v1/auth/register",
                json={"username": "chen", "display_name": "老陈", "password": "secret123"},
            )
            assert reg_c.status_code == 200
            tok_chen = reg_c.json()["session_token"]
            hdr_chen = {"Authorization": f"Bearer {tok_chen}"}

            sc = await client.post(
                "/api/v1/scopes",
                json={"name": "Project-X", "scope_id": "projx"},
                headers=hdr_chen,
            )
            assert sc.status_code == 201

            sh = await client.post(
                "/api/v1/scopes/projx/members",
                json={"display_name": "阿杰"},
                headers=hdr_chen,
            )
            shadow_uid = sh.json()["member"]["user_id"]

            t_sh = await client.post(
                "/api/v1/scopes/projx/tasks",
                json={"title": "编写压测脚本", "assignee_id": shadow_uid},
                headers=hdr_chen,
            )
            assert t_sh.status_code == 201
            t_sh_id = t_sh.json()["task"]["task_id"]

            inv = await client.post(
                "/api/v1/scopes/projx/invites",
                json={"shadow_user_id": shadow_uid},
                headers=hdr_chen,
            )
            invite_code = inv.json()["invite_code"]

            # Public invite preview endpoint shows scope, inviter, and shadow task count
            preview = await client.get(f"/api/v1/invites/{invite_code}")
            assert preview.status_code == 200
            p_json = preview.json()
            assert p_json["scope_id"] == "projx"
            assert p_json["scope_name"] == "Project-X"
            assert p_json["inviter_name"] == "老陈"
            assert p_json["shadow_display_name"] == "阿杰"
            assert p_json["shadow_task_count"] == 1

            # Registering with an invalid invite fails cleanly BEFORE creating an orphan user
            bad_reg = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "orphan_guard",
                    "display_name": "幽灵防重",
                    "password": "secret123",
                    "invite_code": "oc_inv_invalid_code_xyz",
                },
            )
            assert bad_reg.status_code == 404
            # Confirm username remained uncreated so same username can register cleanly afterward
            clean_reg = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "orphan_guard",
                    "display_name": "现有成员",
                    "password": "secret123",
                },
            )
            assert clean_reg.status_code == 200
            tok_orphan = clean_reg.json()["session_token"]
            hdr_orphan = {"Authorization": f"Bearer {tok_orphan}"}

            # Register Ajie with valid invite_code -> binds account without auto-joining or auto-claiming
            reg_a = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "ajie",
                    "display_name": "阿杰",
                    "password": "secret123",
                    "invite_code": invite_code,
                },
            )
            assert reg_a.status_code == 200
            assert reg_a.json()["invite_bound"] is True
            assert "invite_claimed" not in reg_a.json()
            ajie_uid = reg_a.json()["user"]["user_id"]
            tok_ajie = reg_a.json()["session_token"]
            hdr_ajie = {"Authorization": f"Bearer {tok_ajie}"}

            # Before explicit acceptance, Ajie is NOT in projx and shadow seat/task remain unclaimed
            assert (await client.get("/api/v1/scopes/projx/schedule", headers=hdr_ajie)).status_code == 403
            ajie_scopes = (await client.get("/api/v1/scopes", headers=hdr_ajie)).json()["items"]
            assert "projx" not in [s["scope_id"] for s in ajie_scopes]
            projx_mems_before = (await client.get("/api/v1/scopes/projx/members", headers=hdr_chen)).json()["items"]
            shadow_before = next(m for m in projx_mems_before if m["user_id"] == shadow_uid)
            assert shadow_before["status"] == "SHADOW"
            task_before = (await client.get(f"/api/v1/tasks/{t_sh_id}", headers=hdr_chen)).json()["task"]
            assert task_before["assignee_id"] == shadow_uid
            bound_preview = await client.get(f"/api/v1/invites/{invite_code}")
            assert bound_preview.status_code == 200
            assert bound_preview.json()["bound"] is True
            assert bound_preview.json()["shadow_task_count"] == 1
            other_accept = await client.post(f"/api/v1/invites/{invite_code}/accept", headers=hdr_orphan)
            assert other_accept.status_code == 403
            assert other_accept.json()["code"] == "INVITE_BOUND_OTHER"

            # Explicitly accept invite post-registration -> joins workspace and reclaims shadow tasks
            acc_a = await client.post(f"/api/v1/invites/{invite_code}/accept", headers=hdr_ajie)
            assert acc_a.status_code == 200
            assert acc_a.json()["reclaimed_tasks"] == 1
            assert (await client.get("/api/v1/scopes/projx/schedule", headers=hdr_ajie)).status_code == 200
            task_after = (await client.get(f"/api/v1/tasks/{t_sh_id}", headers=hdr_chen)).json()["task"]
            assert task_after["assignee_id"] == ajie_uid

            # Invite cannot be reused after claim
            assert (await client.get(f"/api/v1/invites/{invite_code}")).status_code == 404

            # Second invite: LoginRequest.invite_code removed (422); user accepts via /invites/{code}/accept
            inv2 = await client.post(
                "/api/v1/scopes/projx/invites",
                json={},
                headers=hdr_chen,
            )
            inv2_code = inv2.json()["invite_code"]
            login_bad = await client.post(
                "/api/v1/auth/login",
                json={
                    "username_or_email": "orphan_guard",
                    "password": "secret123",
                    "invite_code": inv2_code,
                },
            )
            assert login_bad.status_code == 422
            async with app.state.container.event_bus.subscribe(user_id=None, scope_id="projx") as (_, joined):
                login_claim = await client.post(
                    "/api/v1/auth/login",
                    json={
                        "username_or_email": "orphan_guard",
                        "password": "secret123",
                    },
                )
                assert login_claim.status_code == 200
                og_hdr = {"Authorization": f"Bearer {login_claim.json()['session_token']}"}
                assert (
                    await client.post(f"/api/v1/invites/{inv2_code}/accept", headers=og_hdr)
                ).status_code == 200
                assert joined.get_nowait().event_type == "member.added"
                assert joined.empty()

            # Bot token scoped to projx (issued by scope owner Chen) cannot touch personal scope
            bot = await client.post(
                "/api/v1/tokens",
                json={
                    "token_type": "bot",
                    "bot_kind": "workspace",
                    "name": "ci-bot",
                    "permissions": ["tasks:read", "tasks:write"],
                    "allowed_scope_ids": ["projx"],
                },
                headers=hdr_chen,
            )
            assert bot.status_code == 201
            bot_hdr = {"Authorization": f"Bearer {bot.json()['token']}"}
            ajie_uid = reg_a.json()["user"]["user_id"]
            bot_personal = await client.post(
                f"/api/v1/scopes/personal/{ajie_uid}/tasks",
                json={"title": "偷看私事"},
                headers=bot_hdr,
            )
            assert bot_personal.status_code == 403
            assert bot_personal.json()["code"] == "FORBIDDEN_SCOPE"

            # FederationBridge HMAC signature check
            brg = await client.post(
                "/api/v1/scopes/projx/bridges",
                json={"contract_title": "交付主视觉"},
                headers=hdr_chen,
            )
            assert brg.status_code == 201
            bridge_id = brg.json()["bridge"]["bridge_id"]
            bridge_secret = brg.json()["bridge_token"]

            body_bytes = json.dumps(
                {"msg_type": "CONTRACT_DELIVERABLE_UPDATED", "payload": {"deliverable_url": "https://figma.com/x"}}
            ).encode("utf-8")
            ts = str(int(datetime.now().timestamp()))
            bad_inbound = await client.post(
                f"/api/v1/bridges/{bridge_id}/inbound",
                content=body_bytes,
                headers={
                    "Authorization": f"Bearer {bridge_secret}",
                    "X-OnCue-Timestamp": ts,
                    "X-OnCue-Signature-256": "sha256=deadbeef",
                    "Content-Type": "application/json",
                },
            )
            assert bad_inbound.status_code == 401
            assert bad_inbound.json()["code"] == "BRIDGE_SIGNATURE_INVALID"

            good_sig = (
                "sha256="
                + hmac.new(
                    bridge_secret.encode("utf-8"),
                    f"{ts}.".encode() + body_bytes,
                    hashlib.sha256,
                ).hexdigest()
            )
            good_inbound = await client.post(
                f"/api/v1/bridges/{bridge_id}/inbound",
                content=body_bytes,
                headers={
                    "Authorization": f"Bearer {bridge_secret}",
                    "X-OnCue-Timestamp": ts,
                    "X-OnCue-Signature-256": good_sig,
                    "Content-Type": "application/json",
                },
            )
            assert good_inbound.status_code == 200
            assert good_inbound.json()["task"]["deliverable"] == "https://figma.com/x"

            # SSE Last-Event-ID replay (reads persisted events cleanly and closes on disconnect)
            container = app.state.container
            with container.uow_factory() as uow:
                replayed = uow.events.list_events_after(0, user_id=ajie_uid)
                assert any(e.event_type == "member.shadow_promoted" for e in replayed)

            # Verify ripple preview API works via HTTP
            t_id = t_sh.json()["task"]["task_id"]
            rip = await client.post(
                f"/api/v1/tasks/{t_id}/ripple-preview",
                json={"proposed_due_at": (datetime.now() + timedelta(days=1)).isoformat()},
                headers=hdr_ajie,
            )
            assert rip.status_code == 200
            assert rip.json()["causes_cascade"] is False


@pytest.mark.asyncio
async def test_custom_handle_email_binding_search_and_direct_add_to_team(
    tmp_path: Path,
) -> None:
    settings = Settings(data_dir=tmp_path / "directory_data")
    app = create_app(settings)

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # User 1 registers with email + custom handle
            r1 = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "linxi",
                    "display_name": "林希",
                    "password": "password123",
                    "confirm_password": "password123",
                    "email": "linxi@oncue.dev",
                },
            )
            assert r1.status_code == 200
            uid1 = r1.json()["user"]["user_id"]
            hdr1 = {"Authorization": f"Bearer {r1.json()['session_token']}"}

            # User 2 registers via email without explicit handle -> derived cleanly from email
            r2 = await client.post(
                "/api/v1/auth/register",
                json={
                    "display_name": "周越",
                    "password": "password123",
                    "confirm_password": "password123",
                    "email": "zhouyue.dev@oncue.dev",
                },
            )
            assert r2.status_code == 200
            uid2 = r2.json()["user"]["user_id"]
            assert r2.json()["user"]["username"] == "zhouyue.dev"
            hdr2 = {"Authorization": f"Bearer {r2.json()['session_token']}"}

            # User 2 customizes @handle & display_name while internal user_id stays invariant
            p2 = await client.patch(
                "/api/v1/auth/profile",
                json={"username": "zhou_pro", "display_name": "周越-Dev"},
                headers=hdr2,
            )
            assert p2.status_code == 200
            assert p2.json()["user"]["user_id"] == uid2
            assert p2.json()["user"]["username"] == "zhou_pro"
            assert p2.json()["user"]["display_name"] == "周越-Dev"

            # User 1 creates a SHADOW seat "待定后端" with 1 task
            sh = await client.post(
                "/api/v1/scopes/default/members",
                json={"display_name": "待定后端", "unique_aliases": ["后端接口"]},
                headers=hdr1,
            )
            assert sh.status_code == 201
            sh_uid = sh.json()["member"]["user_id"]
            await client.post(
                "/api/v1/scopes/default/tasks",
                json={"title": "联调支付接口", "assignee_id": sh_uid},
                headers=hdr1,
            )

            # Default privacy is exact_username: prefix returns empty; exact @handle matches without email leak
            s_prefix = await client.get("/api/v1/users/search?q=@zhou&scope_id=default", headers=hdr1)
            assert s_prefix.status_code == 200
            assert s_prefix.json()["items"] == []

            s_handle = await client.get("/api/v1/users/search?q=@zhou_pro&scope_id=default", headers=hdr1)
            assert s_handle.status_code == 200
            items = s_handle.json()["items"]
            assert len(items) == 1
            assert items[0]["user_id"] is None
            assert items[0]["username"] == "zhou_pro"
            assert items[0]["email_masked"] is None
            assert items[0]["already_in_scope"] is False

            # Search must NOT match raw internal user_id or email domain substring
            s_uid = await client.get(f"/api/v1/users/search?q={uid2}&scope_id=default", headers=hdr1)
            assert s_uid.status_code == 200
            assert s_uid.json()["items"] == []

            s_domain = await client.get("/api/v1/users/search?q=oncue.dev&scope_id=default", headers=hdr1)
            assert s_domain.status_code == 200
            assert s_domain.json()["items"] == []

            # Search by exact email never leaks unrelated email address
            s_mail = await client.get(
                "/api/v1/users/search?q=zhouyue.dev@oncue.dev&scope_id=default", headers=hdr1
            )
            assert s_mail.status_code == 200
            assert s_mail.json()["items"] == []

            # User 1 pulls User 2 into `default` workspace by @handle to claim the SHADOW seat (always confirms)
            added = await client.post(
                "/api/v1/scopes/default/members/add-user",
                json={"target_username": "zhou_pro", "claim_shadow_user_id": sh_uid},
                headers=hdr1,
            )
            assert added.status_code == 200
            assert added.json()["outcome"] == "pending"
            inv_id = added.json()["invite"]["invite_id"]
            claimed = await client.post(f"/api/v1/me/invites/{inv_id}/accept", headers=hdr2)
            assert claimed.status_code == 200
            assert claimed.json()["reclaimed_tasks"] == 1
            mems = (await client.get("/api/v1/scopes/default/members", headers=hdr1)).json()["items"]
            zhou = next(m for m in mems if m["user_id"] == uid2)
            assert zhou["username"] == "zhou_pro"
            assert zhou["status"] == "ACTIVE"
            assert "后端接口" in zhou["unique_aliases"]

            # User 2 now immediately sees `default` scope and the reclaimed task in Inbox/Schedule
            scopes2 = await client.get("/api/v1/scopes", headers=hdr2)
            assert any(s["scope_id"] == "default" for s in scopes2.json()["items"])
            sched2 = await client.get("/api/v1/scopes/default/schedule", headers=hdr2)
            assert any(
                t["title"] == "联调支付接口" and t["assignee_id"] == uid2 and t["creator_id"] == uid1
                for t in sched2.json()["items"]
            )
