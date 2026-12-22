import { t } from "../i18n";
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
  get pending() {
    return t("billing.orderStatus.pending");
  },
  get paid() {
    return t("billing.orderStatus.paid");
  },
  get failed() {
    return t("billing.orderStatus.failed");
  },
  get expired() {
    return t("billing.orderStatus.expired");
  },
  get refunded() {
    return t("billing.orderStatus.refunded");
  },
  get canceled() {
    return t("billing.orderStatus.canceled");
  },
};

export const SUB_STATUS_LABELS: Record<AdminBillingSubscriptionItem["status"], string> = {
  get free() {
    return t("billing.subStatus.free");
  },
  get active() {
    return t("billing.subStatus.active");
  },
  get trialing() {
    return t("billing.subStatus.trialing");
  },
  get past_due() {
    return t("billing.subStatus.past_due");
  },
  get canceled() {
    return t("billing.subStatus.canceled");
  },
  get expired() {
    return t("billing.subStatus.expired");
  },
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
