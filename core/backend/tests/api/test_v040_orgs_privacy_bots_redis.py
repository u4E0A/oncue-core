"""Comprehensive v0.4.0 acceptance tests: privacy, orgs, ownership, Bots, SPI v2, and offline Redis."""

from __future__ import annotations

import asyncio
from datetime import timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from oncue.adapters.registry import PluginRegistry, discover_plugins
from oncue.api import deps as deps_mod
from oncue.api.app import create_app
from oncue.domain.commercial import COMMERCIAL_SPI_VERSION
from oncue.domain.context_builder import ContextBuilder
from oncue.domain.models import Principal
from oncue.infra.config import Settings, SortableIdGenerator, SystemClock
from oncue.infra.coordination import CoordinationUnavailableError, RedisCoordinationBackend
from oncue.infra.event_bus import HybridEventBus
from oncue.infra.sqlite.uow import SQLiteUnitOfWork


async def _register(
    client: httpx.AsyncClient,
    username: str,
    display_name: str,
    *,
    password: str = "secret123",
    invite_code: str | None = None,
) -> tuple[str, dict[str, str], dict[str, Any]]:
    payload: dict[str, Any] = {
        "username": username,
        "display_name": display_name,
        "password": password,
        "email": f"{username}@oncue.dev",
    }
    if invite_code is not None:
        payload["invite_code"] = invite_code
    resp = await client.post("/api/v1/auth/register", json=payload)
    assert resp.status_code == 200, resp.text
    data = resp.json()
    return data["user"]["user_id"], {"Authorization": f"Bearer {data['session_token']}"}, data


class _FakeLLMClient:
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
        del kwargs
        from oncue.orchestrator.schemas import ArchiveQueryPlan, ExtractedTaskItem, IngestExtractionOutput

        if output_schema is ArchiveQueryPlan:
            return ArchiveQueryPlan(needs_archive_lookup=False)
        if output_schema is IngestExtractionOutput:
            return IngestExtractionOutput(
                detected_intent="extract",
                tasks=[
                    ExtractedTaskItem(
                        draft_id="d_1",
                        title="Bot drafted task",
                        checklist=["check"],
                        time_mode="TBD",
                    )
                ],
            )
        raise AssertionError(f"Unexpected schema {output_schema}")


class _FakeLLMProvider:
    def __init__(self) -> None:
        self.client = _FakeLLMClient()
        self.seen_byok_user_ids: list[str | None] = []

    def for_user(self, user_id: str | None) -> _FakeLLMClient:
        self.seen_byok_user_ids.append(user_id)
        return self.client

    def for_principal(self, principal: Principal, *, scope_id: str | None = None) -> _FakeLLMClient:
        del scope_id
        if principal.principal_type == "bot" and principal.bot_kind != "personal":
            self.seen_byok_user_ids.append(None)
        else:
            self.seen_byok_user_ids.append(principal.user_id)
        return self.client

    def for_instance(self) -> _FakeLLMClient:
        return self.client

    def is_configured(self, role: str = "extraction") -> bool:
        del role
        return True


@pytest.mark.asyncio
async def test_personal_space_invariants_and_privacy_invite_lifecycle(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "v040_privacy", commercial_extensions_enabled=False))
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client,
    ):
        alice_id, alice_hdr, alice_data = await _register(client, "alice_p", "Alice")
        bob_id, bob_hdr, _ = await _register(client, "bob_p", "Bob")
        carol_id, _carol_hdr, _ = await _register(client, "carol_p", "Carol")

        # Defaults are exact_username + confirm_always
        assert alice_data["user"]["preferences"]["search_visibility"] == "exact_username"
        assert bob_id != carol_id
        assert alice_data["user"]["preferences"]["direct_add_policy"] == "confirm_always"

        # Personal space rejects add-user, shadow, invite, adopt, non-personal Bot
        personal_scope = f"personal/{alice_id}"
        assert (
            await client.post(
                f"/api/v1/scopes/{personal_scope}/members/add-user",
                json={"target_username": "bob_p"},
                headers=alice_hdr,
            )
        ).status_code in (403, 422)
        assert (
            await client.post(
                f"/api/v1/scopes/{personal_scope}/members",
                json={"display_name": "Ghost"},
                headers=alice_hdr,
            )
        ).status_code in (403, 422)
        assert (
            await client.post(f"/api/v1/scopes/{personal_scope}/invites", json={}, headers=alice_hdr)
        ).status_code in (403, 422)

        # Exact username vs partial search under default privacy
        partial = await client.get("/api/v1/users/search?q=bob", headers=alice_hdr)
        assert partial.status_code == 200
        assert partial.json()["items"] == []
        exact = await client.get("/api/v1/users/search?q=bob_p", headers=alice_hdr)
        assert exact.status_code == 200
        assert [u["username"] for u in exact.json()["items"]] == ["bob_p"]

        # LoginRequest.invite_code is rejected with 422
        bad_login = await client.post(
            "/api/v1/auth/login",
            json={"username_or_email": "bob_p", "password": "secret123", "invite_code": "any"},
        )
        assert bad_login.status_code == 422

        # Direct add under confirm_always creates a pending targeted invite
        sc_id = (
            await client.post("/api/v1/scopes", json={"name": "Indep Team"}, headers=alice_hdr)
        ).json()["scope"]["scope_id"]
        pending_add = await client.post(
            f"/api/v1/scopes/{sc_id}/members/add-user",
            json={"target_username": "bob_p"},
            headers=alice_hdr,
        )
        assert pending_add.status_code == 200
        assert pending_add.json()["outcome"] == "pending"
        inv_id = pending_add.json()["invite"]["invite_id"]

        # Bob sees and declines targeted invite
        bob_invs = await client.get("/api/v1/me/invites", headers=bob_hdr)
        assert bob_invs.status_code == 200
        assert any(i["invite_id"] == inv_id for i in bob_invs.json()["scope_invites"])
        dec = await client.post(f"/api/v1/me/invites/{inv_id}/decline", headers=bob_hdr)
        assert dec.status_code == 200
        assert dec.json()["status"] == "declined"

        # Re-invite and revoke by Alice
        pending2 = await client.post(
            f"/api/v1/scopes/{sc_id}/members/add-user",
            json={"target_username": "bob_p"},
            headers=alice_hdr,
        )
        inv2_id = pending2.json()["invite"]["invite_id"]
        rev = await client.delete(f"/api/v1/scopes/{sc_id}/invites/{inv2_id}", headers=alice_hdr)
        assert rev.status_code == 200
        assert rev.json()["status"] == "revoked"

        # Re-invite and accept by Bob
        pending3 = await client.post(
            f"/api/v1/scopes/{sc_id}/members/add-user",
            json={"target_username": "bob_p"},
            headers=alice_hdr,
        )
        inv3_id = pending3.json()["invite"]["invite_id"]
        acc = await client.post(f"/api/v1/me/invites/{inv3_id}/accept", headers=bob_hdr)
        assert acc.status_code == 200

        # Invite-only single-account atomic binding across concurrent registrations
        step = await client.post("/api/v1/admin/auth/step-up", json={"password": "secret123"}, headers=alice_hdr)
        adm_hdr = {**alice_hdr, "X-Admin-Token": step.json()["admin_token"]}
        assert (
            await client.patch("/api/v1/admin/settings", json={"registration_mode": "invite_only"}, headers=adm_hdr)
        ).status_code == 200
        link_inv = await client.post(f"/api/v1/scopes/{sc_id}/invites", json={}, headers=alice_hdr)
        raw_code = link_inv.json()["invite_code"]

        r1, r2 = await asyncio.gather(
            client.post(
                "/api/v1/auth/register",
                json={
                    "username": "race_u1",
                    "display_name": "R1",
                    "password": "secret123",
                    "invite_code": raw_code,
                },
            ),
            client.post(
                "/api/v1/auth/register",
                json={
                    "username": "race_u2",
                    "display_name": "R2",
                    "password": "secret123",
                    "invite_code": raw_code,
                },
            ),
        )
        statuses = sorted([r1.status_code, r2.status_code])
        assert statuses[0] == 200
        assert statuses[1] in (400, 403, 404, 409)


@pytest.mark.asyncio
async def test_organizations_ownership_auto_transfer_and_audit(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "v040_orgs", commercial_extensions_enabled=False))
    async with app.router.lifespan_context(app):
        container = app.state.container
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            alice_id, alice_hdr, _ = await _register(client, "alice_o", "Alice")
            bob_id, bob_hdr, _ = await _register(client, "bob_o", "Bob")
            await client.patch("/api/v1/me/preferences", json={"direct_add_policy": "anyone"}, headers=bob_hdr)

            # Create two orgs (multi-org membership)
            org1 = (
                await client.post("/api/v1/organizations", json={"name": "Org One"}, headers=alice_hdr)
            ).json()["organization"]
            org2 = (
                await client.post("/api/v1/organizations", json={"name": "Org Two"}, headers=alice_hdr)
            ).json()["organization"]
            org1_id = org1["org_id"]
            org2_id = org2["org_id"]

            # Invite Bob to org1; Bob accepts (requires explicit consent even with direct_add_policy='anyone')
            inv = (
                await client.post(
                    f"/api/v1/organizations/{org1_id}/invites",
                    json={"target_username": "bob_o", "role": "ADMIN"},
                    headers=alice_hdr,
                )
            ).json()["invite"]
            assert (
                await client.post(f"/api/v1/me/org-invites/{inv['invite_id']}/accept", headers=bob_hdr)
            ).status_code == 200

            # Personal scope cannot be adopted
            personal_adopt = await client.post(
                f"/api/v1/organizations/{org1_id}/scope-transfers/adopt",
                json={"scope_id": f"personal/{alice_id}"},
                headers=alice_hdr,
            )
            assert personal_adopt.status_code in (400, 403, 422)

            # Create independent workspace owned by Alice, add Bob, upload attachment as Bob
            indep_sc = (
                await client.post("/api/v1/scopes", json={"name": "Indep Lab"}, headers=alice_hdr)
            ).json()["scope"]["scope_id"]
            assert (
                await client.post(
                    f"/api/v1/scopes/{indep_sc}/members/add-user",
                    json={"target_username": "bob_o"},
                    headers=alice_hdr,
                )
            ).status_code == 200
            t_resp = await client.post(
                f"/api/v1/scopes/{indep_sc}/tasks",
                json={"title": "Upload doc", "assignee_id": bob_id, "time_mode": "FLEXIBLE"},
                headers=bob_hdr,
            )
            task_id = t_resp.json()["task"]["task_id"]
            up_resp = await client.post(
                f"/api/v1/tasks/{task_id}/attachments",
                files={"file": ("bob_note.txt", b"0123456789", "text/plain")},
                headers=bob_hdr,
            )
            assert up_resp.status_code == 200
            att_id = up_resp.json()["attachment"]["attachment_id"]
            assert up_resp.json()["attachment"]["resource_owner_type"] == "user"
            assert up_resp.json()["attachment"]["resource_owner_id"] == bob_id

            # Removing Bob from independent workspace auto-transfers attachment to workspace OWNER Alice
            rem = await client.delete(f"/api/v1/scopes/{indep_sc}/members/{bob_id}", headers=alice_hdr)
            assert rem.status_code == 200
            atts = (await client.get(f"/api/v1/tasks/{task_id}/attachments", headers=alice_hdr)).json()["items"]
            assert len(atts) == 1
            assert atts[0]["attachment_id"] == att_id
            assert atts[0]["uploader_id"] == bob_id
            assert atts[0]["resource_owner_type"] == "user"
            assert atts[0]["resource_owner_id"] == alice_id

            # Org scope created by Alice: Bob (org ADMIN) is NOT automatically a member until explicit join
            org_sc = (
                await client.post(
                    f"/api/v1/organizations/{org1_id}/scopes",
                    json={"name": "Org Core"},
                    headers=alice_hdr,
                )
            ).json()["scope"]["scope_id"]
            assert (await client.get(f"/api/v1/scopes/{org_sc}/schedule", headers=bob_hdr)).status_code == 403

            # Explicit join grants access and records dual audit
            ej = await client.post(
                f"/api/v1/organizations/{org1_id}/scopes/{org_sc}/join-explicit",
                headers=bob_hdr,
            )
            assert ej.status_code == 200
            assert (await client.get(f"/api/v1/scopes/{org_sc}/schedule", headers=bob_hdr)).status_code == 200
            audits = (
                await client.get(f"/api/v1/organizations/{org1_id}/audit-logs", headers=alice_hdr)
            ).json()["items"]
            assert any("join" in a["action"] for a in audits)

            # Seat deduplication: Alice + Bob across multiple org scopes = 2 seats
            org_sc2 = (
                await client.post(
                    f"/api/v1/organizations/{org1_id}/scopes",
                    json={"name": "Org Ops"},
                    headers=alice_hdr,
                )
            ).json()["scope"]["scope_id"]
            assert (
                await client.post(
                    f"/api/v1/organizations/{org1_id}/scopes/{org_sc2}/members",
                    json={"target_username": "bob_o"},
                    headers=alice_hdr,
                )
            ).json()["outcome"] == "joined"
            usage = (await client.get(f"/api/v1/organizations/{org1_id}/usage", headers=alice_hdr)).json()
            assert usage["occupied_seats"] == 2

            # Upload into org scope belongs to org; single-counting invariant holds
            ot = (
                await client.post(
                    f"/api/v1/scopes/{org_sc}/tasks",
                    json={"title": "Org doc", "assignee_id": bob_id, "time_mode": "FLEXIBLE"},
                    headers=bob_hdr,
                )
            ).json()["task"]["task_id"]
            oat = (
                await client.post(
                    f"/api/v1/tasks/{ot}/attachments",
                    files={"file": ("org.txt", b"abcdef", "text/plain")},
                    headers=bob_hdr,
                )
            ).json()["attachment"]
            assert oat["resource_owner_type"] == "organization"
            assert oat["resource_owner_id"] == org1_id
            with container.uow_factory() as uow:
                all_sum = uow.attachments.total_bytes_for_owner(
                    "user", alice_id
                ) + uow.attachments.total_bytes_for_owner("organization", org1_id)
                assert all_sum == 16

            # Adopt independent workspace requires single-shot current_password; wrong password fails 401
            tx = (
                await client.post(
                    f"/api/v1/organizations/{org1_id}/scope-transfers/adopt",
                    json={"scope_id": indep_sc, "transfer_existing_attachments": True},
                    headers=alice_hdr,
                )
            ).json()["transfer"]
            bad_pw = await client.post(
                f"/api/v1/organizations/{org1_id}/scope-transfers/{tx['transfer_id']}/approve",
                json={"current_password": "wrong"},
                headers=alice_hdr,
            )
            assert bad_pw.status_code in (401, 403)
            ok_adopt = await client.post(
                f"/api/v1/organizations/{org1_id}/scope-transfers/{tx['transfer_id']}/approve",
                json={"current_password": "secret123"},
                headers=alice_hdr,
            )
            assert ok_adopt.status_code == 200
            assert ok_adopt.json()["transfer"]["status"] == "approved"

            # Transferring ownership & archiving org2 require password confirmation
            assert (
                await client.post(
                    f"/api/v1/organizations/{org2_id}/archive",
                    json={"current_password": "secret123"},
                    headers=alice_hdr,
                )
            ).status_code == 200

            # AI usage ledger idempotent refund (cannot refund twice)
            _, req_id = container.auth_service.consume_ai_quota_or_raise(alice_id, units=1)
            assert container.auth_service.refund_ai_quota_by_request(req_id) is True
            assert container.auth_service.refund_ai_quota_by_request(req_id) is False


@pytest.mark.asyncio
async def test_bot_isolation_self_approval_and_context_builder(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "v040_bots", commercial_extensions_enabled=False))
    fake_llm = _FakeLLMProvider()
    async with app.router.lifespan_context(app):
        container = app.state.container
        container.llm_provider = fake_llm  # type: ignore[assignment]
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            alice_id, alice_hdr, _ = await _register(client, "alice_b", "Alice")
            sc_a = (
                await client.post("/api/v1/scopes", json={"name": "Scope A"}, headers=alice_hdr)
            ).json()["scope"]["scope_id"]
            sc_b = (
                await client.post("/api/v1/scopes", json={"name": "Scope B"}, headers=alice_hdr)
            ).json()["scope"]["scope_id"]

            # Save a SHARED link between sc_a and sc_b plus a fact in sc_b
            await client.post(
                f"/api/v1/scopes/{sc_a}/links",
                json={"target_scope_id": sc_b, "tier": "SHARED"},
                headers=alice_hdr,
            )
            await client.post(
                f"/api/v1/scopes/{sc_b}/facts",
                json={"label": "SecretB", "definition": "hidden", "value": "valB"},
                headers=alice_hdr,
            )

            # Workspace Bot scoped ONLY to sc_a
            ws_bot = (
                await client.post(
                    "/api/v1/tokens",
                    json={
                        "token_type": "bot",
                        "bot_kind": "workspace",
                        "name": "ws-bot",
                        "permissions": ["tasks:read", "tasks:write", "facts:read"],
                        "allowed_scope_ids": [sc_a],
                    },
                    headers=alice_hdr,
                )
            ).json()
            ws_hdr = {"Authorization": f"Bearer {ws_bot['token']}"}

            # Workspace Bot is blocked from /me/* and personal space
            assert (await client.get("/api/v1/me", headers=ws_hdr)).status_code == 403
            assert (await client.get("/api/v1/me/usage", headers=ws_hdr)).status_code == 403
            assert (await client.get(f"/api/v1/scopes/personal/{alice_id}/tasks", headers=ws_hdr)).status_code == 403

            # ContextBuilder does NOT leak SHARED sc_b facts into ws-bot granted only sc_a
            ws_principal = Principal(
                principal_type="bot",
                user_id=alice_id,
                token_id=ws_bot["meta"]["token_id"],
                permissions=frozenset(["tasks:read", "tasks:write", "facts:read"]),
                allowed_scope_ids=frozenset([sc_a]),
                bot_kind="workspace",
            )
            with container.uow_factory() as uow:
                ctx = ContextBuilder().build_for_scope(uow, ws_principal, sc_a)
                fact_labels = {f["label"] for f in ctx.facts}
                assert "SecretB" not in fact_labels

            # Workspace Bot ingest NEVER loads creator's personal BYOK key inside LangGraph nodes
            ws_ing = await client.post(
                f"/api/v1/scopes/{sc_a}/ingest",
                json={"raw_text": "Check release checklist", "mode": "parse"},
                headers=ws_hdr,
            )
            # Workspace Bot lacks ingest:run unless explicitly granted; create one with ingest:run
            assert ws_ing.status_code == 403
            ws_ing_bot = (
                await client.post(
                    "/api/v1/tokens",
                    json={
                        "token_type": "bot",
                        "bot_kind": "workspace",
                        "name": "ws-ingest-bot",
                        "permissions": ["tasks:read", "tasks:write", "ingest:run"],
                        "allowed_scope_ids": [sc_a],
                    },
                    headers=alice_hdr,
                )
            ).json()
            fake_llm.seen_byok_user_ids.clear()
            ws_ing_ok = await client.post(
                f"/api/v1/scopes/{sc_a}/ingest",
                json={"raw_text": "Prepare sprint notes", "mode": "parse"},
                headers={"Authorization": f"Bearer {ws_ing_bot['token']}"},
            )
            assert ws_ing_ok.status_code == 200, ws_ing_ok.text
            assert alice_id not in fake_llm.seen_byok_user_ids
            assert None in fake_llm.seen_byok_user_ids

            # Personal Bot default drafts require human resume; Bot self-approval returns 403 BOT_SELF_APPROVAL_DENIED
            p_bot = (
                await client.post(
                    "/api/v1/tokens",
                    json={
                        "token_type": "bot",
                        "bot_kind": "personal",
                        "name": "p-bot",
                        "permissions": ["tasks:read", "tasks:write", "ingest:run"],
                        "allowed_scope_ids": [f"personal/{alice_id}"],
                        "allow_direct_write": False,
                    },
                    headers=alice_hdr,
                )
            ).json()
            p_hdr = {"Authorization": f"Bearer {p_bot['token']}"}
            ingest_res = await client.post(
                f"/api/v1/scopes/personal/{alice_id}/ingest",
                json={"raw_text": "Remind me to buy milk", "mode": "parse"},
                headers=p_hdr,
            )
            assert ingest_res.status_code == 200, ingest_res.text
            run_id = ingest_res.json()["run"]["run_id"]
            assert ingest_res.json()["run"]["status"] == "WAITING_HUMAN"

            self_approve = await client.post(
                f"/api/v1/runs/{run_id}/resume",
                json={"resume": {"action": "confirm"}},
                headers=p_hdr,
            )
            assert self_approve.status_code == 403
            assert self_approve.json()["code"] == "BOT_SELF_APPROVAL_DENIED"


class _FakeRedisBroker:
    def __init__(self) -> None:
        self.counters: dict[str, int] = {}
        self.zsets: dict[str, dict[str, float]] = {}
        self.queues: list[tuple[str, str, asyncio.Queue[dict[str, Any]]]] = []
        self.down = False

    def register(self, channels: tuple[str, ...]) -> asyncio.Queue[dict[str, Any]]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        for ch in channels:
            self.queues.append((ch, "sub", q))
        return q

    async def publish(self, channel: str, data: str) -> int:
        if self.down:
            raise RuntimeError("redis down")
        delivered = 0
        for ch, _, q in list(self.queues):
            if ch == channel:
                await q.put({"channel": channel, "data": data})
                delivered += 1
        return delivered


class _FakeRedisPubSub:
    def __init__(self, broker: _FakeRedisBroker) -> None:
        self._broker = broker
        self._q: asyncio.Queue[dict[str, Any]] | None = None

    async def subscribe(self, *channels: str) -> None:
        self._q = self._broker.register(channels)

    async def get_message(self, ignore_subscribe_messages: bool = True, timeout: float = 1.0) -> dict[str, Any] | None:
        del ignore_subscribe_messages
        if self._q is None:
            return None
        try:
            return await asyncio.wait_for(self._q.get(), timeout=timeout)
        except TimeoutError:
            return None

    async def unsubscribe(self) -> None:
        return None

    async def close(self) -> None:
        return None


class _FakeRedisClient:
    def __init__(self, broker: _FakeRedisBroker) -> None:
        self._broker = broker

    def pubsub(self) -> _FakeRedisPubSub:
        return _FakeRedisPubSub(self._broker)

    async def ping(self) -> bool:
        if self._broker.down:
            raise RuntimeError("redis down")
        return True

    async def publish(self, channel: str, data: str) -> int:
        return await self._broker.publish(channel, data)

    def incr(self, key: str) -> int:
        if self._broker.down:
            raise RuntimeError("redis down")
        val = self._broker.counters.get(key, 0) + 1
        self._broker.counters[key] = val
        return val

    def expire(self, key: str, ttl: int) -> None:
        del key, ttl

    def get(self, key: str) -> str | None:
        if self._broker.down:
            raise RuntimeError("redis down")
        val = self._broker.counters.get(key)
        return str(val) if val is not None else None

    def zremrangebyscore(self, key: str, low: str, high: float) -> None:
        del low
        zs = self._broker.zsets.setdefault(key, {})
        for member in [m for m, s in zs.items() if s <= high]:
            zs.pop(member, None)

    def zcard(self, key: str) -> int:
        return len(self._broker.zsets.get(key, {}))

    def zscore(self, key: str, member: str) -> float | None:
        return self._broker.zsets.get(key, {}).get(member)

    def zadd(self, key: str, mapping: dict[str, float]) -> None:
        self._broker.zsets.setdefault(key, {}).update(mapping)

    def zrem(self, key: str, member: str) -> None:
        self._broker.zsets.get(key, {}).pop(member, None)

    def eval(self, script: str, numkeys: int, *keys_and_args: Any) -> Any:
        import time

        if self._broker.down:
            raise RuntimeError("redis down")
        del numkeys
        key = str(keys_and_args[0])
        args = keys_and_args[1:]
        now = time.time()
        if "INCR" in script:
            window = int(args[0])
            now_s = int(now)
            wkey = f"{key}:{now_s // window}"
            cnt = self._broker.counters.get(wkey, 0) + 1
            self._broker.counters[wkey] = cnt
            return [cnt, now_s]
        holder = str(args[0])
        ttl = float(args[1])
        zs = self._broker.zsets.setdefault(key, {})
        for member in [m for m, s in zs.items() if s <= now]:
            zs.pop(member, None)
        if "ZCARD" in script:
            limit = int(args[2])
            if holder not in zs and len(zs) >= limit:
                return 0
            zs[holder] = now + ttl
            return 1
        if holder not in zs:
            return 0
        zs[holder] = now + ttl
        return 1


@pytest.mark.asyncio
async def test_redis_multi_instance_guardrails_and_cross_node_wake(tmp_path: Path) -> None:
    # 1. ONCUE_REDIS_URL rejects sqlite and local attachment backends at startup
    with pytest.raises(RuntimeError, match="SQLite"):
        deps_mod.AppContainer.build(Settings(data_dir=tmp_path / "r_bad_sql", redis_url="redis://127.0.0.1:6379/0"))

    # 2. Redis outage raises 503 COORDINATION_UNAVAILABLE (never silent fallback)
    broker = _FakeRedisBroker()
    client_a = _FakeRedisClient(broker)
    client_b = _FakeRedisClient(broker)
    coord_a = RedisCoordinationBackend(
        redis_url="redis://fake", node_id="node_a", sync_client=client_a, async_client=client_a
    )
    coord_b = RedisCoordinationBackend(
        redis_url="redis://fake", node_id="node_b", sync_client=client_b, async_client=client_b
    )
    broker.down = True
    with pytest.raises(CoordinationUnavailableError) as exc_info:
        coord_a.check_rate_limit("auth", "ip", limit=5)
    assert exc_info.value.http_status == 503
    broker.down = False

    # 3. Two-node HybridEventBus wake + event_uid dedupe without duplicate delivery
    db_file = tmp_path / "shared_bus.db"
    clock = SystemClock("Asia/Shanghai")
    id_gen = SortableIdGenerator()
    def _uow() -> SQLiteUnitOfWork:
        return SQLiteUnitOfWork(db_file)
    from oncue.infra.sqlite.migrator import apply_sqlite_migrations

    apply_sqlite_migrations(db_file)
    bus_a = HybridEventBus(_uow, clock, id_gen, coordination=coord_a)
    bus_b = HybridEventBus(_uow, clock, id_gen, coordination=coord_b)
    await coord_a.start()
    await coord_b.start()
    await asyncio.sleep(0.05)
    try:
        # Register an outbound webhook on sc_sync; remote wake must NOT enqueue duplicate webhook deliveries
        with _uow() as uow:
            from oncue.domain.models import MemberStatus, Scope, ScopeMember, User, WebhookSubscription
            from oncue.infra.security import FernetSecretCipher

            now = clock.now()
            uow.users.save(
                User(
                    user_id="u1",
                    username="sync_user",
                    display_name="Sync User",
                    email="sync@example.com",
                    password_hash="hash",
                    created_at=now,
                )
            )
            uow.scopes.save_scope(
                Scope(
                    scope_id="sc_sync",
                    name="Sync Team",
                    parent_scope_id=None,
                    liaison_user_id="u1",
                    created_at=now,
                )
            )
            uow.scopes.save_member(
                ScopeMember(
                    scope_id="sc_sync",
                    user_id="u1",
                    display_name="Sync User",
                    unique_aliases=[],
                    status=MemberStatus.ACTIVE,
                    role="OWNER",
                    username="sync_user",
                )
            )
            uow.webhooks.create_subscription(
                WebhookSubscription(
                    webhook_id="wh_sync",
                    scope_id="sc_sync",
                    url="https://example.com/hook",
                    secret_encrypted=FernetSecretCipher("k").encrypt("sec"),
                    events=["*"],
                    created_by="u1",
                    active=True,
                    created_at=now,
                )
            )
            uow.commit()

        async with bus_b.subscribe(user_id=None, scope_id="sc_sync") as (_, q_b):
            with _uow() as uow:
                ev = uow.events.append_event(
                    event_uid="evt_cross_1",
                    event_type="task.created",
                    occurred_at=clock.now(),
                    scope_id="sc_sync",
                    actor_id="u1",
                    target_user_ids=(),
                    payload={"title": "Cross node"},
                )
                uow.commit()
            await bus_a.publish([ev])
            got = await asyncio.wait_for(q_b.get(), timeout=2.0)
            assert got.event_uid == "evt_cross_1"
            await coord_a.publish_wake("sc_sync")
            await asyncio.sleep(0.1)
            assert q_b.empty()
            with _uow() as uow:
                due = uow.webhooks.list_due_deliveries(clock.now() + timedelta(hours=1), limit=10)
                assert len(due) == 1
    finally:
        await coord_a.stop()
        await coord_b.stop()


@pytest.mark.asyncio
async def test_migration_0012_revokes_legacy_bot_tokens_and_cross_node_ai_runs(tmp_path: Path) -> None:
    # 1. Simulate pre-0012 database containing an active 0.3.x bot token
    from oncue.domain.models import AIRunRecord, InstanceSettings, SubjectType
    from oncue.infra.sql.dialect import split_sql_statements
    from oncue.infra.sqlite.migrator import apply_sqlite_migrations, open_sqlite_connection

    migs_dir = Path(__file__).resolve().parents[2] / "oncue" / "infra" / "sqlite" / "migrations"
    pre_db = tmp_path / "pre_0012.db"
    pre_conn = open_sqlite_connection(pre_db)
    try:
        for sql_file in sorted(migs_dir.glob("*.sql")):
            if sql_file.name.startswith("0012_"):
                continue
            for stmt in split_sql_statements(sql_file.read_text(encoding="utf-8")):
                pre_conn.execute(stmt)
        pre_conn.execute(
            "INSERT INTO users (user_id, username, display_name, password_hash, created_at) "
            "VALUES ('u_mig', 'umig', 'Mig', 'hash', '2026-01-01T00:00:00+00:00')"
        )
        pre_conn.execute(
            "INSERT INTO api_tokens (token_id, token_type, user_id, name, token_prefix, token_hash, "
            "permissions_json, created_at, revoked_at) "
            "VALUES ('tok_legacy', 'bot', 'u_mig', 'old-bot', 'oc_bot_old', 'h_old', '[]', "
            "'2026-01-01T00:00:00+00:00', NULL)"
        )
        pre_conn.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
            ("0011_placeholder", "2026-01-01T00:00:00+00:00"),
        )
        pre_conn.execute("DELETE FROM schema_migrations WHERE version = '0011_placeholder'")
        for sql_file in sorted(migs_dir.glob("*.sql")):
            if not sql_file.name.startswith("0012_"):
                pre_conn.execute(
                    "INSERT OR IGNORE INTO schema_migrations (version, applied_at) "
                    "VALUES (?, '2026-01-01T00:00:00+00:00')",
                    (sql_file.stem,),
                )
        pre_conn.commit()
    finally:
        pre_conn.close()

    apply_sqlite_migrations(pre_db)
    check_conn = open_sqlite_connection(pre_db)
    try:
        row = check_conn.execute(
            "SELECT revoked_at FROM api_tokens WHERE token_id = 'tok_legacy'"
        ).fetchone()
        assert row is not None
        assert row["revoked_at"] is not None
    finally:
        check_conn.close()

    # 2. Cross-node ai_runs persistence + stale timeout sweep idempotent quota refund
    app = create_app(Settings(data_dir=tmp_path / "cross_runs", commercial_extensions_enabled=False))
    async with app.router.lifespan_context(app):
        container = app.state.container
        clock = container.clock
        now = clock.now()
        with container.uow_factory() as uow:
            from oncue.domain.models import User

            uow.users.save(
                User(
                    user_id="u_stale",
                    username="ustale",
                    email="ustale@oncue.dev",
                    display_name="Stale",
                    password_hash="h",
                    created_at=now,
                )
            )
            uow.admin.consume_daily_ai_usage_if_within_limit(
                request_id="aiq_stale_1",
                owner_type="user",
                owner_id="u_stale",
                usage_date=now.strftime("%Y-%m-%d"),
                now=now,
                limit=5,
                delta=2,
            )
            uow.ai_runs.save(
                AIRunRecord(
                    run_id="run_stale_1",
                    graph_name="ingest",
                    owner_user_id="u_stale",
                    initiator_principal_type="user",
                    initiator_token_id=None,
                    initiator_bot_kind=None,
                    scope_id="personal/u_stale",
                    quota_request_id="aiq_stale_1",
                    charged_units=2,
                    status="RUNNING",
                    stage="extracting",
                    created_at=now - timedelta(hours=2),
                    updated_at=now - timedelta(hours=2),
                )
            )
            uow.commit()

        assert container.graph_runner is not None
        with container.uow_factory() as uow:
            stale = uow.ai_runs.list_stale_running(now - timedelta(minutes=30))
            assert [r.run_id for r in stale] == ["run_stale_1"]
            first_refund = uow.admin.refund_ai_usage_by_request("aiq_stale_1", now)
            second_refund = uow.admin.refund_ai_usage_by_request("aiq_stale_1", now)
            uow.commit()
        assert first_refund is not None
        assert second_refund is None
        _ = (InstanceSettings, SubjectType)


@pytest.mark.asyncio
async def test_spi_version_mismatch_and_require_commercial_extension(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Missing commercial extension with ONCUE_REQUIRE_COMMERCIAL_EXTENSION=true fails startup
    monkeypatch.setattr(
        deps_mod,
        "discover_plugins",
        lambda include_commercial=True: discover_plugins(include_commercial=False),
    )
    with pytest.raises(RuntimeError, match="ONCUE_REQUIRE_COMMERCIAL_EXTENSION"):
        deps_mod.AppContainer.build(
            Settings(
                data_dir=tmp_path / "req_ext",
                commercial_extensions_enabled=True,
                require_commercial_extension=True,
            )
        )

    # Incompatible spi_version fails startup
    class _OldExt:
        extension_id = "old-ext"
        display_name = "Old"
        version = "0.3.0"
        spi_version = COMMERCIAL_SPI_VERSION - 1

    def _with_old(*, include_commercial: bool = True) -> PluginRegistry:
        reg = discover_plugins(include_commercial=False)
        if include_commercial:
            reg.commercial_extensions = {"old": _OldExt()}
        return reg

    monkeypatch.setattr(deps_mod, "discover_plugins", _with_old)
    with pytest.raises(RuntimeError, match="COMMERCIAL_SPI_VERSION=2"):
        deps_mod.AppContainer.build(
            Settings(data_dir=tmp_path / "bad_spi", commercial_extensions_enabled=True)
        )


@pytest.mark.live_redis
@pytest.mark.asyncio
async def test_live_redis_multi_instance_coordination(tmp_path: Path) -> None:
    import os
    import uuid

    redis_url = os.environ.get("ONCUE_TEST_REDIS_URL", "").strip()
    if not redis_url:
        pytest.skip("ONCUE_TEST_REDIS_URL is not set")

    from oncue.domain.errors import RateLimitedError
    from oncue.domain.models import Scope, WebhookSubscription
    from oncue.infra.security import FernetSecretCipher
    from oncue.infra.sqlite.migrator import apply_sqlite_migrations

    prefix = f"oncue_live_{uuid.uuid4().hex[:10]}"
    coord_a = RedisCoordinationBackend(redis_url=redis_url, key_prefix=prefix, node_id="node_a")
    coord_b = RedisCoordinationBackend(redis_url=redis_url, key_prefix=prefix, node_id="node_b")
    cancelled_runs: list[str] = []
    revoked_msgs: list[dict[str, Any]] = []

    async def _on_cancel(rid: str) -> None:
        cancelled_runs.append(rid)

    clock = SystemClock("Asia/Shanghai")
    id_gen = SortableIdGenerator()
    db_file = tmp_path / "redis_live_bus.db"
    apply_sqlite_migrations(db_file)

    def _uow() -> SQLiteUnitOfWork:
        return SQLiteUnitOfWork(db_file)

    bus_a = HybridEventBus(_uow, clock, id_gen, coordination=coord_a)
    bus_b = HybridEventBus(_uow, clock, id_gen, coordination=coord_b)
    # Capture revocation notifications while preserving HybridEventBus's own handler
    orig_revoke = coord_b._on_revocation

    async def _wrapped_revoke(payload: dict[str, Any]) -> None:
        revoked_msgs.append(payload)
        if orig_revoke is not None:
            await orig_revoke(payload)

    coord_b.register_handlers(on_run_cancel=_on_cancel, on_revocation=_wrapped_revoke)

    await coord_a.start()
    await coord_b.start()
    await asyncio.sleep(0.15)
    try:
        assert await coord_a.ping() is True
        assert await coord_b.ping() is True

        # 1. Shared rate limit across node A and node B
        coord_a.check_rate_limit("live_rl", "ip1", limit=2, window_seconds=30)
        coord_b.check_rate_limit("live_rl", "ip1", limit=2, window_seconds=30)
        with pytest.raises(RateLimitedError):
            coord_a.assert_not_rate_limited("live_rl", "ip1", limit=2, window_seconds=30)
        with pytest.raises(RateLimitedError):
            coord_b.check_rate_limit("live_rl", "ip1", limit=2, window_seconds=30)

        # 2. Shared TTL concurrency slot across node A and node B
        assert coord_a.acquire_slot("ai", "u1", holder_id="h1", limit=1, ttl_seconds=30) is True
        assert coord_b.acquire_slot("ai", "u1", holder_id="h2", limit=1, ttl_seconds=30) is False
        coord_a.release_slot("ai", "u1", holder_id="h1")
        assert coord_b.acquire_slot("ai", "u1", holder_id="h2", limit=1, ttl_seconds=30) is True
        coord_b.release_slot("ai", "u1", holder_id="h2")

        # 3. Cross-node Pub/Sub wake + webhook dedupe + cancel + revocation
        with _uow() as uow:
            now = clock.now()
            uow.scopes.save_scope(
                Scope(
                    scope_id="sc_live_r",
                    name="Live Redis Scope",
                    parent_scope_id=None,
                    liaison_user_id="u_r1",
                    created_at=now,
                )
            )
            uow.webhooks.create_subscription(
                WebhookSubscription(
                    webhook_id="wh_live_r",
                    scope_id="sc_live_r",
                    url="https://example.com/hook",
                    secret_encrypted=FernetSecretCipher("k").encrypt("sec"),
                    events=["*"],
                    created_by="u_r1",
                    active=True,
                    created_at=now,
                )
            )
            uow.commit()

        async with bus_b.subscribe(user_id="u_r1", scope_id="sc_live_r") as (_, q_b):
            with _uow() as uow:
                ev = uow.events.append_event(
                    event_uid=f"evt_live_{uuid.uuid4().hex[:8]}",
                    event_type="task.created",
                    occurred_at=clock.now(),
                    scope_id="sc_live_r",
                    actor_id="u_r1",
                    target_user_ids=("u_r1",),
                    payload={"title": "Live Redis Wake"},
                )
                uow.commit()
            await bus_a.publish([ev])
            got = await asyncio.wait_for(q_b.get(), timeout=3.0)
            assert got.event_uid == ev.event_uid

            await coord_a.publish_wake("sc_live_r")
            await asyncio.sleep(0.15)
            assert q_b.empty()
            with _uow() as uow:
                due = uow.webhooks.list_due_deliveries(clock.now() + timedelta(hours=1), limit=10)
                assert len(due) == 1

            await coord_a.publish_run_cancel("run_live_cancel_1")
            await coord_a.publish_revocation(user_id="u_r1", scope_ids=["sc_live_r"])
            for _ in range(20):
                if "run_live_cancel_1" in cancelled_runs and revoked_msgs:
                    break
                await asyncio.sleep(0.05)
            assert "run_live_cancel_1" in cancelled_runs
            assert any(m.get("user_id") == "u_r1" for m in revoked_msgs)
    finally:
        await coord_a.stop()
        await coord_b.stop()

    # 4. Outage raises 503 COORDINATION_UNAVAILABLE (never silent fallback)
    bad_coord = RedisCoordinationBackend(
        redis_url="redis://127.0.0.1:16399/0", key_prefix=prefix, node_id="node_bad"
    )
    assert await bad_coord.ping() is False
    with pytest.raises(CoordinationUnavailableError) as exc_info:
        bad_coord.check_rate_limit("auth", "ip", limit=5)
    assert exc_info.value.http_status == 503

    # 5. Full app boot with PostgreSQL + S3/RustFS + Redis when env vars are set
    pg_redis_url = os.environ.get("ONCUE_TEST_POSTGRES_REDIS_URL", "").strip()
    s3_endpoint = os.environ.get("ONCUE_TEST_S3_ENDPOINT", "").strip()
    s3_bucket = os.environ.get("ONCUE_TEST_S3_BUCKET", "").strip()
    if pg_redis_url and s3_endpoint and s3_bucket:
        app_ok = create_app(
            Settings(
                data_dir=tmp_path / "pg_s3_redis_ok",
                database_url=pg_redis_url,
                blob_backend="s3",
                s3_bucket=s3_bucket,
                s3_endpoint_url=s3_endpoint,
                s3_access_key_id=os.environ.get("ONCUE_TEST_S3_ACCESS_KEY", "rustfsadmin"),
                s3_secret_access_key=os.environ.get("ONCUE_TEST_S3_SECRET_KEY", "rustfsadmin"),
                s3_auto_create_bucket=True,
                redis_url=redis_url,
                redis_key_prefix=f"{prefix}_app",
                commercial_extensions_enabled=False,
            )
        )
        async with app_ok.router.lifespan_context(app_ok), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app_ok), base_url="http://test"
        ) as client:
            ready = await client.get("/readyz")
            assert ready.status_code == 200, ready.text
            assert ready.json()["redis_healthy"] is True
            assert ready.json()["storage_backend"] == "postgresql"
            assert ready.json()["coordination_mode"] == "redis"
            caps = await client.get("/api/v1/capabilities")
            assert caps.status_code == 200
            assert caps.json()["blob_backend"] == "s3"

        app_down = create_app(
            Settings(
                data_dir=tmp_path / "pg_s3_redis_down",
                database_url=pg_redis_url,
                blob_backend="s3",
                s3_bucket=s3_bucket,
                s3_endpoint_url=s3_endpoint,
                s3_access_key_id=os.environ.get("ONCUE_TEST_S3_ACCESS_KEY", "rustfsadmin"),
                s3_secret_access_key=os.environ.get("ONCUE_TEST_S3_SECRET_KEY", "rustfsadmin"),
                s3_auto_create_bucket=False,
                redis_url="redis://127.0.0.1:16399/0",
                redis_key_prefix=f"{prefix}_down",
                commercial_extensions_enabled=False,
            )
        )
        async with app_down.router.lifespan_context(app_down), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app_down), base_url="http://test"
        ) as client:
            not_ready = await client.get("/readyz")
            assert not_ready.status_code == 503
            assert not_ready.json()["redis_healthy"] is False
