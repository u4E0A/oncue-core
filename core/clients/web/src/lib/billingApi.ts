import { getAcceptLanguage, registerErrorLocalizer, t } from "../i18n";
import { adminRequest } from "./adminApi";
import { getStoredToken, NON_SESSION_401_CODES, notifyUnauthorized, parseApiProblemResponse } from "./api";
import { toMajorString } from "./billingPrice";
import type {
  AdminBillingOrderItem,
  AdminBillingOverview,
  AdminBillingSubscriptionItem,
  BillingChannelAdmin,
  BillingCheckoutQuote,
  BillingCheckoutResponse,
  BillingCurrency,
  BillingOrderItem,
  BillingPlan,
  BillingPlanPriceOverride,
  BillingPlansResponse,
  BillingSettings,
  BillingUserSummary,
  SubjectType,
} from "./types";

registerErrorLocalizer((code) => {
  switch (code) {
    case "BILLING_CONFIG_ERROR":
      return t("billing.err.configError");
    case "PAYMENT_CHANNEL_DISABLED":
      return t("billing.err.channelDisabled");
    case "PAYMENT_GATEWAY_ERROR":
      return t("billing.err.gatewayError");
    case "CURRENCY_MISMATCH":
      return t("billing.err.currencyMismatch");
    case "BILLING_NOT_FOUND":
      return t("billing.err.notFound");
    default:
      return null;
  }
});

async function billingRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type") && init.body) {
    headers.set("Content-Type", "application/json");
  }
  const tok = getStoredToken();
  if (tok && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${tok}`);
  }
  if (!headers.has("Accept-Language")) {
    headers.set("Accept-Language", getAcceptLanguage());
  }
  const resp = await fetch(`/api/v1/billing${path}`, {
    ...init,
    headers,
    credentials: "include",
  });
  if (!resp.ok) {
    const problem = await parseApiProblemResponse(resp, t("billing.err.requestFailed"));
    if (resp.status === 401 && !NON_SESSION_401_CODES.has(problem.code)) {
      notifyUnauthorized();
    }
    throw problem;
  }
  return (await resp.json()) as T;
}

export function formatBillingPrice(
  amountCents: number,
  currencyCode: string,
  currencies?: BillingCurrency[]
): string {
  const code = currencyCode.toUpperCase();
  const meta = currencies?.find((c) => c.code.toUpperCase() === code);
  const symbol = meta?.symbol ?? (code === "CNY" ? "¥" : code === "USD" ? "$" : `${code} `);
  const minor = meta?.minor_unit ?? 2;
  return `${symbol}${toMajorString(amountCents, minor)}`;
}

export const billingApi = {
  listPlans: (currency?: string, subjectType?: SubjectType) => {
    const qs = new URLSearchParams();
    if (currency) qs.set("currency", currency);
    if (subjectType) qs.set("subject_type", subjectType);
    const suffix = qs.toString() ? `?${qs}` : "";
    return billingRequest<BillingPlansResponse>(`/plans${suffix}`);
  },
  getMe: () => billingRequest<BillingUserSummary>("/me"),
  getOrgBilling: (orgId: string) =>
    billingRequest<BillingUserSummary>(`/organizations/${encodeURIComponent(orgId)}`),
  quoteCheckout: (payload: {
    subject_type: SubjectType;
    subject_id?: string | null;
    plan_id: string;
    billing_cycle: "monthly" | "yearly";
    currency?: string;
  }) =>
    billingRequest<{ quote: BillingCheckoutQuote }>("/quote", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  checkout: (
    payload: {
      subject_type?: SubjectType;
      subject_id?: string | null;
      plan_id: string;
      billing_cycle: "monthly" | "yearly";
      payment_channel?: string;
      currency?: string;
      quote_snapshot_hash?: string | null;
      ack_quota_decrease?: boolean;
      success_url?: string;
      cancel_url?: string;
    },
    idempotencyKey?: string
  ) =>
    billingRequest<BillingCheckoutResponse>("/checkout", {
      method: "POST",
      headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    }),
  listOrders: (limit = 30) =>
    billingRequest<{ items: BillingOrderItem[]; total: number }>(`/orders?limit=${limit}`),
  getOrder: (orderId: string) =>
    billingRequest<{ order: BillingOrderItem }>(`/orders/${encodeURIComponent(orderId)}`),
};

export interface AdminPlanUpsertPayload {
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
}

export const adminBillingApi = {
  overview: () => adminRequest<AdminBillingOverview>("/billing/overview"),
  getSettings: () => adminRequest<{ settings: BillingSettings }>("/billing/settings"),
  patchSettings: (payload: {
    default_currency?: string;
    enabled_currencies?: BillingCurrency[];
    order_expire_minutes?: number;
    grace_period_days?: number;
    enforcement_enabled?: boolean;
    subscription_management_enabled?: boolean;
    checkout_enabled?: boolean;
    contact_email?: string;
    invoice_note?: string;
  }) =>
    adminRequest<{ settings: BillingSettings }>("/billing/settings", {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  listChannels: () => adminRequest<{ items: BillingChannelAdmin[] }>("/billing/channels"),
  updateChannel: (
    channelId: string,
    payload: {
      display_name?: string;
      enabled?: boolean;
      environment?: "production" | "sandbox";
      supported_currencies?: string[];
      public_config?: Record<string, unknown>;
      secrets?: Record<string, string>;
      clear_secrets?: string[];
      sort_order?: number;
    }
  ) =>
    adminRequest<{ channel: BillingChannelAdmin }>(
      `/billing/channels/${encodeURIComponent(channelId)}`,
      { method: "PUT", body: JSON.stringify(payload) }
    ),
  testChannel: (channelId: string) =>
    adminRequest<{ ok: boolean; channel_id: string; message: string; [k: string]: unknown }>(
      `/billing/channels/${encodeURIComponent(channelId)}/test`,
      { method: "POST" }
    ),
  listPlans: () => adminRequest<{ items: BillingPlan[] }>("/billing/plans"),
  createPlan: (payload: AdminPlanUpsertPayload) =>
    adminRequest<{ plan: BillingPlan }>("/billing/plans", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updatePlan: (planId: string, payload: AdminPlanUpsertPayload) =>
    adminRequest<{ plan: BillingPlan }>(`/billing/plans/${encodeURIComponent(planId)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deletePlan: (planId: string) =>
    adminRequest<{ deleted: boolean; plan_id: string }>(
      `/billing/plans/${encodeURIComponent(planId)}`,
      { method: "DELETE" }
    ),
  listOrders: (status = "all", channelId = "all", subjectType = "all") => {
    const qs = new URLSearchParams({ status, channel_id: channelId, limit: "100" });
    if (subjectType !== "all") qs.set("subject_type", subjectType);
    return adminRequest<{ items: AdminBillingOrderItem[]; total: number }>(`/billing/orders?${qs}`);
  },
  listSubscriptions: (status = "all", subjectType = "all") => {
    const qs = new URLSearchParams({ status, limit: "100" });
    if (subjectType !== "all") qs.set("subject_type", subjectType);
    return adminRequest<{ items: AdminBillingSubscriptionItem[]; total: number }>(
      `/billing/subscriptions?${qs}`
    );
  },
  grantSubscription: (payload: {
    subject_type: SubjectType;
    target_ident: string;
    plan_id?: string;
    duration_days?: number;
    action: "grant" | "revoke";
  }) =>
    adminRequest<{ subscription: Record<string, unknown> }>("/billing/subscriptions/grant", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  reconcileOrder: (
    orderId: string,
    payload: { action: "mark_resolved" | "mark_refunded"; note?: string }
  ) =>
    adminRequest<{ order: AdminBillingOrderItem }>(
      `/billing/orders/${encodeURIComponent(orderId)}/reconcile`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
};
