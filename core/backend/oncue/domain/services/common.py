"""Shared service helper utilities for pure-Python domain services."""

from __future__ import annotations

import hashlib
import re
import secrets
from datetime import datetime
from typing import Any, overload
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from oncue.domain.errors import NotFoundError, ValidationError
from oncue.domain.i18n import get_request_locale, resolve_locale, t
from oncue.domain.models import (
    DomainEvent,
    InstanceSettings,
    Principal,
    Scope,
    ScopeLink,
    ScopeMember,
    ScopeTier,
    TaskCard,
    User,
    UserNotification,
)
from oncue.domain.ports import Clock, IdGenerator, UnitOfWork
from oncue.domain.rules.privacy import (
    ensure_permission,
    ensure_scope_access,
    ensure_task_readable,
    is_personal_scope,
    personal_scope_owner,
)

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
MIN_PASSWORD_LENGTH = 6


def normalize_handle(raw: str | None) -> str:
    """Normalize a username handle or identifier consistently."""
    return (raw or "").strip().lstrip("@").lower()


def hash_token_sha256(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def generate_raw_token(prefix: str) -> str:
    return f"{prefix}{secrets.token_urlsafe(24)}"


def resolve_user_locale(
    uow: UnitOfWork,
    user_id: str | None,
    *,
    fallback_locale: str | None = None,
) -> str:
    """Resolve recipient locale: user_preferences.locale -> instance default_locale -> request/en."""
    default_loc = fallback_locale
    if default_loc is None:
        try:
            default_loc = uow.admin.get_settings().default_locale
        except Exception:
            default_loc = None
    user_loc: str | None = None
    if user_id:
        prefs = uow.users.get_preferences(user_id)
        if prefs is not None and prefs.locale:
            user_loc = prefs.locale
    return resolve_locale(user_loc, default_loc, get_request_locale())


def validate_timezone(tz_name: str, *, message_prefix: str | None = None) -> None:
    try:
        ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, KeyError, ValueError) as exc:
        prefix = message_prefix or t("error.invalid_timezone_prefix")
        raise ValidationError(t("error.invalid_timezone", prefix=prefix, timezone=tz_name)) from exc


def _build_schedule_notification_copy(
    event_type: str, payload: dict[str, Any], *, locale: str | None = None
) -> tuple[str, str, str | None, str | None] | None:
    task_id = str(payload.get("task_id") or "") or None
    title = str(payload.get("title") or t("task.default_collab_title", locale=locale))
    if event_type == "task.created":
        return (
            t("notif.task_created.title", locale=locale, title=title),
            t("notif.task_created.body", locale=locale),
            "task",
            task_id,
        )
    if event_type == "task.handed_off":
        return (
            t("notif.task_handed_off.title", locale=locale, title=title),
            t("notif.task_handed_off.body", locale=locale),
            "task",
            task_id,
        )
    if event_type == "task.slot_requested":
        return (
            t("notif.task_slot_requested.title", locale=locale, title=title),
            t("notif.task_slot_requested.body", locale=locale),
            "task",
            task_id,
        )
    if event_type == "task.cancelled":
        return (
            t("notif.task_cancelled.title", locale=locale, title=title),
            t("notif.task_cancelled.body", locale=locale),
            "inbox",
            task_id,
        )
    if event_type == "task.declined":
        reason = str(
            payload.get("summary")
            or payload.get("reason")
            or t("notif.task_declined.default_body", locale=locale)
        )
        return (
            t("notif.task_declined.title", locale=locale, title=title),
            reason[:160],
            "inbox",
            task_id,
        )
    if event_type == "task.negotiation_submitted":
        summary = str(
            payload.get("summary") or t("notif.task_negotiation_submitted.default_body", locale=locale)
        )
        return (
            t("notif.task_negotiation_submitted.title", locale=locale, title=title),
            summary[:160],
            "inbox",
            task_id,
        )
    if event_type == "task.negotiation_resolved":
        summary = str(
            payload.get("summary") or t("notif.task_negotiation_resolved.default_body", locale=locale)
        )
        return (
            t("notif.task_negotiation_resolved.title", locale=locale, title=title),
            summary[:160],
            "task",
            task_id,
        )
    if event_type == "fact.definition_changed":
        label = str(payload.get("label") or t("notif.fact_default_label", locale=locale))
        fact_id = str(payload.get("fact_id") or "") or None
        return (
            t("notif.fact_definition_changed.title", locale=locale, label=label),
            t("notif.fact_definition_changed.body", locale=locale),
            "facts",
            fact_id,
        )
    if event_type == "rebalance.requested":
        reb_id = str(payload.get("rebalance_id") or "") or None
        b_title = str(
            payload.get("team_b_title") or t("notif.rebalance_requested.default_body", locale=locale)
        )
        return (t("notif.rebalance_requested.title", locale=locale), b_title, "inbox", reb_id)
    if event_type == "rebalance.deferred_to_team_a":
        reb_id = str(payload.get("rebalance_id") or "") or None
        return (
            t("notif.rebalance_deferred.title", locale=locale),
            t("notif.rebalance_deferred.body", locale=locale),
            "inbox",
            reb_id,
        )
    if event_type == "rebalance.approved":
        reb_id = str(payload.get("rebalance_id") or "") or None
        return (
            t("notif.rebalance_approved.title", locale=locale),
            t("notif.rebalance_approved.body", locale=locale),
            "inbox",
            reb_id,
        )
    if event_type == "rebalance.rejected_rollback":
        reb_id = str(payload.get("rebalance_id") or "") or None
        return (
            t("notif.rebalance_rejected.title", locale=locale),
            t("notif.rebalance_rejected.body", locale=locale),
            "inbox",
            reb_id,
        )
    return None


def emit_domain_event(
    uow: UnitOfWork,
    id_gen: IdGenerator,
    clock: Clock,
    *,
    event_type: str,
    scope_id: str | None,
    actor_id: str | None,
    target_user_ids: tuple[str, ...],
    payload: dict[str, Any],
) -> DomainEvent:
    now = clock.now()
    ev = uow.events.append_event(
        event_uid=id_gen.new_id("evt"),
        event_type=event_type,
        occurred_at=now,
        scope_id=scope_id,
        actor_id=actor_id,
        target_user_ids=target_user_ids,
        payload=payload,
    )
    if target_user_ids:
        seen: set[str] = set()
        candidate_uids: list[str] = []
        for uid in target_user_ids:
            if not uid or uid in {"*", "UNASSIGNED"} or uid == actor_id or uid in seen:
                continue
            seen.add(uid)
            candidate_uids.append(uid)
        users_by_id = uow.users.get_by_ids(candidate_uids) if candidate_uids else {}
        eligible_uids = [uid for uid in candidate_uids if uid in users_by_id]

        if eligible_uids:
            notif_payload = dict(payload)
            if (
                event_type.startswith("task.")
                and notif_payload.get("task_id")
                and not notif_payload.get("title")
            ):
                task = uow.tasks.get_task(str(notif_payload["task_id"]))
                if task is not None:
                    notif_payload["title"] = task.title
                    if task.due_at is not None:
                        notif_payload.setdefault("due_at", task.due_at.isoformat())
            elif (
                event_type == "fact.definition_changed"
                and notif_payload.get("fact_id")
                and not notif_payload.get("label")
            ):
                fact = uow.facts.get_fact(str(notif_payload["fact_id"]))
                if fact is not None:
                    notif_payload["label"] = fact.label

            if _build_schedule_notification_copy(event_type, notif_payload) is not None:
                detail = {
                    "event_type": event_type,
                    "scope_id": scope_id,
                    **notif_payload,
                }
                default_loc = uow.admin.get_settings().default_locale
                notifications: list[UserNotification] = []
                for uid in eligible_uids:
                    rec_locale = resolve_user_locale(uow, uid, fallback_locale=default_loc)
                    copy_spec = _build_schedule_notification_copy(event_type, notif_payload, locale=rec_locale)
                    if copy_spec is None:
                        continue
                    ntf_title, ntf_body, action_type, action_target_id = copy_spec
                    notifications.append(
                        UserNotification(
                            notif_id=id_gen.new_id("unot"),
                            user_id=uid,
                            category="schedule",
                            kind=event_type,
                            title=ntf_title,
                            body=ntf_body,
                            detail=detail,
                            action_type=action_type,
                            action_target_id=action_target_id,
                            created_at=now,
                        )
                    )
                if notifications:
                    uow.notifications.create_user_notifications_bulk(notifications)
    return ev


def list_accessible_scope_ids(uow: UnitOfWork, user: User) -> list[str]:
    scopes = uow.scopes.list_scopes_for_user(user.user_id)
    scope_ids = [user.personal_scope_id, *(s.scope_id for s in scopes)]
    # Add SHARED linked scopes for read visibility
    seen = set(scope_ids)
    for s in scopes:
        for link in uow.scopes.list_links(s.scope_id):
            if link.tier == ScopeTier.SHARED:
                peer = link.target_scope_id if link.source_scope_id == s.scope_id else link.source_scope_id
                if peer not in seen:
                    seen.add(peer)
                    scope_ids.append(peer)
    return scope_ids


def get_parent_scope_chain(uow: UnitOfWork, scope_id: str) -> list[str]:
    chain: list[str] = []
    visited: set[str] = {scope_id}
    scope = uow.scopes.get_scope(scope_id)
    cursor = scope.parent_scope_id if scope else None
    while cursor and cursor not in visited:
        visited.add(cursor)
        chain.append(cursor)
        p = uow.scopes.get_scope(cursor)
        cursor = p.parent_scope_id if p else None
    return chain


def require_scope_access(
    uow: UnitOfWork,
    principal: Principal,
    scope_id: str,
    *,
    write: bool,
    require_exists: bool = True,
    not_found_message: str | None = None,
) -> tuple[Scope | None, bool, list[ScopeLink], ScopeMember | None]:
    """Verify scope existence (optional) and privacy/link access for principal."""
    scope: Scope | None = None
    if require_exists:
        scope = uow.scopes.get_scope(scope_id)
        if scope is None:
            raise NotFoundError(not_found_message or t("scope.not_found_plain"))
    actor_member = (
        uow.scopes.get_member(scope_id, principal.user_id) if principal.user_id is not None else None
    )
    is_member = actor_member is not None
    if write:
        ensure_scope_access(principal, scope_id, is_member=is_member, write=True)
        return scope, is_member, [], actor_member
    links = uow.scopes.list_links(scope_id)
    member_scope_ids = member_scope_ids_for_shared_links(uow, principal, is_member=is_member, links=links)
    ensure_scope_access(
        principal,
        scope_id,
        is_member=is_member,
        links=links,
        member_scope_ids=member_scope_ids,
        write=False,
    )
    return scope, is_member, links, actor_member


def load_readable_task(uow: UnitOfWork, principal: Principal, task_id: str) -> TaskCard:
    """Fetch a task by ID and enforce cross-scope read visibility."""
    task = uow.tasks.get_task(task_id)
    if task is None:
        raise NotFoundError(t("task.not_found"))
    if principal.principal_type == "bot":
        ensure_permission(principal, "tasks:read", scope_id=task.scope_id)
    is_member = (
        principal.user_id is not None and uow.scopes.get_member(task.scope_id, principal.user_id) is not None
    )
    links = uow.scopes.list_links(task.scope_id)
    member_scope_ids = member_scope_ids_for_shared_links(uow, principal, is_member=is_member, links=links)
    ensure_task_readable(
        principal, task, is_scope_member=is_member, links=links, member_scope_ids=member_scope_ids
    )
    return task


def resolve_scope_quota_owner_id(
    uow: UnitOfWork,
    scope_id: str,
    *,
    fallback_user_id: str | None = None,
) -> str | None:
    """Resolve the billing/quota owner user_id for a personal or team workspace."""
    if is_personal_scope(scope_id):
        return fallback_user_id or personal_scope_owner(scope_id)
    scope = uow.scopes.get_scope(scope_id)
    members = uow.scopes.list_members(scope_id)
    owner_members = [m for m in members if m.role == "OWNER"]
    if scope is not None and any(m.user_id == scope.liaison_user_id for m in owner_members):
        return scope.liaison_user_id
    if owner_members:
        return owner_members[0].user_id
    if scope is not None:
        return scope.liaison_user_id
    return fallback_user_id


def member_scope_ids_for_shared_links(
    uow: UnitOfWork,
    principal: Principal,
    *,
    is_member: bool,
    links: list[ScopeLink],
) -> set[str] | None:
    """Resolve principal's joined scopes only when checking non-member SHARED link reads."""
    if is_member or not links or not principal.user_id:
        return None
    if not any(link.tier == ScopeTier.SHARED for link in links):
        return None
    return {s.scope_id for s in uow.scopes.list_scopes_for_user(principal.user_id)}


@overload
def normalize_utc_or_aware(dt: datetime, default_tz_dt: datetime) -> datetime: ...


@overload
def normalize_utc_or_aware(dt: None, default_tz_dt: datetime) -> None: ...


def normalize_utc_or_aware(dt: datetime | None, default_tz_dt: datetime) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=default_tz_dt.tzinfo)
    return dt


def count_free_owned_organizations(
    uow: UnitOfWork,
    billing_provider: Any | None,
    user_id: str,
    inst: InstanceSettings,
) -> tuple[int, int]:
    """Return `(free_owned_count, total_owned_count)` without counting active paid organizations."""
    owned_ids = uow.organizations.list_active_owned_org_ids_by_user(user_id)
    total = len(owned_ids)
    if total == 0:
        return 0, 0
    if billing_provider is None:
        return total, total
    batch_fn = getattr(billing_provider, "count_free_organizations", None)
    if callable(batch_fn):
        return int(batch_fn(owned_ids, inst)), total
    free_count = 0
    for oid in owned_ids:
        ent = billing_provider.resolve_entitlement("organization", oid, inst)
        if getattr(ent, "is_default_free", False) or (
            ent.subscription_status == "free" and ent.plan_id in {None, "org_free", "free"}
        ):
            free_count += 1
    return free_count, total
