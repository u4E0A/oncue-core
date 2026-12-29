import type { SubjectType } from "./domain";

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
  subscription_management_enabled: boolean;
  checkout_enabled: boolean;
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
  subject_type: SubjectType;
  display_name: string;
  description: string;
  currency: string;
  monthly_price_cents: number;
  yearly_price_cents: number | null;
  pricing_overrides: Record<string, BillingPlanPriceOverride>;
  gateway_price_map: Record<string, string>;
  daily_ai_limit: number | null;
  max_team_members: number | null;
  max_org_seats: number | null;
  max_free_orgs: number | null;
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
  subject_type: SubjectType;
  subject_id: string;
  plan_id: string | null;
  plan_name: string | null;
  subscription_status: string;
  daily_ai_limit: number | null;
  used_ai_today: number;
  remaining_ai_today: number | null;
  unlimited_reason?: string | null;
  max_team_members: number | null;
  max_owned_scope_members?: number;
  max_org_seats: number | null;
  max_free_orgs: number | null;
  owned_orgs_count?: number;
  free_orgs_count?: number;
  occupied_org_seats?: number;
  seat_count?: number;
  max_attachment_bytes: number | null;
  max_storage_bytes: number | null;
  used_storage_bytes: number;
}

export interface BillingSubscriptionSummary {
  subscription_id: string | null;
  subject_type: SubjectType;
  subject_id: string;
  plan_id: string | null;
  plan_name: string | null;
  billing_cycle: "monthly" | "yearly" | "manual";
  status: string;
  channel_id: string;
  external_subscription_active: boolean;
  current_period_start: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
}

export interface BillingOrderItem {
  order_id: string;
  subject_type: SubjectType;
  subject_id: string;
  buyer_user_id: string;
  plan_id: string;
  plan_name_snapshot: string;
  billing_cycle: "monthly" | "yearly";
  order_kind: "new" | "renewal" | "renew" | "upgrade" | "monthly_to_yearly" | string;
  channel_id: string;
  amount_cents: number;
  standard_price_cents: number;
  credit_applied_cents: number;
  currency: string;
  refunded_amount_cents: number;
  status: "pending" | "paid" | "failed" | "expired" | "refunded" | "canceled";
  fulfillment_status?: "pending" | "fulfilled" | "deferred_conflict" | "refunded" | "not_applicable" | string;
  deferred_conflict?: boolean;
  conflict_reason?: string | null;
  conflict_message?: string | null;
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

export interface BillingQuotaDecrease {
  field: string;
  current_limit: number | null;
  new_limit: number | null;
}

export interface BillingCheckoutQuote {
  eligible: boolean;
  subject_type: SubjectType;
  subject_id: string;
  plan_id: string;
  plan_name: string;
  billing_cycle: "monthly" | "yearly";
  order_kind: "new" | "renewal" | "renew" | "upgrade" | "monthly_to_yearly" | string;
  currency: string;
  standard_price_cents: number;
  credit_applied_cents: number;
  amount_cents: number;
  current_plan_id: string | null;
  current_plan_name: string | null;
  current_billing_cycle: "monthly" | "yearly" | "manual" | null;
  current_period_end: string | null;
  projected_period_start: string | null;
  projected_period_end: string | null;
  next_renewal_price_cents: number | null;
  quota_decreases: BillingQuotaDecrease[];
  requires_quota_decrease_ack: boolean;
  scheduled_segments_count: number;
  reason_code: string | null;
  reason_message: string | null;
  quote_snapshot_hash: string | null;
  expires_at: string | null;
  credit_items: Array<{
    segment_id?: string;
    kind?: string;
    credit_cents?: number;
  }>;
}

export interface BillingUserSummary {
  settings: {
    default_currency?: string;
    enabled_currencies?: BillingCurrency[];
    enforcement_enabled: boolean;
    subscription_management_enabled: boolean;
    checkout_enabled: boolean;
    grace_period_days: number;
    contact_email: string;
    invoice_note: string;
  };
  subscription: BillingSubscriptionSummary;
  entitlement: BillingEntitlementSummary;
  orders?: BillingOrderItem[];
}

export interface BillingPlansResponse {
  default_currency?: string;
  enabled_currencies?: BillingCurrency[];
  enforcement_enabled: boolean;
  subscription_management_enabled: boolean;
  checkout_enabled: boolean;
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
  subject_label?: string;
  buyer_username?: string;
}

export interface AdminBillingSubscriptionItem {
  subscription_id: string;
  subject_type: SubjectType;
  subject_id: string;
  subject_handle: string;
  subject_label: string;
  plan_id: string;
  plan_name: string;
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
    deferred_conflict_orders?: number;
    revenue_by_currency: Record<string, number>;
    refunded_by_currency?: Record<string, number>;
    active_subscriptions: number;
    active_subscriptions_by_subject?: Record<string, number>;
  };
  settings: BillingSettings;
  channels: BillingChannelAdmin[];
  plans: BillingPlan[];
  recent_webhooks: AdminBillingWebhookItem[];
}
