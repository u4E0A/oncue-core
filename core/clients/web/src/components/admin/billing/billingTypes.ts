import { t } from "../../../i18n";
import type { AdminPlanUpsertPayload } from "../../../lib/billingApi";
import { parsePrice, PriceInputError, toMajorString } from "../../../lib/billingPrice";
import type { BillingCurrency, BillingPlan, SubjectType } from "../../../lib/types";

const MIB_BYTES = 1024 * 1024;

export function formatMibInput(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes === 0) return "0";
  return Number((bytes / MIB_BYTES).toFixed(6)).toString();
}

export function parseMibBytes(
  raw: string,
  initialRaw: string,
  origBytes: number | null,
  label: string
): number | null {
  if (raw === initialRaw) return origBytes;
  const clean = raw.trim();
  if (!clean) return null;
  const val = Number(clean);
  if (!Number.isFinite(val) || val < 0) {
    throw new PriceInputError(`${label}: invalid non-negative number`);
  }
  return Math.round(val * MIB_BYTES);
}

export function parseSortOrder(raw: string, label: string): number {
  const clean = raw.trim();
  if (clean === "") return 50;
  const val = Number(clean);
  if (!Number.isInteger(val) || val < 0 || val > 10000) {
    throw new PriceInputError(`${label}: must be an integer between 0 and 10000`);
  }
  return val;
}

export type BillingSubTab = "channels" | "plans" | "currencies" | "orders";

export interface ChannelDraft {
  display_name: string;
  enabled: boolean;
  environment: "production" | "sandbox";
  supported_currencies: string[];
  public_config: Record<string, string>;
  secrets: Record<string, string>;
  clear_secrets: string[];
}

export interface PlanFormState {
  creating: boolean;
  plan_id: string;
  subject_type: SubjectType;
  display_name: string;
  description: string;
  currency: string;
  prices: Record<string, { monthly: string; yearly: string }>;
  gateway_price_lines: string;
  daily_ai_limit: string;
  max_team_members: string;
  max_org_seats: string;
  max_free_orgs: string;
  max_attachment_mb: string;
  initial_max_attachment_mb: string;
  orig_max_attachment_bytes: number | null;
  max_storage_mb: string;
  initial_max_storage_mb: string;
  orig_max_storage_bytes: number | null;
  features_text: string;
  is_active: boolean;
  is_default_free: boolean;
  was_default_free: boolean;
  sort_order: string;
}

export function planPrices(form: PlanFormState, currencies: BillingCurrency[]) {
  const readPrice = (code: string) => {
    const minor = currencies.find((c) => c.code === code)?.minor_unit ?? 2;
    const { monthly, yearly } = form.prices[code] ?? { monthly: "", yearly: "" };
    return {
      monthly_price_cents: parsePrice(
        monthly,
        minor,
        t("billing.form.monthlyPriceLabel", { currency: code })
      ),
      yearly_price_cents: yearly.trim()
        ? parsePrice(yearly, minor, t("billing.form.yearlyPriceLabel", { currency: code }))
        : null,
    };
  };
  const primary = readPrice(form.currency);
  const overrides: AdminPlanUpsertPayload["pricing_overrides"] = {};
  for (const [code, price] of Object.entries(form.prices)) {
    if (code !== form.currency && (price.monthly.trim() || price.yearly.trim())) {
      overrides[code] = readPrice(code);
    }
  }
  return { ...primary, pricing_overrides: overrides };
}

export function makePlanForm(
  plan: BillingPlan | null,
  defaultCurrency: string,
  currencies: BillingCurrency[]
): PlanFormState {
  const minor = (code: string) => currencies.find((c) => c.code === code)?.minor_unit ?? 2;
  if (!plan) {
    return {
      creating: true,
      plan_id: "",
      subject_type: "user",
      display_name: "",
      description: "",
      currency: defaultCurrency,
      prices: {},
      gateway_price_lines: "",
      daily_ai_limit: "",
      max_team_members: "",
      max_org_seats: "",
      max_free_orgs: "",
      max_attachment_mb: "",
      initial_max_attachment_mb: "",
      orig_max_attachment_bytes: null,
      max_storage_mb: "",
      initial_max_storage_mb: "",
      orig_max_storage_bytes: null,
      features_text: "",
      is_active: true,
      is_default_free: false,
      was_default_free: false,
      sort_order: "40",
    };
  }
  const prices: PlanFormState["prices"] = {};
  for (const [code, ov] of Object.entries({ [plan.currency]: plan, ...plan.pricing_overrides })) {
    const mu = minor(code);
    prices[code] = {
      monthly: toMajorString(ov.monthly_price_cents, mu),
      yearly: toMajorString(ov.yearly_price_cents, mu),
    };
  }
  const initialAttach = formatMibInput(plan.max_attachment_bytes);
  const initialStorage = formatMibInput(plan.max_storage_bytes);
  return {
    creating: false,
    plan_id: plan.plan_id,
    subject_type: plan.subject_type,
    display_name: plan.display_name,
    description: plan.description,
    currency: plan.currency,
    prices,
    gateway_price_lines: Object.entries(plan.gateway_price_map || {})
      .map(([k, v]) => `${k}=${v}`)
      .join("\n"),
    daily_ai_limit: plan.daily_ai_limit !== null ? String(plan.daily_ai_limit) : "",
    max_team_members: plan.max_team_members !== null ? String(plan.max_team_members) : "",
    max_org_seats: plan.max_org_seats !== null ? String(plan.max_org_seats) : "",
    max_free_orgs: plan.max_free_orgs !== null ? String(plan.max_free_orgs) : "",
    max_attachment_mb: initialAttach,
    initial_max_attachment_mb: initialAttach,
    orig_max_attachment_bytes: plan.max_attachment_bytes,
    max_storage_mb: initialStorage,
    initial_max_storage_mb: initialStorage,
    orig_max_storage_bytes: plan.max_storage_bytes,
    features_text: (plan.features || []).join("\n"),
    is_active: plan.is_active,
    is_default_free: plan.is_default_free,
    was_default_free: plan.is_default_free,
    sort_order: String(plan.sort_order),
  };
}
