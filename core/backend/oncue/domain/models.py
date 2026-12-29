"""Canonical domain schemas, enumerations, and value objects."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from enum import StrEnum
from typing import Any, Literal


class TaskState(StrEnum):
    PENDING_CONFIRM = "PENDING_CONFIRM"
    WAITING = "WAITING"
    READY = "READY"
    CONFLICT = "CONFLICT"
    DONE = "DONE"
    CANCELLED_NOTICE = "CANCELLED_NOTICE"


class TaskAction(StrEnum):
    ACCEPT = "accept"
    DECLINE = "decline"
    REQUEST_RESCHEDULE = "request_reschedule"
    COMPLETE = "complete"
    UNDO_COMPLETE = "undo_complete"
    HANDOFF = "handoff"
    COMPLETE_AND_RELAY = "complete_and_relay"
    TOGGLE_RIGIDITY = "toggle_rigidity"
    CANCEL = "cancel"
    ACK_CANCEL = "ack_cancel"
    FILL_SLOT = "fill_slot"
    REQUEST_SLOT_FILL = "request_slot_fill"


class ScopeTier(StrEnum):
    SHARED = "SHARED"
    SCOPED = "SCOPED"
    FEDERATED = "FEDERATED"


class Rigidity(StrEnum):
    HARD_LOCK = "HARD_LOCK"
    NEGOTIABLE = "NEGOTIABLE"


class TimeMode(StrEnum):
    EXACT = "EXACT"
    FLEXIBLE = "FLEXIBLE"
    TBD = "TBD"


class TimeAnchor(StrEnum):
    WORK_START = "WORK_START"
    NOON = "NOON"
    WORK_END = "WORK_END"
    EVENING = "EVENING"


class WorkPreset(StrEnum):
    STANDARD_9_18 = "STANDARD_9_18"
    DEV_10_20 = "DEV_10_20"
    CUSTOM = "CUSTOM"


class MemberStatus(StrEnum):
    ACTIVE = "ACTIVE"
    SHADOW = "SHADOW"


class RebalanceStatus(StrEnum):
    PENDING_USER = "PENDING_USER"
    AWAITING_TEAM_A = "AWAITING_TEAM_A"
    COMPLETED_DEFER = "COMPLETED_DEFER"
    COMPLETED_HANDOFF = "COMPLETED_HANDOFF"
    DECLINED = "DECLINED"
    WITHDRAWN = "WITHDRAWN"


SUBSTANTIVE_FIELDS: frozenset[str] = frozenset(
    {"title", "checklist", "deliverable", "due_at", "duration_minutes", "depends_on"}
)

MAX_TITLE_CHARS = 15
MAX_TITLE_VISUAL_UNITS = 30
MAX_CHECKLIST_ITEMS = 3
MAX_CHECKLIST_ITEM_CHARS = 25
MAX_CHECKLIST_ITEM_VISUAL_UNITS = 50
MAX_MISSING_SLOTS = 2
MAX_TASK_DURATION_MINUTES = 24 * 60
MAX_EXTENSIONS_BYTES = 16384
UNDO_GRACE_SECONDS = 5
DEFAULT_COOLDOWN_MINUTES = 240
DEFAULT_DUE_SOON_MINUTES = 120
BATCH_THRESHOLD_CHARS = 2000

AssigneeRelation = Literal[
    "self",
    "addressee",
    "delegated_member",
    "outsider",
    "ambiguous",
    "unspecified",
]
PromptKey = Literal[
    "ingest_extract",
    "ingest_archive_plan",
    "planner_generate",
    "planner_fix",
    "negotiation_options",
    "task_negotiation_parse",
    "task_negotiation_suggest",
    "task_assign_suggest",
]


SubjectType = Literal["user", "organization"]
SearchVisibility = Literal["public", "exact_username", "shared_scope_only", "hidden"]
DirectAddPolicy = Literal["anyone", "shared_scope_only", "confirm_always", "self_join_only"]
BotKind = Literal["personal", "workspace", "organization"]
InviteKind = Literal["link", "targeted"]
InviteStatus = Literal["pending", "accepted", "declined", "revoked", "expired"]
OrgRole = Literal["OWNER", "ADMIN", "MEMBER"]
OrgStatus = Literal["active", "archived"]
OrgMemberStatus = Literal["active", "suspended"]
TransferKind = Literal["adopt", "detach"]
TransferStatus = Literal["pending", "approved", "rejected", "cancelled", "expired"]
BotGrantStatus = Literal["pending", "active", "paused", "revoked"]


@dataclass(frozen=True, slots=True)
class BotScopeGrant:
    grant_id: str
    token_id: str
    scope_id: str
    status: BotGrantStatus
    permissions: frozenset[str]
    resource_owner_type: SubjectType
    resource_owner_id: str
    granted_by: str
    approved_by: str | None = None
    expires_at: datetime | None = None
    grant_version: int = 1
    created_at: datetime | None = None
    updated_at: datetime | None = None
    revoked_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class Principal:
    principal_type: Literal["user", "pat", "bot", "bridge"]
    user_id: str | None
    token_id: str | None
    permissions: frozenset[str]
    allowed_scope_ids: frozenset[str] | None = None
    bridge_id: str | None = None
    is_instance_admin: bool = False
    bot_kind: BotKind | None = None
    organization_id: str | None = None
    allow_direct_write: bool = False
    grant_version: int = 1
    bot_scope_grants: dict[str, BotScopeGrant] | None = None
    session_id: str | None = None

    def has_perm(self, perm: str, *, scope_id: str | None = None) -> bool:
        if "*" not in self.permissions and perm not in self.permissions:
            return False
        if self.principal_type == "pat" and scope_id is not None and self.allowed_scope_ids is not None:
            return scope_id in self.allowed_scope_ids
        if self.principal_type == "bot" and scope_id is not None and self.bot_scope_grants is not None:
            grant = self.bot_scope_grants.get(scope_id)
            if grant is None or grant.status != "active":
                return False
            return "*" in grant.permissions or perm in grant.permissions
        return True


@dataclass(slots=True)
class User:
    user_id: str
    username: str
    email: str | None
    display_name: str
    password_hash: str | None
    platform_uids: dict[str, str] = field(default_factory=dict)
    created_at: datetime | None = None
    is_instance_admin: bool = False
    is_disabled: bool = False
    email_verified_at: datetime | None = None

    @property
    def personal_scope_id(self) -> str:
        return f"personal/{self.user_id}"


@dataclass(slots=True)
class AuthSession:
    session_id: str
    user_id: str
    created_at: datetime
    expires_at: datetime


@dataclass(slots=True)
class UserPreferences:
    user_id: str
    work_preset: WorkPreset = WorkPreset.STANDARD_9_18
    work_start_min: int = 9 * 60
    work_end_min: int = 18 * 60
    timezone: str = "Asia/Shanghai"
    quiet_start_min: int | None = 22 * 60
    quiet_end_min: int | None = 9 * 60
    cooldown_minutes: int = DEFAULT_COOLDOWN_MINUTES
    due_soon_minutes: int = DEFAULT_DUE_SOON_MINUTES
    locale: str | None = None
    search_visibility: SearchVisibility = "exact_username"
    direct_add_policy: DirectAddPolicy = "confirm_always"


@dataclass(slots=True)
class LLMConfigRecord:
    user_id: str | None
    base_url: str
    model: str
    api_key_encrypted: str
    planning_model: str | None = None
    negotiation_model: str | None = None
    updated_at: datetime | None = None


@dataclass(slots=True)
class ApiToken:
    token_id: str
    token_type: Literal["pat", "bot"]
    user_id: str | None
    name: str
    token_prefix: str
    token_hash: str
    permissions: frozenset[str]
    allowed_scope_ids: frozenset[str] | None
    created_at: datetime
    expires_at: datetime | None = None
    revoked_at: datetime | None = None
    last_used_at: datetime | None = None
    bot_kind: BotKind | None = None
    organization_id: str | None = None
    responsible_user_id: str | None = None
    allow_direct_write: bool = False
    grant_version: int = 1


ScopeGovernanceMode = Literal["FLAT", "HIERARCHICAL"]
ScopeRole = Literal["OWNER", "ADMIN", "MEMBER"]


@dataclass(frozen=True, slots=True)
class ScopeGovernancePolicy:
    mode: ScopeGovernanceMode = "FLAT"
    allow_subordinate_direct_decline: bool = True
    allow_member_assign_others: bool = True
    allow_subordinate_cancel_superior_task: bool = True


@dataclass(slots=True)
class Scope:
    scope_id: str
    name: str
    parent_scope_id: str | None
    liaison_user_id: str
    accent_color: str = "#4F46E5"
    default_work_preset: WorkPreset = WorkPreset.STANDARD_9_18
    default_work_start_min: int = 9 * 60
    default_work_end_min: int = 18 * 60
    version: int = 1
    extensions: dict[str, dict[str, Any]] = field(default_factory=dict)
    created_at: datetime | None = None
    governance: ScopeGovernancePolicy = field(default_factory=ScopeGovernancePolicy)
    organization_id: str | None = None


@dataclass(slots=True)
class ScopeMember:
    scope_id: str
    user_id: str
    display_name: str
    unique_aliases: list[str] = field(default_factory=list)
    status: MemberStatus = MemberStatus.ACTIVE
    role: ScopeRole = "MEMBER"
    username: str | None = None


@dataclass(slots=True)
class ScopeInvite:
    invite_id: str
    scope_id: str
    created_by: str
    expires_at: datetime
    invite_kind: InviteKind = "link"
    invite_code_hash: str | None = None
    target_user_id: str | None = None
    bound_user_id: str | None = None
    shadow_user_id: str | None = None
    unique_aliases: list[str] = field(default_factory=list)
    status: InviteStatus = "pending"
    accepted_by_user_id: str | None = None
    accepted_at: datetime | None = None
    decided_by: str | None = None
    decided_at: datetime | None = None
    revoked_by: str | None = None
    revoked_at: datetime | None = None
    created_at: datetime | None = None


@dataclass(slots=True)
class Organization:
    org_id: str
    name: str
    created_by: str
    slug: str | None = None
    status: OrgStatus = "active"
    archived_at: datetime | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


@dataclass(slots=True)
class OrganizationMember:
    org_id: str
    user_id: str
    role: OrgRole = "MEMBER"
    status: OrgMemberStatus = "active"
    joined_at: datetime | None = None
    updated_at: datetime | None = None
    username: str | None = None
    display_name: str | None = None


@dataclass(slots=True)
class OrganizationInvite:
    invite_id: str
    org_id: str
    target_user_id: str
    invited_by: str
    expires_at: datetime
    role: Literal["ADMIN", "MEMBER"] = "MEMBER"
    status: InviteStatus = "pending"
    decided_by: str | None = None
    decided_at: datetime | None = None
    created_at: datetime | None = None
    org_name: str | None = None
    inviter_name: str | None = None
    target_username: str | None = None
    target_display_name: str | None = None


@dataclass(slots=True)
class OrganizationScopeTransfer:
    transfer_id: str
    scope_id: str
    org_id: str
    kind: TransferKind
    requested_by: str
    expires_at: datetime
    status: TransferStatus = "pending"
    from_org_id: str | None = None
    to_org_id: str | None = None
    transfer_existing_attachments: bool = False
    attachment_policy: str = "keep_existing"
    approved_by: str | None = None
    reason: str = ""
    snapshot: dict[str, Any] = field(default_factory=dict)
    effective_at: datetime | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


@dataclass(slots=True)
class OrganizationAuditLog:
    log_id: str
    org_id: str
    actor_user_id: str
    actor_label: str
    action: str
    target_type: str
    target_id: str | None
    summary: str
    meta: dict[str, Any] = field(default_factory=dict)
    created_at: datetime | None = None


@dataclass(slots=True)
class BotAuditLog:
    log_id: str
    token_id: str
    bot_kind: BotKind
    action: str
    decision: Literal["allowed", "denied"]
    summary: str
    org_id: str | None = None
    scope_id: str | None = None
    actor_user_id: str | None = None
    target_id: str | None = None
    grant_version: int = 1
    meta: dict[str, Any] = field(default_factory=dict)
    created_at: datetime | None = None


@dataclass(slots=True)
class AttachmentTransferAudit:
    transfer_audit_id: str
    attachment_id: str
    scope_id: str
    from_owner_type: SubjectType
    from_owner_id: str
    to_owner_type: SubjectType
    to_owner_id: str
    actor_user_id: str | None
    reason: str = ""
    created_at: datetime | None = None


@dataclass(slots=True)
class AIUsageLedgerEntry:
    request_id: str
    owner_type: SubjectType
    owner_id: str
    usage_date: str
    units: int
    scope_id: str | None = None
    actor_user_id: str | None = None
    token_id: str | None = None
    created_at: datetime | None = None
    refunded_at: datetime | None = None


@dataclass(slots=True)
class AIRunRecord:
    run_id: str
    graph_name: Literal["ingest", "planner", "negotiation"]
    owner_user_id: str
    status: Literal["RUNNING", "WAITING_HUMAN", "COMPLETED", "FAILED", "CANCELLED"]
    stage: str
    initiator_principal_type: Literal["user", "pat", "bot", "bridge"] = "user"
    initiator_token_id: str | None = None
    initiator_bot_kind: BotKind | None = None
    scope_id: str | None = None
    quota_request_id: str | None = None
    charged_units: int = 0
    interrupt_payload: dict[str, Any] | None = None
    draft_hash: str | None = None
    result: dict[str, Any] = field(default_factory=dict)
    error_code: str | None = None
    error_detail: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


@dataclass(slots=True)
class ScopeLink:
    source_scope_id: str
    target_scope_id: str
    tier: ScopeTier


@dataclass(slots=True)
class CanonicalFact:
    fact_id: str
    scope_id: str
    label: str
    definition: str
    value: str
    version: int = 1
    semantic_version: int = 1
    extensions: dict[str, dict[str, Any]] = field(default_factory=dict)
    updated_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class MissingSlot:
    slot_id: str
    label: str
    requested: bool = False
    requested_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class SourceSpan:
    span_id: str
    start_char: int
    end_char: int
    excerpt: str
    speaker: str | None = None


@dataclass(frozen=True, slots=True)
class SubstantiveFieldDiff:
    field_name: str
    before: Any
    after: Any


@dataclass(slots=True)
class TaskCard:
    task_id: str
    scope_id: str
    creator_id: str
    assignee_id: str
    state: TaskState
    title: str
    checklist: list[str] = field(default_factory=list)
    deliverable: str | None = None
    due_at: datetime | None = None
    duration_minutes: int = 60
    time_mode: TimeMode = TimeMode.TBD
    flex_window_end: datetime | None = None
    rigidity: Rigidity = Rigidity.NEGOTIABLE
    depends_on: list[str] = field(default_factory=list)
    fact_refs: list[str] = field(default_factory=list)
    fact_ack_versions: dict[str, int] = field(default_factory=dict)
    missing_slots: list[MissingSlot] = field(default_factory=list)
    locked_fields: set[str] = field(default_factory=set)
    pending_handoff_to: str | None = None
    pending_diff: list[SubstantiveFieldDiff] = field(default_factory=list)
    source_spans: list[SourceSpan] = field(default_factory=list)
    source_text: str | None = None
    contract_bridge_id: str | None = None
    upstream_cancelled: bool = False
    last_notified_at: datetime | None = None
    external_refs: dict[str, str] = field(default_factory=dict)
    extensions: dict[str, dict[str, Any]] = field(default_factory=dict)
    version: int = 1

    @property
    def end_at(self) -> datetime | None:
        if self.due_at is None or self.time_mode != TimeMode.EXACT:
            return None
        return self.due_at + timedelta(minutes=self.duration_minutes)
    created_at: datetime | None = None
    updated_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class TimeBlock:
    block_id: str
    user_id: str
    source_type: Literal["task", "external_cal", "rebalance_hold"]
    source_id: str
    start_at: datetime
    end_at: datetime
    rigidity: Rigidity


@dataclass(frozen=True, slots=True)
class SanitizedRadarBlock:
    """Strictly sanitized block: never leaks source scope, title, or reason."""

    start_at: datetime
    end_at: datetime
    rigidity: Rigidity


@dataclass(frozen=True, slots=True)
class FreeSlotSuggestion:
    start_at: datetime
    end_at: datetime


@dataclass(frozen=True, slots=True)
class RadarSnapshot:
    user_id: str
    active_task_count: int
    blocks: tuple[SanitizedRadarBlock, ...]
    suggested_slots: tuple[FreeSlotSuggestion, ...]


@dataclass(frozen=True, slots=True)
class RippleDownstreamItem:
    task_id: str
    title: str
    assignee_id: str
    original_due_at: datetime | None
    projected_due_at: datetime | None
    slack_minutes: int | None
    requires_shift: bool


@dataclass(frozen=True, slots=True)
class RippleImpact:
    task_id: str
    proposed_due_at: datetime
    proposed_duration_minutes: int
    has_hard_conflict: bool
    has_negotiable_conflict: bool
    conflicting_blocks: tuple[SanitizedRadarBlock, ...]
    downstream_impacts: tuple[RippleDownstreamItem, ...]
    causes_cascade: bool


@dataclass(slots=True)
class RebalanceTransaction:
    rebalance_id: str
    user_id: str
    team_a_task_id: str
    team_b_scope_id: str
    team_b_creator_id: str
    team_b_title: str
    team_b_checklist: list[str]
    team_b_start_at: datetime
    team_b_duration_minutes: int
    proposed_new_start_at: datetime
    proposed_new_end_at: datetime
    slack_summary: str
    status: RebalanceStatus = RebalanceStatus.PENDING_USER
    attempt_count: int = 1
    last_rejection_reason: str | None = None
    version: int = 1
    created_at: datetime | None = None
    updated_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class PerspectiveMeta:
    speaker_id: str
    addressee_id: str | None
    input_mode: Literal["self_composer", "im_dm", "pasted_dm_to_me", "pasted_dm_from_me", "group_chat"]


@dataclass(frozen=True, slots=True)
class DomainEvent:
    event_id: int
    event_uid: str
    event_type: str
    schema_version: int
    occurred_at: datetime
    scope_id: str | None
    actor_id: str | None
    target_user_ids: tuple[str, ...]
    payload: dict[str, Any]

    def matches_stream(self, *, user_id: str | None, scope_id: str | None) -> bool:
        """Apply the same recipient rules to live delivery and persisted replay."""
        if scope_id is not None:
            return self.scope_id == scope_id
        if user_id is None:
            return False
        if self.scope_id and self.scope_id.startswith("personal/"):
            return self.scope_id == f"personal/{user_id}"
        return "*" in self.target_user_ids or user_id in self.target_user_ids or self.actor_id == user_id


@dataclass(slots=True)
class PendingNotification:
    notif_id: str
    user_id: str
    task_id: str
    trigger_kind: Literal["UNLOCKED", "CONFLICT", "CANCELLED", "DUE_SOON", "REBALANCE", "SLOT_REQUEST"]
    title: str
    body: str
    scheduled_after: datetime
    created_at: datetime
    cancelled_at: datetime | None = None
    dispatched_at: datetime | None = None


NotificationCategory = Literal["schedule", "platform", "security"]


@dataclass(slots=True)
class UserNotification:
    notif_id: str
    user_id: str
    category: NotificationCategory
    kind: str
    title: str
    body: str
    detail: dict[str, Any] = field(default_factory=dict)
    action_type: str | None = None
    action_target_id: str | None = None
    read_at: datetime | None = None
    created_at: datetime | None = None


@dataclass(slots=True)
class TaskAuditEntry:
    audit_id: str
    task_id: str
    actor_id: str | None
    action: str
    diff: dict[str, Any]
    created_at: datetime


@dataclass(slots=True)
class WebhookSubscription:
    webhook_id: str
    scope_id: str | None
    url: str
    secret_encrypted: str
    events: list[str]
    created_by: str
    active: bool = True
    created_at: datetime | None = None


@dataclass(slots=True)
class WebhookDelivery:
    delivery_id: str
    webhook_id: str
    event_id: int
    event_uid: str
    status: Literal["PENDING", "DELIVERED", "RETRYING", "DEAD_LETTER"]
    attempt_count: int
    next_retry_at: datetime | None
    last_status_code: int | None
    last_error: str | None
    payload_json: str
    created_at: datetime
    updated_at: datetime


@dataclass(slots=True)
class FederationBridge:
    bridge_id: str
    scope_id: str
    contract_task_id: str
    bridge_token_hash: str
    peer_endpoint_url: str | None
    status: Literal["ACTIVE", "REVOKED"] = "ACTIVE"
    created_by: str = ""
    created_at: datetime | None = None


@dataclass(slots=True)
class DraftTaskProposal:
    draft_id: str
    title: str
    checklist: list[str]
    deliverable: str | None
    assignee_id: str
    time_mode: TimeMode
    exact_datetime: datetime | None
    anchor_date: str | None
    anchor: TimeAnchor | None
    duration_minutes: int
    assignee_relation: AssigneeRelation = "unspecified"
    flex_window_end: str | None = None
    depends_on_draft_ids: list[str] = field(default_factory=list)
    depends_on_task_ids: list[str] = field(default_factory=list)
    fact_refs: list[str] = field(default_factory=list)
    missing_slots: list[str] = field(default_factory=list)
    source_span_id: str | None = None
    source_excerpt: str | None = None


@dataclass(slots=True)
class StagedBatchItem:
    item_id: str
    group: Literal["active", "fact", "obsolete"]
    checked: bool
    title: str
    assignee_id: str
    time_display: str
    note: str
    proposal: DraftTaskProposal | None = None
    fact_label: str | None = None
    fact_definition: str | None = None
    fact_value: str | None = None


RegistrationMode = Literal["open", "invite_only", "closed"]


@dataclass(slots=True)
class InstanceSettings:
    registration_mode: RegistrationMode = "open"
    email_verification_required: bool = False
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_username: str = ""
    smtp_password_encrypted: str = ""
    smtp_from: str = ""
    smtp_use_tls: bool = True
    public_base_url: str = ""
    site_name: str = "OnCue"
    site_subtitle: str = ""
    announcement_banner: str = ""
    footer_text: str = ""
    icp_number: str = ""
    icp_url: str = ""
    default_timezone: str = "Asia/Shanghai"
    default_locale: str = "en"
    llm_base_url: str = ""
    llm_model: str = ""
    llm_planning_model: str = ""
    llm_negotiation_model: str = ""
    llm_api_key_encrypted: str = ""
    allow_user_byok: bool = False
    updated_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class AIQuotaSnapshot:
    owner_type: SubjectType
    owner_id: str
    daily_limit: int | None
    used_today: int
    remaining_today: int | None
    plan_id: str | None = None
    plan_name: str | None = None
    unlimited_reason: str | None = None


@dataclass(slots=True)
class EmailVerificationTokenRecord:
    token_id: str
    user_id: str
    email: str
    token_hash: str
    created_at: datetime
    expires_at: datetime
    consumed_at: datetime | None = None


@dataclass(slots=True)
class PasswordResetTokenRecord:
    token_id: str
    user_id: str
    email: str
    token_hash: str
    created_at: datetime
    expires_at: datetime
    consumed_at: datetime | None = None


@dataclass(slots=True)
class AdminAuditLog:
    log_id: str
    actor_user_id: str
    actor_label: str
    action: str
    target_type: str
    target_id: str | None
    summary: str
    meta: dict[str, Any] = field(default_factory=dict)
    created_at: datetime | None = None


@dataclass(slots=True)
class PromptTemplateRecord:
    prompt_key: PromptKey
    version: int
    content: str
    is_active: bool
    change_note: str = ""
    updated_by: str | None = None
    created_at: datetime | None = None


@dataclass(slots=True)
class InstanceStats:
    total_users: int
    active_users: int
    disabled_users: int
    admin_users: int
    verified_email_users: int
    active_sessions: int
    active_admin_sessions: int
    total_scopes: int
    total_tasks: int
    pending_notifications: int
    db_size_bytes: int
    total_attachments: int = 0
    attachment_size_bytes: int = 0


BlobBackendKind = Literal["local", "s3"]


@dataclass(slots=True)
class TaskAttachment:
    attachment_id: str
    task_id: str
    scope_id: str
    uploader_id: str
    filename: str
    content_type: str
    size_bytes: int
    sha256: str
    storage_backend: str
    object_key: str
    resource_owner_type: SubjectType = "user"
    resource_owner_id: str = ""
    created_at: datetime | None = None


TaskNegotiationKind = Literal["counter_proposal", "direct_decline"]
TaskNegotiationStatus = Literal["OPEN", "ACCEPTED", "COUNTERED", "REJECTED", "WITHDRAWN"]
TaskNegotiationStance = Literal[
    "COUNTER_TERMS",
    "PROPOSE_CHANGES",
    "REQUEST_REASSIGN",
    "SUGGEST_CANCEL",
    "DIRECT_DECLINE",
]
TaskNegotiationParseSource = Literal["llm", "manual", "direct_action"]
TaskNegotiationLeaderDecision = Literal[
    "accept",
    "counter",
    "reject",
    "reassign",
    "release_unassigned",
    "cancel_task",
]


@dataclass(slots=True)
class TaskNegotiation:
    negotiation_id: str
    task_id: str
    scope_id: str
    initiator_id: str
    recipient_id: str
    kind: TaskNegotiationKind = "counter_proposal"
    status: TaskNegotiationStatus = "OPEN"
    stance: TaskNegotiationStance = "PROPOSE_CHANGES"
    raw_message: str = ""
    summary_for_recipient: str = ""
    proposed_changes: dict[str, Any] = field(default_factory=dict)
    impact_summary: dict[str, Any] = field(default_factory=dict)
    parse_source: TaskNegotiationParseSource = "manual"
    leader_decision: TaskNegotiationLeaderDecision | None = None
    leader_reply: str = ""
    decided_by: str | None = None
    decided_at: datetime | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None
