import { getAcceptLanguage, registerErrorLocalizer } from "../i18n";
import { adminRequest } from "./adminApi";
import { getStoredToken, notifyUnauthorized, parseApiProblemResponse } from "./api";
import { toMajorString } from "./billingPrice";

registerErrorLocalizer((code, _meta, locale) => {
  switch (code) {
    case "BILLING_CONFIG_ERROR":
      return locale === "zh-CN"
        ? "支付渠道或计费配置有误，请检查后台配置后重试"
        : "Billing or payment channel configuration is invalid. Check your settings and try again.";
    case "PAYMENT_CHANNEL_DISABLED":
      return locale === "zh-CN"
        ? "当前支付方式暂未开启或配置不完整，请选择其他支付方式"
        : "This payment method is disabled or incomplete. Choose another method.";
    case "PAYMENT_GATEWAY_ERROR":
      return locale === "zh-CN"
        ? "支付网关响应异常，请稍后重试"
        : "Payment gateway request failed. Try again shortly.";
    case "CURRENCY_MISMATCH":
      return locale === "zh-CN"
        ? "所选币种暂不支持或未启用，请切换币种后重试"
        : "The selected currency is not supported or enabled.";
    case "BILLING_NOT_FOUND":
      return locale === "zh-CN"
        ? "未找到对应的套餐或订单记录"
        : "The requested plan or order was not found.";
    default:
      return null;
  }
});
import type {
  AdminBillingOrderItem,
  AdminBillingOverview,
  AdminBillingSubscriptionItem,
  BillingChannelAdmin,
  BillingCheckoutResponse,
  BillingCurrency,
  BillingOrderItem,
  BillingPlan,
  BillingPlanPriceOverride,
  BillingPlansResponse,
  BillingSettings,
  BillingUserSummary,
  PlanTier,
} from "./types";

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
    if (resp.status === 401) {
      notifyUnauthorized();
    }
    throw await parseApiProblemResponse(resp, "计费请求失败");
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
  listPlans: (currency?: string) => {
    const qs = currency ? `?${new URLSearchParams({ currency })}` : "";
    return billingRequest<BillingPlansResponse>(`/plans${qs}`);
  },
  getMe: () => billingRequest<BillingUserSummary>("/me"),
  checkout: (
    payload: {
      plan_id: string;
      billing_cycle: "monthly" | "yearly";
      payment_channel?: string;
      currency?: string;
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
  listOrders: (status = "all", channelId = "all") => {
    const qs = new URLSearchParams({ status, channel_id: channelId, limit: "100" });
    return adminRequest<{ items: AdminBillingOrderItem[]; total: number }>(`/billing/orders?${qs}`);
  },
  listSubscriptions: (status = "all") => {
    const qs = new URLSearchParams({ status, limit: "100" });
    return adminRequest<{ items: AdminBillingSubscriptionItem[]; total: number }>(
      `/billing/subscriptions?${qs}`
    );
  },
  grantSubscription: (payload: {
    target_ident: string;
    plan_id?: string;
    duration_days?: number;
    action: "grant" | "revoke";
  }) =>
    adminRequest<{ subscription: Record<string, unknown> }>("/billing/subscriptions/grant", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};
