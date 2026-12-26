"""API & service tests for Notification Center, SSE wildcard broadcasts, LLM discovery, and Commercial SPI."""

from __future__ import annotations

import asyncio
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import APIRouter
from oncue.adapters.registry import PluginRegistry, discover_plugins
from oncue.api.app import create_app
from oncue.domain.commercial import (
    COMMERCIAL_SPI_VERSION,
    CheckoutSessionRequest,
    CheckoutSessionResult,
    CommercialCapabilities,
    EntitlementSnapshot,
    PaymentWebhookResult,
    PlanDefinition,
)
from oncue.domain.errors import AIQuotaExceededError
from oncue.domain.models import InstanceSettings, SubjectType
from oncue.infra.config import Settings


@pytest.mark.asyncio
async def test_notification_center_lifecycle_and_star_broadcast(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "notif_center_data")
    app = create_app(settings)

    async with app.router.lifespan_context(app):
        container = app.state.container
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # First user becomes instance admin; second user is normal collaborator
            admin_reg = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "linxi",
                    "display_name": "林希",
                    "password": "password123",
                    "email": "linxi@oncue.dev",
                },
            )
            assert admin_reg.status_code == 200
            admin_tok = admin_reg.json()["session_token"]
            admin_hdr = {"Authorization": f"Bearer {admin_tok}"}

            member_reg = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "zhouyue",
                    "display_name": "周越",
                    "password": "password123",
                    "email": "zhou@oncue.dev",
                },
            )
            assert member_reg.status_code == 200
            member_tok = member_reg.json()["session_token"]
            member_id = member_reg.json()["user"]["user_id"]
            member_hdr = {"Authorization": f"Bearer {member_tok}"}

            # Admin creates a shared team and adds zhouyue
            sc_resp = await client.post(
                "/api/v1/scopes",
                json={"name": "研发团队"},
                headers=admin_hdr,
            )
            assert sc_resp.status_code == 201
            scope_id = sc_resp.json()["scope"]["scope_id"]

            r_mem_hdr = member_hdr
            await client.patch("/api/v1/me/preferences", json={"direct_add_policy": "anyone"}, headers=r_mem_hdr)
            async with container.event_bus.subscribe(user_id=member_id, scope_id=None) as (_, added):
                add_resp = await client.post(
                    f"/api/v1/scopes/{scope_id}/members/add-user",
                    json={"target_username": "zhouyue"},
                    headers=admin_hdr,
                )
                assert add_resp.status_code == 200
                event = added.get_nowait()
                assert event.event_type == "member.added"
                assert event.scope_id == scope_id
                assert event.payload["user_id"] == member_id
                assert added.empty()

            # Register outbound webhook to ensure broadcast/admin meta-events do not enqueue webhooks
            wh_resp = await client.post(
                "/api/v1/webhooks",
                json={"url": "https://example.com/hook", "events": ["*"]},
                headers=member_hdr,
            )
            assert wh_resp.status_code in (200, 201)

            # Attach SSE subscriber queue for regular member
            async with container.event_bus.subscribe(user_id=member_id, scope_id=None) as (_backlog, q):
                # 1. Assign task to zhouyue -> materializes persistent schedule notification
                t_resp = await client.post(
                    f"/api/v1/scopes/{scope_id}/tasks",
                    json={
                        "title": "确认发布检查清单",
                        "assignee_id": member_id,
                        "time_mode": "FLEXIBLE",
                        "duration_minutes": 45,
                    },
                    headers=admin_hdr,
                )
                assert t_resp.status_code in (200, 201)

                # 2. Step-up admin & send standalone platform broadcast
                step = await client.post(
                    "/api/v1/admin/auth/step-up",
                    json={"password": "password123"},
                    headers=admin_hdr,
                )
                assert step.status_code == 200
                adm_full_hdr = {**admin_hdr, "X-Admin-Token": step.json()["admin_token"]}

                bc_resp = await client.post(
                    "/api/v1/admin/notifications/broadcast",
                    json={
                        "title": "系统维护通知",
                        "body": "今晚 23:00 执行数据库索引维护，期间服务短暂不可用。",
                        "category": "platform",
                    },
                    headers=adm_full_hdr,
                )
                assert bc_resp.status_code == 200
                assert bc_resp.json()["sent_count"] == 2

                # 3. Save banner with notify_users_on_banner=True -> sends platform announcement
                banner_push = await client.patch(
                    "/api/v1/admin/settings",
                    json={
                        "announcement_banner": "新版本已上线，欢迎使用顶栏通知中心。",
                        "notify_users_on_banner": True,
                    },
                    headers=adm_full_hdr,
                )
                assert banner_push.status_code == 200

                # Saving banner again with notify_users_on_banner=False must not emit notification
                banner_quiet = await client.patch(
                    "/api/v1/admin/settings",
                    json={
                        "announcement_banner": "横幅静默更新文案",
                        "notify_users_on_banner": False,
                    },
                    headers=adm_full_hdr,
                )
                assert banner_quiet.status_code == 200

                # Verify wildcard "*" SSE broadcast events arrived on member queue
                seen_events: list[str] = []
                while not q.empty():
                    ev = await asyncio.wait_for(q.get(), timeout=1.0)
                    seen_events.append(ev.event_type)
                assert "notification.created" in seen_events
                assert "instance.settings_updated" in seen_events

            # Outbound webhook queue must only have task.created, never instance.settings_updated/notification.created
            with container.uow_factory() as uow:
                deliveries = uow.webhooks.list_due_deliveries(container.clock.now(), limit=50)
                delivery_types = {json.loads(d.payload_json).get("event_type") for d in deliveries}
                assert "instance.settings_updated" not in delivery_types
                assert "notification.created" not in delivery_types

            # Verify member notification listing, category filtering, read & read-all
            listed = await client.get("/api/v1/me/notifications", headers=member_hdr)
            assert listed.status_code == 200
            data = listed.json()
            assert data["unread_count"] == 3
            assert len(data["items"]) == 3

            sched_only = await client.get(
                "/api/v1/me/notifications?category=schedule", headers=member_hdr
            )
            assert sched_only.status_code == 200
            sched_items = sched_only.json()["items"]
            assert len(sched_items) == 1
            assert sched_items[0]["action_type"] == "task"
            assert "确认发布检查清单" in sched_items[0]["title"]

            plat_only = await client.get(
                "/api/v1/me/notifications?category=platform&unread_only=true", headers=member_hdr
            )
            assert plat_only.status_code == 200
            assert len(plat_only.json()["items"]) == 2
            plat_titles = {it["title"] for it in plat_only.json()["items"]}
            assert plat_titles == {"系统维护通知", "Site announcement updated"}

            mark_one = await client.post(
                f"/api/v1/me/notifications/{sched_items[0]['notif_id']}/read",
                headers=member_hdr,
            )
            assert mark_one.status_code == 200
            assert mark_one.json()["unread_count"] == 2

            mark_all = await client.post(
                "/api/v1/me/notifications/read-all",
                json={},
                headers=member_hdr,
            )
            assert mark_all.status_code == 200
            assert mark_all.json()["marked_count"] == 2
            assert mark_all.json()["unread_count"] == 0


@pytest.mark.asyncio
async def test_llm_model_discovery_and_graceful_fallback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import oncue.infra.llm.openai_compatible as llm_mod

    def _mock_handler(req: httpx.Request) -> httpx.Response:
        url = str(req.url)
        if url == "https://api.deepseek.com/v1/models":
            return httpx.Response(
                200,
                json={"data": [{"id": "deepseek-reasoner"}, {"id": "deepseek-chat"}]},
                request=req,
            )
        if url == "http://localhost:11434/models":
            return httpx.Response(404, json={"error": "not found"}, request=req)
        if url == "http://localhost:11434/v1/models":
            return httpx.Response(
                200,
                json={"models": [{"name": "qwen2.5:14b"}]},
                request=req,
            )
        if url.startswith("https://broken.example.com"):
            return httpx.Response(502, text="bad gateway", request=req)
        raise httpx.ConnectError("connection refused", request=req)

    real_async_client = httpx.AsyncClient
    mock_transport = httpx.MockTransport(_mock_handler)

    def _patched_client(*args: Any, **kwargs: Any) -> httpx.AsyncClient:
        if "transport" not in kwargs:
            kwargs["transport"] = mock_transport
        return real_async_client(*args, **kwargs)

    monkeypatch.setattr(llm_mod.httpx, "AsyncClient", _patched_client)

    settings = Settings(data_dir=tmp_path / "llm_models_data")
    app = create_app(settings)

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            reg = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "modeladmin",
                    "display_name": "模型管理员",
                    "password": "password123",
                    "email": "m@oncue.dev",
                },
            )
            tok = reg.json()["session_token"]
            hdr = {"Authorization": f"Bearer {tok}"}

            # Regular BYOK disabled by default -> 403
            denied = await client.post(
                "/api/v1/me/llm-config/models",
                json={"base_url": "https://api.deepseek.com/v1", "api_key": "sk-test"},
                headers=hdr,
            )
            assert denied.status_code == 403

            step = await client.post(
                "/api/v1/admin/auth/step-up", json={"password": "password123"}, headers=hdr
            )
            adm_hdr = {**hdr, "X-Admin-Token": step.json()["admin_token"]}

            # OpenAI format /models
            ok_openai = await client.post(
                "/api/v1/admin/settings/llm-models",
                json={"base_url": "https://api.deepseek.com/v1", "api_key": "sk-test"},
                headers=adm_hdr,
            )
            assert ok_openai.status_code == 200
            assert ok_openai.json()["ok"] is True
            assert ok_openai.json()["models"] == ["deepseek-chat", "deepseek-reasoner"]

            # Localhost fallback /models -> /v1/models (Ollama style list)
            ok_ollama = await client.post(
                "/api/v1/admin/settings/llm-models",
                json={"base_url": "http://localhost:11434"},
                headers=adm_hdr,
            )
            assert ok_ollama.status_code == 200
            assert ok_ollama.json()["ok"] is True
            assert ok_ollama.json()["models"] == ["qwen2.5:14b"]

            # Upstream error gracefully returns ok=False without raising HTTP 500
            bad_res = await client.post(
                "/api/v1/admin/settings/llm-models",
                json={"base_url": "https://broken.example.com/v1", "api_key": "sk-test"},
                headers=adm_hdr,
            )
            assert bad_res.status_code == 200
            assert bad_res.json()["ok"] is False
            assert bad_res.json()["models"] == []
            assert "502" in (bad_res.json()["error"] or "")

            # Enable BYOK -> personal endpoint also resolves models
            await client.patch(
                "/api/v1/admin/settings",
                json={"allow_user_byok": True},
                headers=adm_hdr,
            )
            me_ok = await client.post(
                "/api/v1/me/llm-config/models",
                json={"base_url": "https://api.deepseek.com/v1", "api_key": "sk-user"},
                headers=hdr,
            )
            assert me_ok.status_code == 200
            assert me_ok.json()["models"] == ["deepseek-chat", "deepseek-reasoner"]


@pytest.mark.asyncio
async def test_commercial_spi_extension_wiring_and_capabilities(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import oncue.api.deps as deps_mod

    class _SampleBillingProvider:
        provider_id = "sample_billing"

        def capabilities(self) -> CommercialCapabilities:
            return CommercialCapabilities(
                billing_enabled=True,
                subscription_management=True,
                checkout_enabled=True,
                quota_enforcement_enabled=True,
            )

        def list_plans(self, *, subject_type: SubjectType | None = None) -> list[PlanDefinition]:
            _ = subject_type
            return [
                PlanDefinition(
                    plan_id="pro_monthly",
                    subject_type="user",
                    display_name="专业版",
                    monthly_price_cents=4900,
                    daily_ai_limit=500,
                )
            ]

        def resolve_entitlement(
            self, subject_type: SubjectType, subject_id: str, settings: InstanceSettings
        ) -> EntitlementSnapshot:
            _ = settings
            return EntitlementSnapshot(
                subject_type=subject_type,
                subject_id=subject_id,
                daily_limit=500,
                unlimited_reason=None,
                subscription_status="active",
                plan_id="pro_monthly",
                plan_name="专业版",
            )

        def has_active_paid_obligations(self, subject_type: SubjectType, subject_id: str) -> bool:
            _ = subject_type, subject_id
            return False

        def create_checkout(self, req: CheckoutSessionRequest) -> CheckoutSessionResult:
            return CheckoutSessionResult(
                session_id="chk_1",
                checkout_url=f"https://pay.example.com/{req.plan_id}",
                channel=req.payment_channel or "alipay",
            )

        def handle_webhook(self, *, headers: dict[str, str], raw_body: bytes) -> PaymentWebhookResult:
            _ = headers, raw_body
            return PaymentWebhookResult(accepted=True, event_type="invoice.paid")

        def health_summary(self) -> dict[str, Any]:
            return {"ok": True}

    class _SampleCommercialExtension:
        extension_id = "oncue-cloud-billing"
        display_name = "OnCue Cloud Billing"
        version = "1.0.0"
        spi_version = COMMERCIAL_SPI_VERSION

        def __init__(self) -> None:
            self.migrated = False

        def run_storage_migrations(self, container: Any) -> None:
            _ = container
            self.migrated = True

        def billing_provider(self, container: Any) -> _SampleBillingProvider:
            _ = container
            return _SampleBillingProvider()

        def get_api_router(self, container: Any) -> APIRouter:
            _ = container
            r = APIRouter(prefix="/api/v1/commercial", tags=["commercial"])

            @r.get("/plans")
            async def list_commercial_plans() -> dict[str, Any]:
                return {"edition": "commercial", "plans": ["pro_monthly"]}

            return r

        def admin_nav_panels(self) -> list[dict[str, str]]:
            return [{"id": "billing", "label": "支付与订阅", "path": "/admin#billing"}]

    sample_ext = _SampleCommercialExtension()

    def _patched_discover(*, include_commercial: bool = True) -> PluginRegistry:
        reg = discover_plugins(include_commercial=False)
        if include_commercial:
            reg.commercial_extensions = {"sample_billing": sample_ext}
        return reg

    monkeypatch.setattr(deps_mod, "discover_plugins", _patched_discover)

    settings = Settings(
        data_dir=tmp_path / "commercial_spi_data",
        commercial_extensions_enabled=True,
    )
    app = create_app(settings)

    async with app.router.lifespan_context(app):
        assert sample_ext.migrated is True
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # First user admin, second user normal member so billing entitlement is exercised
            r1 = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "bizadmin",
                    "display_name": "商业管理员",
                    "password": "password123",
                    "email": "biz@oncue.dev",
                },
            )
            adm_tok = r1.json()["session_token"]

            r2 = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "prouser",
                    "display_name": "付费用户",
                    "password": "password123",
                    "email": "pro@oncue.dev",
                },
            )
            pro_tok = r2.json()["session_token"]

            # Extension route is mounted before SPA catch-all
            plans = await client.get("/api/v1/commercial/plans")
            assert plans.status_code == 200
            assert plans.json() == {"edition": "commercial", "plans": ["pro_monthly"]}

            # Capabilities surfaces extension metadata & billing entitlement overrides quota
            caps = await client.get(
                "/api/v1/capabilities", headers={"Authorization": f"Bearer {pro_tok}"}
            )
            assert caps.status_code == 200
            caps_json = caps.json()
            assert caps_json["commercial"]["edition"] == "commercial"
            assert caps_json["commercial"]["billing_enabled"] is True
            assert caps_json["commercial"]["extensions"][0]["extension_id"] == "oncue-cloud-billing"
            assert caps_json["ai_quota"]["plan_id"] == "pro_monthly"
            assert caps_json["ai_quota"]["daily_limit"] == 500

            # Admin overview exposes commercial info
            step = await client.post(
                "/api/v1/admin/auth/step-up",
                json={"password": "password123"},
                headers={"Authorization": f"Bearer {adm_tok}"},
            )
            ov = await client.get(
                "/api/v1/admin/overview",
                headers={
                    "Authorization": f"Bearer {adm_tok}",
                    "X-Admin-Token": step.json()["admin_token"],
                },
            )
            assert ov.status_code == 200
            assert ov.json()["commercial"]["edition"] == "commercial"


@pytest.mark.asyncio
async def test_commercial_spi_storage_migrations_and_member_attachment_limits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import oncue.api.deps as deps_mod

    class _QuotaBillingProvider:
        provider_id = "quota_billing"

        def capabilities(self) -> CommercialCapabilities:
            return CommercialCapabilities(
                billing_enabled=True,
                subscription_management=True,
                checkout_enabled=True,
                quota_enforcement_enabled=True,
            )

        def list_plans(self, *, subject_type: SubjectType | None = None) -> list[PlanDefinition]:
            _ = subject_type
            return []

        def resolve_entitlement(
            self, subject_type: SubjectType, subject_id: str, settings: InstanceSettings
        ) -> EntitlementSnapshot:
            _ = settings
            return EntitlementSnapshot(
                subject_type=subject_type,
                subject_id=subject_id,
                daily_limit=10,
                subscription_status="free",
                plan_id="free",
                plan_name="免费版",
                max_team_members=2,
                max_attachment_bytes=12,
                max_storage_bytes=16,
            )

        def has_active_paid_obligations(self, subject_type: SubjectType, subject_id: str) -> bool:
            _ = subject_type, subject_id
            return False

        def create_checkout(self, req: CheckoutSessionRequest) -> CheckoutSessionResult:
            return CheckoutSessionResult(
                session_id="chk_q",
                checkout_url=f"https://pay.example.com/{req.plan_id}",
                channel="stripe",
            )

        def handle_webhook(self, *, headers: dict[str, str], raw_body: bytes) -> PaymentWebhookResult:
            _ = headers, raw_body
            return PaymentWebhookResult(accepted=True, event_type="noop")

        def health_summary(self) -> dict[str, Any]:
            return {"ok": True}

    class _StorageAwareCommercialExtension:
        extension_id = "storage-aware-ext"
        display_name = "Storage Aware Ext"
        version = "1.0.0"
        spi_version = COMMERCIAL_SPI_VERSION

        def __init__(self) -> None:
            self.storage_migrated_backend: str | None = None

        def run_storage_migrations(self, container: Any) -> None:
            self.storage_migrated_backend = container.storage_backend
            assert container.sql_conn_factory is not None
            assert container.sql_dialect is not None

        def billing_provider(self, container: Any) -> _QuotaBillingProvider:
            _ = container
            return _QuotaBillingProvider()

        def get_api_router(self, container: Any) -> Any:
            _ = container
            return None

        def admin_nav_panels(self) -> list[dict[str, str]]:
            return []

    ext = _StorageAwareCommercialExtension()

    def _patched_discover(*, include_commercial: bool = True) -> PluginRegistry:
        reg = discover_plugins(include_commercial=False)
        if include_commercial:
            reg.commercial_extensions = {"quota_ext": ext}
        return reg

    monkeypatch.setattr(deps_mod, "discover_plugins", _patched_discover)

    settings = Settings(
        data_dir=tmp_path / "commercial_limits_data",
        commercial_extensions_enabled=True,
    )
    app = create_app(settings)

    async with app.router.lifespan_context(app):
        assert ext.storage_migrated_backend == "sqlite"
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # First user is instance admin; second user is non-admin workspace OWNER
            await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "instadm",
                    "display_name": "超管",
                    "password": "password123",
                },
            )
            r_owner = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "teamowner",
                    "display_name": "团队主",
                    "password": "password123",
                },
            )
            owner_tok = r_owner.json()["session_token"]
            owner_id = r_owner.json()["user"]["user_id"]
            owner_hdr = {"Authorization": f"Bearer {owner_tok}"}

            r_m1 = await client.post(
                "/api/v1/auth/register",
                json={"username": "member1", "display_name": "成员1", "password": "password123"},
            )
            assert r_m1.status_code == 200
            m1_hdr = {"Authorization": f"Bearer {r_m1.json()['session_token']}"}
            await client.patch("/api/v1/me/preferences", json={"direct_add_policy": "anyone"}, headers=m1_hdr)
            r_m2 = await client.post(
                "/api/v1/auth/register",
                json={"username": "member2", "display_name": "成员2", "password": "password123"},
            )
            assert r_m2.status_code == 200
            m2_hdr = {"Authorization": f"Bearer {r_m2.json()['session_token']}"}
            await client.patch("/api/v1/me/preferences", json={"direct_add_policy": "anyone"}, headers=m2_hdr)

            sc_resp = await client.post(
                "/api/v1/scopes",
                json={"name": "商业限额团队"},
                headers=owner_hdr,
            )
            assert sc_resp.status_code == 201
            scope_id = sc_resp.json()["scope"]["scope_id"]

            # 2nd member allowed (max_team_members=2: owner + member1)
            add1 = await client.post(
                f"/api/v1/scopes/{scope_id}/members/add-user",
                json={"target_username": "member1"},
                headers=owner_hdr,
            )
            assert add1.status_code == 200

            # 3rd member blocked with PLAN_LIMIT_EXCEEDED
            add2 = await client.post(
                f"/api/v1/scopes/{scope_id}/members/add-user",
                json={"target_username": "member2"},
                headers=owner_hdr,
            )
            assert add2.status_code == 403
            assert add2.json()["code"] == "PLAN_LIMIT_EXCEEDED"
            assert add2.json()["meta"]["limit_kind"] == "max_team_members"

            # Shadow takeover does not increment member count; first verify invite/shadow blocked when full
            sh_blocked = await client.post(
                f"/api/v1/scopes/{scope_id}/members",
                json={"display_name": "影子成员"},
                headers=owner_hdr,
            )
            assert sh_blocked.status_code == 403
            assert sh_blocked.json()["code"] == "PLAN_LIMIT_EXCEEDED"

            # Attachment size & total storage limits
            task_resp = await client.post(
                f"/api/v1/scopes/{scope_id}/tasks",
                json={"title": "附件限额任务", "assignee_id": owner_id, "time_mode": "FLEXIBLE"},
                headers=owner_hdr,
            )
            assert task_resp.status_code == 201
            task_id = task_resp.json()["task"]["task_id"]

            too_big = await client.post(
                f"/api/v1/tasks/{task_id}/attachments",
                files={"file": ("big.txt", b"0123456789abcdef", "text/plain")},
                headers=owner_hdr,
            )
            assert too_big.status_code == 413
            assert too_big.json()["code"] == "PLAN_LIMIT_EXCEEDED"
            assert too_big.json()["meta"]["limit_kind"] == "max_attachment_bytes"

            ok_up = await client.post(
                f"/api/v1/tasks/{task_id}/attachments",
                files={"file": ("a.txt", b"0123456789", "text/plain")},
                headers=owner_hdr,
            )
            assert ok_up.status_code == 200

            over_total = await client.post(
                f"/api/v1/tasks/{task_id}/attachments",
                files={"file": ("b.txt", b"01234567", "text/plain")},
                headers=owner_hdr,
            )
            assert over_total.status_code == 403
            assert over_total.json()["code"] == "PLAN_LIMIT_EXCEEDED"
            assert over_total.json()["meta"]["limit_kind"] == "max_storage_bytes"

            # Second workspace owned by the same user shares owner total_bytes_for_owner_scopes cap
            sc2_resp = await client.post(
                "/api/v1/scopes",
                json={"name": "第二个团队空间"},
                headers=owner_hdr,
            )
            assert sc2_resp.status_code == 201
            scope2_id = sc2_resp.json()["scope"]["scope_id"]
            t2_resp = await client.post(
                f"/api/v1/scopes/{scope2_id}/tasks",
                json={"title": "跨空间附件检查", "assignee_id": owner_id, "time_mode": "FLEXIBLE"},
                headers=owner_hdr,
            )
            assert t2_resp.status_code == 201
            task2_id = t2_resp.json()["task"]["task_id"]
            cross_over = await client.post(
                f"/api/v1/tasks/{task2_id}/attachments",
                files={"file": ("c.txt", b"1234567", "text/plain")},
                headers=owner_hdr,
            )
            assert cross_over.status_code == 403
            assert cross_over.json()["code"] == "PLAN_LIMIT_EXCEEDED"
            assert cross_over.json()["meta"]["limit_kind"] == "max_storage_bytes"


@pytest.mark.asyncio
async def test_atomic_ai_quota_concurrency_race_protection(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "ai_race_data")
    app = create_app(settings)

    class _RaceBillingProvider:
        provider_id = "race_billing"

        def capabilities(self) -> CommercialCapabilities:
            return CommercialCapabilities(
                billing_enabled=True,
                subscription_management=False,
                checkout_enabled=False,
                quota_enforcement_enabled=True,
            )

        def list_plans(self, *, subject_type: SubjectType | None = None) -> list[PlanDefinition]:
            _ = subject_type
            return []

        def resolve_entitlement(
            self, subject_type: SubjectType, subject_id: str, inst: InstanceSettings
        ) -> EntitlementSnapshot:
            _ = inst
            return EntitlementSnapshot(
                subject_type=subject_type,
                subject_id=subject_id,
                daily_limit=3,
                subscription_status="free",
                plan_id="free",
                plan_name="Free",
            )

        def has_active_paid_obligations(self, subject_type: SubjectType, subject_id: str) -> bool:
            _ = subject_type, subject_id
            return False

        def create_checkout(self, req: CheckoutSessionRequest) -> CheckoutSessionResult:
            raise AssertionError(req)

        def handle_webhook(self, *, headers: dict[str, str], raw_body: bytes) -> PaymentWebhookResult:
            raise AssertionError(headers)

        def health_summary(self) -> dict[str, Any]:
            return {"ok": True}

    async with app.router.lifespan_context(app):
        container = app.state.container
        container.billing_provider = _RaceBillingProvider()
        container.auth_service.set_billing_provider(container.billing_provider)
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            await client.post(
                "/api/v1/auth/register",
                json={"username": "raceadmin", "display_name": "Admin", "password": "password123"},
            )
            r_usr = await client.post(
                "/api/v1/auth/register",
                json={"username": "burstuser", "display_name": "Burst", "password": "password123"},
            )
            uid = r_usr.json()["user"]["user_id"]

            def _attempt(_idx: int) -> bool:
                try:
                    container.auth_service.consume_ai_quota_or_raise(uid)
                    return True
                except AIQuotaExceededError:
                    return False

            with ThreadPoolExecutor(max_workers=8) as pool:
                outcomes = list(pool.map(_attempt, range(12)))

            assert sum(1 for ok in outcomes if ok) == 3
            assert sum(1 for ok in outcomes if not ok) == 9
            snap = container.auth_service.get_ai_quota_snapshot(uid)
            assert snap.used_today == 3
            assert snap.remaining_today == 0
