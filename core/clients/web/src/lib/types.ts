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
export type NavTarget = "me" | "inbox" | "facts" | `team:${string}`;
export type PlanTier = "free" | "pro" | "unlimited";

export interface AIQuotaInfo {
  plan_tier: PlanTier;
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
}

export interface User {
  user_id: string;
  username: string;
  email: string | null;
  display_name: string;
  is_instance_admin?: boolean;
  plan_tier?: PlanTier;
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
  username: string;
  display_name: string;
  email_masked: string | null;
  already_in_scope: boolean;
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

export const QUICK_DECLINE_REASONS: readonly string[] = [
  "本周已有高优先级排期冲突，暂无法承接",
  "需先确认前置依赖与输入条件后再推进",
  "当前并发任务较多，建议顺延排期或改派",
];

export interface TaskAttachmentItem {
  attachment_id: string;
  task_id: string;
  scope_id: string;
  uploader_id: string;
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

export interface LLMModelsResponse {
  ok: boolean;
  models: string[];
  latency_ms: number;
  error: string | null;
}

export interface CommercialExtensionSummary {
  extension_id: string;
  display_name: string;
  version: string;
  admin_panels?: Array<{ id: string; label: string; path?: string }>;
}

export interface CommercialInfo {
  edition: "community" | "commercial";
  billing_enabled: boolean;
  extensions: CommercialExtensionSummary[];
}

export interface SiteConfig {
  site_name: string;
  site_subtitle: string;
  public_base_url: string;
  announcement_banner: string;
  footer_text: string;
  icp_number: string;
  icp_url: string;
  default_timezone: string;
}

export interface Capabilities {
  api_version: string;
  server_version: string;
  initialized: boolean;
  registration_open: boolean;
  registration_mode?: "open" | "invite_only" | "closed";
  email_verification_required?: boolean;
  smtp_configured?: boolean;
  admin_enabled?: boolean;
  allow_user_byok?: boolean;
  quota_enforcement_enabled?: boolean;
  site?: SiteConfig;
  commercial?: CommercialInfo;
  storage_backend: string;
  blob_backend?: "local" | "s3";
  max_attachment_bytes?: number;
  max_attachments_per_task?: number;
  llm_configured: boolean;
  llm_source?: "user_byok" | "managed_official" | "none";
  ai_quota?: AIQuotaInfo | null;
  llm_roles: Record<string, boolean>;
  limits?: {
    max_ingest_chars?: number;
    max_plan_chars?: number;
    ingest_chunk_size?: number;
    max_ingest_chunks?: number;
    max_parser_upload_bytes?: number;
    max_json_body_bytes?: number;
    batch_threshold_chars?: number;
    max_task_title_chars?: number;
    max_checklist_items?: number;
    max_checklist_item_chars?: number;
    max_missing_slots?: number;
    max_extensions_bytes?: number;
  };
}

export interface AdminUser {
  user_id: string;
  username: string;
  display_name: string;
  email: string | null;
  is_instance_admin: boolean;
  is_disabled: boolean;
  plan_tier?: PlanTier;
  email_verified: boolean;
  email_verified_at: string | null;
  created_at: string | null;
}

export interface AdminSettings {
  registration_mode: "open" | "invite_only" | "closed";
  email_verification_required: boolean;
  smtp_configured: boolean;
  smtp_host: string;
  smtp_port: number;
  smtp_username: string;
  has_smtp_password: boolean;
  smtp_from: string;
  smtp_use_tls: boolean;
  public_base_url: string;
  site_name?: string;
  site_subtitle?: string;
  announcement_banner?: string;
  footer_text?: string;
  icp_number?: string;
  icp_url?: string;
  default_timezone?: string;
  llm_base_url?: string;
  llm_model?: string;
  llm_planning_model?: string;
  llm_negotiation_model?: string;
  has_llm_api_key?: boolean;
  llm_configured?: boolean;
  llm_source?: "admin_db" | "env" | "none";
  allow_user_byok?: boolean;
  quota_enforcement_enabled?: boolean;
  free_daily_ai_limit?: number;
  pro_daily_ai_limit?: number;
  updated_at: string | null;
}

export interface AdminStats {
  total_users: number;
  active_users: number;
  disabled_users: number;
  admin_users: number;
  verified_email_users: number;
  active_sessions: number;
  active_admin_sessions: number;
  total_scopes: number;
  total_tasks: number;
  pending_notifications: number;
  db_size_bytes: number;
  total_attachments?: number;
  attachment_size_bytes?: number;
}

export interface AdminAuditLogItem {
  log_id: string;
  actor_user_id: string;
  actor_label: string;
  action: string;
  target_type: string;
  target_id: string | null;
  summary: string;
  meta: Record<string, unknown>;
  created_at: string | null;
}

export interface AdminPromptVersion {
  version: number;
  content: string;
  is_active: boolean;
  change_note: string;
  updated_by: string | null;
  created_at: string | null;
}

export interface AdminPromptItem {
  prompt_key: string;
  title: string;
  description: string;
  role: string;
  variables: string[];
  default_content: string;
  active_content: string;
  active_version: number;
  is_override: boolean;
  updated_by: string | null;
  updated_at: string | null;
  versions: AdminPromptVersion[];
}

export interface InvitePreview {
  scope_id: string;
  scope_name: string;
  inviter_name: string;
  shadow_user_id: string | null;
  shadow_display_name: string | null;
  shadow_task_count: number;
  expires_at: string;
}

export interface AuthSessionInfo {
  session_id: string;
  created_at: string;
  expires_at: string;
  is_current: boolean;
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

export interface LiveStageInfo {
  run_id: string;
  stage: string;
  completed_chunks?: number;
  total_chunks?: number;
}

export interface WebhookDeliveryItem {
  delivery_id: string;
  webhook_id: string;
  event_id: number;
  event_uid: string;
  status: string;
  attempt_count: number;
  next_retry_at: string | null;
  last_status_code: number | null;
  last_error: string | null;
  updated_at: string;
}

export interface RunRecord {
  run_id: string;
  graph_name: "ingest" | "planner" | "negotiation";
  scope_id: string | null;
  status: "RUNNING" | "WAITING_HUMAN" | "COMPLETED" | "FAILED" | "CANCELLED";
  stage: string;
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

export interface BillingCurrency {
  code: string;
  symbol: string;
  name: string;
  minor_unit: number;
  enabled: boolean;
}

export interface BillingSettings {
  default_currency: string;
  enabled_currencies: BillingCurrency[];
  order_expire_minutes: number;
  grace_period_days: number;
  enforcement_enabled: boolean;
  contact_email: string;
  invoice_note: string;
  updated_at?: string | null;
}

export interface BillingGatewayFieldOption {
  value: string;
  label: string;
}

export interface BillingGatewayFieldSpec {
  key: string;
  label: string;
  input_type: "text" | "textarea" | "password" | "select";
  required: boolean;
  placeholder: string;
  help_text: string;
  default_value: string;
  options: BillingGatewayFieldOption[];
}

export interface BillingChannelAdmin {
  channel_id: string;
  display_name: string;
  enabled: boolean;
  environment: "production" | "sandbox";
  supported_currencies: string[];
  checkout_mode_hint: "redirect" | "qrcode" | string;
  webhook_url: string;
  public_config: Record<string, unknown>;
  has_secret: boolean;
  secret_fields_set: Record<string, boolean>;
  sort_order: number;
  updated_by: string | null;
  updated_at: string | null;
  schema: {
    public_fields: BillingGatewayFieldSpec[];
    secret_fields: BillingGatewayFieldSpec[];
  };
}

export interface BillingChannelPublic {
  channel_id: string;
  display_name: string;
  environment: "production" | "sandbox";
  supported_currencies: string[];
  checkout_mode: "redirect" | "qrcode" | string;
}

export interface BillingPlanPriceOverride {
  monthly_price_cents: number;
  yearly_price_cents: number | null;
}

export interface BillingPlan {
  plan_id: string;
  tier: PlanTier;
  display_name: string;
  description: string;
  currency: string;
  monthly_price_cents: number;
  yearly_price_cents: number | null;
  pricing_overrides: Record<string, BillingPlanPriceOverride>;
  gateway_price_map: Record<string, string>;
  daily_ai_limit: number | null;
  max_team_members: number | null;
  max_attachment_bytes: number | null;
  max_storage_bytes: number | null;
  features: string[];
  is_active: boolean;
  is_default_free: boolean;
  sort_order: number;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface BillingEntitlementSummary {
  plan_id: string | null;
  plan_name: string | null;
  plan_tier: PlanTier;
  subscription_status: string;
  daily_ai_limit: number | null;
  used_ai_today: number;
  remaining_ai_today: number | null;
  unlimited_reason?: string | null;
  max_team_members: number | null;
  max_owned_scope_members: number;
  max_attachment_bytes: number | null;
  max_storage_bytes: number | null;
  used_storage_bytes: number;
}

export interface BillingSubscriptionSummary {
  subscription_id: string | null;
  plan_id: string | null;
  plan_name: string | null;
  plan_tier: PlanTier;
  billing_cycle: "monthly" | "yearly" | "manual";
  status: string;
  channel_id: string;
  current_period_start: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
}

export interface BillingOrderItem {
  order_id: string;
  user_id: string;
  plan_id: string;
  plan_name_snapshot: string;
  billing_cycle: "monthly" | "yearly";
  channel_id: string;
  amount_cents: number;
  currency: string;
  status: "pending" | "paid" | "failed" | "expired" | "refunded" | "canceled";
  checkout_mode: "redirect" | "qrcode";
  checkout_url: string;
  qr_code_url: string | null;
  external_session_id: string | null;
  external_trade_no: string | null;
  paid_at: string | null;
  expires_at: string | null;
  refunded_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface BillingUserSummary {
  settings: {
    default_currency: string;
    enabled_currencies: BillingCurrency[];
    enforcement_enabled: boolean;
    grace_period_days: number;
    contact_email: string;
    invoice_note: string;
  };
  subscription: BillingSubscriptionSummary;
  entitlement: BillingEntitlementSummary;
  orders: BillingOrderItem[];
}

export interface BillingPlansResponse {
  default_currency: string;
  enabled_currencies: BillingCurrency[];
  enforcement_enabled: boolean;
  plans: BillingPlan[];
  channels: BillingChannelPublic[];
}

export interface BillingCheckoutResponse {
  order_id: string;
  session_id: string;
  channel: string;
  checkout_mode: "redirect" | "qrcode";
  checkout_url: string;
  qr_code_url: string | null;
  expires_at: string | null;
}

export interface AdminBillingOrderItem extends BillingOrderItem {
  username?: string;
  user_display_name?: string;
}

export interface AdminBillingSubscriptionItem {
  subscription_id: string;
  user_id: string;
  username: string;
  user_display_name: string;
  plan_id: string;
  plan_name: string;
  plan_tier: PlanTier;
  billing_cycle: "monthly" | "yearly" | "manual";
  status: string;
  channel_id: string;
  current_period_start: string | null;
  current_period_end: string | null;
  updated_at: string | null;
}

export interface AdminBillingWebhookItem {
  event_key: string;
  channel_id: string;
  external_event_id: string;
  event_type: string;
  order_id: string | null;
  signature_valid: boolean;
  processing_status: string;
  summary: string;
  received_at: string | null;
  processed_at: string | null;
}

export interface AdminBillingOverview {
  stats: {
    total_orders: number;
    paid_orders: number;
    pending_orders: number;
    revenue_by_currency: Record<string, number>;
    active_subscriptions: number;
    active_subscriptions_by_tier: Record<string, number>;
  };
  settings: BillingSettings;
  channels: BillingChannelAdmin[];
  plans: BillingPlan[];
  recent_webhooks: AdminBillingWebhookItem[];
}
