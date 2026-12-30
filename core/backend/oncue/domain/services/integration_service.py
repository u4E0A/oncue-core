"""Third-party integration domain services: Webhooks, FederationBridges, and Calendar sync."""

from __future__ import annotations

import hashlib
import hmac
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from oncue.domain.errors import (
    BridgeSignatureInvalidError,
    ForbiddenScopeError,
    InvalidStateTransitionError,
    NotFoundError,
    ValidationError,
)
from oncue.domain.i18n import t
from oncue.domain.models import (
    MAX_TITLE_VISUAL_UNITS,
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
from oncue.domain.ports import (
    Clock,
    ExternalBusySlot,
    IdGenerator,
    SecretCipher,
    UnitOfWork,
    UoWFactory,
)
from oncue.domain.rules.privacy import ensure_permission, is_personal_scope
from oncue.domain.rules.text_width import truncate_visual_width
from oncue.domain.services.common import (
    emit_domain_event,
    generate_raw_token,
    hash_token_sha256,
    normalize_utc_or_aware,
    require_scope_access,
    resolve_user_locale,
)
from oncue.domain.services.task_support import sync_time_block


class WebhookService:
    def __init__(
        self,
        uow_factory: UoWFactory,
        clock: Clock,
        id_gen: IdGenerator,
        cipher: SecretCipher,
        url_validator: Callable[[str], str] | None = None,
    ) -> None:
        self._uow_factory: UoWFactory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._cipher = cipher
        self._url_validator = url_validator

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()

    def create_subscription(
        self,
        principal: Principal,
        *,
        url: str,
        events: list[str],
        scope_id: str | None = None,
    ) -> tuple[WebhookSubscription, str]:
        ensure_permission(principal, "webhooks:manage", scope_id=scope_id)
        if not principal.user_id:
            raise ValidationError(t("integ.webhook_user_required"))
        if principal.principal_type == "bot" and not scope_id:
            raise ForbiddenScopeError(t("privacy.bot_personal_endpoint_denied"), code="BOT_PERSONAL_ENDPOINT_DENIED")
        if (
            principal.principal_type == "pat"
            and principal.allowed_scope_ids is not None
            and (not scope_id or scope_id not in principal.allowed_scope_ids)
        ):
            raise ForbiddenScopeError(t("privacy.scope_denied"))
        if scope_id and is_personal_scope(scope_id):
            raise ValidationError(t("scope.personal_no_external_share"))
        if self._url_validator is not None:
            clean_url = self._url_validator(url)
        else:
            clean_url = url.strip()
            if not clean_url.startswith(("http://", "https://")):
                raise ValidationError(t("integ.webhook_url_scheme"))
        if scope_id:
            with self._uow() as uow:
                require_scope_access(uow, principal, scope_id, write=True, require_exists=False)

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

    @staticmethod
    def _is_scope_admin(uow: UnitOfWork, scope_id: str, user_id: str | None) -> bool:
        if not user_id:
            return False
        member = uow.scopes.get_member(scope_id, user_id)
        if member is not None and member.status.value == "ACTIVE" and member.role in {"OWNER", "ADMIN"}:
            return True
        scope = uow.scopes.get_scope(scope_id)
        if scope is not None and scope.organization_id:
            org = uow.organizations.get(scope.organization_id)
            if org is not None and org.status == "active":
                org_mem = uow.organizations.get_member(scope.organization_id, user_id)
                if org_mem is not None and org_mem.status == "active" and org_mem.role in {"OWNER", "ADMIN"}:
                    return True
        return False

    def _can_access_subscription(
        self, uow: UnitOfWork, principal: Principal, sub: WebhookSubscription, *, allow_scope_admin: bool = False
    ) -> bool:
        if sub.scope_id is None:
            if principal.principal_type == "bot":
                return False
            if principal.principal_type == "pat" and principal.allowed_scope_ids is not None:
                return False
            return sub.created_by == principal.user_id
        if not principal.has_perm("webhooks:manage", scope_id=sub.scope_id):
            return False
        if principal.principal_type == "bot":
            return bool(
                principal.bot_scope_grants
                and sub.scope_id in principal.bot_scope_grants
                and principal.bot_scope_grants[sub.scope_id].status == "active"
            )
        if (
            principal.principal_type == "pat"
            and principal.allowed_scope_ids is not None
            and sub.scope_id not in principal.allowed_scope_ids
        ):
            return False
        if sub.created_by == principal.user_id:
            mem = uow.scopes.get_member(sub.scope_id, principal.user_id) if principal.user_id else None
            if mem is not None and mem.status.value == "ACTIVE":
                return True
            return self._is_scope_admin(uow, sub.scope_id, principal.user_id)
        return bool(allow_scope_admin and self._is_scope_admin(uow, sub.scope_id, principal.user_id))

    def list_subscriptions(self, principal: Principal, scope_id: str | None = None) -> list[WebhookSubscription]:
        ensure_permission(principal, "webhooks:manage")
        if scope_id is not None:
            ensure_permission(principal, "webhooks:manage", scope_id=scope_id)
        with self._uow() as uow:
            if scope_id is not None and not self._is_scope_admin(uow, scope_id, principal.user_id):
                require_scope_access(uow, principal, scope_id, write=False, require_exists=False)
            subs = uow.webhooks.list_subscriptions(scope_id, include_inactive=True)
            out: list[WebhookSubscription] = []
            for s in subs:
                if s.scope_id is None:
                    if self._can_access_subscription(uow, principal, s):
                        out.append(s)
                    continue
                if self._can_access_subscription(uow, principal, s, allow_scope_admin=True) or (
                    principal.principal_type != "bot"
                    and principal.allowed_scope_ids is None
                    and principal.user_id is not None
                    and uow.scopes.get_member(s.scope_id, principal.user_id) is not None
                ):
                    out.append(s)
            return out

    def update_subscription(
        self,
        principal: Principal,
        webhook_id: str,
        *,
        active: bool | None = None,
        events: list[str] | None = None,
    ) -> WebhookSubscription:
        ensure_permission(principal, "webhooks:manage")
        with self._uow() as uow:
            sub = uow.webhooks.get_subscription(webhook_id)
            if sub is None:
                raise NotFoundError(t("integ.webhook_not_found"))
            if not self._can_access_subscription(uow, principal, sub, allow_scope_admin=True):
                raise ForbiddenScopeError(t("integ.webhook_delete_denied"))
            clean_events = list(dict.fromkeys(events)) if events is not None else None
            if clean_events is not None and not clean_events:
                clean_events = ["*"]
            uow.webhooks.update_subscription(webhook_id, active=active, events=clean_events)
            if active is False:
                uow.webhooks.cancel_pending_for_webhook(webhook_id, self._clock.now())
            uow.commit()
            updated = uow.webhooks.get_subscription(webhook_id)
            if updated is None:
                raise NotFoundError(t("integ.webhook_not_found"))
            return updated

    def delete_subscription(self, principal: Principal, webhook_id: str) -> None:
        ensure_permission(principal, "webhooks:manage")
        with self._uow() as uow:
            sub = uow.webhooks.get_subscription(webhook_id)
            if sub is None:
                raise NotFoundError(t("integ.webhook_not_found"))
            if not self._can_access_subscription(uow, principal, sub, allow_scope_admin=True):
                raise ForbiddenScopeError(t("integ.webhook_delete_denied"))
            uow.webhooks.delete_subscription(webhook_id)
            uow.commit()

    def list_deliveries(self, principal: Principal, webhook_id: str) -> list[WebhookDelivery]:
        ensure_permission(principal, "webhooks:manage")
        with self._uow() as uow:
            sub = uow.webhooks.get_subscription(webhook_id)
            if sub is None:
                raise NotFoundError(t("integ.webhook_not_found"))
            if not self._can_access_subscription(uow, principal, sub, allow_scope_admin=True):
                raise ForbiddenScopeError(t("integ.webhook_deliveries_denied"))
            return uow.webhooks.list_deliveries(webhook_id)

    def schedule_replay(self, principal: Principal, webhook_id: str, delivery_id: str) -> WebhookDelivery:
        ensure_permission(principal, "webhooks:manage")
        with self._uow() as uow:
            sub = uow.webhooks.get_subscription(webhook_id)
            if sub is None or not self._can_access_subscription(uow, principal, sub, allow_scope_admin=True):
                raise NotFoundError(t("integ.webhook_not_found"))
            if not sub.active:
                raise ValidationError(t("integ.webhook_not_found"))
            delivery = uow.webhooks.get_delivery(delivery_id)
            if delivery is None or delivery.webhook_id != webhook_id:
                raise NotFoundError(t("integ.delivery_not_found"))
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
        uow_factory: UoWFactory,
        clock: Clock,
        id_gen: IdGenerator,
        url_validator: Callable[[str], str] | None = None,
    ) -> None:
        self._uow_factory: UoWFactory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._url_validator = url_validator

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()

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
        ensure_permission(principal, "bridges:manage", scope_id=scope_id)
        if not principal.user_id:
            raise ValidationError(t("integ.bridge_user_required"))
        if is_personal_scope(scope_id):
            raise ValidationError(t("integ.bridge_personal_denied"))
        clean_peer_url: str | None = None
        if peer_endpoint_url and peer_endpoint_url.strip():
            if self._url_validator is not None:
                clean_peer_url = self._url_validator(peer_endpoint_url)
            else:
                clean_peer_url = peer_endpoint_url.strip()
                if not clean_peer_url.startswith(("http://", "https://")):
                    raise ValidationError(t("integ.bridge_url_scheme"))
        now = self._clock.now()
        if due_at is not None:
            due_at = normalize_utc_or_aware(due_at, now)

        with self._uow() as uow:
            require_scope_access(
                uow, principal, scope_id, write=True, not_found_message=t("integ.bridge_scope_not_found")
            )

            bridge_id = self._id_gen.new_id("brg")
            raw_token = generate_raw_token("oc_brg_")
            contract_task = TaskCard(
                task_id=self._id_gen.new_id("task"),
                scope_id=scope_id,
                creator_id=principal.user_id,
                assignee_id=principal.user_id,
                state=TaskState.READY,
                title=(
                    truncate_visual_width(contract_title.strip(), MAX_TITLE_VISUAL_UNITS)
                    or t("integ.bridge_default_title")
                ),
                deliverable=deliverable,
                due_at=due_at,
                time_mode=TimeMode.EXACT if due_at else TimeMode.TBD,
                contract_bridge_id=bridge_id,
                source_text=t("integ.bridge_source_text"),
                version=1,
                created_at=now,
                updated_at=now,
            )
            uow.tasks.create_task(contract_task)
            sync_time_block(uow, contract_task)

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
        ensure_permission(principal, "bridges:manage", scope_id=scope_id)
        with self._uow() as uow:
            require_scope_access(
                uow,
                principal,
                scope_id,
                write=True,
                require_exists=False,
                not_found_message=t("integ.bridge_scope_not_found"),
            )
            return uow.bridges.list_bridges_for_scope(scope_id)

    def revoke_bridge(self, principal: Principal, scope_id: str, bridge_id: str) -> None:
        ensure_permission(principal, "bridges:manage", scope_id=scope_id)
        with self._uow() as uow:
            require_scope_access(
                uow,
                principal,
                scope_id,
                write=True,
                require_exists=False,
                not_found_message=t("integ.bridge_scope_not_found"),
            )
            bridge = uow.bridges.get_bridge(bridge_id)
            if bridge is None or bridge.scope_id != scope_id:
                raise NotFoundError(t("integ.bridge_not_found"))
            uow.bridges.revoke_bridge(bridge_id)
            uow.commit()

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
                raise NotFoundError(t("integ.bridge_not_found"))
            if not bearer_token or not hmac.compare_digest(hash_token_sha256(bearer_token), bridge.bridge_token_hash):
                raise BridgeSignatureInvalidError(t("integ.bridge_key_invalid"))

            if timestamp_hdr and signature_hdr:
                try:
                    ts = int(timestamp_hdr)
                except ValueError as exc:
                    raise BridgeSignatureInvalidError(t("integ.bridge_ts_invalid")) from exc
                if abs(int(now.timestamp()) - ts) > 300:
                    raise BridgeSignatureInvalidError(t("integ.bridge_ts_expired"))
                expected = (
                    "sha256="
                    + hmac.new(
                        bearer_token.encode("utf-8"),
                        f"{ts}.".encode() + raw_body,
                        hashlib.sha256,
                    ).hexdigest()
                )
                if not hmac.compare_digest(expected, signature_hdr):
                    raise BridgeSignatureInvalidError(t("integ.bridge_sig_invalid"))

            task = uow.tasks.get_task(bridge.contract_task_id)
            if task is None:
                raise NotFoundError(t("integ.bridge_task_missing"))
            prev_ver = task.version
            prev_due_at = task.due_at
            body_data = payload.get("payload", payload) if isinstance(payload, dict) else None
            if not isinstance(body_data, dict):
                raise ValidationError(t("integ.bridge_payload_invalid"))
            if "contract_task_title" in body_data and body_data["contract_task_title"] is not None:
                clean_title = str(body_data["contract_task_title"]).strip()
                if not clean_title:
                    raise ValidationError(t("task.val.summary"))
                task.title = truncate_visual_width(clean_title, MAX_TITLE_VISUAL_UNITS)
            if body_data.get("deliverable_url") is not None:
                task.deliverable = str(body_data["deliverable_url"]).strip()[:500] or None
            if body_data.get("due_at"):
                try:
                    dt = datetime.fromisoformat(str(body_data["due_at"]).strip().replace("Z", "+00:00"))
                except ValueError as exc:
                    raise ValidationError(t("task.val.summary")) from exc
                task.due_at = dt if dt.tzinfo else dt.replace(tzinfo=now.tzinfo)
                task.time_mode = TimeMode.EXACT
            raw_state = body_data.get("state")
            prev_state = task.state
            if raw_state in {s.value for s in TaskState}:
                next_state = TaskState(raw_state)
                if prev_state in {TaskState.DONE, TaskState.CANCELLED_NOTICE} and next_state != prev_state:
                    raise InvalidStateTransitionError(t("task.edit_closed"))
                task.state = next_state

            from oncue.domain.rules.state_machine import validate_task_invariants

            validate_task_invariants(task)
            task.version += 1
            task.updated_at = now
            uow.tasks.update_task(task, expected_version=prev_ver)
            sync_time_block(uow, task)
            if task.due_at != prev_due_at or task.state not in {TaskState.READY, TaskState.PENDING_CONFIRM}:
                uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", now)
            if task.state != TaskState.READY:
                uow.notifications.cancel_pending_for_task(task.task_id, "UNLOCKED", now)
            extra_events: list[DomainEvent] = []
            if prev_state != TaskState.DONE and task.state == TaskState.DONE:
                uow.negotiations.close_open_for_task(
                    task.task_id,
                    status="WITHDRAWN",
                    decision="reject",
                    actor_id=None,
                    decided_at=now,
                )
                from oncue.domain.services.task_actions.completion import _unlock_downstream_tasks
                from oncue.domain.services.task_actions.context import ActionContext

                unlock_ctx = ActionContext(
                    uow=uow,
                    clock=self._clock,
                    id_gen=self._id_gen,
                    principal=Principal("bridge", None, bridge_id, frozenset()),
                    task=task,
                    expected_version=prev_ver,
                    previous_state=prev_state,
                    data={},
                    now=now,
                    events=extra_events,
                    extra_result={},
                )
                _unlock_downstream_tasks(unlock_ctx)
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
            return task, [evt, *extra_events]


def _escape_ics_text(value: str) -> str:
    return (
        value.replace("\\", "\\\\")
        .replace(";", "\\;")
        .replace(",", "\\,")
        .replace("\r\n", "\\n")
        .replace("\n", "\\n")
    )


class CalendarService:
    def __init__(self, uow_factory: UoWFactory, clock: Clock, id_gen: IdGenerator) -> None:
        self._uow_factory: UoWFactory = uow_factory
        self._clock = clock
        self._id_gen = id_gen

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()

    def sync_external_blocks(
        self,
        principal: Principal,
        *,
        source_calendar_id: str,
        slots: list[ExternalBusySlot],
    ) -> int:
        if not principal.user_id:
            raise ValidationError(t("integ.calendar_user_required"))
        personal_scope = f"personal/{principal.user_id}"
        if principal.principal_type == "bot" and (
            principal.bot_kind != "personal" or not principal.allow_direct_write
        ):
            raise ForbiddenScopeError(
                t("privacy.bot_personal_endpoint_denied"),
                code="BOT_PERSONAL_ENDPOINT_DENIED",
            )
        ensure_permission(principal, "tasks:write", scope_id=personal_scope)
        if principal.allowed_scope_ids is not None and personal_scope not in principal.allowed_scope_ids:
            raise ForbiddenScopeError(t("privacy.token_scope_denied"))
        now = self._clock.now()
        prefix = f"ext:{source_calendar_id}:"
        blocks: list[TimeBlock] = []
        for s in slots:
            start_at = normalize_utc_or_aware(s.start_at, now)
            end_at = normalize_utc_or_aware(s.end_at, now)
            if end_at <= start_at:
                continue
            blocks.append(
                TimeBlock(
                    block_id=f"blk_{prefix}{s.external_event_id}",
                    user_id=principal.user_id,
                    source_type="external_cal",
                    source_id=f"{prefix}{s.external_event_id}",
                    start_at=start_at,
                    end_at=end_at,
                    rigidity=s.default_rigidity,
                )
            )
        with self._uow() as uow:
            uow.availability.replace_external_calendar_blocks(principal.user_id, prefix, blocks)
            uow.commit()
        return len(blocks)

    def render_ics_feed(self, principal: Principal, *, privacy: str = "full") -> str:
        ensure_permission(principal, "schedule:read")
        if not principal.user_id:
            raise ForbiddenScopeError(t("integ.ics_user_required"))
        dtstamp = self._clock.now().astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")
        with self._uow() as uow:
            user_loc = resolve_user_locale(uow, principal.user_id)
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
            for task in tasks:
                if principal.allowed_scope_ids is not None and task.scope_id not in principal.allowed_scope_ids:
                    continue
                if principal.principal_type == "bot" and not principal.has_perm(
                    "schedule:read", scope_id=task.scope_id
                ):
                    continue
                end_dt = task.end_at
                if task.due_at is None or end_dt is None:
                    continue
                start_utc = task.due_at.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")
                end_utc = end_dt.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")
                is_masked = privacy == "busy_only" or is_personal_scope(task.scope_id)
                raw_summary = "BUSY" if is_masked else task.title
                summary = _escape_ics_text(raw_summary)
                event_lines = [
                    "BEGIN:VEVENT",
                    f"UID:{task.task_id}@oncue.local",
                    f"DTSTAMP:{dtstamp}",
                    f"DTSTART:{start_utc}",
                    f"DTEND:{end_utc}",
                    f"SUMMARY:{summary}",
                ]
                if not is_masked:
                    desc_parts: list[str] = []
                    if task.checklist:
                        desc_parts.extend(f"• {step}" for step in task.checklist)
                    if task.deliverable:
                        desc_parts.append(t("integ.ics_deliverable", locale=user_loc, deliverable=task.deliverable))
                    if desc_parts:
                        joined_desc = "\n".join(desc_parts)
                        event_lines.append(f"DESCRIPTION:{_escape_ics_text(joined_desc)}")
                event_lines.append(f"STATUS:{'CONFIRMED' if task.state == TaskState.READY else 'TENTATIVE'}")
                if due_soon_mins > 0:
                    event_lines.extend(
                        [
                            "BEGIN:VALARM",
                            "ACTION:DISPLAY",
                            f"TRIGGER:-PT{due_soon_mins}M",
                            f"DESCRIPTION:{_escape_ics_text(t('integ.ics_default_desc', locale=user_loc))}",
                            "END:VALARM",
                        ]
                    )
                event_lines.append("END:VEVENT")
                lines.extend(event_lines)
            lines.append("END:VCALENDAR")
            return "\r\n".join(lines) + "\r\n"
