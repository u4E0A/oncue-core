import type { PlanTier } from "./domain";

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
