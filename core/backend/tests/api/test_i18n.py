"""Comprehensive bilingual i18n tests for the OnCue backend."""

from __future__ import annotations

import re
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
from oncue.api.app import create_app
from oncue.domain.i18n import (
    DEFAULT_LOCALE,
    SUPPORTED_LOCALES,
    parse_accept_language,
    t,
)
from oncue.domain.i18n.locales.en import MESSAGES_EN
from oncue.domain.i18n.locales.zh_cn import MESSAGES_ZH_CN
from oncue.domain.models import (
    InstanceSettings,
    TaskCard,
    TaskState,
)
from oncue.domain.rules.state_machine import validate_task_invariants
from oncue.infra.config import Settings
from oncue.infra.mailer import SmtpEmailSender

_PLACEHOLDER_RE = re.compile(r"\{([a-zA-Z0-9_]+)\}")
_BAD_EN_CHARS_RE = re.compile(r"[\u4e00-\u9fff：、（）「」。…！？，]")


def test_backend_catalog_parity_and_english_lint() -> None:
    assert DEFAULT_LOCALE == "en"
    assert set(SUPPORTED_LOCALES) == {"en", "zh-CN"}
    assert set(MESSAGES_EN.keys()) == set(MESSAGES_ZH_CN.keys())
    for key, en_val in MESSAGES_EN.items():
        zh_val = MESSAGES_ZH_CN[key]
        en_ph = sorted(_PLACEHOLDER_RE.findall(en_val))
        zh_ph = sorted(_PLACEHOLDER_RE.findall(zh_val))
        assert en_ph == zh_ph, f"Placeholder mismatch for {key}: en={en_ph} zh={zh_ph}"
        assert not _BAD_EN_CHARS_RE.search(en_val), f"Unexpected CJK/fullwidth char in en[{key}]: {en_val!r}"


@pytest.mark.parametrize(
    ("header", "expected"),
    [
        (None, None),
        ("", None),
        ("en-US,en;q=0.9", "en"),
        ("zh-CN,zh;q=0.9,en;q=0.8", "zh-CN"),
        ("en;q=0.5, zh-Hans;q=0.9", "zh-CN"),
        ("fr-FR;q=0.9, zh-CN;q=0.4", "zh-CN"),
        ("ja-JP,fr-FR;q=0.8", None),
        ("zh;q=0.0, en;q=0.8", "en"),
    ],
)
def test_parse_accept_language_weights(header: str | None, expected: str | None) -> None:
    assert parse_accept_language(header) == expected


def test_visual_width_validation_messages_are_locale_accurate() -> None:
    long_task = TaskCard(
        task_id="t_long",
        scope_id="default",
        creator_id="u1",
        assignee_id="u1",
        state=TaskState.READY,
        title="x" * 35,
    )
    with pytest.raises(Exception) as exc_en:
        validate_task_invariants(long_task)
    err_meta = getattr(exc_en.value, "meta", {})
    title_err = str(err_meta.get("fields", {}).get("title", ""))
    assert "30 characters" in title_err
    assert "汉字" not in title_err

    zh_msg = t("task.val.title_too_long", locale="zh-CN", max_units=30)
    assert "15 个汉字" in zh_msg


def test_email_templates_are_bilingual(monkeypatch: pytest.MonkeyPatch) -> None:
    from oncue.infra.security import FernetSecretCipher

    captured: list[tuple[str, str]] = []

    class _FakeSMTP:
        def __init__(self, *_a: object, **_kw: object) -> None:
            pass

        def __enter__(self) -> _FakeSMTP:
            return self

        def __exit__(self, *_a: object) -> None:
            pass

        def starttls(self) -> None:
            pass

        def login(self, *_a: object) -> None:
            pass

        def send_message(self, msg: object) -> None:
            from email.message import EmailMessage

            assert isinstance(msg, EmailMessage)
            captured.append((str(msg["Subject"]), str(msg.get_content())))

    monkeypatch.setattr("smtplib.SMTP", _FakeSMTP)
    sender = SmtpEmailSender(FernetSecretCipher("test-master-key-for-i18n-mailer-1234"))
    cfg = InstanceSettings(
        site_name="OnCue",
        smtp_host="smtp.example.com",
        smtp_port=587,
        smtp_from="noreply@example.com",
    )

    for loc, expected_verify, expected_reset, expected_test in [
        ("en", "Verify your email", "Reset your password", "SMTP connectivity test"),
        ("zh-CN", "验证你的绑定邮箱", "重置登录密码", "SMTP 邮件连通性测试"),
    ]:
        captured.clear()
        sender.send_verification_email(
            cfg,
            to_email="u@example.com",
            display_name="Alex",
            verification_url="https://example.com/v",
            raw_token="tok_1",
            locale=loc,
        )
        sender.send_password_reset_email(
            cfg,
            to_email="u@example.com",
            display_name="Alex",
            reset_url="https://example.com/r",
            raw_token="tok_2",
            locale=loc,
        )
        sender.send_test_email(cfg, to_email="u@example.com", locale=loc)
        assert expected_verify in captured[0][0]
        assert expected_reset in captured[1][0]
        assert expected_test in captured[2][0]


@pytest.mark.asyncio
async def test_api_i18n_headers_preferences_defaults_prompts_and_notifications(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "i18n_api"))
    async with app.router.lifespan_context(app):
        container = app.state.container
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # 1. Default response headers & fallback en
            caps_en = await client.get("/api/v1/capabilities")
            assert caps_en.status_code == 200
            assert caps_en.headers.get("Content-Language") == "en"
            assert "Accept-Language" in (caps_en.headers.get("Vary") or "")
            assert caps_en.json()["site"]["default_locale"] == "en"
            assert caps_en.json()["site"]["site_subtitle"] == "Team scheduling and coordination"
            assert caps_en.json()["i18n"]["default_locale"] == "en"
            assert caps_en.json()["i18n"]["supported_locales"] == ["en", "zh-CN"]

            # 2. Register captures Accept-Language into user_preferences.locale
            r1 = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "alice",
                    "display_name": "Alice",
                    "password": "password123",
                },
                headers={"Accept-Language": "zh-CN,zh;q=0.9"},
            )
            assert r1.status_code == 200
            assert r1.headers.get("Content-Language") == "zh-CN"
            alice_id = r1.json()["user"]["user_id"]
            alice_hdr = {"Authorization": f"Bearer {r1.json()['session_token']}"}
            me_alice = await client.get("/api/v1/me", headers=alice_hdr)
            assert me_alice.status_code == 200
            assert me_alice.json()["user"]["preferences"]["locale"] == "zh-CN"

            # Personal & default scopes created with Chinese names
            scopes_zh = await client.get("/api/v1/scopes", headers=alice_hdr)
            scope_names = {s["scope_id"]: s["name"] for s in scopes_zh.json()["items"]}
            assert scope_names[f"personal/{alice_id}"] == "私事"
            assert scope_names["default"] == "默认工作区"

            # 3. Second user defaults to en
            r2 = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "bob",
                    "display_name": "Bob",
                    "password": "password123",
                },
            )
            assert r2.status_code == 200
            bob_id = r2.json()["user"]["user_id"]
            bob_hdr = {"Authorization": f"Bearer {r2.json()['session_token']}"}
            me_bob = await client.get("/api/v1/me", headers=bob_hdr)
            assert me_bob.json()["user"]["preferences"]["locale"] == "en"
            scopes_en = await client.get("/api/v1/scopes", headers=bob_hdr)
            bob_scope_names = {s["scope_id"]: s["name"] for s in scopes_en.json()["items"]}
            assert bob_scope_names[f"personal/{bob_id}"] == "Personal Space"

            # 4. Bilingual RFC 7807 validation error detail
            err_en = await client.post(
                "/api/v1/scopes/default/tasks",
                json={"title": "x" * 35},
                headers=alice_hdr,
            )
            assert err_en.status_code == 422
            fields_en = err_en.json()["meta"]["fields"]
            title_err_en = (
                fields_en["title"]
                if isinstance(fields_en, dict)
                else " ".join(str(item) for item in fields_en)
            )
            assert "30" in title_err_en

            err_zh = await client.post(
                "/api/v1/scopes/default/tasks",
                json={"title": "测" * 16},
                headers={**alice_hdr, "Accept-Language": "zh-CN"},
            )
            assert err_zh.status_code == 422
            fields_zh = err_zh.json()["meta"]["fields"]
            title_err_zh = (
                fields_zh["title"]
                if isinstance(fields_zh, dict)
                else " ".join(str(item) for item in fields_zh)
            )
            assert "15 个汉字" in title_err_zh

            # 5. PATCH /api/v1/me/preferences persists locale
            patch_en = await client.patch(
                "/api/v1/me/preferences",
                json={"locale": "en"},
                headers=alice_hdr,
            )
            assert patch_en.status_code == 200
            assert patch_en.json()["user"]["preferences"]["locale"] == "en"

            # 6. Admin default_locale & custom subtitle vs built-in default + prompt metadata
            step = await client.post(
                "/api/v1/admin/auth/step-up",
                json={"password": "password123"},
                headers=alice_hdr,
            )
            adm_hdr = {**alice_hdr, "X-Admin-Token": step.json()["admin_token"]}
            patched_cfg = await client.patch(
                "/api/v1/admin/settings",
                json={"default_locale": "zh-CN"},
                headers=adm_hdr,
            )
            assert patched_cfg.status_code == 200
            assert patched_cfg.json()["settings"]["default_locale"] == "zh-CN"

            # Without Accept-Language (anonymous), capabilities falls back to instance default_locale=zh-CN
            client.cookies.clear()
            caps_inst = await client.get("/api/v1/capabilities")
            assert caps_inst.headers.get("Content-Language") == "zh-CN"
            assert caps_inst.json()["site"]["site_subtitle"] == "团队协作与日程协调系统"

            # Authenticated user with locale='en' overrides instance default_locale='zh-CN'
            caps_bob = await client.get("/api/v1/capabilities", headers=bob_hdr)
            assert caps_bob.headers.get("Content-Language") == "en"
            assert caps_bob.json()["site"]["site_subtitle"] == "Team scheduling and coordination"

            # Explicit custom subtitle stays verbatim across locales
            await client.patch(
                "/api/v1/admin/settings",
                json={"site_subtitle": "Custom Acme Coordinator"},
                headers=adm_hdr,
            )
            caps_custom_en = await client.get("/api/v1/capabilities", headers={"Accept-Language": "en"})
            caps_custom_zh = await client.get("/api/v1/capabilities", headers={"Accept-Language": "zh-CN"})
            assert caps_custom_en.json()["site"]["site_subtitle"] == "Custom Acme Coordinator"
            assert caps_custom_zh.json()["site"]["site_subtitle"] == "Custom Acme Coordinator"

            # Prompt metadata follows Accept-Language
            prompts_en = await client.get("/api/v1/admin/prompts", headers={**adm_hdr, "Accept-Language": "en"})
            prompts_zh = await client.get("/api/v1/admin/prompts", headers={**adm_hdr, "Accept-Language": "zh-CN"})
            assert prompts_en.json()["items"][0]["title"] == "Task extraction from text"
            assert prompts_zh.json()["items"][0]["title"] == "自然语言任务识别与整理"

            # 7. Bilingual decline_reasons on task negotiation suggestions
            t_resp = await client.post(
                "/api/v1/scopes/default/tasks",
                json={"title": "Review API spec"},
                headers=alice_hdr,
            )
            tid = t_resp.json()["task"]["task_id"]
            neg_en = await client.get(f"/api/v1/tasks/{tid}/negotiations/suggestions", headers=alice_hdr)
            neg_zh = await client.get(
                f"/api/v1/tasks/{tid}/negotiations/suggestions",
                headers={**alice_hdr, "Accept-Language": "zh-CN"},
            )
            assert any("Booked" in r for r in neg_en.json()["decline_reasons"])
            assert any("本周" in r for r in neg_zh.json()["decline_reasons"])

            # 8. Worker DUE_SOON uses recipient locale & enriches detail with task_title + remaining_minutes
            await client.patch(
                "/api/v1/me/preferences",
                json={"locale": "en", "due_soon_minutes": 30, "clear_quiet_hours": True},
                headers=alice_hdr,
            )
            due_task = await client.post(
                "/api/v1/scopes/default/tasks",
                json={
                    "title": "Ship release notes",
                    "assignee_id": alice_id,
                    "time_mode": "EXACT",
                    "due_at": (container.clock.now() + timedelta(minutes=25)).isoformat(),
                },
                headers=alice_hdr,
            )
            assert due_task.status_code == 201
            due_tid = due_task.json()["task"]["task_id"]
            with container.uow_factory() as uow:
                from oncue.domain.models import PendingNotification

                now = container.clock.now()
                uow.notifications.enqueue(
                    PendingNotification(
                        notif_id="pn_i18n",
                        user_id=alice_id,
                        task_id=due_tid,
                        trigger_kind="DUE_SOON",
                        scheduled_after=now - timedelta(seconds=5),
                        title="Starting soon: Ship release notes",
                        body="Starts in 25 min. Check your schedule.",
                        created_at=now - timedelta(minutes=1),
                    )
                )
                uow.commit()
            await container.dispatcher._dispatch_due_notifications()
            notifs = await client.get("/api/v1/me/notifications?category=schedule", headers=alice_hdr)
            due_notifs = [n for n in notifs.json()["items"] if n["kind"] == "DUE_SOON"]
            assert len(due_notifs) == 1
            assert due_notifs[0]["detail"]["task_title"] == "Ship release notes"
            assert due_notifs[0]["detail"]["remaining_minutes"] >= 1
