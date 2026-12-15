"""Third-party integration domain services: Webhooks, FederationBridges, and Calendar sync."""

from __future__ import annotations

import hashlib
import hmac
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from oncue.domain.errors import (
    BridgeSignatureInvalidError,
    ForbiddenScopeError,
    NotFoundError,
    ValidationError,
)
from oncue.domain.models import (
    DomainEvent,
    FederationBridge,
    Principal,
    TaskCard,
    TaskState,
    TimeBlock,
    TimeMode,
    WebhookDelivery,
    WebhookSubscription,
)
from oncue.domain.ports import Clock, ExternalBusySlot, IdGenerator, SecretCipher, UnitOfWork
from oncue.domain.rules.privacy import ensure_permission, ensure_scope_access, is_personal_scope
from oncue.domain.services.common import emit_domain_event, generate_raw_token, hash_token_sha256


class WebhookService:
    def __init__(
        self,
        uow_factory: object,
        clock: Clock,
        id_gen: IdGenerator,
        cipher: SecretCipher,
        url_validator: Callable[[str], str] | None = None,
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._cipher = cipher
        self._url_validator = url_validator

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()  # type: ignore[operator, no-any-return]

    def create_subscription(
        self,
        principal: Principal,
        *,
        url: str,
        events: list[str],
        scope_id: str | None = None,
    ) -> tuple[WebhookSubscription, str]:
        ensure_permission(principal, "webhooks:manage")
        if not principal.user_id:
            raise ValidationError("需要用户身份创建 Webhook。")
        if self._url_validator is not None:
            clean_url = self._url_validator(url)
        else:
            clean_url = url.strip()
            if not clean_url.startswith(("http://", "https://")):
                raise ValidationError("Webhook URL 必须为 http:// 或 https://。")
        if scope_id:
            with self._uow() as uow:
                is_member = uow.scopes.get_member(scope_id, principal.user_id) is not None
                ensure_scope_access(principal, scope_id, is_member=is_member, write=True)

        raw_secret = generate_raw_token("whsec_")
        sub = WebhookSubscription(
            webhook_id=self._id_gen.new_id("wh"),
            scope_id=scope_id,
            url=clean_url,
            secret_encrypted=self._cipher.encrypt(raw_secret),
            events=list(dict.fromkeys(events or ["*"])),
            created_by=principal.user_id,
            active=True,
            created_at=self._clock.now(),
        )
        with self._uow() as uow:
            uow.webhooks.create_subscription(sub)
            uow.commit()
        return sub, raw_secret

    def list_subscriptions(self, principal: Principal, scope_id: str | None = None) -> list[WebhookSubscription]:
        ensure_permission(principal, "webhooks:manage")
        with self._uow() as uow:
            subs = uow.webhooks.list_subscriptions(scope_id)
            return [
                s
                for s in subs
                if s.created_by == principal.user_id
                or (
                    s.scope_id is not None
                    and principal.user_id is not None
                    and uow.scopes.get_member(s.scope_id, principal.user_id) is not None
                )
            ]

    def delete_subscription(self, principal: Principal, webhook_id: str) -> None:
        ensure_permission(principal, "webhooks:manage")
        with self._uow() as uow:
            sub = uow.webhooks.get_subscription(webhook_id)
            if sub is None:
                raise NotFoundError("Webhook 订阅不存在。")
            if sub.created_by != principal.user_id:
                raise ForbiddenScopeError("无权删除他人创建的 Webhook 订阅。")
            uow.webhooks.delete_subscription(webhook_id)
            uow.commit()

    def list_deliveries(self, principal: Principal, webhook_id: str) -> list[WebhookDelivery]:
        ensure_permission(principal, "webhooks:manage")
        with self._uow() as uow:
            sub = uow.webhooks.get_subscription(webhook_id)
            if sub is None:
                raise NotFoundError("Webhook 订阅不存在。")
            if sub.created_by != principal.user_id:
                raise ForbiddenScopeError("无权查看他人 Webhook 投递日志。")
            return uow.webhooks.list_deliveries(webhook_id)

    def schedule_replay(self, principal: Principal, webhook_id: str, delivery_id: str) -> WebhookDelivery:
        ensure_permission(principal, "webhooks:manage")
        with self._uow() as uow:
            sub = uow.webhooks.get_subscription(webhook_id)
            if sub is None or sub.created_by != principal.user_id:
                raise NotFoundError("Webhook 订阅不存在。")
            delivery = uow.webhooks.get_delivery(delivery_id)
            if delivery is None or delivery.webhook_id != webhook_id:
                raise NotFoundError("投递记录不存在。")
            now = self._clock.now()
            delivery.status = "PENDING"
            delivery.next_retry_at = now
            delivery.updated_at = now
            uow.webhooks.update_delivery(delivery)
            uow.commit()
            return delivery


class BridgeService:
    def __init__(
        self,
        uow_factory: object,
        clock: Clock,
        id_gen: IdGenerator,
        url_validator: Callable[[str], str] | None = None,
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._url_validator = url_validator

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()  # type: ignore[operator, no-any-return]

    def create_bridge(
        self,
        principal: Principal,
        scope_id: str,
        *,
        contract_title: str,
        due_at: datetime | None = None,
        deliverable: str | None = None,
        peer_endpoint_url: str | None = None,
    ) -> tuple[FederationBridge, TaskCard, str]:
        ensure_permission(principal, "bridges:manage")
        if not principal.user_id:
            raise ValidationError("需要登录账号后才能创建协作链接。")
        if is_personal_scope(scope_id):
            raise ValidationError("个人私事不支持创建跨组织协作链接。")
        clean_peer_url: str | None = None
        if peer_endpoint_url and peer_endpoint_url.strip():
            if self._url_validator is not None:
                clean_peer_url = self._url_validator(peer_endpoint_url)
            else:
                clean_peer_url = peer_endpoint_url.strip()
                if not clean_peer_url.startswith(("http://", "https://")):
                    raise ValidationError("对方回调 URL 必须为 http:// 或 https://。")
        now = self._clock.now()

        with self._uow() as uow:
            if uow.scopes.get_scope(scope_id) is None:
                raise NotFoundError("空间不存在。")
            is_member = uow.scopes.get_member(scope_id, principal.user_id) is not None
            ensure_scope_access(principal, scope_id, is_member=is_member, write=True)

            bridge_id = self._id_gen.new_id("brg")
            raw_token = generate_raw_token("oc_brg_")
            contract_task = TaskCard(
                task_id=self._id_gen.new_id("task"),
                scope_id=scope_id,
                creator_id=principal.user_id,
                assignee_id=principal.user_id,
                state=TaskState.READY,
                title=contract_title.strip()[:15] or "外部契约交付",
                deliverable=deliverable,
                due_at=due_at,
                time_mode=TimeMode.EXACT if due_at else TimeMode.TBD,
                contract_bridge_id=bridge_id,
                source_text="外部协作链接同步任务。",
                version=1,
                created_at=now,
                updated_at=now,
            )
            uow.tasks.create_task(contract_task)

            bridge = FederationBridge(
                bridge_id=bridge_id,
                scope_id=scope_id,
                contract_task_id=contract_task.task_id,
                bridge_token_hash=hash_token_sha256(raw_token),
                peer_endpoint_url=clean_peer_url,
                status="ACTIVE",
                created_by=principal.user_id,
                created_at=now,
            )
            uow.bridges.create_bridge(bridge)
            uow.commit()
            return bridge, contract_task, raw_token

    def list_bridges(self, principal: Principal, scope_id: str) -> list[FederationBridge]:
        ensure_permission(principal, "bridges:manage")
        with self._uow() as uow:
            is_member = principal.user_id is not None and uow.scopes.get_member(scope_id, principal.user_id) is not None
            ensure_scope_access(principal, scope_id, is_member=is_member, write=False)
            return uow.bridges.list_bridges_for_scope(scope_id)

    def apply_inbound_sync(
        self,
        *,
        bridge_id: str,
        bearer_token: str | None,
        timestamp_hdr: str | None,
        signature_hdr: str | None,
        raw_body: bytes,
        payload: dict[str, Any],
    ) -> tuple[TaskCard, list[DomainEvent]]:
        now = self._clock.now()
        with self._uow() as uow:
            bridge = uow.bridges.get_bridge(bridge_id)
            if bridge is None or bridge.status != "ACTIVE":
                raise NotFoundError("协作链接不存在或已失效。")
            if not bearer_token or not hmac.compare_digest(hash_token_sha256(bearer_token), bridge.bridge_token_hash):
                raise BridgeSignatureInvalidError("协作访问密钥无效。")

            if timestamp_hdr and signature_hdr:
                try:
                    ts = int(timestamp_hdr)
                except ValueError as exc:
                    raise BridgeSignatureInvalidError("请求时间戳格式无效。") from exc
                if abs(int(now.timestamp()) - ts) > 300:
                    raise BridgeSignatureInvalidError("请求时间戳已过期（超过 ±300 秒允许范围）。")
                expected = (
                    "sha256="
                    + hmac.new(
                        bearer_token.encode("utf-8"),
                        f"{ts}.".encode() + raw_body,
                        hashlib.sha256,
                    ).hexdigest()
                )
                if not hmac.compare_digest(expected, signature_hdr):
                    raise BridgeSignatureInvalidError("HMAC 签名校验失败。")

            task = uow.tasks.get_task(bridge.contract_task_id)
            if task is None:
                raise NotFoundError("关联任务不存在。")
            prev_ver = task.version
            body_data = payload.get("payload", payload)
            if isinstance(body_data, dict):
                if body_data.get("contract_task_title"):
                    task.title = str(body_data["contract_task_title"]).strip()[:15]
                if body_data.get("deliverable_url") is not None:
                    task.deliverable = str(body_data["deliverable_url"])
                if body_data.get("due_at"):
                    dt = datetime.fromisoformat(str(body_data["due_at"]))
                    task.due_at = dt if dt.tzinfo else dt.replace(tzinfo=now.tzinfo)
                    task.time_mode = TimeMode.EXACT
                raw_state = body_data.get("state")
                if raw_state in {s.value for s in TaskState}:
                    task.state = TaskState(raw_state)

            task.version += 1
            task.updated_at = now
            uow.tasks.update_task(task, expected_version=prev_ver)
            evt = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="task.updated",
                scope_id=task.scope_id,
                actor_id=None,
                target_user_ids=(task.assignee_id,),
                payload={"task_id": task.task_id, "bridge_id": bridge_id, "version": task.version},
            )
            uow.commit()
            return task, [evt]


def _escape_ics_text(value: str) -> str:
    return (
        value.replace("\\", "\\\\")
        .replace(";", "\\;")
        .replace(",", "\\,")
        .replace("\r\n", "\\n")
        .replace("\n", "\\n")
    )


class CalendarService:
    def __init__(self, uow_factory: object, clock: Clock, id_gen: IdGenerator) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_gen = id_gen

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()  # type: ignore[operator, no-any-return]

    def sync_external_blocks(
        self,
        principal: Principal,
        *,
        source_calendar_id: str,
        slots: list[ExternalBusySlot],
    ) -> int:
        ensure_permission(principal, "tasks:write")
        if not principal.user_id:
            raise ValidationError("需要用户身份同步外部日历。")
        prefix = f"ext:{source_calendar_id}:"
        blocks = [
            TimeBlock(
                block_id=f"blk_{prefix}{s.external_event_id}",
                user_id=principal.user_id,
                source_type="external_cal",
                source_id=f"{prefix}{s.external_event_id}",
                start_at=s.start_at,
                end_at=s.end_at,
                rigidity=s.default_rigidity,
            )
            for s in slots
            if s.end_at > s.start_at
        ]
        with self._uow() as uow:
            uow.availability.replace_external_calendar_blocks(principal.user_id, prefix, blocks)
            uow.commit()
        return len(blocks)

    def render_ics_feed(self, principal: Principal, *, privacy: str = "full") -> str:
        ensure_permission(principal, "schedule:read")
        if not principal.user_id:
            raise ForbiddenScopeError("日历订阅需要用户主体。")
        dtstamp = self._clock.now().astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")
        with self._uow() as uow:
            tasks = uow.tasks.list_tasks_for_assignee(principal.user_id, include_done=False)
            prefs = uow.users.get_preferences(principal.user_id)
            due_soon_mins = prefs.due_soon_minutes if prefs is not None else 0
            lines = [
                "BEGIN:VCALENDAR",
                "VERSION:2.0",
                "PRODID:-//OnCue//Schedule Coordinator//EN",
                "CALSCALE:GREGORIAN",
                "X-WR-CALNAME:OnCue Schedule",
            ]
            for t in tasks:
                if t.due_at is None or t.time_mode != TimeMode.EXACT:
                    continue
                start_utc = t.due_at.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")
                end_utc = (t.due_at + timedelta(minutes=t.duration_minutes)).astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")
                is_masked = privacy == "busy_only" or is_personal_scope(t.scope_id)
                raw_summary = "BUSY" if is_masked else t.title
                summary = _escape_ics_text(raw_summary)
                event_lines = [
                    "BEGIN:VEVENT",
                    f"UID:{t.task_id}@oncue.local",
                    f"DTSTAMP:{dtstamp}",
                    f"DTSTART:{start_utc}",
                    f"DTEND:{end_utc}",
                    f"SUMMARY:{summary}",
                ]
                if not is_masked:
                    desc_parts: list[str] = []
                    if t.checklist:
                        desc_parts.extend(f"• {step}" for step in t.checklist)
                    if t.deliverable:
                        desc_parts.append(f"交付物：{t.deliverable}")
                    if desc_parts:
                        joined_desc = "\n".join(desc_parts)
                        event_lines.append(f"DESCRIPTION:{_escape_ics_text(joined_desc)}")
                event_lines.append(f"STATUS:{'CONFIRMED' if t.state == TaskState.READY else 'TENTATIVE'}")
                if due_soon_mins > 0:
                    event_lines.extend(
                        [
                            "BEGIN:VALARM",
                            "ACTION:DISPLAY",
                            f"TRIGGER:-PT{due_soon_mins}M",
                            "DESCRIPTION:OnCue 日程提醒",
                            "END:VALARM",
                        ]
                    )
                event_lines.append("END:VEVENT")
                lines.extend(event_lines)
            lines.append("END:VCALENDAR")
            return "\r\n".join(lines) + "\r\n"
