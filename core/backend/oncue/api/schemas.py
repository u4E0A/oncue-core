"""Pydantic request/response schemas and domain-to-API DTO mappers."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from oncue.domain.models import (
    AdminAuditLog,
    AIQuotaSnapshot,
    ApiToken,
    CanonicalFact,
    FederationBridge,
    InstanceSettings,
    InstanceStats,
    NotificationCategory,
    PlanTier,
    RebalanceTransaction,
    RegistrationMode,
    Rigidity,
    Scope,
    ScopeGovernanceMode,
    ScopeLink,
    ScopeMember,
    ScopeRole,
    ScopeTier,
    TaskAction,
    TaskAttachment,
    TaskCard,
    TaskNegotiation,
    TaskNegotiationLeaderDecision,
    TaskNegotiationParseSource,
    TaskNegotiationStance,
    TimeMode,
    User,
    UserNotification,
    UserPreferences,
    WebhookDelivery,
    WebhookSubscription,
    WorkPreset,
)
from oncue.domain.ports import UnitOfWork
from oncue.domain.rules.governance import compute_task_permissions
from oncue.orchestrator.runner import RunRecord


class RegisterRequest(BaseModel):
    username: str | None = Field(default=None, max_length=32)
    display_name: str = Field(min_length=1, max_length=40)
    password: str = Field(min_length=6, max_length=128)
    confirm_password: str | None = None
    email: str | None = None
    timezone: str | None = None
    invite_code: str | None = None


class LoginRequest(BaseModel):
    username_or_email: str
    password: str
    invite_code: str | None = None


class ProfileUpdateRequest(BaseModel):
    username: str | None = None
    display_name: str | None = None
    email: str | None = None
    clear_email: bool = False


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str = Field(min_length=6, max_length=128)
    revoke_other_sessions: bool = True


class LogoutAllRequest(BaseModel):
    keep_current: bool = True


class PreferencesPatchRequest(BaseModel):
    display_name: str | None = None
    work_preset: WorkPreset | None = None
    work_start_min: int | None = None
    work_end_min: int | None = None
    timezone: str | None = None
    quiet_start_min: int | None = None
    quiet_end_min: int | None = None
    clear_quiet_hours: bool = False
    cooldown_minutes: int | None = None
    due_soon_minutes: int | None = Field(default=None, ge=0, le=1440)


class LLMConfigPutRequest(BaseModel):
    base_url: str
    model: str
    api_key: str = ""
    planning_model: str | None = None
    negotiation_model: str | None = None


class LLMModelsFetchRequest(BaseModel):
    base_url: str = ""
    api_key: str = ""


class LLMTestRequest(BaseModel):
    base_url: str = ""
    api_key: str = ""
    model: str = ""
    role: Literal["extraction", "planning", "negotiation"] = "extraction"


class CreateTokenRequest(BaseModel):
    token_type: Literal["pat", "bot"] = "pat"
    name: str = Field(min_length=1, max_length=60)
    permissions: list[str]
    allowed_scope_ids: list[str] | None = None
    expires_days: int | None = Field(default=None, ge=1, le=3650)


class CreateScopeRequest(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    scope_id: str | None = None
    parent_scope_id: str | None = None
    accent_color: str = "#4F46E5"
    default_work_preset: WorkPreset = WorkPreset.STANDARD_9_18


class UpdateScopeRequest(BaseModel):
    name: str | None = None
    liaison_user_id: str | None = None
    accent_color: str | None = None
    default_work_preset: WorkPreset | None = None
    governance_mode: ScopeGovernanceMode | None = None
    allow_subordinate_direct_decline: bool | None = None
    allow_member_assign_others: bool | None = None
    allow_subordinate_cancel_superior_task: bool | None = None


class UpdateMemberRoleRequest(BaseModel):
    role: ScopeRole


class CreateShadowMemberRequest(BaseModel):
    display_name: str = Field(min_length=1, max_length=40)
    unique_aliases: list[str] = Field(default_factory=list)


class AddRegisteredMemberRequest(BaseModel):
    target_username: str | None = None
    target_user_id: str | None = None
    unique_aliases: list[str] = Field(default_factory=list)
    claim_shadow_user_id: str | None = None


class VerifyEmailRequest(BaseModel):
    token: str = Field(min_length=4, max_length=256)


class ResendVerificationRequest(BaseModel):
    username_or_email: str = Field(min_length=1, max_length=120)


class ForgotPasswordRequest(BaseModel):
    username_or_email: str = Field(min_length=1, max_length=120)


class ResetPasswordRequest(BaseModel):
    token: str = Field(min_length=4, max_length=256)
    new_password: str = Field(min_length=6, max_length=128)


class AdminStepUpRequest(BaseModel):
    password: str = Field(min_length=1, max_length=128)


class AdminSettingsPatchRequest(BaseModel):
    registration_mode: RegistrationMode | None = None
    email_verification_required: bool | None = None
    smtp_host: str | None = None
    smtp_port: int | None = None
    smtp_username: str | None = None
    smtp_password: str | None = None
    clear_smtp_password: bool = False
    smtp_from: str | None = None
    smtp_use_tls: bool | None = None
    public_base_url: str | None = None
    site_name: str | None = None
    site_subtitle: str | None = None
    announcement_banner: str | None = None
    footer_text: str | None = None
    icp_number: str | None = None
    icp_url: str | None = None
    default_timezone: str | None = None
    notify_users_on_banner: bool = False
    llm_base_url: str | None = None
    llm_model: str | None = None
    llm_planning_model: str | None = None
    llm_negotiation_model: str | None = None
    llm_api_key: str | None = None
    clear_llm_api_key: bool = False
    allow_user_byok: bool | None = None
    free_daily_ai_limit: int | None = None
    pro_daily_ai_limit: int | None = None


class AdminTestSmtpRequest(BaseModel):
    to_email: str = Field(min_length=3, max_length=160)
    smtp_host: str | None = None
    smtp_port: int | None = None
    smtp_username: str | None = None
    smtp_password: str | None = None
    clear_smtp_password: bool = False
    smtp_from: str | None = None
    smtp_use_tls: bool | None = None


class AdminUserPatchRequest(BaseModel):
    is_disabled: bool | None = None
    is_instance_admin: bool | None = None
    email_verified: bool | None = None
    plan_tier: PlanTier | None = None


class AdminResetPasswordRequest(BaseModel):
    new_password: str = Field(min_length=6, max_length=128)


class AdminPromptUpdateRequest(BaseModel):
    content: str = Field(min_length=1, max_length=16000)
    change_note: str = Field(default="", max_length=200)


class AdminPromptRollbackRequest(BaseModel):
    version: int | None = Field(default=None, ge=0)


class AdminBroadcastNotificationRequest(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    body: str = Field(default="", max_length=1000)
    category: NotificationCategory = "platform"


class NotificationMarkAllReadRequest(BaseModel):
    category: NotificationCategory | None = None


class CreateInviteRequest(BaseModel):
    shadow_user_id: str | None = None
    expires_days: int = Field(default=7, ge=1, le=90)


class CreateScopeLinkRequest(BaseModel):
    target_scope_id: str
    tier: ScopeTier


class CreateTaskRequest(BaseModel):
    title: str = Field(min_length=1, max_length=30)
    checklist: list[str] = Field(default_factory=list, max_length=3)
    deliverable: str | None = Field(default=None, max_length=500)
    assignee_id: str | None = None
    due_at: datetime | None = None
    duration_minutes: int = Field(default=60, ge=1, le=1440)
    time_mode: TimeMode = TimeMode.TBD
    flex_window_end: datetime | None = None
    rigidity: Rigidity = Rigidity.NEGOTIABLE
    depends_on: list[str] = Field(default_factory=list, max_length=50)
    fact_refs: list[str] = Field(default_factory=list, max_length=50)
    missing_slots: list[str] = Field(default_factory=list, max_length=2)
    source_text: str | None = Field(default=None, max_length=4000)
    external_refs: dict[str, str] = Field(default_factory=dict)
    extensions: dict[str, dict[str, Any]] = Field(default_factory=dict)
    mark_conflict_on_hard_lock: bool = False


class UpdateTaskRequest(BaseModel):
    expected_version: int | None = None
    title: str | None = Field(default=None, max_length=60)
    checklist: list[str] | None = Field(default=None, max_length=3)
    deliverable: str | None = Field(default=None, max_length=500)
    clear_deliverable: bool = False
    due_at: datetime | None = None
    clear_due_at: bool = False
    duration_minutes: int | None = None
    time_mode: TimeMode | None = None
    flex_window_end: datetime | None = None
    depends_on: list[str] | None = Field(default=None, max_length=50)
    fact_refs: list[str] | None = Field(default=None, max_length=50)
    unlock_fields: list[str] | None = None
    extensions: dict[str, dict[str, Any]] | None = None
    external_refs: dict[str, str] | None = None
    assignee_id: str | None = None


class ParseTaskNegotiationRequest(BaseModel):
    message: str = Field(min_length=1, max_length=800)


class SubmitTaskNegotiationRequest(BaseModel):
    raw_message: str = Field(default="", max_length=800)
    stance: TaskNegotiationStance | None = None
    summary_for_recipient: str | None = Field(default=None, max_length=240)
    proposed_changes: dict[str, Any] = Field(default_factory=dict)
    parse_source: TaskNegotiationParseSource = "manual"


class ResolveTaskNegotiationRequest(BaseModel):
    decision: TaskNegotiationLeaderDecision
    reply: str = Field(default="", max_length=400)
    assignee_id: str | None = None
    due_at: datetime | None = None
    duration_minutes: int | None = Field(default=None, ge=15, le=480)
    time_mode: TimeMode | None = None
    deliverable: str | None = None
    checklist: list[str] | None = Field(default=None, max_length=3)


class AIScopeSuggestionsRequest(BaseModel):
    assignee_id: str | None = None
    hint: str = Field(default="", max_length=200)


class TaskActionRequest(BaseModel):
    action: TaskAction
    payload: dict[str, Any] = Field(default_factory=dict)
    expected_version: int | None = None


class RipplePreviewRequest(BaseModel):
    proposed_due_at: datetime
    proposed_duration_minutes: int | None = None


class CreateFactRequest(BaseModel):
    label: str = Field(min_length=1, max_length=40)
    definition: str = Field(min_length=1, max_length=240)
    value: str = Field(min_length=1, max_length=4000)
    fact_id: str | None = Field(default=None, max_length=64)
    extensions: dict[str, dict[str, Any]] = Field(default_factory=dict)


class UpdateFactRequest(BaseModel):
    update_mode: Literal["value_only", "semantic_definition"]
    value: str | None = Field(default=None, max_length=4000)
    definition: str | None = Field(default=None, max_length=240)
    label: str | None = Field(default=None, max_length=40)
    expected_version: int | None = None


class PerspectivePayload(BaseModel):
    speaker_id: str | None = None
    addressee_id: str | None = None
    input_mode: Literal["self_composer", "im_dm", "pasted_dm_to_me", "pasted_dm_from_me", "group_chat"] = (
        "self_composer"
    )


class IngestRequest(BaseModel):
    raw_text: str = Field(min_length=1, max_length=200000)
    mode: Literal["auto", "parse", "plan", "batch"] = "auto"
    perspective_meta: PerspectivePayload = Field(default_factory=PerspectivePayload)


class ResumeRunRequest(BaseModel):
    resume: dict[str, Any] = Field(default_factory=dict)


class InitiateRebalanceRequest(BaseModel):
    target_user_id: str
    team_b_scope_id: str
    team_b_title: str = Field(min_length=1, max_length=30)
    team_b_checklist: list[str] = Field(default_factory=list, max_length=3)
    team_b_start_at: datetime
    team_b_duration_minutes: int = Field(default=60, ge=15, le=480)


class RebalanceDecideRequest(BaseModel):
    decision: Literal["defer", "handoff", "decline"]
    handoff_to_user_id: str | None = None
    reason: str | None = Field(default=None, max_length=400)


class RebalanceTeamARespondRequest(BaseModel):
    decision: Literal["approve", "reject"]
    reason: str | None = Field(default=None, max_length=400)


class CreateWebhookRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2048)
    events: list[str] = Field(default_factory=lambda: ["*"], max_length=50)
    scope_id: str | None = None


class CreateBridgeRequest(BaseModel):
    contract_title: str = Field(min_length=1, max_length=30)
    due_at: datetime | None = None
    deliverable: str | None = Field(default=None, max_length=500)
    peer_endpoint_url: str | None = Field(default=None, max_length=2048)


class ExternalSlotInput(BaseModel):
    external_event_id: str = Field(min_length=1, max_length=128)
    start_at: datetime
    end_at: datetime
    default_rigidity: Rigidity = Rigidity.HARD_LOCK


class SyncExternalBlocksRequest(BaseModel):
    source_calendar_id: str = Field(min_length=1, max_length=128)
    slots: list[ExternalSlotInput] = Field(default_factory=list, max_length=500)


def quota_to_dto(q: AIQuotaSnapshot) -> dict[str, Any]:
    return {
        "plan_tier": q.plan_tier,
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
        "plan_tier": user.plan_tier,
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
        },
    }


def site_config_to_dto(settings: InstanceSettings) -> dict[str, Any]:
    return {
        "site_name": settings.site_name or "OnCue",
        "site_subtitle": settings.site_subtitle,
        "public_base_url": settings.public_base_url,
        "announcement_banner": settings.announcement_banner,
        "footer_text": settings.footer_text,
        "icp_number": settings.icp_number,
        "icp_url": settings.icp_url,
        "default_timezone": settings.default_timezone or "Asia/Shanghai",
    }


def commercial_to_dto(extensions: list[Any], billing_provider: Any | None) -> dict[str, Any]:
    return {
        "edition": "commercial" if extensions else "community",
        "billing_enabled": billing_provider is not None,
        "extensions": [
            {
                "extension_id": ext.extension_id,
                "display_name": ext.display_name,
                "version": ext.version,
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
        "llm_base_url": settings.llm_base_url,
        "llm_model": settings.llm_model,
        "llm_planning_model": settings.llm_planning_model,
        "llm_negotiation_model": settings.llm_negotiation_model,
        "has_llm_api_key": bool(settings.llm_api_key_encrypted),
        "llm_configured": llm_configured,
        "llm_source": llm_source,
        "allow_user_byok": settings.allow_user_byok,
        "quota_enforcement_enabled": quota_enforcement_enabled,
        "free_daily_ai_limit": settings.free_daily_ai_limit,
        "pro_daily_ai_limit": settings.pro_daily_ai_limit,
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
        "plan_tier": user.plan_tier,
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


def token_to_dto(tok: ApiToken) -> dict[str, Any]:
    return {
        "token_id": tok.token_id,
        "token_type": tok.token_type,
        "name": tok.name,
        "token_prefix": tok.token_prefix,
        "permissions": sorted(tok.permissions),
        "allowed_scope_ids": sorted(tok.allowed_scope_ids) if tok.allowed_scope_ids is not None else None,
        "created_at": tok.created_at.isoformat(),
        "expires_at": tok.expires_at.isoformat() if tok.expires_at else None,
        "revoked_at": tok.revoked_at.isoformat() if tok.revoked_at else None,
        "last_used_at": tok.last_used_at.isoformat() if tok.last_used_at else None,
    }


def scope_to_dto(scope: Scope, effective_tier: str | None = None) -> dict[str, Any]:
    return {
        "scope_id": scope.scope_id,
        "name": scope.name,
        "parent_scope_id": scope.parent_scope_id,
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


def build_task_dtos(
    uow: UnitOfWork,
    *,
    actor_user_id: str | None,
    tasks: list[TaskCard],
    facts_by_id: dict[str, CanonicalFact] | None = None,
) -> list[dict[str, Any]]:
    """Serialize TaskCards with cached per-scope governance permission flags."""
    if not tasks:
        return []
    if not actor_user_id:
        return [task_to_dto(t, facts_by_id=facts_by_id) for t in tasks]

    scope_cache: dict[str, Scope | None] = {}
    members_cache: dict[str, dict[str, ScopeMember]] = {}
    out: list[dict[str, Any]] = []
    for t in tasks:
        if t.scope_id not in scope_cache:
            scope_cache[t.scope_id] = uow.scopes.get_scope(t.scope_id)
            members_cache[t.scope_id] = {m.user_id: m for m in uow.scopes.list_members(t.scope_id)}
        perms = compute_task_permissions(
            scope=scope_cache[t.scope_id],
            actor_user_id=actor_user_id,
            task=t,
            members_by_user=members_cache[t.scope_id],
        )
        out.append(task_to_dto(t, facts_by_id=facts_by_id, permissions=perms))
    return out


def task_negotiation_to_dto(
    n: TaskNegotiation,
    *,
    task_title: str | None = None,
    task_state: str | None = None,
    task_due_at: datetime | None = None,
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
        "suggested_assignee_name": suggested_assignee_name,
        "created_at": n.created_at.isoformat() if n.created_at else None,
        "updated_at": n.updated_at.isoformat() if n.updated_at else None,
    }


def enrich_negotiations_dtos(uow: UnitOfWork, items: list[TaskNegotiation]) -> list[dict[str, Any]]:
    if not items:
        return []
    task_cache: dict[str, TaskCard | None] = {}
    members_cache: dict[str, dict[str, str]] = {}
    out: list[dict[str, Any]] = []
    for n in items:
        if n.task_id not in task_cache:
            task_cache[n.task_id] = uow.tasks.get_task(n.task_id)
        if n.scope_id not in members_cache:
            members_cache[n.scope_id] = {m.user_id: m.display_name for m in uow.scopes.list_members(n.scope_id)}
        names = members_cache[n.scope_id]
        t = task_cache[n.task_id]
        suggested_id = n.proposed_changes.get("suggested_assignee_id")
        suggested_name: str | None = None
        if isinstance(suggested_id, str) and suggested_id:
            suggested_name = "未指定" if suggested_id == "UNASSIGNED" else names.get(suggested_id, suggested_id)
        out.append(
            task_negotiation_to_dto(
                n,
                task_title=t.title if t else None,
                task_state=t.state.value if t else None,
                task_due_at=t.due_at if t else None,
                initiator_name=names.get(n.initiator_id),
                recipient_name=names.get(n.recipient_id),
                suggested_assignee_name=suggested_name,
            )
        )
    return out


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
            "sanitized_reason": (
                f"因临时日程冲突，申请顺延至 {tx.proposed_new_start_at.strftime('%m/%d %H:%M')}"
                f"（{tx.slack_summary}）。"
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
        "filename": att.filename,
        "content_type": att.content_type,
        "size_bytes": att.size_bytes,
        "sha256": att.sha256,
        "storage_backend": att.storage_backend,
        "download_url": f"/api/v1/attachments/{att.attachment_id}/download",
        "created_at": att.created_at.isoformat() if att.created_at else None,
    }
