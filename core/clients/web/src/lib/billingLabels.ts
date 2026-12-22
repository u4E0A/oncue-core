import type {
  AdminBillingSubscriptionItem,
  BillingOrderItem,
  BillingPlan,
} from "./types";

/**
 * Shared billing label maps and currency price resolution helper.
 *
 * IMPORTANT: Import strictly from lazy-loaded billing tabs (`admin/BillingTab*`
 * and `settings/BillingTab*`) so billing code stays out of the initial bundle.
 */
export const ORDER_STATUS_LABELS: Record<BillingOrderItem["status"], string> = {
  pending: "待支付",
  paid: "已支付",
  failed: "下单失败",
  expired: "已超时",
  refunded: "已退款",
  canceled: "已取消",
};

export const SUB_STATUS_LABELS: Record<AdminBillingSubscriptionItem["status"], string> = {
  free: "免费版",
  active: "生效中",
  trialing: "试用中",
  past_due: "宽限期",
  canceled: "已取消",
  expired: "已过期",
};

export function resolvePriceCents(
  plan: BillingPlan,
  cycle: "monthly" | "yearly",
  currency: string
): { cents: number | null; supported: boolean } {
  const cur = currency.toUpperCase();
  if (plan.pricing_overrides && plan.pricing_overrides[cur]) {
    const ov = plan.pricing_overrides[cur];
    return {
      cents: cycle === "yearly" ? ov.yearly_price_cents : ov.monthly_price_cents,
      supported: true,
    };
  }
  if (plan.currency.toUpperCase() === cur) {
    return {
      cents: cycle === "yearly" ? plan.yearly_price_cents : plan.monthly_price_cents,
      supported: true,
    };
  }
  return { cents: null, supported: false };
}
