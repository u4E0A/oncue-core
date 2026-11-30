"""Tests for Scheme C isolated Admin Console, optional email verification toggle, and CLI rescue."""

from __future__ import annotations

import argparse
from pathlib import Path

import httpx
import pytest
from oncue.api.app import create_app
from oncue.cli import _handle_admin_command
from oncue.infra.config import Settings


@pytest.mark.asyncio
async def test_admin_step_up_isolation_user_lifecycle_and_email_verification_switch(
    tmp_path: Path,
) -> None:
    settings = Settings(data_dir=tmp_path / "admin_data")
    app = create_app(settings)

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # 1. First registered user automatically receives instance admin role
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
            assert r1.json()["user"]["is_instance_admin"] is True
            assert r1.json()["user"]["email_verified"] is True
            uid1 = r1.json()["user"]["user_id"]
            hdr1 = {"Authorization": f"Bearer {r1.json()['session_token']}"}

            # 2. Second user registers while email verification switch is OFF (default) -> immediate session
            r2 = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "zhouyue",
                    "display_name": "周越",
                    "password": "password123",
                    "confirm_password": "password123",
                    "email": "zhouyue@oncue.dev",
                },
            )
            assert r2.status_code == 200
            assert r2.json()["verification_required"] is False
            assert r2.json()["user"]["is_instance_admin"] is False
            assert r2.json()["user"]["email_verified"] is False
            uid2 = r2.json()["user"]["user_id"]
            tok2 = r2.json()["session_token"]
            assert tok2 is not None
            hdr2 = {"Authorization": f"Bearer {tok2}"}

            # Admin endpoints reject normal workspace bearer session without Step-up
            no_stepup = await client.get("/api/v1/admin/overview", headers=hdr1)
            assert no_stepup.status_code == 401
            assert no_stepup.json()["code"] == "ADMIN_STEP_UP_REQUIRED"

            # Non-admin cannot Step-up
            non_admin_stepup = await client.post(
                "/api/v1/admin/auth/step-up",
                json={"password": "password123"},
                headers=hdr2,
            )
            assert non_admin_stepup.status_code == 403
            assert non_admin_stepup.json()["code"] == "ADMIN_REQUIRED"

            # Wrong password fails Step-up
            bad_pw = await client.post(
                "/api/v1/admin/auth/step-up",
                json={"password": "wrong-password"},
                headers=hdr1,
            )
            assert bad_pw.status_code == 401

            # 3. Valid Step-up issues isolated admin token + cookie
            good_stepup = await client.post(
                "/api/v1/admin/auth/step-up",
                json={"password": "password123"},
                headers=hdr1,
            )
            assert good_stepup.status_code == 200
            admin_tok = good_stepup.json()["admin_token"]
            assert admin_tok.startswith("oc_adm_")
            assert "oncue_admin_session" in good_stepup.headers.get("set-cookie", "")
            admin_hdr = {**hdr1, "X-Admin-Token": admin_tok}

            # Overview & user listing work
            ov = await client.get("/api/v1/admin/overview", headers=admin_hdr)
            assert ov.status_code == 200
            assert ov.json()["stats"]["total_users"] == 2
            assert ov.json()["settings"]["email_verification_required"] is False

            # Last-admin guardrail blocks disabling self or revoking own admin
            self_disable = await client.patch(
                f"/api/v1/admin/users/{uid1}",
                json={"is_disabled": True},
                headers=admin_hdr,
            )
            assert self_disable.status_code == 422

            # 4. Toggle email verification switch ON + registration invite_only test
            patched = await client.patch(
                "/api/v1/admin/settings",
                json={"email_verification_required": True, "registration_mode": "open"},
                headers=admin_hdr,
            )
            assert patched.status_code == 200
            assert patched.json()["settings"]["email_verification_required"] is True

            caps = await client.get("/api/v1/capabilities")
            assert caps.status_code == 200
            assert caps.json()["email_verification_required"] is True
            assert caps.json()["registration_mode"] == "open"
            assert caps.json()["admin_enabled"] is True

            # 5. User 3 registers with email verification switch ON -> no active session until verified
            r3 = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "minghe",
                    "display_name": "明禾",
                    "password": "password123",
                    "confirm_password": "password123",
                    "email": "minghe@oncue.dev",
                },
            )
            assert r3.status_code == 200
            assert r3.json()["verification_required"] is True
            assert r3.json()["verification_delivery"] == "manual_required"
            assert r3.json()["session_token"] is None
            uid3 = r3.json()["user"]["user_id"]

            # Pre-verification login is blocked clearly
            blocked_login = await client.post(
                "/api/v1/auth/login",
                json={"username_or_email": "minghe", "password": "password123"},
            )
            assert blocked_login.status_code == 403
            assert blocked_login.json()["code"] == "EMAIL_NOT_VERIFIED"

            # Admin issues one-time verification link & token for User 3
            link_res = await client.post(
                f"/api/v1/admin/users/{uid3}/verification-link",
                headers=admin_hdr,
            )
            assert link_res.status_code == 200
            evf_token = link_res.json()["token"]
            assert evf_token.startswith("oc_evf_")
            assert f"/verify-email?token={evf_token}" in link_res.json()["verification_url"]

            # Verify email token -> succeeds once and rejects replay
            verif = await client.post("/api/v1/auth/verify-email", json={"token": evf_token})
            assert verif.status_code == 200
            assert verif.json()["verified"] is True
            assert verif.json()["username"] == "minghe"

            replay = await client.post("/api/v1/auth/verify-email", json={"token": evf_token})
            assert replay.status_code == 422

            # Now User 3 can log in cleanly
            ok_login3 = await client.post(
                "/api/v1/auth/login",
                json={"username_or_email": "minghe@oncue.dev", "password": "password123"},
            )
            assert ok_login3.status_code == 200
            assert ok_login3.json()["session_token"] is not None

            # 6. Admin disables User 2 -> revokes session, blocks login, and hides from directory search
            dis = await client.patch(
                f"/api/v1/admin/users/{uid2}",
                json={"is_disabled": True},
                headers=admin_hdr,
            )
            assert dis.status_code == 200
            assert dis.json()["user"]["is_disabled"] is True

            me2_after = await client.get("/api/v1/auth/me", headers=hdr2)
            assert me2_after.status_code == 401
            assert me2_after.json()["code"] == "UNAUTHORIZED"

            login2_after = await client.post(
                "/api/v1/auth/login",
                json={"username_or_email": "zhouyue", "password": "password123"},
            )
            assert login2_after.status_code == 403
            assert login2_after.json()["code"] == "ACCOUNT_DISABLED"

            dir_search = await client.get("/api/v1/users/search?q=@zhouyue", headers=hdr1)
            assert dir_search.status_code == 200
            assert dir_search.json()["items"] == []

            # 7. Registration mode "closed" rejects registration
            closed_set = await client.patch(
                "/api/v1/admin/settings",
                json={"registration_mode": "closed", "email_verification_required": False},
                headers=admin_hdr,
            )
            assert closed_set.status_code == 200
            closed_reg = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "outsider",
                    "display_name": "访客",
                    "password": "password123",
                    "email": "outsider@oncue.dev",
                },
            )
            assert closed_reg.status_code == 403
            assert closed_reg.json()["code"] == "REGISTRATION_CLOSED"

            # 8. Audit logs record admin actions
            logs = await client.get("/api/v1/admin/audit-logs", headers=admin_hdr)
            assert logs.status_code == 200
            actions = {item["action"] for item in logs.json()["items"]}
            assert "admin.step_up_login" in actions
            assert "settings.updated" in actions
            assert "user.verification_link_issued" in actions
            assert "user.updated" in actions

            # 9. Admin logout revokes admin session token cleanly
            out = await client.post("/api/v1/admin/auth/logout", headers=admin_hdr)
            assert out.status_code == 200
            post_out = await client.get("/api/v1/admin/overview", headers=admin_hdr)
            assert post_out.status_code == 401


@pytest.mark.asyncio
async def test_admin_disabled_flag_and_cli_rescue_commands(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "cli_admin_data", admin_enabled=False)
    app = create_app(settings)

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            r1 = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "alice",
                    "display_name": "Alice",
                    "password": "password123",
                    "email": "alice@oncue.dev",
                },
            )
            assert r1.status_code == 200
            caps = await client.get("/api/v1/capabilities")
            assert caps.json()["admin_enabled"] is False
            step = await client.post(
                "/api/v1/admin/auth/step-up",
                json={"password": "password123"},
                headers={"Authorization": f"Bearer {r1.json()['session_token']}"},
            )
            assert step.status_code == 404

    # CLI rescue commands operate deterministically against the SQLite DB
    assert (
        _handle_admin_command(
            argparse.Namespace(admin_command="registration", mode="invite_only"),
            settings,
        )
        == 0
    )
    assert (
        _handle_admin_command(
            argparse.Namespace(admin_command="email-verification", state="on"),
            settings,
        )
        == 0
    )
    assert (
        _handle_admin_command(
            argparse.Namespace(admin_command="reset-password", user="@alice", password="newpassword123"),
            settings,
        )
        == 0
    )
