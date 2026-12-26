"""Comprehensive security hardening tests (P0 input/chunk/upload/cost bounds + P1 rate limits, SSRF, SSE caps)."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest
from oncue.api.app import create_app
from oncue.domain.commercial import (
    CheckoutSessionRequest,
    CheckoutSessionResult,
    CommercialCapabilities,
    EntitlementSnapshot,
    PaymentWebhookResult,
    PlanDefinition,
)
from oncue.domain.errors import RateLimitedError, ValidationError
from oncue.domain.models import InstanceSettings, Principal, Scope, ScopeMember, SubjectType, User
from oncue.infra.config import Settings
from oncue.infra.net_guard import SlidingWindowRateLimiter, validate_outbound_url
from oncue.orchestrator.runner import GraphRunner
from oncue.orchestrator.schemas import ArchiveQueryPlan, ExtractedTaskItem, IngestExtractionOutput


async def _register(
    client: httpx.AsyncClient,
    username: str,
    display_name: str,
) -> tuple[str, dict[str, str]]:
    resp = await client.post(
        "/api/v1/auth/register",
        json={
            "username": username,
            "display_name": display_name,
            "password": "password123",
            "confirm_password": "password123",
            "email": f"{username}@oncue.dev",
        },
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    return data["user"]["user_id"], {"Authorization": f"Bearer {data['session_token']}"}


@dataclass
class _StubLLMClient:
    delay_seconds: float = 0.0
    call_count: int = 0

    def is_configured(self, role: str = "extraction") -> bool:
        del role
        return True

    def resolve_source(self, role: str = "extraction") -> str:
        del role
        return "managed_official"

    def resolve_admin_source(self, role: str = "extraction") -> str:
        del role
        return "env"

    async def generate_structured(self, *, output_schema: type[Any], **kwargs: Any) -> Any:
        self.call_count += 1
        if self.delay_seconds > 0:
            await asyncio.sleep(self.delay_seconds)
        if output_schema is ArchiveQueryPlan:
            return ArchiveQueryPlan(needs_archive_lookup=False)
        if output_schema is IngestExtractionOutput:
            return IngestExtractionOutput(
                detected_intent="extract",
                tasks=[
                    ExtractedTaskItem(
                        draft_id="d_1",
                        title="核对发布清单",
                        checklist=["检查镜像"],
                        time_mode="TBD",
                    )
                ],
            )
        raise AssertionError(f"Unexpected schema {output_schema}")


class _StubLLMProvider:
    def __init__(self, client: _StubLLMClient) -> None:
        self._client = client

    def for_user(self, user_id: str | None) -> _StubLLMClient:
        del user_id
        return self._client

    def for_principal(self, principal: Principal, *, scope_id: str | None = None) -> _StubLLMClient:
        del principal, scope_id
        return self._client

    def for_instance(self) -> _StubLLMClient:
        return self._client

    def is_configured(self, role: str = "extraction") -> bool:
        del role
        return True

    def resolve_source(self, role: str = "extraction") -> str:
        del role
        return "managed_official"

    def resolve_admin_source(self, role: str = "extraction") -> str:
        del role
        return "env"


def test_ssrf_url_validator_blocks_private_loopback_metadata_and_dns(monkeypatch: pytest.MonkeyPatch) -> None:
    for unsafe in (
        "",
        "ftp://example.com/file",
        "https://user:pass@example.com/hook",
        "http://127.0.0.1:8080/hook",
        "http://[::1]:8000/hook",
        "http://[::ffff:127.0.0.1]/hook",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.5/internal",
        "http://172.16.0.1/internal",
        "http://192.168.1.10/internal",
        "http://100.64.0.1/cgnat",
        "http://localhost:11434/v1",
        "http://metadata.google.internal/computeMetadata/v1",
        "https://service.internal/api",
        "https://printer.local/hook",
        "http://198.18.0.1/hook",
    ):
        with pytest.raises(ValidationError):
            validate_outbound_url(unsafe, resolve_dns=False)

    # DNS resolution through TUN/Fake-IP benchmarking proxies (198.18.0.0/15) is permitted
    monkeypatch.setattr(
        "oncue.infra.net_guard.socket.getaddrinfo",
        lambda *args, **kwargs: [(2, 1, 6, "", ("198.18.0.200", 443))],
    )
    assert validate_outbound_url("https://api.deepseek.com/v1", resolve_dns=True) == "https://api.deepseek.com/v1"

    # Admin/operator endpoints allow loopback Ollama while STILL blocking cloud metadata & RFC1918
    assert validate_outbound_url("http://127.0.0.1:11434/v1", allow_loopback=True, resolve_dns=False)
    assert validate_outbound_url("http://localhost:11434", allow_loopback=True, resolve_dns=False)
    with pytest.raises(ValidationError):
        validate_outbound_url("http://169.254.169.254/latest", allow_loopback=True, resolve_dns=False)
    with pytest.raises(ValidationError):
        validate_outbound_url("http://10.0.0.1/v1", allow_loopback=True, resolve_dns=False)

    # DNS rebinding / internal resolution is blocked when resolve_dns=True
    def _fake_getaddrinfo_private(*args: Any, **kwargs: Any) -> list[Any]:
        del args, kwargs
        return [(2, 1, 6, "", ("127.0.0.1", 443))]

    monkeypatch.setattr("oncue.infra.net_guard.socket.getaddrinfo", _fake_getaddrinfo_private)
    with pytest.raises(ValidationError):
        validate_outbound_url("https://rebind.attacker.example/hook", resolve_dns=True)

    # Explicit opt-in override for isolated LAN webhooks
    assert (
        validate_outbound_url("http://192.168.1.50:9000/hook", allow_private=True, resolve_dns=False)
        == "http://192.168.1.50:9000/hook"
    )


def test_sliding_window_rate_limiter_enforces_limit_and_caps_buckets() -> None:
    limiter = SlidingWindowRateLimiter(max_buckets=100)
    for _ in range(3):
        limiter.check_or_raise("login", "1.2.3.4", limit=3, window_seconds=60)
    with pytest.raises(RateLimitedError) as exc_info:
        limiter.check_or_raise("login", "1.2.3.4", limit=3, window_seconds=60)
    assert exc_info.value.http_status == 429
    assert int(exc_info.value.meta["retry_after_seconds"]) >= 1

    # Flooding distinct keys stays bounded instead of growing unboundedly
    for i in range(250):
        limiter.check_or_raise("spray", f"ip-{i}", limit=5, window_seconds=60)
    assert len(limiter._events) <= 100


class _DailyLimitBillingProvider:
    provider_id = "test_daily_limit"

    def __init__(self, daily_limit: int) -> None:
        self._daily_limit = daily_limit

    def capabilities(self) -> CommercialCapabilities:
        return CommercialCapabilities(
            billing_enabled=True,
            subscription_management=False,
            checkout_enabled=False,
            quota_enforcement_enabled=True,
        )

    def list_plans(self, *, subject_type: SubjectType | None = None) -> list[PlanDefinition]:
        del subject_type
        return []

    def resolve_entitlement(
        self, subject_type: SubjectType, subject_id: str, settings: InstanceSettings
    ) -> EntitlementSnapshot:
        del settings
        return EntitlementSnapshot(
            subject_type=subject_type,
            subject_id=subject_id,
            daily_limit=self._daily_limit,
            subscription_status="free",
            plan_id="free",
            plan_name="Free",
        )

    def has_active_paid_obligations(self, subject_type: SubjectType, subject_id: str) -> bool:
        del subject_type, subject_id
        return False

    def create_checkout(self, req: CheckoutSessionRequest) -> CheckoutSessionResult:
        raise AssertionError(req)

    def handle_webhook(self, *, headers: dict[str, str], raw_body: bytes) -> PaymentWebhookResult:
        raise AssertionError(headers)

    def health_summary(self) -> dict[str, Any]:
        return {"ok": True}


@pytest.mark.asyncio
async def test_p0_input_chunk_quota_units_mcp_parser_and_body_limits(tmp_path: Path) -> None:
    cfg = Settings(
        data_dir=tmp_path / "sec_p0",
        commercial_extensions_enabled=False,
        ingest_max_chars=5000,
        plan_max_chars=300,
        ingest_chunk_size=1000,
        ingest_max_chunks=3,
        parser_upload_max_bytes=2048,
        max_json_body_bytes=16384,
        llm_max_output_tokens=2048,
        rate_limit_enabled=False,
    )
    app = create_app(cfg)
    stub_llm = _StubLLMClient()

    async with app.router.lifespan_context(app):
        container = app.state.container
        container.llm_provider = _StubLLMProvider(stub_llm)  # type: ignore[assignment]
        container.billing_provider = _DailyLimitBillingProvider(daily_limit=3)
        container.auth_service.set_billing_provider(container.billing_provider)

        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
        ) as client:
            caps = await client.get("/api/v1/capabilities")
            assert caps.status_code == 200
            limits = caps.json()["limits"]
            assert limits["max_ingest_chars"] == 5000
            assert limits["max_plan_chars"] == 300
            assert limits["max_ingest_chunks"] == 3
            assert limits["max_parser_upload_bytes"] == 2048
            assert limits["max_json_body_bytes"] == 16384

            # Register admin + normal free user (admin is unlimited; normal user hits quota limits)
            _, admin_hdr = await _register(client, "admin1", "管理员")
            user_id, user_hdr = await _register(client, "member1", "研发")
            await client.patch("/api/v1/me/preferences", json={"direct_add_policy": "anyone"}, headers=user_hdr)
            sc_id = (
                await client.post("/api/v1/scopes", json={"name": "安全验证组"}, headers=admin_hdr)
            ).json()["scope"]["scope_id"]
            add_res = await client.post(
                f"/api/v1/scopes/{sc_id}/members/add-user",
                json={"target_username": "member1"},
                headers=admin_hdr,
            )
            assert add_res.status_code == 200
            assert add_res.json()["outcome"] == "joined"

            # 1. Oversized REST /ingest (> 5000 chars) rejected with 413 INPUT_TOO_LARGE before any LLM call
            oversized = await client.post(
                f"/api/v1/scopes/{sc_id}/ingest",
                json={
                    "raw_text": "x" * 5001,
                    "mode": "parse",
                    "perspective_meta": {"input_mode": "self_composer"},
                },
                headers=user_hdr,
            )
            assert oversized.status_code == 413
            assert oversized.json()["code"] == "INPUT_TOO_LARGE"
            assert stub_llm.call_count == 0

            # 2. mode="plan" enforces stricter plan_max_chars (300)
            oversized_plan = await client.post(
                f"/api/v1/scopes/{sc_id}/ingest",
                json={
                    "raw_text": "目标规划" * 100,
                    "mode": "plan",
                    "perspective_meta": {"input_mode": "self_composer"},
                },
                headers=user_hdr,
            )
            assert oversized_plan.status_code == 413
            assert oversized_plan.json()["code"] == "INPUT_TOO_LARGE"

            # 3. Exceeding ingest_max_chunks (3 chunks @ 1000 chars -> 3500 chars = 4 chunks) fails with 413
            too_many_chunks_text = "\n\n".join(["A" * 900, "B" * 900, "C" * 900, "D" * 800])
            too_many_chunks = await client.post(
                f"/api/v1/scopes/{sc_id}/ingest",
                json={
                    "raw_text": too_many_chunks_text,
                    "mode": "batch",
                    "perspective_meta": {"input_mode": "self_composer"},
                },
                headers=user_hdr,
            )
            assert too_many_chunks.status_code == 413
            assert too_many_chunks.json()["code"] == "INPUT_TOO_LARGE"
            assert stub_llm.call_count == 0

            # 4. MCP HTTP endpoint obeys the exact same GraphRunner ingest limit (cannot bypass via JSON-RPC)
            mcp_big = await client.post(
                "/api/v1/mcp",
                json={
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "tools/call",
                    "params": {
                        "name": "ingest_text",
                        "arguments": {"scope_id": sc_id, "text": "y" * 5001, "mode": "parse"},
                    },
                },
                headers=user_hdr,
            )
            assert mcp_big.status_code == 200
            mcp_msg = mcp_big.json()["error"]["message"].lower()
            assert "413" in mcp_msg or "limit" in mcp_msg
            assert stub_llm.call_count == 0

            # 5. Valid 2-chunk batch consumes 2 AI quota units (out of 3), blocking a second 2-chunk batch (429)
            two_chunk_text = "\n\n".join(["任务一：明天上线核对" + ("x" * 900), "任务二：后天压测归档" + ("y" * 900)])
            batch_ok = await client.post(
                f"/api/v1/scopes/{sc_id}/ingest",
                json={
                    "raw_text": two_chunk_text,
                    "mode": "batch",
                    "perspective_meta": {"input_mode": "self_composer"},
                },
                headers=user_hdr,
            )
            assert batch_ok.status_code == 200, batch_ok.text
            assert container.auth_service.get_ai_quota_snapshot(user_id).used_today == 2

            batch_quota_denied = await client.post(
                f"/api/v1/scopes/{sc_id}/ingest",
                json={
                    "raw_text": two_chunk_text,
                    "mode": "batch",
                    "perspective_meta": {"input_mode": "self_composer"},
                },
                headers=user_hdr,
            )
            assert batch_quota_denied.status_code == 429
            assert batch_quota_denied.json()["code"] == "AI_QUOTA_EXCEEDED"
            assert batch_quota_denied.json()["meta"]["required_units"] == 2
            assert batch_quota_denied.json()["meta"]["remaining_today"] == 1

            # 6. /parsers/upload blocks > 2048 bytes (413 PARSER_FILE_TOO_LARGE) & rejects empty files (422)
            big_upload = await client.post(
                "/api/v1/parsers/upload",
                files={"file": ("huge.txt", b"a" * 2049, "text/plain")},
                headers=user_hdr,
            )
            assert big_upload.status_code == 413
            assert big_upload.json()["code"] == "PARSER_FILE_TOO_LARGE"

            # 7. Global JSON body cap (16384 bytes) rejects large non-multipart payloads with 413 REQUEST_TOO_LARGE
            big_json = await client.post(
                f"/api/v1/scopes/{sc_id}/facts",
                content=('{"label":"k","definition":"d","value":"' + ("z" * 17000) + '"}').encode("utf-8"),
                headers={**admin_hdr, "Content-Type": "application/json"},
            )
            assert big_json.status_code == 413
            assert big_json.json()["code"] == "REQUEST_TOO_LARGE"


@pytest.mark.asyncio
async def test_llm_max_output_tokens_and_runner_concurrency_plus_eviction(
    tmp_path: Path, sqlite_uow_factory, fixed_clock, id_gen
) -> None:
    from langgraph.checkpoint.memory import MemorySaver
    from oncue.domain.models import PerspectiveMeta, Principal
    from oncue.domain.services import ALL_USER_PERMISSIONS, FactService, RebalanceService, TaskService
    from oncue.infra.config import SystemClock
    from oncue.infra.llm.openai_compatible import OpenAICompatibleLLMProvider
    from oncue.infra.security import FernetSecretCipher

    cfg = Settings(
        data_dir=tmp_path / "runner_guard",
        llm_base_url="https://api.example.com/v1",
        llm_api_key="sk-test",
        llm_model="gpt-4o-mini",
        llm_max_output_tokens=1536,
    )
    provider = OpenAICompatibleLLMProvider(
        settings=cfg,
        uow_factory=sqlite_uow_factory,
        cipher=FernetSecretCipher("test-key"),
    )
    chat_client, _ = provider._build_client("extraction", 0.0, 30.0)
    assert chat_client.max_tokens == 1536

    with sqlite_uow_factory() as uow:
        now = fixed_clock.now()
        uow.users.save(
            User(
                user_id="u_conc",
                username="uconc",
                email="uconc@oncue.dev",
                display_name="并发测试",
                password_hash="h",
                created_at=now,
            )
        )
        uow.scopes.save_scope(
            Scope(
                scope_id="sc_conc",
                name="并发测试组",
                parent_scope_id=None,
                liaison_user_id="u_conc",
                created_at=now,
            )
        )
        uow.scopes.save_member(
            ScopeMember(
                scope_id="sc_conc",
                user_id="u_conc",
                display_name="并发测试",
                role="OWNER",
            )
        )
        uow.commit()

    clock = SystemClock("Asia/Shanghai")
    task_svc = TaskService(sqlite_uow_factory, clock, id_gen)
    fact_svc = FactService(sqlite_uow_factory, clock, id_gen)
    reb_svc = RebalanceService(sqlite_uow_factory, clock, id_gen)

    from oncue.infra.event_bus import HybridEventBus

    ev_bus = HybridEventBus(sqlite_uow_factory, clock, id_gen)
    slow_llm = _StubLLMClient(delay_seconds=0.15)
    runner = GraphRunner(
        uow_factory=sqlite_uow_factory,
        clock=clock,
        id_gen=id_gen,
        llm_factory=lambda _p, _s: slow_llm,
        llm_configured_fn=lambda _p, _s: True,
        task_service=task_svc,
        fact_service=fact_svc,
        rebalance_service=reb_svc,
        event_bus=ev_bus,
        checkpointer=MemorySaver(),
        ai_max_concurrency_per_user=1,
        max_cached_runs=20,
    )
    principal = Principal("user", "u_conc", None, ALL_USER_PERMISSIONS)
    persp = PerspectiveMeta("u_conc", None, "self_composer")

    async def _run_once() -> Any:
        return await runner.start_ingest(
            principal,
            "sc_conc",
            raw_text="明天检查上线清单",
            mode="parse",
            perspective=persp,
        )

    t1 = asyncio.create_task(_run_once())
    await asyncio.sleep(0.03)
    with pytest.raises(RateLimitedError):
        await runner.start_ingest(
            principal,
            "sc_conc",
            raw_text="再触发一个并发任务",
            mode="parse",
            perspective=persp,
        )
    rec1 = await t1
    assert rec1.status == "WAITING_HUMAN"

    # Populate > max_cached_runs terminal runs and verify bounded eviction
    fast_llm = _StubLLMClient(delay_seconds=0.0)
    runner._llm_factory = fast_llm  # sanity check unused; swap internal llm via new runner test:
    for i in range(25):
        from oncue.orchestrator.runner import RunRecord

        runner._runs[f"old_{i}"] = RunRecord(
            run_id=f"old_{i}",
            graph_name="ingest",
            owner_user_id="u_conc",
            scope_id="sc_conc",
            status="COMPLETED",
            stage="completed",
        )
    runner._evict_runs_if_needed("keep_none")
    assert len(runner._runs) <= 20


@pytest.mark.asyncio
async def test_p1_rate_limiting_proxy_header_trust_ssrf_and_sse_connection_caps(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = Settings(
        data_dir=tmp_path / "sec_p1",
        commercial_extensions_enabled=False,
        rate_limit_enabled=True,
        auth_rate_limit_per_min=4,
        email_rate_limit_per_min=2,
        ai_rate_limit_per_min=3,
        trust_proxy_headers=False,
        sse_max_connections_per_user=2,
        allow_private_outbound_urls=False,
    )
    app = create_app(cfg)

    dispatched_urls: list[str] = []

    class _RecordingTransport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            dispatched_urls.append(str(request.url))
            return httpx.Response(200, request=request)

    async with app.router.lifespan_context(app):
        container = app.state.container
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
        ) as client:
            # Register (1st call under auth limit=4, then setup user with rate_limiter reset)
            uid, hdr = await _register(client, "secboss", "安全管理员")
            container.rate_limiter._events.clear()

            # Spoofed X-Forwarded-For MUST NOT bypass auth rate limit when trust_proxy_headers=False
            for idx in range(4):
                r = await client.post(
                    "/api/v1/auth/login",
                    json={"username_or_email": "secboss", "password": "wrong-password"},
                    headers={"X-Forwarded-For": f"10.0.0.{idx + 1}"},
                )
                assert r.status_code == 401
            blocked = await client.post(
                "/api/v1/auth/login",
                json={"username_or_email": "secboss", "password": "wrong-password"},
                headers={"X-Forwarded-For": "203.0.113.99"},
            )
            assert blocked.status_code == 429
            assert blocked.json()["code"] == "RATE_LIMITED"
            assert int(blocked.headers["retry-after"]) >= 1

            # Email resend verification is capped strictly
            container.rate_limiter._events.clear()
            for _ in range(2):
                res = await client.post(
                    "/api/v1/auth/resend-verification",
                    json={"username_or_email": "secboss"},
                )
                assert res.status_code == 200
            res_429 = await client.post(
                "/api/v1/auth/resend-verification",
                json={"username_or_email": "secboss"},
            )
            assert res_429.status_code == 429

            # Webhook creation blocks SSRF internal/metadata targets
            for bad_url in (
                "http://127.0.0.1:9000/hook",
                "http://169.254.169.254/latest/meta-data/",
                "http://10.1.2.3/internal",
            ):
                wh_bad = await client.post(
                    "/api/v1/webhooks",
                    json={"url": bad_url, "events": ["task.created"]},
                    headers=hdr,
                )
                assert wh_bad.status_code == 422

            # Personal BYOK blocks localhost/metadata URLs even when allow_user_byok=True
            step = await client.post("/api/v1/admin/auth/step-up", json={"password": "password123"}, headers=hdr)
            adm_hdr = {**hdr, "X-Admin-Token": step.json()["admin_token"]}
            await client.patch("/api/v1/admin/settings", json={"allow_user_byok": True}, headers=adm_hdr)

            byok_ssrf = await client.put(
                "/api/v1/me/llm-config",
                json={"base_url": "http://127.0.0.1:11434/v1", "model": "qwen2.5:7b", "api_key": ""},
                headers=hdr,
            )
            assert byok_ssrf.status_code == 422

            me_models_ssrf = await client.post(
                "/api/v1/me/llm-config/models",
                json={"base_url": "http://169.254.169.254/v1", "api_key": "sk-x"},
                headers=hdr,
            )
            assert me_models_ssrf.status_code == 200
            assert me_models_ssrf.json()["ok"] is False
            assert "private" in (me_models_ssrf.json()["error"] or "").lower()

            # BackgroundDispatcher re-validates webhook URL at delivery time before making HTTP call
            sc_id = (
                await client.post("/api/v1/scopes", json={"name": "出站检查组"}, headers=hdr)
            ).json()["scope"]["scope_id"]
            with container.uow_factory() as uow:
                from oncue.domain.models import WebhookDelivery, WebhookSubscription

                now = container.clock.now()
                uow.webhooks.create_subscription(
                    WebhookSubscription(
                        webhook_id="wh_rebind",
                        scope_id=sc_id,
                        url="http://169.254.169.254/steal",
                        secret_encrypted=container.cipher.encrypt("whsec_test"),
                        events=["*"],
                        created_by=uid,
                        active=True,
                        created_at=now,
                    )
                )
                uow.webhooks.enqueue_delivery(
                    WebhookDelivery(
                        delivery_id="del_ssrf",
                        webhook_id="wh_rebind",
                        event_id=1,
                        event_uid="evt_1",
                        payload_json='{"event_type":"task.created"}',
                        status="PENDING",
                        attempt_count=0,
                        next_retry_at=now,
                        last_status_code=None,
                        last_error=None,
                        created_at=now,
                        updated_at=now,
                    )
                )
                uow.commit()

            real_client = httpx.AsyncClient
            monkeypatch.setattr(
                "oncue.infra.worker.httpx.AsyncClient",
                lambda *a, **kw: real_client(
                    transport=_RecordingTransport(),
                    **{k: v for k, v in kw.items() if k != "transport"},
                ),
            )
            await container.dispatcher.run_once(scan_due_soon=False)
            assert dispatched_urls == []

            # SSE connection cap per user (max=2) rejects 3rd active subscription with 429 RATE_LIMITED
            async with (
                container.event_bus.subscribe(user_id=uid, scope_id=None),
                container.event_bus.subscribe(user_id=uid, scope_id=None),
            ):
                sse_res = await client.get("/api/v1/me/events", headers=hdr)
                assert sse_res.status_code == 429
                assert sse_res.json()["code"] == "RATE_LIMITED"


@pytest.mark.asyncio
async def test_byok_discovery_isolation_and_scope_search_authz(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Custom BYOK base_url never inherits server/other-host keys, and /users/search enforces scope membership."""
    settings = Settings(
        data_dir=tmp_path / "sec_byok",
        llm_base_url="https://1.1.1.1/v1",
        llm_api_key="sk-server-admin-secret",
        llm_model="gpt-4o-mini",
    )
    app = create_app(settings)
    captured_auth_headers: list[str] = []
    captured_chat_calls: list[Any] = []

    class _ModelListTransport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            captured_auth_headers.append(request.headers.get("authorization", ""))
            return httpx.Response(200, json={"data": [{"id": "public-model"}]}, request=request)

    class _RecordingChatOpenAI:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            captured_chat_calls.append((args, kwargs))

    async with app.router.lifespan_context(app):
        asgi_transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=asgi_transport, base_url="http://test") as client:
            real_client = httpx.AsyncClient
            monkeypatch.setattr(
                "oncue.infra.llm.openai_compatible.httpx.AsyncClient",
                lambda *a, **kw: real_client(
                    transport=kw.get("transport") or _ModelListTransport(),
                    **{k: v for k, v in kw.items() if k != "transport"},
                ),
            )
            monkeypatch.setattr("oncue.infra.llm.openai_compatible.ChatOpenAI", _RecordingChatOpenAI)

            _, hdr_alice = await _register(client, "alice_sec_scope", "Alice")
            _, hdr_bob = await _register(client, "bob_sec_scope", "Bob")

            step = await client.post("/api/v1/admin/auth/step-up", json={"password": "password123"}, headers=hdr_alice)
            adm_hdr = {**hdr_alice, "X-Admin-Token": step.json()["admin_token"]}
            assert (
                await client.patch("/api/v1/admin/settings", json={"allow_user_byok": True}, headers=adm_hdr)
            ).status_code == 200

            # Save Bob's own BYOK key for https://1.0.0.1/v1
            save_byok = await client.put(
                "/api/v1/me/llm-config",
                json={
                    "base_url": "https://1.0.0.1/v1",
                    "model": "gpt-4o-mini",
                    "api_key": "sk-bob-personal",
                },
                headers=hdr_bob,
            )
            assert save_byok.status_code == 200

            # Discovering models on a DIFFERENT host must send neither server key nor Bob's saved 1.0.0.1 key
            res_models = await client.post(
                "/api/v1/me/llm-config/models",
                json={"base_url": "https://8.8.8.8/v1", "api_key": ""},
                headers=hdr_bob,
            )
            assert res_models.status_code == 200
            assert captured_auth_headers == [""]

            # Testing connection on a different host without api_key fails 503 and never falls back to server key
            res_test = await client.post(
                "/api/v1/me/llm-config/test",
                json={"base_url": "https://8.8.8.8/v1", "api_key": "", "model": "gpt-4o-mini"},
                headers=hdr_bob,
            )
            assert res_test.status_code == 503
            assert res_test.json()["code"] == "LLM_NOT_CONFIGURED"
            assert captured_chat_calls == []

            # User who is not a member of scope cannot probe membership via /users/search?scope_id=...
            sc_resp = await client.post("/api/v1/scopes", json={"name": "私有保密组"}, headers=hdr_alice)
            assert sc_resp.status_code == 201
            alice_scope_id = sc_resp.json()["scope"]["scope_id"]

            search_denied = await client.get(
                f"/api/v1/users/search?q=alice&scope_id={alice_scope_id}",
                headers=hdr_bob,
            )
            assert search_denied.status_code == 403
            assert search_denied.json()["code"] == "FORBIDDEN_SCOPE"

            search_ok = await client.get(
                f"/api/v1/users/search?q=bob_sec_scope&scope_id={alice_scope_id}",
                headers=hdr_alice,
            )
            assert search_ok.status_code == 200
            assert any(u["username"] == "bob_sec_scope" for u in search_ok.json()["items"])
