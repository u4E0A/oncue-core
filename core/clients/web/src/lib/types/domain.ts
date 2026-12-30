export type TaskState =
  | "PENDING_CONFIRM"
  | "WAITING"
  | "READY"
  | "CONFLICT"
  | "DONE"
  | "CANCELLED_NOTICE";

export type TaskAction =
  | "accept"
  | "decline"
  | "request_reschedule"
  | "complete"
  | "undo_complete"
  | "handoff"
  | "complete_and_relay"
  | "toggle_rigidity"
  | "cancel"
  | "ack_cancel"
  | "fill_slot"
  | "request_slot_fill";

export type Rigidity = "HARD_LOCK" | "NEGOTIABLE";
export type TimeMode = "EXACT" | "FLEXIBLE" | "TBD";
export type ScopeTier = "SHARED" | "SCOPED" | "FEDERATED";
export type CalMode = "timeline" | "week" | "board";
export type NavTarget = "me" | "inbox" | "facts" | "orgs" | `team:${string}`;
export type SubjectType = "user" | "organization";
export type BotKind = "personal" | "workspace" | "organization";
export type OrgRole = "OWNER" | "ADMIN" | "MEMBER";
export type SearchVisibility = "public" | "exact_username" | "shared_scope_only" | "hidden";
export type DirectAddPolicy = "anyone" | "shared_scope_only" | "confirm_always" | "self_join_only";

export interface AIQuotaInfo {
  owner_type: SubjectType;
  owner_id: string;
  plan_id: string | null;
  plan_name: string | null;
  daily_limit: number | null;
  used_today: number;
  remaining_today: number | null;
  unlimited_reason?: string | null;
}

export interface UserPreferences {
  work_preset: "STANDARD_9_18" | "DEV_10_20" | "CUSTOM";
  work_start_min: number;
  work_end_min: number;
  timezone: string;
  quiet_start_min: number | null;
  quiet_end_min: number | null;
  cooldown_minutes: number;
  due_soon_minutes: number;
  locale?: string | null;
  search_visibility: SearchVisibility;
  direct_add_policy: DirectAddPolicy;
}

export interface User {
  user_id: string;
  username: string;
  email: string | null;
  display_name: string;
  is_instance_admin?: boolean;
  email_verified?: boolean;
  email_verified_at?: string | null;
  personal_scope_id: string;
  preferences: UserPreferences;
}

export type ScopeGovernanceMode = "FLAT" | "HIERARCHICAL";
export type ScopeRole = "OWNER" | "ADMIN" | "MEMBER";

export interface ScopeGovernancePolicy {
  mode: ScopeGovernanceMode;
  allow_subordinate_direct_decline: boolean;
  allow_member_assign_others: boolean;
  allow_subordinate_cancel_superior_task: boolean;
}

export interface Scope {
  scope_id: string;
  name: string;
  parent_scope_id: string | null;
  organization_id?: string | null;
  liaison_user_id: string;
  accent_color: string;
  default_work_preset: string;
  default_work_start_min: number;
  default_work_end_min: number;
  effective_tier: "PERSONAL" | ScopeTier | null;
  governance?: ScopeGovernancePolicy;
  version: number;
}

export interface ScopeMember {
  scope_id: string;
  user_id: string;
  username?: string | null;
  display_name: string;
  unique_aliases: string[];
  status: "ACTIVE" | "SHADOW";
  role: "OWNER" | "ADMIN" | "MEMBER";
}

export interface DirectoryUser {
  user_id?: string | null;
  username: string;
  display_name: string;
  email_masked: string | null;
  already_in_scope: boolean;
}

export interface ScopeTargetedInvite {
  invite_id: string;
  scope_id: string;
  scope_name: string;
  inviter_name: string;
  shadow_user_id: string | null;
  shadow_display_name: string | null;
  shadow_task_count?: number;
  invite_kind?: "link" | "targeted";
  status: "pending" | "accepted" | "declined" | "revoked" | "expired";
  expires_at: string;
  created_at: string | null;
}

export interface Organization {
  org_id: string;
  name: string;
  slug: string | null;
  status: "active" | "archived";
  created_by: string;
  archived_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  my_role?: OrgRole;
  my_status?: "active" | "suspended";
}

export interface OrganizationMember {
  org_id: string;
  user_id: string;
  username?: string | null;
  display_name?: string | null;
  role: OrgRole;
  status: "active" | "suspended";
  joined_at: string | null;
  updated_at: string | null;
}

export interface OrganizationInvite {
  invite_id: string;
  org_id: string;
  org_name: string | null;
  target_user_id?: string | null;
  target_username?: string | null;
  target_display_name?: string | null;
  inviter_name?: string | null;
  role: "ADMIN" | "MEMBER";
  invited_by?: string;
  status: "pending" | "accepted" | "declined" | "revoked" | "expired";
  expires_at: string;
  decided_at?: string | null;
  created_at: string | null;
}

export interface MyInvitesResponse {
  scope_invites: ScopeTargetedInvite[];
  org_invites: OrganizationInvite[];
}

export interface OrganizationScopeRow extends Scope {
  joined: boolean;
  member_count: number;
  storage_bytes: number;
}

export interface OrganizationScopeTransfer {
  transfer_id: string;
  scope_id: string;
  org_id: string;
  kind: "adopt" | "detach";
  status: "pending" | "approved" | "rejected" | "cancelled" | "expired";
  from_org_id: string | null;
  to_org_id: string | null;
  transfer_existing_attachments: boolean;
  attachment_policy: string;
  requested_by: string;
  approved_by: string | null;
  reason: string;
  snapshot: Record<string, unknown>;
  expires_at: string;
  effective_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface OrganizationUsageSummary {
  owner_type: "organization";
  owner_id: string;
  plan_id: string | null;
  plan_name: string | null;
  occupied_seats: number;
  max_org_seats: number | null;
  workspace_count: number;
  max_workspace_members: number;
  max_team_members: number | null;
  used_storage_bytes: number;
  max_storage_bytes: number | null;
  max_attachment_bytes: number | null;
  used_ai_today: number;
  daily_ai_limit: number | null;
  remaining_ai_today: number | null;
}

export interface OrganizationAuditLog {
  log_id: string;
  org_id: string;
  actor_user_id: string;
  actor_label: string;
  action: string;
  target_type: string;
  target_id: string | null;
  summary: string;
  meta: Record<string, unknown>;
  created_at: string | null;
}

export interface BotScopeGrant {
  grant_id: string;
  token_id: string;
  scope_id: string;
  status: "pending" | "active" | "paused" | "revoked";
  permissions: string[];
  resource_owner_type: SubjectType;
  resource_owner_id: string;
  granted_by: string;
  approved_by: string | null;
  expires_at: string | null;
  grant_version: number;
  created_at: string | null;
  updated_at: string | null;
  revoked_at: string | null;
}

export interface BotAuditLog {
  log_id: string;
  token_id: string;
  bot_kind: BotKind;
  org_id: string | null;
  scope_id: string | null;
  actor_user_id: string | null;
  action: string;
  target_id: string | null;
  grant_version: number;
  decision: "allowed" | "denied";
  summary: string;
  meta: Record<string, unknown>;
  created_at: string | null;
}

export interface ApiTokenItem {
  token_id: string;
  token_type: "pat" | "bot" | string;
  name: string;
  token_prefix: string;
  permissions?: string[];
  allowed_scope_ids?: string[] | null;
  bot_kind?: BotKind | null;
  organization_id?: string | null;
  responsible_user_id?: string | null;
  allow_direct_write?: boolean;
  grant_version?: number;
  grants?: BotScopeGrant[];
  created_at: string;
  expires_at?: string | null;
  revoked_at: string | null;
  last_used_at?: string | null;
}

export interface LinkedFactSnapshot {
  fact_id: string;
  label: string;
  definition: string;
  value: string;
  version: number;
  semantic_version: number;
  recently_updated: boolean;
  semantic_change_pending: boolean;
}

export interface CanonicalFact {
  fact_id: string;
  scope_id: string;
  label: string;
  definition: string;
  value: string;
  version: number;
  semantic_version: number;
  updated_at: string | null;
  reference_count?: number;
}

export interface MissingSlot {
  slot_id: string;
  label: string;
  requested: boolean;
  requested_at: string | null;
}

export interface SubstantiveDiff {
  field_name: string;
  before: unknown;
  after: unknown;
}

export interface SourceSpan {
  span_id: string;
  start_char: number;
  end_char: number;
  excerpt: string;
  speaker: string | null;
}

export interface TaskPermissions {
  can_direct_decline: boolean;
  decline_block_reason?: string | null;
  can_negotiate: boolean;
  negotiate_block_reason?: string | null;
  can_cancel: boolean;
  cancel_block_reason?: string | null;
  can_assign_others: boolean;
  assign_block_reason?: string | null;
}

export type TaskNegotiationKind = "counter_proposal" | "direct_decline";
export type TaskNegotiationStatus = "OPEN" | "ACCEPTED" | "COUNTERED" | "REJECTED" | "WITHDRAWN";
export type TaskNegotiationStance =
  | "COUNTER_TERMS"
  | "PROPOSE_CHANGES"
  | "REQUEST_REASSIGN"
  | "SUGGEST_CANCEL"
  | "DIRECT_DECLINE";
export type TaskNegotiationLeaderDecision =
  | "accept"
  | "counter"
  | "reject"
  | "reassign"
  | "release_unassigned"
  | "cancel_task";

export interface TaskNegotiationImpactSummary {
  has_hard_conflict?: boolean;
  has_negotiable_conflict?: boolean;
  causes_cascade?: boolean;
  downstream_shift_count?: number;
  downstream_titles?: string[];
}

export interface TaskNegotiationProposedChanges {
  due_at?: string;
  duration_minutes?: number;
  time_mode?: TimeMode;
  deliverable?: string;
  checklist?: string[];
  suggested_assignee_id?: string;
}

export interface TaskNegotiationParsePreview {
  raw_message: string;
  parse_source: "llm" | "manual";
  stance: Exclude<TaskNegotiationStance, "DIRECT_DECLINE">;
  summary_for_recipient: string;
  proposed_changes: TaskNegotiationProposedChanges;
  impact_summary: TaskNegotiationImpactSummary;
}

export interface NegotiationSuggestionItem {
  suggestion_id: string;
  source: "deterministic" | "llm";
  label: string;
  description: string;
  stance: Exclude<TaskNegotiationStance, "DIRECT_DECLINE">;
  raw_message: string;
  summary_for_recipient: string;
  proposed_changes: TaskNegotiationProposedChanges;
  impact_summary?: TaskNegotiationImpactSummary;
  suggested_assignee_name?: string | null;
}

export interface TaskNegotiationSuggestionsResponse {
  negotiation_presets: NegotiationSuggestionItem[];
  decline_reasons: string[];
}

export interface FreeSlotChip {
  start_at: string;
  end_at: string;
  label: string;
}

export interface MemberLoadChip {
  user_id: string;
  display_name: string;
  active_count: number;
  status: "ACTIVE" | "SHADOW";
}

export interface TaskAssignSuggestionItem {
  suggestion_id: string;
  source: "deterministic" | "llm";
  title: string;
  checklist: string[];
  deliverable: string;
  assignee_id: string;
  assignee_name: string;
  duration_minutes: number;
  time_mode: TimeMode;
  due_at: string | null;
  description: string;
}

export interface ScopeSuggestionsResponse {
  assignee_id: string;
  assignee_free_slots: FreeSlotChip[];
  member_loads: MemberLoadChip[];
  task_suggestions: TaskAssignSuggestionItem[];
}

export interface TaskAttachmentItem {
  attachment_id: string;
  task_id: string;
  scope_id: string;
  uploader_id: string;
  resource_owner_type: SubjectType;
  resource_owner_id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  storage_backend: "local" | "s3" | string;
  download_url: string;
  created_at: string | null;
}

export interface TaskNegotiationItem {
  negotiation_id: string;
  task_id: string;
  scope_id: string;
  initiator_id: string;
  initiator_name?: string;
  recipient_id: string;
  recipient_name?: string;
  kind: TaskNegotiationKind;
  status: TaskNegotiationStatus;
  stance: TaskNegotiationStance;
  raw_message: string;
  summary_for_recipient: string;
  proposed_changes: TaskNegotiationProposedChanges;
  impact_summary: TaskNegotiationImpactSummary;
  parse_source: "llm" | "manual" | "direct_action";
  leader_decision?: TaskNegotiationLeaderDecision | null;
  leader_reply?: string;
  decided_by?: string | null;
  decided_at?: string | null;
  task_title?: string | null;
  task_state?: TaskState | null;
  task_due_at?: string | null;
  task_duration_minutes?: number | null;
  task_time_mode?: TimeMode | null;
  task_deliverable?: string | null;
  task_checklist?: string[];
  task_flex_window_end?: string | null;
  suggested_assignee_name?: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface TaskCard {
  task_id: string;
  scope_id: string;
  creator_id: string;
  assignee_id: string;
  pending_handoff_to: string | null;
  state: TaskState;
  title: string;
  checklist: string[];
  deliverable: string | null;
  due_at: string | null;
  duration_minutes: number;
  time_mode: TimeMode;
  flex_window_end: string | null;
  rigidity: Rigidity;
  depends_on: string[];
  fact_refs: string[];
  fact_ack_versions: Record<string, number>;
  linked_facts: LinkedFactSnapshot[];
  missing_slots: MissingSlot[];
  locked_fields: string[];
  pending_diff: SubstantiveDiff[];
  source_spans: SourceSpan[];
  source_text: string | null;
  contract_bridge_id: string | null;
  upstream_cancelled: boolean;
  external_refs: Record<string, string>;
  permissions?: TaskPermissions;
  version: number;
  created_at: string | null;
  updated_at: string | null;
}

export interface RebalanceItem {
  rebalance_id: string;
  viewer_role: "mediator" | "team_a_creator";
  user_id: string;
  team_a_task_id: string;
  team_a_task_title: string | null;
  team_a_scope_id?: string | null;
  team_a_due_at?: string | null;
  team_b_scope_id?: string;
  team_b_title?: string;
  team_b_checklist?: string[];
  team_b_start_at?: string;
  team_b_duration_minutes?: number;
  proposed_new_start_at: string;
  proposed_new_end_at: string;
  slack_summary: string;
  sanitized_reason?: string;
  status: string;
  attempt_count: number;
  last_rejection_reason?: string | null;
  version: number;
}

export interface RadarSnapshot {
  user_id: string;
  active_task_count: number;
  blocks: Array<{
    start_at: string;
    end_at: string;
    rigidity: Rigidity;
  }>;
  suggested_slots: Array<{
    start_at: string;
    end_at: string;
  }>;
}

export interface RippleImpact {
  task_id: string;
  proposed_due_at: string;
  proposed_duration_minutes: number;
  has_hard_conflict: boolean;
  has_negotiable_conflict: boolean;
  causes_cascade: boolean;
  conflicting_blocks: Array<{
    start_at: string;
    end_at: string;
    rigidity: Rigidity;
  }>;
  downstream_impacts: Array<{
    task_id: string;
    title: string;
    assignee_id: string;
    original_due_at: string | null;
    projected_due_at: string | null;
    slack_minutes: number | null;
    requires_shift: boolean;
  }>;
}

export type NotificationCategory = "schedule" | "platform" | "security";

export interface UserNotificationItem {
  notif_id: string;
  category: NotificationCategory;
  kind: string;
  title: string;
  body: string;
  detail: Record<string, unknown>;
  action_type: string | null;
  action_target_id: string | null;
  read: boolean;
  read_at: string | null;
  created_at: string | null;
}

export interface DraftProposal {
  draft_id: string;
  title: string;
  checklist: string[];
  deliverable: string | null;
  assignee_id: string;
  assignee_relation?: string;
  time_mode: TimeMode;
  exact_datetime: string | null;
  anchor_date: string | null;
  anchor: string | null;
  flex_window_end?: string | null;
  duration_minutes: number;
  depends_on_draft_ids: string[];
  fact_refs: string[];
  missing_slots: string[];
  source_span_id: string | null;
  source_excerpt: string | null;
}

export interface RunRecord {
  run_id: string;
  graph_name: "ingest" | "planner" | "negotiation";
  scope_id: string | null;
  status: "RUNNING" | "WAITING_HUMAN" | "COMPLETED" | "FAILED" | "CANCELLED";
  stage: string;
  initiator_principal_type?: string;
  initiator_bot_kind?: BotKind | null;
  draft_hash?: string | null;
  interrupt_payload: {
    kind: string;
    drafts?: DraftProposal[];
    source_spans?: Array<{
      span_id: string;
      draft_id: string;
      start_char: number;
      end_char: number;
      excerpt: string;
    }>;
    fact_candidates?: Array<{
      label: string;
      definition: string;
      value: string;
    }>;
    obsolete_notes?: string[];
  } | null;
  result: Record<string, unknown>;
  error_code: string | null;
  error_detail: string | null;
}
