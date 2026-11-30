"""Background asyncio worker for 5s undo-grace notifications and Outbound Webhook delivery."""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import hmac
import json
from collections.abc import Callable
from datetime import timedelta

import httpx

from oncue.domain.models import DomainEvent
from oncue.domain.ports import Clock, IdGenerator, SecretCipher, UnitOfWork
from oncue.infra.event_bus import HybridEventBus

RETRY_BACKOFF_SECONDS = (10, 30, 120, 600, 1800)


class BackgroundDispatcher:
    def __init__(
        self,
        *,
        uow_factory: Callable[[], UnitOfWork],
        clock: Clock,
        id_gen: IdGenerator,
        cipher: SecretCipher,
        event_bus: HybridEventBus,
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._cipher = cipher
        self._event_bus = event_bus
        self._task: asyncio.Task[None] | None = None
        self._stop_event = asyncio.Event()

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._stop_event.clear()
            self._task = asyncio.create_task(self._run_loop())

    async def stop(self) -> None:
        self._stop_event.set()
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None

    async def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            with contextlib.suppress(Exception):
                await self.run_once()
            try:
                await asyncio.wait_for(self._stop_event.wait(), timeout=1.0)
            except TimeoutError:
                continue

    async def run_once(self) -> None:
        await self._dispatch_due_notifications()
        await self._dispatch_due_webhooks()

    async def _dispatch_due_notifications(self) -> None:
        now = self._clock.now()
        emitted: list[DomainEvent] = []
        with self._uow_factory() as uow:
            due = uow.notifications.list_due(now, limit=50)
            for n in due:
                uow.notifications.mark_dispatched(n.notif_id, now)
                task = uow.tasks.get_task(n.task_id)
                if task is not None:
                    prev_ver = task.version
                    task.last_notified_at = now
                    task.version += 1
                    uow.tasks.update_task(task, expected_version=prev_ver)
                emitted.append(
                    uow.events.append_event(
                        event_uid=self._id_gen.new_id("evt"),
                        event_type="notification.dispatched",
                        occurred_at=now,
                        scope_id=task.scope_id if task else None,
                        actor_id=None,
                        target_user_ids=(n.user_id,),
                        payload={
                            "notif_id": n.notif_id,
                            "task_id": n.task_id,
                            "trigger_kind": n.trigger_kind,
                            "title": n.title,
                            "body": n.body,
                        },
                    )
                )
            uow.commit()
        if emitted:
            await self._event_bus.publish(emitted)

    async def _dispatch_due_webhooks(self) -> None:
        now = self._clock.now()
        with self._uow_factory() as uow:
            due = uow.webhooks.list_due_deliveries(now, limit=25)
            subs_by_id = {s.webhook_id: s for s in uow.webhooks.list_subscriptions(None)}
        if not due:
            return

        async with httpx.AsyncClient(timeout=10.0) as client:
            for d in due:
                sub = subs_by_id.get(d.webhook_id)
                if sub is None or not sub.active:
                    continue
                secret = self._cipher.decrypt(sub.secret_encrypted)
                ts = str(int(now.timestamp()))
                raw_bytes = d.payload_json.encode("utf-8")
                sig = (
                    "sha256="
                    + hmac.new(
                        secret.encode("utf-8"),
                        f"{ts}.".encode() + raw_bytes,
                        hashlib.sha256,
                    ).hexdigest()
                )
                try:
                    ev_payload = json.loads(d.payload_json)
                    ev_type = str(ev_payload.get("event_type", "unknown"))
                except Exception:
                    ev_type = "unknown"

                headers = {
                    "Content-Type": "application/json",
                    "X-OnCue-Event-Id": d.event_uid,
                    "X-OnCue-Event-Type": ev_type,
                    "X-OnCue-Timestamp": ts,
                    "X-OnCue-Signature-256": sig,
                }
                status_code: int | None = None
                err_msg: str | None = None
                ok = False
                try:
                    resp = await client.post(sub.url, content=raw_bytes, headers=headers)
                    status_code = resp.status_code
                    ok = 200 <= resp.status_code < 300
                    if not ok:
                        err_msg = f"HTTP {resp.status_code}"
                except Exception as exc:
                    err_msg = str(exc)[:240]

                with self._uow_factory() as uow:
                    d.attempt_count += 1
                    d.last_status_code = status_code
                    d.last_error = err_msg
                    d.updated_at = self._clock.now()
                    if ok:
                        d.status = "DELIVERED"
                        d.next_retry_at = None
                    elif d.attempt_count >= len(RETRY_BACKOFF_SECONDS):
                        d.status = "DEAD_LETTER"
                        d.next_retry_at = None
                    else:
                        d.status = "RETRYING"
                        delay = RETRY_BACKOFF_SECONDS[d.attempt_count - 1]
                        d.next_retry_at = d.updated_at + timedelta(seconds=delay)
                    uow.webhooks.update_delivery(d)
                    uow.commit()
