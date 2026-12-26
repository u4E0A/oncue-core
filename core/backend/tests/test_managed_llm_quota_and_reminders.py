"""Tests for A2 (DUE_SOON reminders) and A3 (Managed official LLM, quota & BYOK gate)."""

from __future__ import annotations

from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx
import pytest
from oncue.api.app import create_app
from oncue.api.deps import AppContainer
from oncue.domain.commercial import (
    CheckoutSessionRequest,
    CheckoutSessionResult,
    CommercialCapabilities,
    EntitlementSnapshot,
    PaymentWebhookResult,
    PlanDefinition,
)
from oncue.domain.errors import AIQuotaExceededError
from oncue.domain.models import (
    InstanceSettings,
    Rigidity,
    SubjectType,
    TaskCard,
    TaskState,
    TimeMode,
    WorkPreset,
)
from oncue.infra.config import Settings, SortableIdGenerator
from oncue.infra.event_bus import HybridEventBus
from oncue.infra.worker import BackgroundDispatcher

from tests.conftest import FixedClock


@pytest.mark.asyncio
async def test_byok_gate_managed_llm_precedence_and_quota_enforcement(tmp_path: Path) -> None:
    limits_by_user: dict[str, tuple[str, int | None]] = {}

    class _ManagedBillingProvider:
        provider_id = "managed_test_billing"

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
            self, subject_type: SubjectType, subject_id: str, settings: InstanceSettings
        ) -> EntitlementSnapshot:
            _ = settings
            plan_id, limit = limits_by_user.get(subject_id, ("free", 2))
            return EntitlementSnapshot(
                subject_type=subject_type,
                subject_id=subject_id,
                daily_limit=limit,
                unlimited_reason="unlimited_plan" if limit is None else None,
                subscription_status="active" if plan_id != "free" else "free",
                plan_id=plan_id,
                plan_name=plan_id.upper(),
            )

        def has_active_paid_obligations(self, subject_type: SubjectType, subject_id: str) -> bool:
            _ = subject_type, subject_id
            return False

        def create_checkout(self, req: CheckoutSessionRequest) -> CheckoutSessionResult:
            raise AssertionError(req)

        def handle_webhook(self, *, headers: dict[str, str], raw_body: bytes) -> PaymentWebhookResult:
            raise AssertionError(headers)

        def health_summary(self) -> dict[str, object]:
            return {"ok": True}

    settings = Settings(data_dir=tmp_path / "managed_ai_data")
    app = create_app(settings)

    async with app.router.lifespan_context(app):
        container: AppContainer = app.state.container
        container.billing_provider = _ManagedBillingProvider()
        container.auth_service.set_billing_provider(container.billing_provider)
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # 1. Register first user (admin) and second user (free tier regular member)
            r_adm = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "linxi",
                    "display_name": "林希",
                    "password": "password123",
                    "confirm_password": "password123",
                    "email": "linxi@example.com",
                },
            )
            assert r_adm.status_code == 200
            adm_tok = r_adm.json()["session_token"]
            adm_uid = r_adm.json()["user"]["user_id"]
            adm_hdr = {"Authorization": f"Bearer {adm_tok}"}

            r_usr = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "zhouyue",
                    "display_name": "周越",
                    "password": "password123",
                    "confirm_password": "password123",
                    "email": "zhou@example.com",
                },
            )
            assert r_usr.status_code == 200
            assert "plan_tier" not in r_usr.json()["user"]
            usr_tok = r_usr.json()["session_token"]
            usr_uid = r_usr.json()["user"]["user_id"]
            usr_personal_scope = r_usr.json()["user"]["personal_scope_id"]
            usr_hdr = {"Authorization": f"Bearer {usr_tok}"}

            # 2. Default mode: allow_user_byok=False -> BYOK endpoints must reject with 403 USER_BYOK_DISABLED
            put_blocked = await client.put(
                "/api/v1/me/llm-config",
                json={"base_url": "https://user.byok.test/v1", "model": "user-model", "api_key": "sk-user"},
                headers=usr_hdr,
            )
            assert put_blocked.status_code == 403
            assert put_blocked.json()["code"] == "USER_BYOK_DISABLED"

            del_blocked = await client.delete("/api/v1/me/llm-config", headers=usr_hdr)
            assert del_blocked.status_code == 403
            assert del_blocked.json()["code"] == "USER_BYOK_DISABLED"

            test_blocked = await client.post("/api/v1/me/llm-config/test", headers=usr_hdr)
            assert test_blocked.status_code == 403
            assert test_blocked.json()["code"] == "USER_BYOK_DISABLED"

            # 3. Admin Step-up + configure managed official LLM & quotas
            su = await client.post(
                "/api/v1/admin/auth/step-up",
                json={"password": "password123"},
                headers=adm_hdr,
            )
            assert su.status_code == 200
            adm_step_hdr = {**adm_hdr, "X-Admin-Token": su.json()["admin_token"]}

            patch_ai = await client.patch(
                "/api/v1/admin/settings",
                json={
                    "llm_base_url": "https://official.example.com/v1",
                    "llm_model": "gpt-4o-mini",
                    "llm_planning_model": "gpt-4o",
                    "llm_api_key": "sk-official-secret",
                    "allow_user_byok": False,
                },
                headers=adm_step_hdr,
            )
            assert patch_ai.status_code == 200
            ai_dto = patch_ai.json()["settings"]
            assert ai_dto["llm_configured"] is True
            assert ai_dto["llm_source"] == "admin_db"
            assert ai_dto["has_llm_api_key"] is True
            assert ai_dto["allow_user_byok"] is False

            # 4. Capabilities & /me/llm-config expose status/quota WITHOUT leaking server URL or API key
            caps = (await client.get("/api/v1/capabilities", headers=usr_hdr)).json()
            assert caps["llm_configured"] is True
            assert caps["allow_user_byok"] is False
            assert caps["llm_source"] == "managed_official"
            assert caps["ai_quota"] == {
                "owner_type": "user",
                "owner_id": usr_uid,
                "plan_id": "free",
                "plan_name": "FREE",
                "daily_limit": 2,
                "used_today": 0,
                "remaining_today": 2,
                "unlimited_reason": None,
            }

            me_llm = (await client.get("/api/v1/me/llm-config", headers=usr_hdr)).json()
            assert me_llm["configured"] is True
            assert me_llm["source"] == "managed_official"
            assert me_llm["allow_user_byok"] is False
            assert me_llm["base_url"] == ""
            assert me_llm["model"] == ""
            assert me_llm["has_api_key"] is False

            # 5. Quota enforcement via AuthService and HTTP GraphRunner route (/ingest)
            s1, _ = container.auth_service.consume_ai_quota_or_raise(usr_uid)
            assert s1.used_today == 1
            assert s1.remaining_today == 1
            s2, _ = container.auth_service.consume_ai_quota_or_raise(usr_uid)
            assert s2.used_today == 2
            assert s2.remaining_today == 0

            with pytest.raises(AIQuotaExceededError):
                container.auth_service.consume_ai_quota_or_raise(usr_uid)

            ing_limited = await client.post(
                f"/api/v1/scopes/{usr_personal_scope}/ingest",
                json={"raw_text": "明天上午测试会议", "mode": "auto"},
                headers=usr_hdr,
            )
            assert ing_limited.status_code == 429
            assert ing_limited.json()["code"] == "AI_QUOTA_EXCEEDED"

            # Instance admin bypasses daily quota limits
            adm_quota, _ = container.auth_service.consume_ai_quota_or_raise(adm_uid)
            assert adm_quota.daily_limit is None
            assert adm_quota.unlimited_reason == "admin"

            # Upgrade regular user to pro2 -> daily_limit increases from 2 to 5
            limits_by_user[usr_uid] = ("pro2", 5)
            s3, _ = container.auth_service.consume_ai_quota_or_raise(usr_uid)
            assert s3.daily_limit == 5
            assert s3.used_today == 3
            assert s3.remaining_today == 2

            # Upgrade user to unlimited plan -> no daily cap
            limits_by_user[usr_uid] = ("enterprise", None)
            assert container.auth_service.get_ai_quota_snapshot(usr_uid).unlimited_reason == "unlimited_plan"

            # 6. Provider endpoint resolution respects allow_user_byok flag
            assert container.llm_provider.for_user(usr_uid)._resolve_endpoint("extraction") == (
                "https://official.example.com/v1",
                "sk-official-secret",
                "gpt-4o-mini",
            )
            assert container.llm_provider.for_user(usr_uid)._resolve_endpoint("planning") == (
                "https://official.example.com/v1",
                "sk-official-secret",
                "gpt-4o",
            )

            # Enable BYOK -> user saves personal config -> for_user prefers BYOK, for_instance stays official
            en_byok = await client.patch(
                "/api/v1/admin/settings",
                json={"allow_user_byok": True},
                headers=adm_step_hdr,
            )
            assert en_byok.status_code == 200
            put_ok = await client.put(
                "/api/v1/me/llm-config",
                json={"base_url": "https://user.byok.test/v1", "model": "deepseek-chat", "api_key": "sk-user-byok"},
                headers=usr_hdr,
            )
            assert put_ok.status_code == 200
            assert container.llm_provider.for_user(usr_uid)._resolve_endpoint("extraction") == (
                "https://user.byok.test/v1",
                "sk-user-byok",
                "deepseek-chat",
            )
            assert container.llm_provider.for_instance()._resolve_endpoint("extraction") == (
                "https://official.example.com/v1",
                "sk-official-secret",
                "gpt-4o-mini",
            )


@pytest.mark.asyncio
async def test_open_source_default_quota_is_unlimited(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "oss_default_data", commercial_extensions_enabled=False)
    app = create_app(settings)

    async with app.router.lifespan_context(app):
        container: AppContainer = app.state.container
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            r_adm = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "linxi",
                    "display_name": "林希",
                    "password": "password123",
                    "confirm_password": "password123",
                    "email": "linxi@example.com",
                },
            )
            assert r_adm.status_code == 200

            r_usr = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "zhouyue",
                    "display_name": "周越",
                    "password": "password123",
                    "confirm_password": "password123",
                    "email": "zhou@example.com",
                },
            )
            assert r_usr.status_code == 200
            usr_uid = r_usr.json()["user"]["user_id"]
            usr_hdr = {"Authorization": f"Bearer {r_usr.json()['session_token']}"}

            # Community mode has zero commercial quota enforcement and rejects removed legacy fields
            caps = (await client.get("/api/v1/capabilities", headers=usr_hdr)).json()
            assert caps["commercial"]["quota_enforcement_enabled"] is False
            assert caps["ai_quota"] == {
                "owner_type": "user",
                "owner_id": usr_uid,
                "plan_id": None,
                "plan_name": None,
                "daily_limit": None,
                "used_today": 0,
                "remaining_today": None,
                "unlimited_reason": "community_edition",
            }

            s1, _ = container.auth_service.consume_ai_quota_or_raise(usr_uid)
            s2, _ = container.auth_service.consume_ai_quota_or_raise(usr_uid)
            assert s1.daily_limit is None and s1.unlimited_reason == "community_edition"
            assert s2.daily_limit is None and s2.unlimited_reason == "community_edition"


@pytest.mark.asyncio
async def test_preferences_due_soon_and_background_dispatcher_due_soon_scan(tmp_path: Path) -> None:
    tz = ZoneInfo("Asia/Shanghai")
    # Daytime outside quiet hours (22:00-09:00)
    fixed_clock = FixedClock(datetime(2026, 12, 3, 13, 30, 0, tzinfo=tz))
    settings = Settings(data_dir=tmp_path / "reminders_data")
    app = create_app(settings)

    async with app.router.lifespan_context(app):
        container: AppContainer = app.state.container
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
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
            tok = reg.json()["session_token"]
            uid = reg.json()["user"]["user_id"]
            hdr = {"Authorization": f"Bearer {tok}"}

            # Configure due_soon_minutes = 60 via preferences API
            pref_res = await client.patch(
                "/api/v1/me/preferences",
                json={"due_soon_minutes": 60, "work_preset": WorkPreset.STANDARD_9_18.value},
                headers=hdr,
            )
            assert pref_res.status_code == 200
            assert pref_res.json()["user"]["preferences"]["due_soon_minutes"] == 60

            # Create a READY EXACT task due in 30 min (14:00) and another due in 4 hours (17:30, outside 60m)
            due_30m = datetime(2026, 12, 3, 14, 0, 0, tzinfo=tz)
            due_4h = datetime(2026, 12, 3, 17, 30, 0, tzinfo=tz)
            with container.uow_factory() as uow:
                uow.tasks.create_task(
                    TaskCard(
                        task_id="tsk_soon",
                        scope_id="default",
                        creator_id=uid,
                        assignee_id=uid,
                        state=TaskState.READY,
                        title="准备下午评审材料",
                        due_at=due_30m,
                        duration_minutes=45,
                        time_mode=TimeMode.EXACT,
                        rigidity=Rigidity.NEGOTIABLE,
                        created_at=fixed_clock.now(),
                        updated_at=fixed_clock.now(),
                    )
                )
                uow.tasks.create_task(
                    TaskCard(
                        task_id="tsk_later",
                        scope_id="default",
                        creator_id=uid,
                        assignee_id=uid,
                        state=TaskState.READY,
                        title="晚些发日报",
                        due_at=due_4h,
                        duration_minutes=30,
                        time_mode=TimeMode.EXACT,
                        rigidity=Rigidity.NEGOTIABLE,
                        created_at=fixed_clock.now(),
                        updated_at=fixed_clock.now(),
                    )
                )
                uow.commit()

            id_gen = SortableIdGenerator()
            bus = HybridEventBus(uow_factory=container.uow_factory, clock=fixed_clock, id_gen=id_gen)
            dispatcher = BackgroundDispatcher(
                uow_factory=container.uow_factory,
                clock=fixed_clock,
                id_gen=id_gen,
                cipher=container.cipher,
                event_bus=bus,
            )

            await dispatcher.run_once(scan_due_soon=True)
            with container.uow_factory() as uow:
                events = [
                    ev for ev in uow.events.list_events_after(0) if ev.event_type == "notification.dispatched"
                ]
                assert len(events) == 1
                assert events[0].payload["task_id"] == "tsk_soon"
                assert events[0].payload["trigger_kind"] == "DUE_SOON"

            # Re-running within window must NOT duplicate notification
            fixed_clock.advance(minutes=10)
            await dispatcher.run_once(scan_due_soon=True)
            with container.uow_factory() as uow:
                events_after = [
                    ev for ev in uow.events.list_events_after(0) if ev.event_type == "notification.dispatched"
                ]
                assert len(events_after) == 1

            # Setting due_soon_minutes = 0 disables further DUE_SOON notifications
            pref_off = await client.patch(
                "/api/v1/me/preferences",
                json={"due_soon_minutes": 0},
                headers=hdr,
            )
            assert pref_off.status_code == 200
            assert pref_off.json()["user"]["preferences"]["due_soon_minutes"] == 0

            # Task due in 20m at 14:00 (current clock = 13:40) with due_soon_minutes=0 should enqueue nothing
            with container.uow_factory() as uow:
                uow.tasks.create_task(
                    TaskCard(
                        task_id="tsk_quiet_off",
                        scope_id="default",
                        creator_id=uid,
                        assignee_id=uid,
                        state=TaskState.READY,
                        title="禁用提醒测试",
                        due_at=fixed_clock.now() + timedelta(minutes=20),
                        duration_minutes=30,
                        time_mode=TimeMode.EXACT,
                        rigidity=Rigidity.NEGOTIABLE,
                        created_at=fixed_clock.now(),
                        updated_at=fixed_clock.now(),
                    )
                )
                uow.commit()

            await dispatcher.run_once(scan_due_soon=True)
            with container.uow_factory() as uow:
                events_final = [
                    ev for ev in uow.events.list_events_after(0) if ev.event_type == "notification.dispatched"
                ]
                assert len(events_final) == 1

            # Quiet hours test: re-enable due_soon_minutes=120, move clock to 22:30 -> deferred to 09:00 next morning
            await client.patch(
                "/api/v1/me/preferences",
                json={"due_soon_minutes": 120},
                headers=hdr,
            )
            fixed_clock._current = datetime(2026, 12, 3, 22, 30, 0, tzinfo=tz)
            with container.uow_factory() as uow:
                uow.tasks.create_task(
                    TaskCard(
                        task_id="tsk_night",
                        scope_id="default",
                        creator_id=uid,
                        assignee_id=uid,
                        state=TaskState.READY,
                        title="深夜截止提醒",
                        due_at=datetime(2026, 12, 3, 23, 30, 0, tzinfo=tz),
                        duration_minutes=30,
                        time_mode=TimeMode.EXACT,
                        rigidity=Rigidity.NEGOTIABLE,
                        created_at=fixed_clock.now(),
                        updated_at=fixed_clock.now(),
                    )
                )
                uow.commit()

            await dispatcher.run_once(scan_due_soon=True)
            with container.uow_factory() as uow:
                # Must NOT dispatch during 22:30 quiet hours
                events_night = [
                    ev for ev in uow.events.list_events_after(0) if ev.event_type == "notification.dispatched"
                ]
                assert len(events_night) == 1
                # And notification exists as deferred PENDING for 09:00 next morning
                assert uow.notifications.has_recent_notification(
                    "tsk_night", "DUE_SOON", since=fixed_clock.now() - timedelta(minutes=5)
                )
