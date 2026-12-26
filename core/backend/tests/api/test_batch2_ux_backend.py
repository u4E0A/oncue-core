"""Regression and integration tests for Batch 2 backend UX & workflow enhancements."""

from __future__ import annotations

import asyncio
from datetime import datetime
from pathlib import Path
from typing import Any, TypeVar
from zoneinfo import ZoneInfo

import httpx
import pytest
from oncue.api.app import create_app
from oncue.domain.errors import LLMUpstreamError, ValidationError
from oncue.domain.models import (
    InstanceSettings,
    PerspectiveMeta,
    Principal,
    TimeMode,
)
from oncue.domain.ports import LLMRole
from oncue.domain.services import (
    ALL_USER_PERMISSIONS,
    AuthService,
    CalendarService,
    FactService,
    RebalanceService,
    ScopeService,
    TaskService,
)
from oncue.infra.config import Settings
from oncue.infra.event_bus import HybridEventBus
from oncue.infra.llm.openai_compatible import OpenAICompatibleLLMProvider
from oncue.infra.mailer import SmtpEmailSender
from oncue.infra.sqlite.checkpointer import ManagedSQLiteCheckpointer
from oncue.orchestrator.runner import GraphRunner
from oncue.orchestrator.schemas import ArchiveQueryPlan, ExtractedTaskItem, IngestExtractionOutput
from pydantic import BaseModel

TModel = TypeVar("TModel", bound=BaseModel)


class _SpyResetMailer:
    def __init__(self) -> None:
        self.reset_mails: list[tuple[str, str, str]] = []
        self.test_mails: list[str] = []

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
        del settings, to_email, display_name, verification_url, raw_token, locale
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
        self.reset_mails.append((to_email, reset_url, raw_token))
        return True, None

    def send_test_email(
        self, settings: InstanceSettings, *, to_email: str, locale: str | None = None
    ) -> int:
        del locale
        if not self.is_configured(settings):
            raise RuntimeError("SMTP not configured")
        self.test_mails.append(f"{settings.smtp_host}:{settings.smtp_port}:{to_email}")
        return 8


@pytest.mark.asyncio
async def test_self_service_password_reset_flow_and_session_revocation(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "reset_flow_data")
    app = create_app(settings)
    mailer = _SpyResetMailer()

    async with app.router.lifespan_context(app):
        app.state.container.mailer = mailer
        app.state.container.auth_service._mailer = mailer  # noqa: SLF001
        app.state.container.admin_service._mailer = mailer  # noqa: SLF001

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            r_adm = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "boss_admin",
                    "email": "boss@example.com",
                    "display_name": "Admin",
                    "password": "admin-password-1",
                },
            )
            assert r_adm.status_code == 200
            adm_tok = r_adm.json()["session_token"]

            r_user = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "linxi",
                    "email": "linxi@example.com",
                    "display_name": "林希",
                    "password": "old-password-1",
                },
            )
            assert r_user.status_code == 200
            old_session = r_user.json()["session_token"]

            # Before SMTP is configured, forgot-password returns structured SMTP_REQUIRED error
            no_smtp = await client.post(
                "/api/v1/auth/forgot-password",
                json={"username_or_email": "linxi@example.com"},
            )
            assert no_smtp.status_code == 422
            assert no_smtp.json()["code"] == "SMTP_REQUIRED"

            # Admin tests unsaved SMTP overrides without mutating saved settings
            step = await client.post(
                "/api/v1/admin/auth/step-up",
                json={"password": "admin-password-1"},
                headers={"Authorization": f"Bearer {adm_tok}"},
            )
            assert step.status_code == 200
            adm_headers = {
                "Authorization": f"Bearer {adm_tok}",
                "X-Admin-Token": step.json()["admin_token"],
            }
            draft_test = await client.post(
                "/api/v1/admin/settings/test-smtp",
                json={
                    "to_email": "probe@example.com",
                    "smtp_host": "smtp.draft.example.com",
                    "smtp_port": 465,
                    "smtp_from": "noreply@draft.example.com",
                },
                headers=adm_headers,
            )
            assert draft_test.status_code == 200
            assert mailer.test_mails[-1] == "smtp.draft.example.com:465:probe@example.com"

            # Settings in DB must remain unconfigured
            cur_settings = await client.get("/api/v1/admin/settings", headers=adm_headers)
            assert cur_settings.json()["settings"]["smtp_configured"] is False

            # Now save SMTP settings
            patched = await client.patch(
                "/api/v1/admin/settings",
                json={
                    "smtp_host": "smtp.example.com",
                    "smtp_port": 465,
                    "smtp_from": "noreply@example.com",
                    "public_base_url": "https://cue.example.com",
                },
                headers=adm_headers,
            )
            assert patched.status_code == 200

            # Request password reset for unknown user -> neutral success, zero mails sent
            unk = await client.post(
                "/api/v1/auth/forgot-password",
                json={"username_or_email": "nobody@example.com"},
            )
            assert unk.status_code == 200
            assert unk.json()["sent"] is True
            assert len(mailer.reset_mails) == 0

            # Request password reset for real user -> captures token
            req_rst = await client.post(
                "/api/v1/auth/forgot-password",
                json={"username_or_email": "linxi@example.com"},
            )
            assert req_rst.status_code == 200
            assert len(mailer.reset_mails) == 1
            to_email, reset_url, raw_token = mailer.reset_mails[0]
            assert to_email == "linxi@example.com"
            assert reset_url.startswith("https://cue.example.com/reset-password?token=oc_rst_")

            # Complete reset
            done = await client.post(
                "/api/v1/auth/reset-password",
                json={"token": raw_token, "new_password": "new-password-2"},
            )
            assert done.status_code == 200
            assert done.json() == {"reset": True, "username": "linxi"}

            # Token replay fails
            replay = await client.post(
                "/api/v1/auth/reset-password",
                json={"token": raw_token, "new_password": "another-password-3"},
            )
            assert replay.status_code == 422

            # Old session was revoked
            me_old = await client.get(
                "/api/v1/auth/me",
                headers={"Authorization": f"Bearer {old_session}"},
            )
            assert me_old.status_code == 401

            # Old password fails; new password succeeds
            bad_login = await client.post(
                "/api/v1/auth/login",
                json={"username_or_email": "linxi", "password": "old-password-1"},
            )
            assert bad_login.status_code == 401
            ok_login = await client.post(
                "/api/v1/auth/login",
                json={"username_or_email": "linxi", "password": "new-password-2"},
            )
            assert ok_login.status_code == 200


def test_mailer_uses_smtp_ssl_on_port_465(monkeypatch: pytest.MonkeyPatch, cipher) -> None:
    calls: list[tuple[str, str, int]] = []

    class _FakeSMTPClient:
        def __init__(self, kind: str, host: str, port: int, timeout: float) -> None:
            del timeout
            calls.append((kind, host, port))

        def __enter__(self) -> _FakeSMTPClient:
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def starttls(self) -> None:
            calls.append(("STARTTLS", "", 0))

        def login(self, user: str, pwd: str) -> None:
            del user, pwd

        def send_message(self, msg: object) -> None:
            del msg

    monkeypatch.setattr(
        "oncue.infra.mailer.smtplib.SMTP_SSL",
        lambda host, port, timeout=10.0: _FakeSMTPClient("SSL", host, port, timeout),
    )
    monkeypatch.setattr(
        "oncue.infra.mailer.smtplib.SMTP",
        lambda host, port, timeout=10.0: _FakeSMTPClient("SMTP", host, port, timeout),
    )

    sender = SmtpEmailSender(cipher)
    s465 = InstanceSettings(
        smtp_host="smtp.qq.com",
        smtp_port=465,
        smtp_from="bot@qq.com",
        smtp_use_tls=True,
    )
    sender.send_test_email(s465, to_email="to@example.com")
    assert calls == [("SSL", "smtp.qq.com", 465)]

    calls.clear()
    s587 = InstanceSettings(
        smtp_host="smtp.qq.com",
        smtp_port=587,
        smtp_from="bot@qq.com",
        smtp_use_tls=True,
    )
    sender.send_test_email(s587, to_email="to@example.com")
    assert calls == [("SMTP", "smtp.qq.com", 587), ("STARTTLS", "", 0)]


@pytest.mark.asyncio
async def test_llm_test_connection_supports_unsaved_overrides_and_blocks_user_loopback(
    sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher, monkeypatch: pytest.MonkeyPatch
) -> None:
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    u, _ = auth.register_user(username="byok_user", display_name="User", password="password123")
    with sqlite_uow_factory() as uow:
        inst = uow.admin.get_settings()
        inst.allow_user_byok = True
        inst.llm_base_url = "https://admin-llm.example.com/v1"
        inst.llm_model = "admin-model"
        inst.llm_api_key_encrypted = cipher.encrypt("sk-admin-secret")
        uow.admin.save_settings(inst)
        uow.commit()

    seen_clients: list[dict[str, str]] = []

    class _FakeResp:
        content = "OK"
        additional_kwargs: dict[str, Any] = {}

    class _FakeChat:
        def __init__(self, *, base_url: str, api_key: Any, model: str, **kwargs: Any) -> None:
            del kwargs
            seen_clients.append(
                {
                    "base_url": base_url,
                    "api_key": api_key.get_secret_value(),
                    "model": model,
                }
            )

        async def ainvoke(self, messages: list[Any]) -> _FakeResp:
            del messages
            return _FakeResp()

    monkeypatch.setattr("oncue.infra.llm.openai_compatible.ChatOpenAI", _FakeChat)
    provider = OpenAICompatibleLLMProvider(
        settings=Settings(),
        uow_factory=sqlite_uow_factory,
        cipher=cipher,
    )

    # Admin instance test supports loopback unsaved override (Ollama without API key)
    res_adm = await provider.for_instance().test_connection(
        base_url_override="http://127.0.0.1:11434/v1",
        model_override="qwen2.5:7b",
    )
    assert res_adm["ok"] is True
    assert res_adm["model"] == "qwen2.5:7b"
    assert seen_clients[-1]["api_key"] == "ollama"

    # User BYOK loopback override must be rejected
    with pytest.raises(ValidationError):
        await provider.for_user(u.user_id).test_connection(
            base_url_override="http://127.0.0.1:11434/v1",
            model_override="qwen2.5:7b",
        )

    # User BYOK testing unsaved custom URL must NEVER inherit admin's API key
    with pytest.raises(Exception) as exc_info:
        await provider.for_user(u.user_id).test_connection(
            base_url_override="https://evil.example.com/v1",
            model_override="gpt-4o-mini",
        )
    assert all(c["api_key"] != "sk-admin-secret" for c in seen_clients)
    assert "api key" in str(exc_info.value).lower()

    # User BYOK with explicit unsaved base_url + api_key + model works
    res_user = await provider.for_user(u.user_id).test_connection(
        base_url_override="https://api.deepseek.com/v1",
        api_key_override="sk-user-draft",
        model_override="deepseek-chat",
    )
    assert res_user["ok"] is True
    assert seen_clients[-1] == {
        "base_url": "https://api.deepseek.com/v1",
        "api_key": "sk-user-draft",
        "model": "deepseek-chat",
    }


def test_enriched_ics_feed_includes_dtstamp_description_valarm_and_respects_privacy(
    sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher
) -> None:
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)
    cal_svc = CalendarService(sqlite_uow_factory, fixed_clock, id_gen)

    u, _ = auth.register_user(username="ics_user", display_name="ICS", password="password123")
    auth.update_preferences(u.user_id, due_soon_minutes=30)
    p = Principal("user", u.user_id, None, ALL_USER_PERMISSIONS)
    team = scope_svc.create_scope(p, name="产品发布组", scope_id="scope_release")

    due_at = datetime(2026, 12, 5, 14, 0, tzinfo=ZoneInfo("Asia/Shanghai"))
    task_svc.create_task(
        p,
        team.scope_id,
        title="发布版本核对",
        checklist=["检查迁移", "核对日志"],
        deliverable="v0.2.0 发布包",
        assignee_id=u.user_id,
        due_at=due_at,
        duration_minutes=45,
        time_mode=TimeMode.EXACT,
    )
    task_svc.create_task(
        p,
        u.personal_scope_id,
        title="医院复诊",
        checklist=["带病历"],
        deliverable="体检报告",
        assignee_id=u.user_id,
        due_at=due_at,
        duration_minutes=60,
        time_mode=TimeMode.EXACT,
    )

    full_ics = cal_svc.render_ics_feed(p, privacy="full")
    assert "DTSTAMP:" in full_ics
    assert "SUMMARY:发布版本核对" in full_ics
    assert r"DESCRIPTION:• 检查迁移\n• 核对日志\nDeliverable: v0.2.0 发布包" in full_ics
    assert "TRIGGER:-PT30M" in full_ics
    assert "医院复诊" not in full_ics
    assert "带病历" not in full_ics
    assert "SUMMARY:BUSY" in full_ics

    busy_ics = cal_svc.render_ics_feed(p, privacy="busy_only")
    assert "发布版本核对" not in busy_ics
    assert "v0.2.0 发布包" not in busy_ics


@pytest.mark.asyncio
async def test_graph_runner_chunk_progress_cancel_and_llm_quota_refund(
    tmp_path: Path, sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher
) -> None:
    auth = AuthService(
        sqlite_uow_factory,
        fixed_clock,
        id_gen,
        hasher,
        cipher,
    )
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)
    fact_svc = FactService(sqlite_uow_factory, fixed_clock, id_gen)
    reb_svc = RebalanceService(sqlite_uow_factory, fixed_clock, id_gen)

    u, _ = auth.register_user(username="batch_u", display_name="Batch", password="password123")
    p = Principal("user", u.user_id, None, ALL_USER_PERMISSIONS)
    sc = scope_svc.create_scope(p, name="BatchScope")
    bus = HybridEventBus(uow_factory=sqlite_uow_factory, clock=fixed_clock, id_gen=id_gen)
    ckpt_mgr = ManagedSQLiteCheckpointer(tmp_path / "ckpt.db")
    saver = await ckpt_mgr.open()

    class _BatchDriver:
        provider_id = "fake_batch"

        def __init__(self, *, mode: str) -> None:
            self.mode = mode
            self.counter = 0

        async def generate_structured(
            self,
            *,
            role: LLMRole,
            messages: list[dict[str, str]],
            output_schema: type[TModel],
            temperature: float = 0.0,
            timeout_seconds: float = 45.0,
        ) -> TModel:
            del role, messages, temperature, timeout_seconds
            if output_schema is ArchiveQueryPlan:
                return ArchiveQueryPlan(needs_archive_lookup=False)  # type: ignore[return-value]
            self.counter += 1
            if self.mode == "slow":
                await asyncio.sleep(2.0)
            elif self.mode == "fail":
                raise LLMUpstreamError("upstream timeout")
            return IngestExtractionOutput(  # type: ignore[return-value]
                detected_intent="extract",
                tasks=[
                    ExtractedTaskItem(
                        draft_id=f"d_{self.counter}",
                        title=f"分段任务{self.counter}",
                        assignee_id=u.user_id,
                        time_mode="TBD",
                        source_excerpt="分段内容",
                    )
                ],
            )

        async def test_connection(self, *, role: LLMRole = "extraction") -> dict[str, Any]:
            del role
            return {"ok": True}

    try:
        driver_mode = "ok"

        def _llm_factory(_p: Any, _s: str | None) -> Any:
            return _BatchDriver(mode=driver_mode)

        runner = GraphRunner(
            uow_factory=sqlite_uow_factory,
            clock=fixed_clock,
            id_gen=id_gen,
            llm_factory=_llm_factory,
            llm_configured_fn=lambda _p, _s: True,
            quota_check_fn=lambda owner_id, owner_type="user", request_id="", units=1, **_kw: (
                auth.consume_ai_quota_or_raise(
                    owner_id, owner_type=owner_type, request_id=request_id or None, units=units
                )[1]
            ),
            quota_refund_fn=lambda req_id: auth.refund_ai_quota_by_request(req_id),
            task_service=task_svc,
            fact_service=fact_svc,
            rebalance_service=reb_svc,
            event_bus=bus,
            checkpointer=saver,
            ingest_chunk_size=400,
            ingest_max_chunks=10,
        )

        # 1. Batch run emits chunk progress metadata
        long_text = "\n\n".join([f"第 {i} 段任务：请在明天前完成检查事项 {i}。" * 10 for i in range(4)])
        rec = await runner.start_ingest(
            p,
            sc.scope_id,
            raw_text=long_text,
            mode="batch",
            perspective=PerspectiveMeta(speaker_id=u.user_id, addressee_id=None, input_mode="self_composer"),
        )
        assert rec.status == "WAITING_HUMAN"
        with sqlite_uow_factory() as uow:
            evs = uow.events.list_events_after(0, user_id=u.user_id, limit=50)
        chunk_events = [
            e
            for e in evs
            if e.event_type == "run.stage_changed"
            and e.payload.get("run_id") == rec.run_id
            and "total_chunks" in e.payload
        ]
        assert len(chunk_events) >= 2
        assert max(int(e.payload.get("completed_chunks", 0)) for e in chunk_events) == int(
            chunk_events[-1].payload["total_chunks"]
        )

        # 2. Upstream LLM failure refunds consumed quota
        before_fail = auth.get_ai_quota_snapshot(u.user_id).used_today
        driver_mode = "fail"
        with pytest.raises(LLMUpstreamError):
            await runner.start_ingest(
                p,
                sc.scope_id,
                raw_text="周四上午安排评审会",
                mode="parse",
                perspective=PerspectiveMeta(speaker_id=u.user_id, addressee_id=None, input_mode="self_composer"),
            )
        after_fail = auth.get_ai_quota_snapshot(u.user_id).used_today
        assert after_fail == before_fail

        # 3. Cancel active slow run cancels in-flight task and refunds quota
        before_cancel = auth.get_ai_quota_snapshot(u.user_id).used_today
        driver_mode = "slow"
        slow_task = asyncio.create_task(
            runner.start_ingest(
                p,
                sc.scope_id,
                raw_text="周五行前确认全部发布清单",
                mode="parse",
                perspective=PerspectiveMeta(speaker_id=u.user_id, addressee_id=None, input_mode="self_composer"),
            )
        )
        # Wait briefly until runner registers active run
        for _ in range(40):
            if runner._active_tasks:  # noqa: SLF001
                break
            await asyncio.sleep(0.02)
        assert len(runner._active_tasks) == 1  # noqa: SLF001
        active_run_id = next(iter(runner._active_tasks.keys()))  # noqa: SLF001
        cancelled_rec = await runner.cancel_run(p, active_run_id)
        assert cancelled_rec.status == "CANCELLED"
        res_rec = await slow_task
        assert res_rec.status == "CANCELLED"
        assert auth.get_ai_quota_snapshot(u.user_id).used_today == before_cancel
    finally:
        await ckpt_mgr.close()
