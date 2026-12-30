"""Pure domain-to-API DTO serializer functions."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from oncue.domain.i18n import get_request_locale, resolve_locale, resolve_site_subtitle
from oncue.domain.models import (
    AdminAuditLog,
    AIQuotaSnapshot,
    ApiToken,
    AttachmentTransferAudit,
    BotAuditLog,
    BotScopeGrant,
    CanonicalFact,
    FederationBridge,
    InstanceSettings,
    InstanceStats,
    Organization,
    OrganizationAuditLog,
    OrganizationInvite,
    OrganizationMember,
    OrganizationScopeTransfer,
    RebalanceTransaction,
    Scope,
    ScopeLink,
    ScopeMember,
    TaskAttachment,
    TaskCard,
    TaskNegotiation,
    User,
    UserNotification,
    UserPreferences,
    WebhookDelivery,
    WebhookSubscription,
)
from oncue.domain.rules.privacy import sanitized_team_a_defer_reason
from oncue.orchestrator.runner import RunRecord


def quota_to_dto(q: AIQuotaSnapshot) -> dict[str, Any]:
    return {
        "owner_type": q.owner_type,
        "owner_id": q.owner_id,
        "plan_id": q.plan_id,
        "plan_name": q.plan_name,
        "daily_limit": q.daily_limit,
        "used_today": q.used_today,
        "remaining_today": q.remaining_today,
        "unlimited_reason": q.unlimited_reason,
    }


def user_to_dto(user: User, prefs: UserPreferences) -> dict[str, Any]:
    return {
        "user_id": user.user_id,
        "username": user.username,
        "email": user.email,
        "display_name": user.display_name,
        "is_instance_admin": user.is_instance_admin,
        "email_verified": user.email_verified_at is not None,
        "email_verified_at": user.email_verified_at.isoformat() if user.email_verified_at else None,
        "personal_scope_id": user.personal_scope_id,
        "preferences": {
            "work_preset": prefs.work_preset.value,
            "work_start_min": prefs.work_start_min,
            "work_end_min": prefs.work_end_min,
            "timezone": prefs.timezone,
            "quiet_start_min": prefs.quiet_start_min,
            "quiet_end_min": prefs.quiet_end_min,
            "cooldown_minutes": prefs.cooldown_minutes,
            "due_soon_minutes": prefs.due_soon_minutes,
            "locale": prefs.locale,
            "search_visibility": prefs.search_visibility,
            "direct_add_policy": prefs.direct_add_policy,
        },
    }


def site_config_to_dto(settings: InstanceSettings) -> dict[str, Any]:
    active_locale = get_request_locale()
    return {
        "site_name": settings.site_name or "OnCue",
        "site_subtitle": resolve_site_subtitle(settings.site_subtitle, locale=active_locale),
        "public_base_url": settings.public_base_url,
        "announcement_banner": settings.announcement_banner,
        "footer_text": settings.footer_text,
        "icp_number": settings.icp_number,
        "icp_url": settings.icp_url,
        "default_timezone": settings.default_timezone or "Asia/Shanghai",
        "default_locale": resolve_locale(settings.default_locale),
    }


def commercial_to_dto(extensions: list[Any], billing_provider: Any | None) -> dict[str, Any]:
    from oncue.domain.commercial import normalize_commercial_capabilities

    if billing_provider is not None and hasattr(billing_provider, "capabilities"):
        raw = billing_provider.capabilities()
        caps = normalize_commercial_capabilities(
            billing_enabled=True,
            subscription_management=bool(getattr(raw, "subscription_management", False)),
            checkout_enabled=bool(getattr(raw, "checkout_enabled", False)),
            quota_enforcement_enabled=bool(getattr(raw, "quota_enforcement_enabled", False)),
        )
    else:
        caps = normalize_commercial_capabilities(billing_enabled=False)
    return {
        "edition": "commercial" if extensions else "community",
        "billing_enabled": caps.billing_enabled,
        "subscription_management": caps.subscription_management,
        "checkout_enabled": caps.checkout_enabled,
        "quota_enforcement_enabled": caps.quota_enforcement_enabled,
        "extensions": [
            {
                "extension_id": ext.extension_id,
                "display_name": ext.display_name,
                "version": ext.version,
                "spi_version": getattr(ext, "spi_version", 0),
                "admin_panels": ext.admin_nav_panels(),
            }
            for ext in extensions
        ],
    }


def admin_settings_to_dto(
    settings: InstanceSettings,
    smtp_configured: bool,
    *,
    llm_configured: bool = False,
    llm_source: str = "none",
    quota_enforcement_enabled: bool = False,
) -> dict[str, Any]:
    return {
        "registration_mode": settings.registration_mode,
        "email_verification_required": settings.email_verification_required,
        "smtp_configured": smtp_configured,
        "smtp_host": settings.smtp_host,
        "smtp_port": settings.smtp_port,
        "smtp_username": settings.smtp_username,
        "has_smtp_password": bool(settings.smtp_password_encrypted),
        "smtp_from": settings.smtp_from,
        "smtp_use_tls": settings.smtp_use_tls,
        "public_base_url": settings.public_base_url,
        "site_name": settings.site_name or "OnCue",
        "site_subtitle": settings.site_subtitle,
        "announcement_banner": settings.announcement_banner,
        "footer_text": settings.footer_text,
        "icp_number": settings.icp_number,
        "icp_url": settings.icp_url,
        "default_timezone": settings.default_timezone or "Asia/Shanghai",
        "default_locale": resolve_locale(settings.default_locale),
        "llm_base_url": settings.llm_base_url,
        "llm_model": settings.llm_model,
        "llm_planning_model": settings.llm_planning_model,
        "llm_negotiation_model": settings.llm_negotiation_model,
        "has_llm_api_key": bool(settings.llm_api_key_encrypted),
        "llm_configured": llm_configured,
        "llm_source": llm_source,
        "allow_user_byok": settings.allow_user_byok,
        "quota_enforcement_enabled": quota_enforcement_enabled,
        "updated_at": settings.updated_at.isoformat() if settings.updated_at else None,
    }


def admin_user_to_dto(user: User) -> dict[str, Any]:
    return {
        "user_id": user.user_id,
        "username": user.username,
        "display_name": user.display_name,
        "email": user.email,
        "is_instance_admin": user.is_instance_admin,
        "is_disabled": user.is_disabled,
        "email_verified": user.email_verified_at is not None,
        "email_verified_at": user.email_verified_at.isoformat() if user.email_verified_at else None,
        "created_at": user.created_at.isoformat() if user.created_at else None,
    }


def admin_stats_to_dto(stats: InstanceStats) -> dict[str, Any]:
    return {
        "total_users": stats.total_users,
        "active_users": stats.active_users,
        "disabled_users": stats.disabled_users,
        "admin_users": stats.admin_users,
        "verified_email_users": stats.verified_email_users,
        "active_sessions": stats.active_sessions,
        "active_admin_sessions": stats.active_admin_sessions,
        "total_scopes": stats.total_scopes,
        "total_tasks": stats.total_tasks,
        "pending_notifications": stats.pending_notifications,
        "db_size_bytes": stats.db_size_bytes,
        "total_attachments": stats.total_attachments,
        "attachment_size_bytes": stats.attachment_size_bytes,
    }


def admin_audit_to_dto(log: AdminAuditLog) -> dict[str, Any]:
    return {
        "log_id": log.log_id,
        "actor_user_id": log.actor_user_id,
        "actor_label": log.actor_label,
        "action": log.action,
        "target_type": log.target_type,
        "target_id": log.target_id,
        "summary": log.summary,
        "meta": log.meta,
        "created_at": log.created_at.isoformat() if log.created_at else None,
    }


def bot_grant_to_dto(g: BotScopeGrant) -> dict[str, Any]:
    return {
        "grant_id": g.grant_id,
        "token_id": g.token_id,
        "scope_id": g.scope_id,
        "status": g.status,
        "permissions": sorted(g.permissions),
        "resource_owner_type": g.resource_owner_type,
        "resource_owner_id": g.resource_owner_id,
        "granted_by": g.granted_by,
        "approved_by": g.approved_by,
        "expires_at": g.expires_at.isoformat() if g.expires_at else None,
        "grant_version": g.grant_version,
        "created_at": g.created_at.isoformat() if g.created_at else None,
        "updated_at": g.updated_at.isoformat() if g.updated_at else None,
        "revoked_at": g.revoked_at.isoformat() if g.revoked_at else None,
    }


def scope_bot_grant_to_dto(g: BotScopeGrant, tok: ApiToken) -> dict[str, Any]:
    return {
        **bot_grant_to_dto(g),
        "token_name": tok.name,
        "token_prefix": tok.token_prefix,
        "bot_kind": tok.bot_kind,
        "organization_id": tok.organization_id,
        "token_revoked_at": tok.revoked_at.isoformat() if tok.revoked_at else None,
        "token_permissions": sorted(tok.permissions),
    }


def bot_audit_to_dto(log: BotAuditLog) -> dict[str, Any]:
    return {
        "log_id": log.log_id,
        "token_id": log.token_id,
        "bot_kind": log.bot_kind,
        "org_id": log.org_id,
        "scope_id": log.scope_id,
        "actor_user_id": log.actor_user_id,
        "action": log.action,
        "target_id": log.target_id,
        "grant_version": log.grant_version,
        "decision": log.decision,
        "summary": log.summary,
        "meta": log.meta,
        "created_at": log.created_at.isoformat() if log.created_at else None,
    }


def token_to_dto(tok: ApiToken, grants: list[BotScopeGrant] | None = None) -> dict[str, Any]:
    data: dict[str, Any] = {
        "token_id": tok.token_id,
        "token_type": tok.token_type,
        "name": tok.name,
        "token_prefix": tok.token_prefix,
        "permissions": sorted(tok.permissions),
        "allowed_scope_ids": sorted(tok.allowed_scope_ids) if tok.allowed_scope_ids is not None else None,
        "bot_kind": tok.bot_kind,
        "organization_id": tok.organization_id,
        "responsible_user_id": tok.responsible_user_id,
        "allow_direct_write": tok.allow_direct_write,
        "grant_version": tok.grant_version,
        "created_at": tok.created_at.isoformat(),
        "expires_at": tok.expires_at.isoformat() if tok.expires_at else None,
        "revoked_at": tok.revoked_at.isoformat() if tok.revoked_at else None,
        "last_used_at": tok.last_used_at.isoformat() if tok.last_used_at else None,
    }
    if grants is not None:
        data["grants"] = [bot_grant_to_dto(g) for g in grants]
    return data


def scope_to_dto(scope: Scope, effective_tier: str | None = None) -> dict[str, Any]:
    return {
        "scope_id": scope.scope_id,
        "name": scope.name,
        "parent_scope_id": scope.parent_scope_id,
        "organization_id": scope.organization_id,
        "liaison_user_id": scope.liaison_user_id,
        "accent_color": scope.accent_color,
        "default_work_preset": scope.default_work_preset.value,
        "default_work_start_min": scope.default_work_start_min,
        "default_work_end_min": scope.default_work_end_min,
        "effective_tier": effective_tier,
        "governance": {
            "mode": scope.governance.mode,
            "allow_subordinate_direct_decline": scope.governance.allow_subordinate_direct_decline,
            "allow_member_assign_others": scope.governance.allow_member_assign_others,
            "allow_subordinate_cancel_superior_task": scope.governance.allow_subordinate_cancel_superior_task,
        },
        "version": scope.version,
        "extensions": scope.extensions,
    }


def organization_to_dto(org: Organization, member: OrganizationMember | None = None) -> dict[str, Any]:
    data: dict[str, Any] = {
        "org_id": org.org_id,
        "name": org.name,
        "slug": org.slug,
        "status": org.status,
        "created_by": org.created_by,
        "archived_at": org.archived_at.isoformat() if org.archived_at else None,
        "created_at": org.created_at.isoformat() if org.created_at else None,
        "updated_at": org.updated_at.isoformat() if org.updated_at else None,
    }
    if member is not None:
        data["my_role"] = member.role
        data["my_status"] = member.status
    return data


def organization_member_to_dto(m: OrganizationMember) -> dict[str, Any]:
    return {
        "org_id": m.org_id,
        "user_id": m.user_id,
        "username": m.username,
        "display_name": m.display_name,
        "role": m.role,
        "status": m.status,
        "joined_at": m.joined_at.isoformat() if m.joined_at else None,
        "updated_at": m.updated_at.isoformat() if m.updated_at else None,
    }


def organization_invite_to_dto(inv: OrganizationInvite) -> dict[str, Any]:
    return {
        "invite_id": inv.invite_id,
        "org_id": inv.org_id,
        "org_name": inv.org_name,
        "target_user_id": inv.target_user_id,
        "target_username": inv.target_username,
        "target_display_name": inv.target_display_name,
        "role": inv.role,
        "invited_by": inv.invited_by,
        "inviter_name": inv.inviter_name,
        "status": inv.status,
        "expires_at": inv.expires_at.isoformat(),
        "decided_at": inv.decided_at.isoformat() if inv.decided_at else None,
        "created_at": inv.created_at.isoformat() if inv.created_at else None,
    }


def organization_transfer_to_dto(tx: OrganizationScopeTransfer) -> dict[str, Any]:
    return {
        "transfer_id": tx.transfer_id,
        "scope_id": tx.scope_id,
        "org_id": tx.org_id,
        "kind": tx.kind,
        "status": tx.status,
        "from_org_id": tx.from_org_id,
        "to_org_id": tx.to_org_id,
        "transfer_existing_attachments": tx.transfer_existing_attachments,
        "attachment_policy": tx.attachment_policy,
        "requested_by": tx.requested_by,
        "approved_by": tx.approved_by,
        "reason": tx.reason,
        "snapshot": tx.snapshot,
        "expires_at": tx.expires_at.isoformat(),
        "effective_at": tx.effective_at.isoformat() if tx.effective_at else None,
        "created_at": tx.created_at.isoformat() if tx.created_at else None,
        "updated_at": tx.updated_at.isoformat() if tx.updated_at else None,
    }


def organization_audit_to_dto(log: OrganizationAuditLog) -> dict[str, Any]:
    return {
        "log_id": log.log_id,
        "org_id": log.org_id,
        "actor_user_id": log.actor_user_id,
        "actor_label": log.actor_label,
        "action": log.action,
        "target_type": log.target_type,
        "target_id": log.target_id,
        "summary": log.summary,
        "meta": log.meta,
        "created_at": log.created_at.isoformat() if log.created_at else None,
    }


def member_to_dto(m: ScopeMember) -> dict[str, Any]:
    return {
        "scope_id": m.scope_id,
        "user_id": m.user_id,
        "username": m.username,
        "display_name": m.display_name,
        "unique_aliases": m.unique_aliases,
        "status": m.status.value,
        "role": m.role,
    }


def link_to_dto(lk: ScopeLink) -> dict[str, Any]:
    return {
        "source_scope_id": lk.source_scope_id,
        "target_scope_id": lk.target_scope_id,
        "tier": lk.tier.value,
    }


def fact_to_dto(f: CanonicalFact, reference_count: int | None = None) -> dict[str, Any]:
    data: dict[str, Any] = {
        "fact_id": f.fact_id,
        "scope_id": f.scope_id,
        "label": f.label,
        "definition": f.definition,
        "value": f.value,
        "version": f.version,
        "semantic_version": f.semantic_version,
        "extensions": f.extensions,
        "updated_at": f.updated_at.isoformat() if f.updated_at else None,
    }
    if reference_count is not None:
        data["reference_count"] = reference_count
    return data


def task_to_dto(
    t: TaskCard,
    *,
    facts_by_id: dict[str, CanonicalFact] | None = None,
    permissions: dict[str, Any] | None = None,
) -> dict[str, Any]:
    linked_facts: list[dict[str, Any]] = []
    if facts_by_id is not None:
        for fid in t.fact_refs:
            f = facts_by_id.get(fid)
            if f is not None:
                ack_ver = t.fact_ack_versions.get(fid, 0)
                linked_facts.append(
                    {
                        "fact_id": f.fact_id,
                        "label": f.label,
                        "definition": f.definition,
                        "value": f.value,
                        "version": f.version,
                        "semantic_version": f.semantic_version,
                        "recently_updated": f.version > 1,
                        "semantic_change_pending": f.semantic_version > ack_ver,
                    }
                )
    return {
        "task_id": t.task_id,
        "scope_id": t.scope_id,
        "creator_id": t.creator_id,
        "assignee_id": t.assignee_id,
        "pending_handoff_to": t.pending_handoff_to,
        "state": t.state.value,
        "title": t.title,
        "checklist": t.checklist,
        "deliverable": t.deliverable,
        "due_at": t.due_at.isoformat() if t.due_at else None,
        "duration_minutes": t.duration_minutes,
        "time_mode": t.time_mode.value,
        "flex_window_end": t.flex_window_end.isoformat() if t.flex_window_end else None,
        "rigidity": t.rigidity.value,
        "depends_on": t.depends_on,
        "fact_refs": t.fact_refs,
        "fact_ack_versions": t.fact_ack_versions,
        "linked_facts": linked_facts,
        "missing_slots": [
            {
                "slot_id": s.slot_id,
                "label": s.label,
                "requested": s.requested,
                "requested_at": s.requested_at.isoformat() if s.requested_at else None,
            }
            for s in t.missing_slots
        ],
        "locked_fields": sorted(t.locked_fields),
        "pending_diff": [{"field_name": d.field_name, "before": d.before, "after": d.after} for d in t.pending_diff],
        "source_spans": [
            {
                "span_id": sp.span_id,
                "start_char": sp.start_char,
                "end_char": sp.end_char,
                "excerpt": sp.excerpt,
                "speaker": sp.speaker,
            }
            for sp in t.source_spans
        ],
        "source_text": t.source_text,
        "contract_bridge_id": t.contract_bridge_id,
        "upstream_cancelled": t.upstream_cancelled,
        "external_refs": t.external_refs,
        "extensions": t.extensions,
        "version": t.version,
        "created_at": t.created_at.isoformat() if t.created_at else None,
        "updated_at": t.updated_at.isoformat() if t.updated_at else None,
        **({"permissions": permissions} if permissions is not None else {}),
    }


def task_negotiation_to_dto(
    n: TaskNegotiation,
    *,
    task_title: str | None = None,
    task_state: str | None = None,
    task_due_at: datetime | None = None,
    task_duration_minutes: int | None = None,
    task_time_mode: str | None = None,
    task_deliverable: str | None = None,
    task_checklist: list[str] | None = None,
    task_flex_window_end: datetime | None = None,
    initiator_name: str | None = None,
    recipient_name: str | None = None,
    suggested_assignee_name: str | None = None,
) -> dict[str, Any]:
    return {
        "negotiation_id": n.negotiation_id,
        "task_id": n.task_id,
        "scope_id": n.scope_id,
        "initiator_id": n.initiator_id,
        "initiator_name": initiator_name or n.initiator_id,
        "recipient_id": n.recipient_id,
        "recipient_name": recipient_name or n.recipient_id,
        "kind": n.kind,
        "status": n.status,
        "stance": n.stance,
        "raw_message": n.raw_message,
        "summary_for_recipient": n.summary_for_recipient,
        "proposed_changes": n.proposed_changes,
        "impact_summary": n.impact_summary,
        "parse_source": n.parse_source,
        "leader_decision": n.leader_decision,
        "leader_reply": n.leader_reply,
        "decided_by": n.decided_by,
        "decided_at": n.decided_at.isoformat() if n.decided_at else None,
        "task_title": task_title,
        "task_state": task_state,
        "task_due_at": task_due_at.isoformat() if task_due_at else None,
        "task_duration_minutes": task_duration_minutes,
        "task_time_mode": task_time_mode,
        "task_deliverable": task_deliverable,
        "task_checklist": list(task_checklist) if task_checklist is not None else [],
        "task_flex_window_end": task_flex_window_end.isoformat() if task_flex_window_end else None,
        "suggested_assignee_name": suggested_assignee_name,
        "created_at": n.created_at.isoformat() if n.created_at else None,
        "updated_at": n.updated_at.isoformat() if n.updated_at else None,
    }


def rebalance_to_dto(
    tx: RebalanceTransaction,
    *,
    viewer_role: Literal["mediator", "team_a_creator", "team_b_initiator"] = "mediator",
    team_a_task: TaskCard | None = None,
) -> dict[str, Any]:
    if viewer_role == "team_a_creator":
        # Strictly NEVER expose Team B identity, scope, or title to Team A!
        return {
            "rebalance_id": tx.rebalance_id,
            "viewer_role": "team_a_creator",
            "user_id": tx.user_id,
            "team_a_task_id": tx.team_a_task_id,
            "team_a_task_title": team_a_task.title if team_a_task else None,
            "proposed_new_start_at": tx.proposed_new_start_at.isoformat(),
            "proposed_new_end_at": tx.proposed_new_end_at.isoformat(),
            "slack_summary": tx.slack_summary,
            "sanitized_reason": sanitized_team_a_defer_reason(
                tx.proposed_new_start_at.strftime("%m/%d %H:%M"),
                tx.slack_summary,
            ),
            "status": tx.status.value,
            "attempt_count": tx.attempt_count,
            "version": tx.version,
        }

    if viewer_role == "team_b_initiator":
        # Strictly NEVER expose Team A task title, scope, due_at, or mediator calendar slack to Team B initiator!
        return {
            "rebalance_id": tx.rebalance_id,
            "viewer_role": "team_b_initiator",
            "user_id": tx.user_id,
            "team_b_scope_id": tx.team_b_scope_id,
            "team_b_title": tx.team_b_title,
            "team_b_checklist": tx.team_b_checklist,
            "team_b_start_at": tx.team_b_start_at.isoformat(),
            "team_b_duration_minutes": tx.team_b_duration_minutes,
            "status": tx.status.value,
            "attempt_count": tx.attempt_count,
            "version": tx.version,
        }

    return {
        "rebalance_id": tx.rebalance_id,
        "viewer_role": "mediator",
        "user_id": tx.user_id,
        "team_a_task_id": tx.team_a_task_id,
        "team_a_task_title": team_a_task.title if team_a_task else None,
        "team_a_scope_id": team_a_task.scope_id if team_a_task else None,
        "team_a_due_at": team_a_task.due_at.isoformat() if team_a_task and team_a_task.due_at else None,
        "team_b_scope_id": tx.team_b_scope_id,
        "team_b_title": tx.team_b_title,
        "team_b_checklist": tx.team_b_checklist,
        "team_b_start_at": tx.team_b_start_at.isoformat(),
        "team_b_duration_minutes": tx.team_b_duration_minutes,
        "proposed_new_start_at": tx.proposed_new_start_at.isoformat(),
        "proposed_new_end_at": tx.proposed_new_end_at.isoformat(),
        "slack_summary": tx.slack_summary,
        "status": tx.status.value,
        "attempt_count": tx.attempt_count,
        "last_rejection_reason": tx.last_rejection_reason,
        "version": tx.version,
    }


def run_to_dto(rec: RunRecord) -> dict[str, Any]:
    return {
        "run_id": rec.run_id,
        "graph_name": rec.graph_name,
        "scope_id": rec.scope_id,
        "status": rec.status,
        "stage": rec.stage,
        "initiator_principal_type": rec.initiator_principal_type,
        "initiator_bot_kind": rec.initiator_bot_kind,
        "draft_hash": rec.draft_hash,
        "interrupt_payload": rec.interrupt_payload,
        "result": rec.result,
        "error_code": rec.error_code,
        "error_detail": rec.error_detail,
    }


def webhook_to_dto(sub: WebhookSubscription) -> dict[str, Any]:
    return {
        "webhook_id": sub.webhook_id,
        "scope_id": sub.scope_id,
        "url": sub.url,
        "events": sub.events,
        "active": sub.active,
        "created_by": sub.created_by,
        "created_at": sub.created_at.isoformat() if sub.created_at else None,
    }


def delivery_to_dto(d: WebhookDelivery) -> dict[str, Any]:
    return {
        "delivery_id": d.delivery_id,
        "webhook_id": d.webhook_id,
        "event_id": d.event_id,
        "event_uid": d.event_uid,
        "status": d.status,
        "attempt_count": d.attempt_count,
        "next_retry_at": d.next_retry_at.isoformat() if d.next_retry_at else None,
        "last_status_code": d.last_status_code,
        "last_error": d.last_error,
        "updated_at": d.updated_at.isoformat(),
    }


def bridge_to_dto(b: FederationBridge) -> dict[str, Any]:
    return {
        "bridge_id": b.bridge_id,
        "scope_id": b.scope_id,
        "contract_task_id": b.contract_task_id,
        "peer_endpoint_url": b.peer_endpoint_url,
        "status": b.status,
        "created_at": b.created_at.isoformat() if b.created_at else None,
    }


def user_notification_to_dto(n: UserNotification) -> dict[str, Any]:
    return {
        "notif_id": n.notif_id,
        "category": n.category,
        "kind": n.kind,
        "title": n.title,
        "body": n.body,
        "detail": n.detail,
        "action_type": n.action_type,
        "action_target_id": n.action_target_id,
        "read": n.read_at is not None,
        "read_at": n.read_at.isoformat() if n.read_at else None,
        "created_at": n.created_at.isoformat() if n.created_at else None,
    }


def attachment_to_dto(att: TaskAttachment) -> dict[str, Any]:
    return {
        "attachment_id": att.attachment_id,
        "task_id": att.task_id,
        "scope_id": att.scope_id,
        "uploader_id": att.uploader_id,
        "resource_owner_type": att.resource_owner_type,
        "resource_owner_id": att.resource_owner_id,
        "filename": att.filename,
        "content_type": att.content_type,
        "size_bytes": att.size_bytes,
        "sha256": att.sha256,
        "storage_backend": att.storage_backend,
        "download_url": f"/api/v1/attachments/{att.attachment_id}/download",
        "created_at": att.created_at.isoformat() if att.created_at else None,
    }


def attachment_transfer_audit_to_dto(a: AttachmentTransferAudit) -> dict[str, Any]:
    return {
        "transfer_audit_id": a.transfer_audit_id,
        "attachment_id": a.attachment_id,
        "scope_id": a.scope_id,
        "from_owner_type": a.from_owner_type,
        "from_owner_id": a.from_owner_id,
        "to_owner_type": a.to_owner_type,
        "to_owner_id": a.to_owner_id,
        "actor_user_id": a.actor_user_id,
        "reason": a.reason,
        "created_at": a.created_at.isoformat() if a.created_at else None,
    }
