"""SSE replay must deliver the same events as a live subscription."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from oncue.api.routes.integrations import stream_my_events
from oncue.domain.models import MemberStatus, Principal, Scope, ScopeMember, User
from oncue.infra.event_bus import HybridEventBus


@pytest.mark.asyncio
async def test_replay_continues_past_unrelated_pages_and_joins_live_events(
    sqlite_uow_factory, fixed_clock, id_gen
) -> None:
    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)

    def append(uow, scope=None, targets=("alice",), actor=None):
        return uow.events.append_event(
            event_uid=id_gen.new_id("evt"),
            event_type="task.updated",
            occurred_at=fixed_clock.now(),
            scope_id=scope,
            actor_id=actor,
            target_user_ids=targets,
            payload={},
        )

    with sqlite_uow_factory() as uow:
        uow.users.save(
            User(
                user_id="alice",
                username="alice",
                email=None,
                display_name="Alice",
                password_hash=None,
                created_at=fixed_clock.now(),
            )
        )
        uow.scopes.save_scope(
            Scope(
                scope_id="team",
                name="Team",
                parent_scope_id=None,
                liaison_user_id="alice",
                created_at=fixed_clock.now(),
            )
        )
        uow.scopes.save_member(
            ScopeMember(
                scope_id="team",
                user_id="alice",
                display_name="Alice",
                status=MemberStatus.ACTIVE,
                role="OWNER",
            )
        )
        cursor = append(uow)
        first = append(uow, "team")
        for _ in range(401):
            append(uow, "other", ("bob",))
        append(uow, "personal/bob", ("alice",))
        append(uow, "personal/bob", ("*",))
        append(uow, None, ())
        broadcast = append(uow, None, ("*",))
        actor = append(uow, "team", (), "alice")
        uow.commit()

    with sqlite_uow_factory() as uow:
        visible = uow.events.list_events_after(cursor.event_id, user_id="alice", limit=500)
        assert [ev.event_id for ev in visible] == [first.event_id, broadcast.event_id, actor.event_id]

    request = SimpleNamespace(is_disconnected=AsyncMock(return_value=False))
    alice_principal = Principal("user", "alice", None, frozenset({"schedule:read"}), session_id="ses_alice")
    auth_stub = SimpleNamespace(reverify_sse_access=lambda p, scope_id=None: p)
    response = await stream_my_events(
        request=request,
        after_event_id=None,
        last_event_id=str(cursor.event_id),
        principal=alice_principal,
        container=SimpleNamespace(event_bus=bus, auth_service=auth_stub, uow_factory=sqlite_uow_factory),
    )
    stream = response.body_iterator

    async def next_id():
        frame = await asyncio.wait_for(anext(stream), timeout=3)
        return int(frame.splitlines()[0].removeprefix("id: "))

    try:
        assert await next_id() == first.event_id
        # This event is in both the next database page and the live queue.
        with sqlite_uow_factory() as uow:
            overlap = append(uow)
            uow.commit()
        await bus.publish([overlap])
        assert [await next_id() for _ in range(3)] == [broadcast.event_id, actor.event_id, overlap.event_id]
        with sqlite_uow_factory() as uow:
            live = append(uow)
            uow.commit()
        await bus.publish([live])
        assert await next_id() == live.event_id
    finally:
        await stream.aclose()


@pytest.mark.asyncio
async def test_scope_replay_matches_live_delivery_across_pages(sqlite_uow_factory, fixed_clock, id_gen) -> None:
    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    with sqlite_uow_factory() as uow:
        events = [
            uow.events.append_event(
                event_uid=id_gen.new_id("evt"),
                event_type="task.updated",
                occurred_at=fixed_clock.now(),
                scope_id="team" if i % 2 else "other",
                actor_id=None,
                target_user_ids=("bob",),
                payload={},
            )
            for i in range(405)
        ]
        uow.commit()
    async with bus.subscribe(user_id="alice", scope_id="team", after_event_id=0) as (backlog, queue):
        replayed = [event.event_id async for event in backlog]
        await bus.publish(events)
        live = [queue.get_nowait().event_id for _ in range(queue.qsize())]
        assert replayed == live == [event.event_id for event in events if event.scope_id == "team"]
