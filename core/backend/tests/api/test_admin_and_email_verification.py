"""Tests for Scheme C isolated Admin Console, SMTP precondition on email verification toggle, & CLI rescue."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from pathlib import Path

import httpx
import pytest
from oncue.api.app import create_app
from oncue.cli import _handle_admin_command
from oncue.domain.models import InstanceSettings
from oncue.infra.config import Settings


@dataclass(slots=True)
class _SentVerificationMail:
    to_email: str
    verification_url: str
    raw_token: str


class _CapturingTestMailer:
    """In-test SMTP sink implementing EmailSender for deterministic verification flow testing."""

    def __init__(self) -> None:
        self.sent: list[_SentVerificationMail] = []
        self.test_emails: list[str] = []

    @staticmethod
    def is_configured(settings: InstanceSettings) -> bool:
        return bool(settings.smtp_host.strip() and settings.smtp_from.strip())

    def send_verification_email(
        self,
        settings: InstanceSettings,
        *,
        to_email: str,
        display_name: str,
        verification_url: str,
        raw_token: str,
        locale: str | None = None,
    ) -> tuple[bool, str | None]:
        del display_name, locale
        if not self.is_configured(settings):
            return False, "smtp_not_configured"
        self.sent.append(
            _SentVerificationMail(
                to_email=to_email,
                verification_url=verification_url,
                raw_token=raw_token,
            )
        )
        return True, None

    def send_password_reset_email(
        self,
        settings: InstanceSettings,
        *,
        to_email: str,
        display_name: str,
        reset_url: str,
        raw_token: str,
        locale: str | None = None,
    ) -> tuple[bool, str | None]:
        del display_name, locale
        if not self.is_configured(settings):
            return False, "smtp_not_configured"
        self.sent.append(
            _SentVerificationMail(
                to_email=to_email,
                verification_url=reset_url,
                raw_token=raw_token,
            )
        )
        return True, None

    def send_test_email(
        self, settings: InstanceSettings, *, to_email: str, locale: str | None = None
    ) -> int:
        del settings, locale
        self.test_emails.append(to_email)
        return 12


@pytest.mark.asyncio
async def test_admin_step_up_isolation_user_lifecycle_and_email_verification_switch(
    tmp_path: Path,
) -> None:
    settings = Settings(data_dir=tmp_path / "admin_data")
    app = create_app(settings)
    mailer = _CapturingTestMailer()

    async with app.router.lifespan_context(app):
        container = app.state.container
        container.auth_service._mailer = mailer  # type: ignore[assignment]
        container.admin_service._mailer = mailer  # type: ignore[assignment]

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

            # Verification-link custom endpoint has been removed cleanly (404 without SPA, 405 with GET SPA catchall)
            removed_link_ep = await client.post(
                f"/api/v1/admin/users/{uid2}/verification-link",
                headers=admin_hdr,
            )
            assert removed_link_ep.status_code in {404, 405}

            # Overview & user listing work
            ov = await client.get("/api/v1/admin/overview", headers=admin_hdr)
            assert ov.status_code == 200
            assert ov.json()["stats"]["total_users"] == 2
            assert ov.json()["settings"]["email_verification_required"] is False
            assert ov.json()["settings"]["smtp_configured"] is False

            # Last-admin guardrail blocks disabling self or revoking own admin
            self_disable = await client.patch(
                f"/api/v1/admin/users/{uid1}",
                json={"is_disabled": True},
                headers=admin_hdr,
            )
            assert self_disable.status_code == 422

            # 4. Enabling email_verification_required without SMTP is rejected cleanly
            no_smtp = await client.patch(
                "/api/v1/admin/settings",
                json={"email_verification_required": True},
                headers=admin_hdr,
            )
            assert no_smtp.status_code == 422
            assert no_smtp.json()["code"] == "SMTP_REQUIRED"

            # Configure SMTP + enable email verification switch ON together
            patched = await client.patch(
                "/api/v1/admin/settings",
                json={
                    "smtp_host": "smtp.example.com",
                    "smtp_port": 587,
                    "smtp_from": "noreply@oncue.dev",
                    "email_verification_required": True,
                    "registration_mode": "open",
                },
                headers=admin_hdr,
            )
            assert patched.status_code == 200
            assert patched.json()["settings"]["email_verification_required"] is True
            assert patched.json()["settings"]["smtp_configured"] is True

            # Saving identical values records zero duplicate audit log entries
            logs_before_noop = await client.get(
                "/api/v1/admin/audit-logs?action=settings.", headers=admin_hdr
            )
            assert len(logs_before_noop.json()["items"]) == 1
            assert "Enabled required email verification" in logs_before_noop.json()["items"][0]["summary"]
            assert "smtp_host" not in logs_before_noop.json()["items"][0]["summary"]
            await client.patch(
                "/api/v1/admin/settings",
                json={
                    "smtp_host": "smtp.example.com",
                    "smtp_port": 587,
                    "smtp_from": "noreply@oncue.dev",
                    "email_verification_required": True,
                },
                headers=admin_hdr,
            )
            logs_after_noop = await client.get(
                "/api/v1/admin/audit-logs?action=settings.", headers=admin_hdr
            )
            assert len(logs_after_noop.json()["items"]) == 1

            caps = await client.get("/api/v1/capabilities")
            assert caps.status_code == 200
            assert caps.json()["email_verification_required"] is True
            assert caps.json()["smtp_configured"] is True
            assert caps.json()["registration_mode"] == "open"
            assert caps.json()["admin_enabled"] is True

            # 5. User 3 registers with SMTP + verification switch ON -> email delivered, login blocked until verified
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
            assert r3.json()["verification_delivery"] == "smtp"
            assert r3.json()["session_token"] is None
            assert len(mailer.sent) == 1
            assert mailer.sent[0].to_email == "minghe@oncue.dev"
            evf_token = mailer.sent[0].raw_token
            assert evf_token.startswith("oc_evf_")

            # Pre-verification login is blocked clearly
            blocked_login = await client.post(
                "/api/v1/auth/login",
                json={"username_or_email": "minghe", "password": "password123"},
            )
            assert blocked_login.status_code == 403
            assert blocked_login.json()["code"] == "EMAIL_NOT_VERIFIED"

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

            # Admin manual override marks User 2's email verified directly
            manual_ok = await client.patch(
                f"/api/v1/admin/users/{uid2}",
                json={"email_verified": True},
                headers=admin_hdr,
            )
            assert manual_ok.status_code == 200
            assert manual_ok.json()["user"]["email_verified"] is True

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

            # 8. Audit logs filter cleanly
            logs_user = await client.get("/api/v1/admin/audit-logs?action=user.", headers=admin_hdr)
            assert logs_user.status_code == 200
            assert all(item["action"].startswith("user.") for item in logs_user.json()["items"])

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


@pytest.mark.asyncio
async def test_admin_prompt_crud_versioning_rollback_and_hot_reload(tmp_path: Path) -> None:
    from oncue.orchestrator.ingest_graph import load_rendered_prompt

    settings = Settings(data_dir=tmp_path / "prompt_admin_data")
    app = create_app(settings)

    async with app.router.lifespan_context(app):
        container = app.state.container
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            reg = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "promptadmin",
                    "display_name": "Prompt 管理员",
                    "password": "password123",
                    "email": "prompt@oncue.dev",
                },
            )
            assert reg.status_code == 200
            tok = reg.json()["session_token"]
            hdr = {"Authorization": f"Bearer {tok}"}

            # Unauthenticated admin prompt access fails cleanly
            unauth = await client.get("/api/v1/admin/prompts", headers=hdr)
            assert unauth.status_code == 401

            step = await client.post("/api/v1/admin/auth/step-up", json={"password": "password123"}, headers=hdr)
            assert step.status_code == 200
            admin_hdr = {**hdr, "X-Admin-Token": step.json()["admin_token"]}

            listed = await client.get("/api/v1/admin/prompts", headers=admin_hdr)
            assert listed.status_code == 200
            keys = [item["prompt_key"] for item in listed.json()["items"]]
            assert keys == [
                "ingest_extract",
                "ingest_archive_plan",
                "planner_generate",
                "planner_fix",
                "negotiation_options",
                "task_negotiation_parse",
                "task_negotiation_suggest",
                "task_assign_suggest",
            ]
            assert listed.json()["items"][0]["active_version"] == 0
            assert listed.json()["items"][0]["is_override"] is False

            # Save v1 with JSON braces + template placeholders (must never crash rendering)
            v1_content = 'Custom v1 {{calendar_ref}} JSON={"ok": true} scope={{scope_id}}'
            put_v1 = await client.put(
                "/api/v1/admin/prompts/ingest_extract",
                json={"content": v1_content, "change_note": "Add custom v1"},
                headers=admin_hdr,
            )
            assert put_v1.status_code == 200
            p1 = put_v1.json()["prompt"]
            assert p1["active_version"] == 1
            assert p1["is_override"] is True

            rendered = load_rendered_prompt(
                container.uow_factory,
                "ingest_extract",
                {"calendar_ref": "CAL_OK", "scope_id": "s_demo"},
            )
            assert rendered == 'Custom v1 CAL_OK JSON={"ok": true} scope=s_demo'

            # Save v2, then rollback to v1
            put_v2 = await client.put(
                "/api/v1/admin/prompts/ingest_extract",
                json={"content": "Custom v2 {{scope_id}}", "change_note": "v2 tweak"},
                headers=admin_hdr,
            )
            assert put_v2.status_code == 200
            assert put_v2.json()["prompt"]["active_version"] == 2

            rb_v1 = await client.post(
                "/api/v1/admin/prompts/ingest_extract/rollback",
                json={"version": 1},
                headers=admin_hdr,
            )
            assert rb_v1.status_code == 200
            assert rb_v1.json()["prompt"]["active_version"] == 1
            assert len(rb_v1.json()["prompt"]["versions"]) == 2

            # Rollback to built-in default (version=0)
            rb_def = await client.post(
                "/api/v1/admin/prompts/ingest_extract/rollback",
                json={"version": 0},
                headers=admin_hdr,
            )
            assert rb_def.status_code == 200
            assert rb_def.json()["prompt"]["active_version"] == 0
            assert rb_def.json()["prompt"]["is_override"] is False

            # Verify audit log entries for prompt lifecycle
            logs = await client.get("/api/v1/admin/audit-logs?action=prompt.", headers=admin_hdr)
            assert logs.status_code == 200
            actions = {item["action"] for item in logs.json()["items"]}
            assert actions == {"prompt.updated", "prompt.rolled_back", "prompt.reset_default"}


@pytest.mark.asyncio
async def test_site_settings_https_cookies_and_sqlite_backup(tmp_path: Path) -> None:
    import sqlite3

    settings = Settings(data_dir=tmp_path / "site_settings_data")
    app = create_app(settings)

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # 1. Default capabilities include open-source flag and default site metadata
            caps_init = await client.get("/api/v1/capabilities")
            assert caps_init.status_code == 200
            caps_json = caps_init.json()
            assert caps_json["quota_enforcement_enabled"] is False
            assert caps_json["site"]["site_name"] == "OnCue"
            assert caps_json["site"]["default_timezone"] == "Asia/Shanghai"
            assert caps_json["site"]["public_base_url"] == ""

            # 2. First admin registration on plain HTTP omits Secure flag on session cookie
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
            assert "secure" not in (r1.headers.get("set-cookie", "").lower())
            hdr1 = {"Authorization": f"Bearer {r1.json()['session_token']}"}

            # Unauthenticated / non-stepped-up backup request must return 401
            unauth_backup = await client.get("/api/v1/admin/backup")
            assert unauth_backup.status_code == 401

            # 3. Step-up behind X-Forwarded-Proto: https sets Secure on admin cookie
            step_https = await client.post(
                "/api/v1/admin/auth/step-up",
                json={"password": "password123"},
                headers={**hdr1, "X-Forwarded-Proto": "https"},
            )
            assert step_https.status_code == 200
            assert "secure" in step_https.headers.get("set-cookie", "").lower()
            admin_hdr = {**hdr1, "X-Admin-Token": step_https.json()["admin_token"]}

            # 4. Invalid public_base_url and invalid default_timezone fail validation cleanly
            bad_url = await client.patch(
                "/api/v1/admin/settings",
                json={"public_base_url": "not-a-valid-url"},
                headers=admin_hdr,
            )
            assert bad_url.status_code == 422

            bad_tz = await client.patch(
                "/api/v1/admin/settings",
                json={"default_timezone": "Mars/Olympus"},
                headers=admin_hdr,
            )
            assert bad_tz.status_code == 422

            # 5. Update full site settings
            saved = await client.patch(
                "/api/v1/admin/settings",
                json={
                    "public_base_url": "https://cal.team.example/",
                    "site_name": "Acme Cue",
                    "site_subtitle": "研发团队统一排期台",
                    "announcement_banner": "周五 21:00 进行例行数据库维护",
                    "footer_text": "Acme Internal",
                    "icp_number": "沪ICP备2026000001号",
                    "icp_url": "https://beian.miit.gov.cn/",
                    "default_timezone": "Asia/Tokyo",
                },
                headers=admin_hdr,
            )
            assert saved.status_code == 200
            s_dto = saved.json()["settings"]
            assert s_dto["public_base_url"] == "https://cal.team.example"
            assert s_dto["site_name"] == "Acme Cue"
            assert s_dto["default_timezone"] == "Asia/Tokyo"
            assert s_dto["icp_number"] == "沪ICP备2026000001号"

            caps_after = (await client.get("/api/v1/capabilities")).json()
            assert caps_after["site"] == {
                "site_name": "Acme Cue",
                "site_subtitle": "研发团队统一排期台",
                "public_base_url": "https://cal.team.example",
                "announcement_banner": "周五 21:00 进行例行数据库维护",
                "footer_text": "Acme Internal",
                "icp_number": "沪ICP备2026000001号",
                "icp_url": "https://beian.miit.gov.cn",
                "default_timezone": "Asia/Tokyo",
                "default_locale": "en",
            }

            # 6. New user registration omitting timezone inherits site default_timezone (Asia/Tokyo)
            # Also verify X-Forwarded-Proto: https sets Secure on user session cookie
            r2 = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "tanaka",
                    "display_name": "田中",
                    "password": "password123",
                    "confirm_password": "password123",
                    "email": "tanaka@oncue.dev",
                },
                headers={"X-Forwarded-Proto": "https"},
            )
            assert r2.status_code == 200
            assert "secure" in r2.headers.get("set-cookie", "").lower()
            assert r2.json()["user"]["preferences"]["timezone"] == "Asia/Tokyo"

            # 7. Download SQLite online hot backup and verify binary integrity & audit log
            backup_resp = await client.get("/api/v1/admin/backup", headers=admin_hdr)
            assert backup_resp.status_code == 200
            cd = backup_resp.headers.get("content-disposition", "")
            assert 'filename="oncue-backup-' in cd
            raw_db = backup_resp.content
            assert raw_db.startswith(b"SQLite format 3\x00")

            snap_file = tmp_path / "verified_snapshot.db"
            snap_file.write_bytes(raw_db)
            conn = sqlite3.connect(str(snap_file))
            try:
                usernames = {
                    row[0] for row in conn.execute("SELECT username FROM users").fetchall()
                }
                assert {"linxi", "tanaka"} <= usernames
            finally:
                conn.close()

            logs = await client.get("/api/v1/admin/audit-logs?action=admin.", headers=admin_hdr)
            assert logs.status_code == 200
            assert any(item["action"] == "admin.backup_downloaded" for item in logs.json()["items"])
