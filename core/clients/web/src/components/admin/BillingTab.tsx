import { useCallback, useEffect, useState } from "react";
import { Check, Copy, CreditCard, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { formatFriendlyError } from "../../lib/api";
import {
  adminBillingApi,
  formatBillingPrice,
  type AdminPlanUpsertPayload,
} from "../../lib/billingApi";
import { parsePrice, PriceInputError, toMajorString } from "../../lib/billingPrice";
import type {
  AdminBillingOrderItem,
  AdminBillingOverview,
  AdminBillingSubscriptionItem,
  BillingChannelAdmin,
  BillingCurrency,
  BillingGatewayFieldSpec,
  BillingPlan,
  BillingSettings,
  PlanTier,
} from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { formatDateTime } from "./adminShared";

interface BillingTabProps {
  syncTick: number;
  onMutated?: () => void;
}

type BillingSubTab = "channels" | "plans" | "currencies" | "orders";

const ORDER_STATUS_LABELS: Record<AdminBillingOrderItem["status"], string> = {
  pending: "待支付",
  paid: "已支付",
  failed: "下单失败",
  expired: "已超时",
  refunded: "已退款",
  canceled: "已取消",
};

const SUB_STATUS_LABELS: Record<AdminBillingSubscriptionItem["status"], string> = {
  free: "免费版",
  active: "生效中",
  trialing: "试用中",
  past_due: "宽限期",
  canceled: "已取消",
  expired: "已过期",
};

interface ChannelDraft {
  display_name: string;
  enabled: boolean;
  environment: "production" | "sandbox";
  supported_currencies: string[];
  public_config: Record<string, string>;
  secrets: Record<string, string>;
  clear_secrets: string[];
}

interface PlanFormState {
  creating: boolean;
  plan_id: string;
  tier: PlanTier;
  display_name: string;
  description: string;
  currency: string;
  prices: Record<string, { monthly: string; yearly: string }>;
  gateway_price_lines: string;
  daily_ai_limit: string;
  max_team_members: string;
  max_attachment_mb: string;
  max_storage_mb: string;
  features_text: string;
  is_active: boolean;
  is_default_free: boolean;
  sort_order: string;
}

function planPrices(form: PlanFormState, currencies: BillingCurrency[]) {
  const readPrice = (code: string) => {
    const minor = currencies.find((c) => c.code === code)?.minor_unit ?? 2;
    const { monthly, yearly } = form.prices[code] ?? { monthly: "", yearly: "" };
    return {
      monthly_price_cents: parsePrice(monthly, minor, `${code} 月付价格`),
      yearly_price_cents: yearly.trim() ? parsePrice(yearly, minor, `${code} 年付价格`) : null,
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

function makePlanForm(plan: BillingPlan | null, defaultCurrency: string, currencies: BillingCurrency[]): PlanFormState {
  const minor = (code: string) => currencies.find((c) => c.code === code)?.minor_unit ?? 2;
  if (!plan) {
    return {
      creating: true,
      plan_id: "",
      tier: "pro",
      display_name: "",
      description: "",
      currency: defaultCurrency,
      prices: {},
      gateway_price_lines: "",
      daily_ai_limit: "",
      max_team_members: "",
      max_attachment_mb: "",
      max_storage_mb: "",
      features_text: "",
      is_active: true,
      is_default_free: false,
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
  return {
    creating: false,
    plan_id: plan.plan_id,
    tier: plan.tier,
    display_name: plan.display_name,
    description: plan.description,
    currency: plan.currency,
    prices,
    gateway_price_lines: Object.entries(plan.gateway_price_map || {})
      .map(([k, v]) => `${k}=${v}`)
      .join("\n"),
    daily_ai_limit: plan.daily_ai_limit !== null ? String(plan.daily_ai_limit) : "",
    max_team_members: plan.max_team_members !== null ? String(plan.max_team_members) : "",
    max_attachment_mb:
      plan.max_attachment_bytes !== null ? String(Math.round(plan.max_attachment_bytes / (1024 * 1024))) : "",
    max_storage_mb:
      plan.max_storage_bytes !== null ? String(Math.round(plan.max_storage_bytes / (1024 * 1024))) : "",
    features_text: (plan.features || []).join("\n"),
    is_active: plan.is_active,
    is_default_free: plan.is_default_free,
    sort_order: String(plan.sort_order),
  };
}

export function BillingTab({ syncTick, onMutated }: BillingTabProps) {
  const pushToast = useUIStore((s) => s.pushToast);

  const [subTab, setSubTab] = useState<BillingSubTab>("channels");
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<AdminBillingOverview | null>(null);
  const [channels, setChannels] = useState<BillingChannelAdmin[]>([]);
  const [channelDrafts, setChannelDrafts] = useState<Record<string, ChannelDraft>>({});
  const [savingChannelId, setSavingChannelId] = useState<string | null>(null);
  const [testingChannelId, setTestingChannelId] = useState<string | null>(null);
  const [channelTestResults, setChannelTestResults] = useState<
    Record<string, { ok: boolean; msg: string }>
  >({});

  const [plans, setPlans] = useState<BillingPlan[]>([]);
  const [planForm, setPlanForm] = useState<PlanFormState | null>(null);
  const [savingPlan, setSavingPlan] = useState(false);

  const [settingsDraft, setSettingsDraft] = useState<BillingSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [newCurCode, setNewCurCode] = useState("");
  const [newCurSymbol, setNewCurSymbol] = useState("");
  const [newCurName, setNewCurName] = useState("");
  const [newCurMinor, setNewCurMinor] = useState("2");

  const [orders, setOrders] = useState<AdminBillingOrderItem[]>([]);
  const [subscriptions, setSubscriptions] = useState<AdminBillingSubscriptionItem[]>([]);
  const [orderStatusFilter, setOrderStatusFilter] = useState("all");
  const [orderChannelFilter, setOrderChannelFilter] = useState("all");
  const [grantIdent, setGrantIdent] = useState("");
  const [grantPlanId, setGrantPlanId] = useState("pro");
  const [grantDays, setGrantDays] = useState("30");
  const [granting, setGranting] = useState(false);
  const [confirmDeletePlanId, setConfirmDeletePlanId] = useState<string | null>(null);
  const [confirmRevokeSub, setConfirmRevokeSub] = useState(false);

  const hydrateChannelDrafts = useCallback((items: BillingChannelAdmin[]) => {
    const drafts: Record<string, ChannelDraft> = {};
    for (const ch of items) {
      const pub: Record<string, string> = {};
      for (const f of ch.schema.public_fields) {
        const val = ch.public_config[f.key];
        pub[f.key] = val !== undefined && val !== null ? String(val) : f.default_value || "";
      }
      drafts[ch.channel_id] = {
        display_name: ch.display_name,
        enabled: ch.enabled,
        environment: ch.environment,
        supported_currencies: [...ch.supported_currencies],
        public_config: pub,
        secrets: {},
        clear_secrets: [],
      };
    }
    setChannelDrafts(drafts);
  }, []);

  const loadBillingAdmin = useCallback(async () => {
    try {
      const [ov, chRes, ordRes, subRes] = await Promise.all([
        adminBillingApi.overview(),
        adminBillingApi.listChannels(),
        adminBillingApi.listOrders(orderStatusFilter, orderChannelFilter),
        adminBillingApi.listSubscriptions("all"),
      ]);
      setOverview(ov);
      setPlans(ov.plans);
      setSettingsDraft(ov.settings);
      setChannels(chRes.items);
      hydrateChannelDrafts(chRes.items);
      setOrders(ordRes.items);
      setSubscriptions(subRes.items);
      if (ov.plans.length > 0 && !ov.plans.some((p) => p.plan_id === grantPlanId)) {
        const paid = ov.plans.find((p) => p.monthly_price_cents > 0) || ov.plans[0];
        setGrantPlanId(paid.plan_id);
      }
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, "加载商业计费数据失败"),
        tone: "warn",
      });
    } finally {
      setLoading(false);
    }
  }, [orderStatusFilter, orderChannelFilter, hydrateChannelDrafts, pushToast, grantPlanId]);

  useEffect(() => {
    void loadBillingAdmin();
  }, [loadBillingAdmin, syncTick]);

  const handleSaveChannel = async (ch: BillingChannelAdmin) => {
    const draft = channelDrafts[ch.channel_id];
    if (!draft) return;
    setSavingChannelId(ch.channel_id);
    try {
      const res = await adminBillingApi.updateChannel(ch.channel_id, {
        display_name: draft.display_name,
        enabled: draft.enabled,
        environment: draft.environment,
        supported_currencies: draft.supported_currencies,
        public_config: draft.public_config,
        secrets: draft.secrets,
        clear_secrets: draft.clear_secrets,
      });
      setChannels((prev) => prev.map((c) => (c.channel_id === ch.channel_id ? res.channel : c)));
      setChannelDrafts((prev) => ({
        ...prev,
        [ch.channel_id]: {
          ...prev[ch.channel_id],
          secrets: {},
          clear_secrets: [],
        },
      }));
      onMutated?.();
      pushToast({ message: `已保存「${res.channel.display_name}」渠道配置`, tone: "success" });
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, "保存支付渠道失败"),
        tone: "warn",
      });
    } finally {
      setSavingChannelId(null);
    }
  };

  const handleTestChannel = async (channelId: string) => {
    setTestingChannelId(channelId);
    try {
      const res = await adminBillingApi.testChannel(channelId);
      setChannelTestResults((prev) => ({
        ...prev,
        [channelId]: { ok: Boolean(res.ok), msg: res.message || "校验通过" },
      }));
    } catch (err) {
      setChannelTestResults((prev) => ({
        ...prev,
        [channelId]: {
          ok: false,
          msg: formatFriendlyError(err, "校验失败"),
        },
      }));
    } finally {
      setTestingChannelId(null);
    }
  };

  const priceInput = (code: string, cycle: "monthly" | "yearly") => ({
    value: planForm?.prices[code]?.[cycle] ?? "",
    inputMode: "decimal" as const,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      const value = event.target.value;
      setPlanForm((form) => {
        if (!form) return form;
        const price = form.prices[code] ?? { monthly: "", yearly: "" };
        return { ...form, prices: { ...form.prices, [code]: { ...price, [cycle]: value } } };
      });
    },
  });

  const handleSavePlan = async () => {
    if (!planForm || !settingsDraft) return;
    setSavingPlan(true);
    try {
      const gwMap: Record<string, string> = {};
      for (const line of planForm.gateway_price_lines.split("\n")) {
        const clean = line.trim();
        if (!clean || !clean.includes("=")) continue;
        const idx = clean.indexOf("=");
        const k = clean.slice(0, idx).trim();
        const v = clean.slice(idx + 1).trim();
        if (k && v) gwMap[k] = v;
      }

      const payload: AdminPlanUpsertPayload = {
        plan_id: planForm.plan_id.trim().toLowerCase(),
        tier: planForm.tier,
        display_name: planForm.display_name.trim(),
        description: planForm.description.trim(),
        currency: planForm.currency,
        ...planPrices(planForm, settingsDraft.enabled_currencies),
        gateway_price_map: gwMap,
        daily_ai_limit: planForm.daily_ai_limit.trim() ? Number(planForm.daily_ai_limit) : null,
        max_team_members: planForm.max_team_members.trim() ? Number(planForm.max_team_members) : null,
        max_attachment_bytes: planForm.max_attachment_mb.trim()
          ? Math.round(Number(planForm.max_attachment_mb) * 1024 * 1024)
          : null,
        max_storage_bytes: planForm.max_storage_mb.trim()
          ? Math.round(Number(planForm.max_storage_mb) * 1024 * 1024)
          : null,
        features: planForm.features_text
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
        is_active: planForm.is_active,
        is_default_free: planForm.is_default_free,
        sort_order: Number(planForm.sort_order) || 50,
      };

      if (planForm.creating) {
        await adminBillingApi.createPlan(payload);
      } else {
        await adminBillingApi.updatePlan(payload.plan_id, payload);
      }
      setPlanForm(null);
      await loadBillingAdmin();
      onMutated?.();
      pushToast({ message: "付费套餐已保存", tone: "success" });
    } catch (err) {
      pushToast({
        message: err instanceof PriceInputError ? err.message : formatFriendlyError(err, "保存套餐失败"),
        tone: "warn",
      });
    } finally {
      setSavingPlan(false);
    }
  };

  const handleSaveSettings = async () => {
    if (!settingsDraft) return;
    setSavingSettings(true);
    try {
      const res = await adminBillingApi.patchSettings({
        default_currency: settingsDraft.default_currency,
        enabled_currencies: settingsDraft.enabled_currencies,
        order_expire_minutes: settingsDraft.order_expire_minutes,
        grace_period_days: settingsDraft.grace_period_days,
        enforcement_enabled: settingsDraft.enforcement_enabled,
        contact_email: settingsDraft.contact_email,
        invoice_note: settingsDraft.invoice_note,
      });
      setSettingsDraft(res.settings);
      await loadBillingAdmin();
      onMutated?.();
      pushToast({ message: "币种与计费规则已保存", tone: "success" });
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, "保存计费规则失败"),
        tone: "warn",
      });
    } finally {
      setSavingSettings(false);
    }
  };

  if (loading && !overview) {
    return <div className="py-10 text-center text-xs text-[#6B7280]">加载商业计费配置…</div>;
  }

  const currencies = settingsDraft?.enabled_currencies || [];
  const enabledCurrencies = currencies.filter((c) => c.enabled);

  const renderSchemaField = (
    ch: BillingChannelAdmin,
    spec: BillingGatewayFieldSpec,
    isSecret: boolean
  ) => {
    const draft = channelDrafts[ch.channel_id];
    if (!draft) return null;
    const val = isSecret ? draft.secrets[spec.key] || "" : draft.public_config[spec.key] || "";
    const isSet = isSecret ? Boolean(ch.secret_fields_set[spec.key]) : false;
    const isCleared = isSecret ? draft.clear_secrets.includes(spec.key) : false;

    const updateVal = (next: string) => {
      setChannelDrafts((prev) => {
        const cur = prev[ch.channel_id];
        if (!cur) return prev;
        if (isSecret) {
          return {
            ...prev,
            [ch.channel_id]: {
              ...cur,
              secrets: { ...cur.secrets, [spec.key]: next },
              clear_secrets: next ? cur.clear_secrets.filter((k) => k !== spec.key) : cur.clear_secrets,
            },
          };
        }
        return {
          ...prev,
          [ch.channel_id]: {
            ...cur,
            public_config: { ...cur.public_config, [spec.key]: next },
          },
        };
      });
    };

    return (
      <div key={spec.key} className={spec.input_type === "textarea" ? "sm:col-span-2" : ""}>
        <div className="mb-1 flex items-center justify-between gap-2">
          <label className="text-[#374151]">
            {spec.label}
            {spec.required && <span className="ml-1 text-[#DC2626]">*</span>}
          </label>
          {isSecret && isSet && !isCleared && (
            <div className="flex items-center gap-2 text-[11px]">
              <span className="text-[#047857]">已加密保存</span>
              <button
                type="button"
                onClick={() => {
                  setChannelDrafts((prev) => ({
                    ...prev,
                    [ch.channel_id]: {
                      ...prev[ch.channel_id],
                      secrets: { ...prev[ch.channel_id].secrets, [spec.key]: "" },
                      clear_secrets: [...new Set([...prev[ch.channel_id].clear_secrets, spec.key])],
                    },
                  }));
                }}
                className="text-[#6B7280] hover:text-[#DC2626]"
              >
                清除
              </button>
            </div>
          )}
          {isSecret && isCleared && (
            <span className="text-[11px] text-[#B45309]">保存后将清除</span>
          )}
        </div>

        {spec.input_type === "select" ? (
          <select
            aria-label={spec.label}
            value={val || spec.default_value}
            onChange={(e) => updateVal(e.target.value)}
            className="w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5 text-xs text-[#111827]"
          >
            {spec.options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        ) : spec.input_type === "textarea" ? (
          <textarea
            aria-label={spec.label}
            rows={3}
            value={val}
            onChange={(e) => updateVal(e.target.value)}
            placeholder={isSet && !isCleared ? "已保存密钥（留空保持原值）" : spec.placeholder}
            className="font-mono-num w-full rounded-md border border-[#D1D5DB] px-3 py-1.5 text-[11px]"
          />
        ) : (
          <input
            aria-label={spec.label}
            type={spec.input_type === "password" ? "password" : "text"}
            value={val}
            onChange={(e) => updateVal(e.target.value)}
            placeholder={isSet && !isCleared ? "已保存密钥（留空保持原值）" : spec.placeholder}
            className="font-mono-num w-full rounded-md border border-[#D1D5DB] px-3 py-1.5 text-xs"
          />
        )}
        {spec.help_text && <p className="mt-1 text-[11px] text-[#6B7280]">{spec.help_text}</p>}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-6 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5E7EB] pb-3">
        <div className="inline-flex rounded-md border border-[#E5E7EB] bg-[#F8F9FA] p-0.5">
          {(
            [
              { id: "channels", label: "支付渠道" },
              { id: "plans", label: "付费套餐" },
              { id: "currencies", label: "币种与规则" },
              { id: "orders", label: "订单与订阅" },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`rounded px-3 py-1.5 text-xs transition-colors ${
                subTab === t.id
                  ? "bg-white font-medium text-[#111827] shadow-2xs"
                  : "text-[#6B7280] hover:text-[#111827]"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        {settingsDraft && (
          <span
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
              settingsDraft.enforcement_enabled
                ? "bg-[#ECFDF5] text-[#047857]"
                : "bg-[#FEF3C7] text-[#92400E]"
            }`}
          >
            {settingsDraft.enforcement_enabled
              ? `权益拦截已开启 · 默认 ${settingsDraft.default_currency}`
              : "权益拦截已暂停（仅展示计费配置）"}
          </span>
        )}
      </div>

      {/* Sub-tab 1: Dynamic Schema-Driven Payment Channels */}
      {subTab === "channels" && (
        <div className="flex flex-col gap-5">
          {channels.map((ch) => {
            const draft = channelDrafts[ch.channel_id];
            if (!draft) return null;
            const testRes = channelTestResults[ch.channel_id];
            return (
              <section
                key={ch.channel_id}
                className="rounded-lg border border-[#E5E7EB] bg-white p-4"
              >
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[#F3F4F6] pb-3">
                  <div className="flex items-center gap-2.5">
                    <CreditCard className="h-4 w-4 text-[#4B5563]" />
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-[#111827]">
                          {ch.display_name}
                        </span>
                        <code className="font-mono-num rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[10px] text-[#4B5563]">
                          {ch.channel_id}
                        </code>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            draft.enabled
                              ? "bg-[#ECFDF5] text-[#047857]"
                              : "bg-[#F3F4F6] text-[#6B7280]"
                          }`}
                        >
                          {draft.enabled ? "已启用" : "未启用"}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[#6B7280]">
                        <span>Webhook: {ch.webhook_url}</span>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(ch.webhook_url);
                            pushToast({ message: "已复制回调地址", tone: "info" });
                          }}
                          className="inline-flex items-center gap-0.5 text-[#0E7490] hover:underline"
                        >
                          <Copy className="h-3 w-3" />
                          复制
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <select
                      aria-label={`${ch.display_name} 环境`}
                      value={draft.environment}
                      onChange={(e) =>
                        setChannelDrafts((prev) => ({
                          ...prev,
                          [ch.channel_id]: {
                            ...prev[ch.channel_id],
                            environment: e.target.value as "production" | "sandbox",
                          },
                        }))
                      }
                      className="rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1 text-xs"
                    >
                      <option value="production">正式环境 (Production)</option>
                      <option value="sandbox">沙箱环境 (Sandbox)</option>
                    </select>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={draft.enabled}
                      aria-label={`启用 ${ch.display_name}`}
                      onClick={() =>
                        setChannelDrafts((prev) => ({
                          ...prev,
                          [ch.channel_id]: {
                            ...prev[ch.channel_id],
                            enabled: !prev[ch.channel_id].enabled,
                          },
                        }))
                      }
                      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                        draft.enabled ? "bg-[#111827]" : "bg-[#D1D5DB]"
                      }`}
                    >
                      <span
                        className={`block h-4 w-4 translate-y-0.5 rounded-full bg-white shadow-2xs transition-transform ${
                          draft.enabled ? "translate-x-4.5" : "translate-x-0.5"
                        }`}
                      />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[#374151]">渠道显示名称</label>
                    <input
                      type="text"
                      value={draft.display_name}
                      onChange={(e) =>
                        setChannelDrafts((prev) => ({
                          ...prev,
                          [ch.channel_id]: { ...prev[ch.channel_id], display_name: e.target.value },
                        }))
                      }
                      className="w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[#374151]">支持结算币种（逗号分隔）</label>
                    <input
                      type="text"
                      value={draft.supported_currencies.join(", ")}
                      onChange={(e) =>
                        setChannelDrafts((prev) => ({
                          ...prev,
                          [ch.channel_id]: {
                            ...prev[ch.channel_id],
                            supported_currencies: e.target.value
                              .split(",")
                              .map((s) => s.trim().toUpperCase())
                              .filter(Boolean),
                          },
                        }))
                      }
                      className="font-mono-num w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                    />
                  </div>
                  {ch.schema.public_fields.map((f) => renderSchemaField(ch, f, false))}
                  {ch.schema.secret_fields.map((f) => renderSchemaField(ch, f, true))}
                </div>

                {testRes && (
                  <div
                    className={`mt-3 rounded-md px-3 py-2 text-xs ${
                      testRes.ok
                        ? "bg-[#ECFDF5] text-[#047857]"
                        : "bg-[#FEF2F2] text-[#B91C1C]"
                    }`}
                  >
                    {testRes.msg}
                  </div>
                )}

                <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-[#F3F4F6] pt-3">
                  <button
                    type="button"
                    disabled={testingChannelId === ch.channel_id}
                    onClick={() => void handleTestChannel(ch.channel_id)}
                    className="rounded-md border border-[#D1D5DB] bg-white px-3 py-1.5 font-medium text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-40"
                  >
                    {testingChannelId === ch.channel_id ? "校验中…" : "校验配置与密钥"}
                  </button>
                  <button
                    type="button"
                    disabled={savingChannelId === ch.channel_id}
                    onClick={() => void handleSaveChannel(ch)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#111827] px-3.5 py-1.5 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {savingChannelId === ch.channel_id ? "保存中…" : "保存渠道"}
                  </button>
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* Sub-tab 2: Plans & Multi-Currency Pricing CRUD */}
      {subTab === "plans" && (
        <div className="flex flex-col gap-5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[#111827]">商业套餐目录与配额矩阵</h2>
              <p className="mt-0.5 text-[#6B7280]">
                可自定义主币种定价、多币种独立定价、网关 Price ID 映射以及 4 维功能限额。
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                setPlanForm(
                  makePlanForm(
                    null,
                    settingsDraft?.default_currency || "CNY",
                    currencies
                  )
                )
              }
              className="inline-flex items-center gap-1.5 rounded-md bg-[#111827] px-3 py-1.5 font-medium text-white hover:bg-[#1F2937]"
            >
              <Plus className="h-3.5 w-3.5" />
              新建套餐
            </button>
          </div>

          <div className="overflow-x-auto rounded-lg border border-[#E5E7EB]">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#F8F9FA] text-[11px] text-[#6B7280]">
                  <th className="px-4 py-2.5 font-medium">套餐</th>
                  <th className="px-4 py-2.5 font-medium">主价格（月 / 年）</th>
                  <th className="px-4 py-2.5 font-medium">AI / 成员上限</th>
                  <th className="px-4 py-2.5 font-medium">单附件 / 总空间</th>
                  <th className="px-4 py-2.5 font-medium">状态</th>
                  <th className="px-4 py-2.5 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB]">
                {plans.map((p) => (
                  <tr key={p.plan_id} className="hover:bg-[#F9FAFB]">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5 font-medium text-[#111827]">
                        <span>{p.display_name}</span>
                        {p.is_default_free && (
                          <span className="rounded bg-[#ECFEFF] px-1.5 py-0.5 text-[10px] text-[#0E7490]">
                            默认免费版
                          </span>
                        )}
                      </div>
                      <div className="font-mono-num text-[11px] text-[#6B7280]">
                        {p.plan_id} · {p.tier}
                      </div>
                    </td>
                    <td className="font-mono-num px-4 py-3 text-[#111827]">
                      {formatBillingPrice(p.monthly_price_cents, p.currency, currencies)}
                      {" / "}
                      {p.yearly_price_cents !== null
                        ? formatBillingPrice(p.yearly_price_cents, p.currency, currencies)
                        : "未开放"}
                      {Object.keys(p.pricing_overrides).length > 0 && (
                        <div className="text-[11px] text-[#6B7280]">
                          覆盖: {Object.keys(p.pricing_overrides).join(", ")}
                        </div>
                      )}
                    </td>
                    <td className="font-mono-num px-4 py-3 text-[#374151]">
                      {p.daily_ai_limit !== null ? `${p.daily_ai_limit} 次/日` : "不限"}
                      {" · "}
                      {p.max_team_members !== null ? `${p.max_team_members} 人` : "不限"}
                    </td>
                    <td className="font-mono-num px-4 py-3 text-[#374151]">
                      {p.max_attachment_bytes !== null
                        ? `${Math.round(p.max_attachment_bytes / (1024 * 1024))} MB`
                        : "不限"}
                      {" / "}
                      {p.max_storage_bytes !== null
                        ? `${Math.round(p.max_storage_bytes / (1024 * 1024))} MB`
                        : "不限"}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded px-2 py-0.5 text-[11px] ${
                          p.is_active
                            ? "bg-[#ECFDF5] text-[#047857]"
                            : "bg-[#F3F4F6] text-[#6B7280]"
                        }`}
                      >
                        {p.is_active ? "已上架" : "已下架"}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setPlanForm(
                              makePlanForm(
                                p,
                                settingsDraft?.default_currency || "CNY",
                                currencies
                              )
                            )
                          }
                          className="text-[#0E7490] hover:underline"
                        >
                          编辑
                        </button>
                        {!p.is_default_free &&
                          (confirmDeletePlanId === p.plan_id ? (
                            <span className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await adminBillingApi.deletePlan(p.plan_id);
                                    setConfirmDeletePlanId(null);
                                    await loadBillingAdmin();
                                    onMutated?.();
                                    pushToast({ message: "套餐已删除", tone: "info" });
                                  } catch (err) {
                                    pushToast({
                                      message: formatFriendlyError(err, "删除失败"),
                                      tone: "warn",
                                    });
                                  }
                                }}
                                className="rounded bg-[#DC2626] px-1.5 py-0.5 text-[10px] font-medium text-white"
                              >
                                确认删除
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeletePlanId(null)}
                                className="text-[10px] text-[#6B7280] hover:underline"
                              >
                                取消
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              aria-label={`删除套餐 ${p.display_name}`}
                              onClick={() => setConfirmDeletePlanId(p.plan_id)}
                              className="text-[#9CA3AF] hover:text-[#DC2626]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {planForm && (
            <section className="rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#111827]">
                  {planForm.creating ? "新建付费套餐" : `编辑套餐：${planForm.plan_id}`}
                </h3>
                <button
                  type="button"
                  onClick={() => setPlanForm(null)}
                  className="text-xs text-[#6B7280] hover:text-[#111827]"
                >
                  取消
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="text-[#374151]">
                  套餐 ID
                  <input
                    type="text"
                    disabled={!planForm.creating}
                    value={planForm.plan_id}
                    onChange={(e) => setPlanForm({ ...planForm, plan_id: e.target.value })}
                    placeholder="enterprise"
                    className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5 disabled:bg-[#F3F4F6]"
                  />
                </label>
                <label className="text-[#374151]">
                  显示名称
                  <input
                    type="text"
                    value={planForm.display_name}
                    onChange={(e) => setPlanForm({ ...planForm, display_name: e.target.value })}
                    placeholder="企业版"
                    className="mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
                  />
                </label>
                <label className="text-[#374151]">
                  映射核心等级
                  <select
                    value={planForm.tier}
                    onChange={(e) => setPlanForm({ ...planForm, tier: e.target.value as PlanTier })}
                    className="mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
                  >
                    <option value="free">free（免费版）</option>
                    <option value="pro">pro（专业版）</option>
                    <option value="unlimited">unlimited（无限额）</option>
                  </select>
                </label>

                <label className="text-[#374151]">
                  主定价币种
                  <select
                    value={planForm.currency}
                    onChange={(e) => setPlanForm({ ...planForm, currency: e.target.value })}
                    className="mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
                  >
                    {enabledCurrencies.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code} ({c.symbol})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-[#374151]">
                  月付价格（{planForm.currency}）
                  <input
                    type="text"
                    {...priceInput(planForm.currency, "monthly")}
                    className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
                  />
                </label>
                <label className="text-[#374151]">
                  年付价格（留空禁用年付）
                  <input
                    type="text"
                    {...priceInput(planForm.currency, "yearly")}
                    className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
                  />
                </label>

                <label className="text-[#374151]">
                  每日 AI 上限（留空不限）
                  <input
                    type="number"
                    min={0}
                    value={planForm.daily_ai_limit}
                    onChange={(e) => setPlanForm({ ...planForm, daily_ai_limit: e.target.value })}
                    className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
                  />
                </label>
                <label className="text-[#374151]">
                  工作区成员上限（留空不限）
                  <input
                    type="number"
                    min={1}
                    value={planForm.max_team_members}
                    onChange={(e) => setPlanForm({ ...planForm, max_team_members: e.target.value })}
                    className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
                  />
                </label>
                <label className="text-[#374151]">
                  单附件上限 MB（留空不限）
                  <input
                    type="number"
                    min={1}
                    value={planForm.max_attachment_mb}
                    onChange={(e) => setPlanForm({ ...planForm, max_attachment_mb: e.target.value })}
                    className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
                  />
                </label>
                <label className="text-[#374151]">
                  附件总空间 MB（留空不限）
                  <input
                    type="number"
                    min={1}
                    value={planForm.max_storage_mb}
                    onChange={(e) => setPlanForm({ ...planForm, max_storage_mb: e.target.value })}
                    className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
                  />
                </label>
                <label className="text-[#374151]">
                  排序权重
                  <input
                    type="number"
                    value={planForm.sort_order}
                    onChange={(e) => setPlanForm({ ...planForm, sort_order: e.target.value })}
                    className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
                  />
                </label>
                <label className="text-[#374151]">
                  套餐简介
                  <input
                    type="text"
                    value={planForm.description}
                    onChange={(e) => setPlanForm({ ...planForm, description: e.target.value })}
                    className="mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
                  />
                </label>
              </div>

              {/* Multi-currency price overrides */}
              {enabledCurrencies.filter((c) => c.code !== planForm.currency).length > 0 && (
                <div className="mt-4 rounded-md border border-[#E2E8F0] bg-white p-3">
                  <div className="mb-2 font-medium text-[#111827]">多币种定价覆盖（可选）</div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {enabledCurrencies
                      .filter((c) => c.code !== planForm.currency)
                      .map((c) => {
                        return (
                          <div key={c.code} className="flex items-center gap-2">
                            <span className="font-mono-num w-14 text-[11px] font-semibold text-[#374151]">
                              {c.code} ({c.symbol})
                            </span>
                            <input
                              type="text"
                              placeholder="月付"
                              aria-label={`${c.code} 月付价格`}
                              {...priceInput(c.code, "monthly")}
                              className="font-mono-num w-24 rounded border border-[#D1D5DB] px-2 py-1 text-[11px]"
                            />
                            <input
                              type="text"
                              placeholder="年付"
                              aria-label={`${c.code} 年付价格`}
                              {...priceInput(c.code, "yearly")}
                              className="font-mono-num w-24 rounded border border-[#D1D5DB] px-2 py-1 text-[11px]"
                            />
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}

              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="text-[#374151]">
                  权益卖点列表（每行一条）
                  <textarea
                    rows={3}
                    value={planForm.features_text}
                    onChange={(e) => setPlanForm({ ...planForm, features_text: e.target.value })}
                    className="mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5 text-xs"
                  />
                </label>
                <label className="text-[#374151]">
                  网关 Price ID 映射（可选，每行 `channel:cycle:CURRENCY=price_xxx`）
                  <textarea
                    rows={3}
                    value={planForm.gateway_price_lines}
                    onChange={(e) => setPlanForm({ ...planForm, gateway_price_lines: e.target.value })}
                    placeholder="stripe:monthly:USD=price_12345"
                    className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5 text-[11px]"
                  />
                </label>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-1.5 text-[#374151]">
                    <input
                      type="checkbox"
                      checked={planForm.is_active}
                      onChange={(e) => setPlanForm({ ...planForm, is_active: e.target.checked })}
                    />
                    上架对外展示
                  </label>
                  <label className="flex items-center gap-1.5 text-[#374151]">
                    <input
                      type="checkbox"
                      checked={planForm.is_default_free}
                      onChange={(e) => setPlanForm({ ...planForm, is_default_free: e.target.checked })}
                    />
                    设为到期后默认回落档
                  </label>
                </div>
                <button
                  type="button"
                  disabled={savingPlan || !planForm.plan_id.trim() || !planForm.display_name.trim()}
                  onClick={() => void handleSavePlan()}
                  className="rounded-md bg-[#111827] px-4 py-1.5 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
                >
                  {savingPlan ? "保存中…" : "保存套餐"}
                </button>
              </div>
            </section>
          )}
        </div>
      )}

      {/* Sub-tab 3: Currencies & Enforcement Rules */}
      {subTab === "currencies" && settingsDraft && (
        <div className="flex max-w-3xl flex-col gap-5">
          <section className="rounded-lg border border-[#E5E7EB] bg-white p-4">
            <h2 className="mb-3 text-sm font-semibold text-[#111827]">结算币种配置</h2>
            <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="text-[#374151]">
                默认结算币种
                <select
                  aria-label="默认结算币种"
                  value={settingsDraft.default_currency}
                  onChange={(e) =>
                    setSettingsDraft({ ...settingsDraft, default_currency: e.target.value })
                  }
                  className="mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
                >
                  {enabledCurrencies.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} · {c.name} ({c.symbol})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="divide-y divide-[#E5E7EB] rounded-md border border-[#E5E7EB]">
              {currencies.map((c, idx) => (
                <div
                  key={c.code}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                >
                  <div className="flex items-center gap-3">
                    <span className="font-mono-num w-12 font-semibold text-[#111827]">
                      {c.code}
                    </span>
                    <span className="w-8 text-[#4B5563]">{c.symbol}</span>
                    <span className="text-[#111827]">{c.name}</span>
                    <span className="text-[11px] text-[#6B7280]">小数位: {c.minor_unit}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-1.5 text-[11px] text-[#374151]">
                      <input
                        type="checkbox"
                        checked={c.enabled}
                        disabled={c.code === settingsDraft.default_currency && c.enabled}
                        onChange={(e) => {
                          const next = [...currencies];
                          next[idx] = { ...c, enabled: e.target.checked };
                          setSettingsDraft({ ...settingsDraft, enabled_currencies: next });
                        }}
                      />
                      启用
                    </label>
                    {c.code !== settingsDraft.default_currency && (
                      <button
                        type="button"
                        onClick={() =>
                          setSettingsDraft({
                            ...settingsDraft,
                            enabled_currencies: currencies.filter((item) => item.code !== c.code),
                          })
                        }
                        className="text-[#9CA3AF] hover:text-[#DC2626]"
                      >
                        移除
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-3 flex flex-wrap items-end gap-2 rounded-md border border-dashed border-[#D1D5DB] p-2.5">
              <label className="text-[11px] text-[#4B5563]">
                代码
                <input
                  type="text"
                  value={newCurCode}
                  onChange={(e) => setNewCurCode(e.target.value.toUpperCase())}
                  placeholder="JPY"
                  className="font-mono-num mt-0.5 block w-20 rounded border border-[#D1D5DB] px-2 py-1 text-xs"
                />
              </label>
              <label className="text-[11px] text-[#4B5563]">
                符号
                <input
                  type="text"
                  value={newCurSymbol}
                  onChange={(e) => setNewCurSymbol(e.target.value)}
                  placeholder="¥"
                  className="mt-0.5 block w-16 rounded border border-[#D1D5DB] px-2 py-1 text-xs"
                />
              </label>
              <label className="text-[11px] text-[#4B5563]">
                名称
                <input
                  type="text"
                  value={newCurName}
                  onChange={(e) => setNewCurName(e.target.value)}
                  placeholder="日元"
                  className="mt-0.5 block w-24 rounded border border-[#D1D5DB] px-2 py-1 text-xs"
                />
              </label>
              <label className="text-[11px] text-[#4B5563]">
                小数位
                <select
                  value={newCurMinor}
                  onChange={(e) => setNewCurMinor(e.target.value)}
                  className="font-mono-num mt-0.5 block w-16 rounded border border-[#D1D5DB] px-2 py-1 text-xs"
                >
                  {[0, 1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <button
                type="button"
                disabled={!newCurCode.trim()}
                onClick={() => {
                  const code = newCurCode.trim().toUpperCase();
                  if (currencies.some((c) => c.code === code)) return;
                  setSettingsDraft({
                    ...settingsDraft,
                    enabled_currencies: [
                      ...currencies,
                      {
                        code,
                        symbol: newCurSymbol.trim() || code,
                        name: newCurName.trim() || code,
                        minor_unit: Number(newCurMinor),
                        enabled: true,
                      },
                    ],
                  });
                  setNewCurCode("");
                  setNewCurSymbol("");
                  setNewCurName("");
                  setNewCurMinor("2");
                }}
                className="rounded border border-[#D1D5DB] bg-white px-2.5 py-1 text-xs font-medium text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-40"
              >
                + 添加币种
              </button>
            </div>
          </section>

          <section className="rounded-lg border border-[#E5E7EB] bg-white p-4">
            <h2 className="mb-3 text-sm font-semibold text-[#111827]">履约、宽限期与权益拦截规则</h2>
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-4 border-b border-[#F3F4F6] pb-3">
                <div>
                  <div className="font-medium text-[#111827]">开启商业配额与权益拦截</div>
                  <div className="text-[11px] text-[#6B7280]">
                    开启后按套餐限制每日 AI 次数、工作区人数及附件空间；关闭时保留计费下单但全员不限额。
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settingsDraft.enforcement_enabled}
                  aria-label="开启商业配额与权益拦截"
                  onClick={() =>
                    setSettingsDraft({
                      ...settingsDraft,
                      enforcement_enabled: !settingsDraft.enforcement_enabled,
                    })
                  }
                  className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                    settingsDraft.enforcement_enabled ? "bg-[#111827]" : "bg-[#D1D5DB]"
                  }`}
                >
                  <span
                    className={`block h-4 w-4 translate-y-0.5 rounded-full bg-white shadow-2xs transition-transform ${
                      settingsDraft.enforcement_enabled ? "translate-x-4.5" : "translate-x-0.5"
                    }`}
                  />
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="text-[#374151]">
                  订单超时时间（分钟）
                  <input
                    type="number"
                    min={5}
                    max={1440}
                    value={settingsDraft.order_expire_minutes}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        order_expire_minutes: Number(e.target.value) || 30,
                      })
                    }
                    className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                  />
                </label>
                <label className="text-[#374151]">
                  订阅到期宽限期（天）
                  <input
                    type="number"
                    min={0}
                    max={30}
                    value={settingsDraft.grace_period_days}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        grace_period_days: Number(e.target.value) || 0,
                      })
                    }
                    className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                  />
                </label>
                <label className="text-[#374151]">
                  商业支持联系邮箱
                  <input
                    type="email"
                    value={settingsDraft.contact_email}
                    onChange={(e) =>
                      setSettingsDraft({ ...settingsDraft, contact_email: e.target.value })
                    }
                    placeholder="billing@example.com"
                    className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                  />
                </label>
                <label className="text-[#374151]">
                  发票 / 收据备注说明
                  <input
                    type="text"
                    value={settingsDraft.invoice_note}
                    onChange={(e) =>
                      setSettingsDraft({ ...settingsDraft, invoice_note: e.target.value })
                    }
                    className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                  />
                </label>
              </div>
            </div>

            <div className="mt-4 flex justify-end">
              <button
                type="button"
                disabled={savingSettings}
                onClick={() => void handleSaveSettings()}
                className="rounded-md bg-[#111827] px-4 py-1.5 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
              >
                {savingSettings ? "保存中…" : "保存规则与币种"}
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Sub-tab 4: Orders, Subscriptions & Manual Grant */}
      {subTab === "orders" && overview && (
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-[#E5E7EB] bg-white p-3.5">
              <div className="text-[11px] text-[#6B7280]">累计支付收入</div>
              <div className="font-mono-num mt-1 text-base font-semibold text-[#111827]">
                {Object.keys(overview.stats.revenue_by_currency).length === 0
                  ? "0"
                  : Object.entries(overview.stats.revenue_by_currency)
                      .map(([cur, cents]) => formatBillingPrice(cents, cur, currencies))
                      .join(" · ")}
              </div>
            </div>
            <div className="rounded-lg border border-[#E5E7EB] bg-white p-3.5">
              <div className="text-[11px] text-[#6B7280]">已支付 / 总订单数</div>
              <div className="font-mono-num mt-1 text-base font-semibold text-[#111827]">
                {overview.stats.paid_orders} / {overview.stats.total_orders}
              </div>
            </div>
            <div className="rounded-lg border border-[#E5E7EB] bg-white p-3.5">
              <div className="text-[11px] text-[#6B7280]">活跃商业订阅</div>
              <div className="font-mono-num mt-1 text-base font-semibold text-[#111827]">
                {overview.stats.active_subscriptions}
              </div>
            </div>
          </div>

          <section className="rounded-lg border border-[#E5E7EB] bg-white p-4">
            <div className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-[#111827]">
              <ShieldAlert className="h-3.5 w-3.5 text-[#0E7490]" />
              <span>人工开通 / 延期 / 回收订阅</span>
            </div>
            <div className="flex flex-wrap items-end gap-2.5">
              <label className="text-[11px] text-[#374151]">
                用户（@username / 邮箱 / UID）
                <input
                  type="text"
                  value={grantIdent}
                  onChange={(e) => setGrantIdent(e.target.value)}
                  placeholder="@zhouyue"
                  className="mt-1 block w-48 rounded border border-[#D1D5DB] px-2.5 py-1.5 text-xs"
                />
              </label>
              <label className="text-[11px] text-[#374151]">
                目标套餐
                <select
                  value={grantPlanId}
                  onChange={(e) => setGrantPlanId(e.target.value)}
                  className="mt-1 block w-40 rounded border border-[#D1D5DB] bg-white px-2.5 py-1.5 text-xs"
                >
                  {plans.map((p) => (
                    <option key={p.plan_id} value={p.plan_id}>
                      {p.display_name} ({p.plan_id})
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-[11px] text-[#374151]">
                时长（天）
                <input
                  type="number"
                  min={1}
                  max={3650}
                  value={grantDays}
                  onChange={(e) => setGrantDays(e.target.value)}
                  className="font-mono-num mt-1 block w-24 rounded border border-[#D1D5DB] px-2.5 py-1.5 text-xs"
                />
              </label>
              <button
                type="button"
                disabled={granting || !grantIdent.trim()}
                onClick={async () => {
                  setGranting(true);
                  try {
                    await adminBillingApi.grantSubscription({
                      target_ident: grantIdent.trim(),
                      plan_id: grantPlanId,
                      duration_days: Number(grantDays) || 30,
                      action: "grant",
                    });
                    setGrantIdent("");
                    await loadBillingAdmin();
                    onMutated?.();
                    pushToast({ message: "已开通/延期订阅", tone: "success" });
                  } catch (err) {
                    pushToast({
                      message: formatFriendlyError(err, "授权失败"),
                      tone: "warn",
                    });
                  } finally {
                    setGranting(false);
                  }
                }}
                className="rounded-md bg-[#111827] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
              >
                开通 / 延期
              </button>
              {confirmRevokeSub ? (
                <div className="flex items-center gap-1.5 rounded-md border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1 text-[11px]">
                  <span className="text-[#991B1B]">确认回收「{grantIdent.trim()}」订阅？</span>
                  <button
                    type="button"
                    disabled={granting || !grantIdent.trim()}
                    onClick={async () => {
                      setGranting(true);
                      try {
                        await adminBillingApi.grantSubscription({
                          target_ident: grantIdent.trim(),
                          action: "revoke",
                        });
                        setGrantIdent("");
                        setConfirmRevokeSub(false);
                        await loadBillingAdmin();
                        onMutated?.();
                        pushToast({ message: "已回收至免费版", tone: "info" });
                      } catch (err) {
                        pushToast({
                          message: formatFriendlyError(err, "操作失败"),
                          tone: "warn",
                        });
                      } finally {
                        setGranting(false);
                      }
                    }}
                    className="rounded bg-[#DC2626] px-2 py-0.5 font-medium text-white disabled:opacity-40"
                  >
                    确认回收
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRevokeSub(false)}
                    className="rounded px-1.5 py-0.5 text-[#4B5563] hover:bg-white"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={granting || !grantIdent.trim()}
                  onClick={() => setConfirmRevokeSub(true)}
                  className="rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-1.5 text-xs font-medium text-[#B91C1C] disabled:opacity-40"
                >
                  回收至免费版
                </button>
              )}
            </div>
          </section>

          <section>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[#111827]">订单流水</h3>
              <div className="flex items-center gap-2">
                <select
                  value={orderStatusFilter}
                  onChange={(e) => setOrderStatusFilter(e.target.value)}
                  className="rounded border border-[#D1D5DB] bg-white px-2 py-1 text-[11px]"
                >
                  <option value="all">全部状态</option>
                  <option value="paid">已支付</option>
                  <option value="pending">待支付</option>
                  <option value="expired">已过期</option>
                  <option value="refunded">已退款</option>
                </select>
                <select
                  value={orderChannelFilter}
                  onChange={(e) => setOrderChannelFilter(e.target.value)}
                  className="rounded border border-[#D1D5DB] bg-white px-2 py-1 text-[11px]"
                >
                  <option value="all">全部渠道</option>
                  {channels.map((c) => (
                    <option key={c.channel_id} value={c.channel_id}>
                      {c.display_name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="overflow-x-auto rounded-lg border border-[#E5E7EB]">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-[#F8F9FA] text-[11px] text-[#6B7280]">
                    <th className="px-3 py-2 font-medium">订单号</th>
                    <th className="px-3 py-2 font-medium">用户</th>
                    <th className="px-3 py-2 font-medium">套餐 / 周期</th>
                    <th className="px-3 py-2 font-medium">渠道 / 金额</th>
                    <th className="px-3 py-2 font-medium">状态</th>
                    <th className="px-3 py-2 font-medium">时间</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E7EB]">
                  {orders.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-[#9CA3AF]">
                        暂无订单记录
                      </td>
                    </tr>
                  ) : (
                    orders.map((o) => (
                      <tr key={o.order_id}>
                        <td className="font-mono-num px-3 py-2 text-[11px] text-[#111827]">
                          {o.order_id}
                        </td>
                        <td className="px-3 py-2">
                          {o.user_display_name || o.user_id}
                          {o.username && (
                            <span className="font-mono-num ml-1 text-[11px] text-[#6B7280]">
                              @{o.username}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          {o.plan_name_snapshot} · {o.billing_cycle === "yearly" ? "年付" : "月付"}
                        </td>
                        <td className="font-mono-num px-3 py-2">
                          {o.channel_id} · {formatBillingPrice(o.amount_cents, o.currency, currencies)}
                        </td>
                        <td className="px-3 py-2">{ORDER_STATUS_LABELS[o.status] ?? o.status}</td>
                        <td className="font-mono-num px-3 py-2 text-[11px] text-[#6B7280]">
                          {formatDateTime(o.created_at)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-xs font-semibold text-[#111827]">用户订阅状态</h3>
            <div className="overflow-x-auto rounded-lg border border-[#E5E7EB]">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-[#F8F9FA] text-[11px] text-[#6B7280]">
                    <th className="px-3 py-2 font-medium">用户</th>
                    <th className="px-3 py-2 font-medium">套餐</th>
                    <th className="px-3 py-2 font-medium">状态</th>
                    <th className="px-3 py-2 font-medium">来源渠道</th>
                    <th className="px-3 py-2 font-medium">到期时间</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E7EB]">
                  {subscriptions.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-[#9CA3AF]">
                        暂无订阅记录
                      </td>
                    </tr>
                  ) : (
                    subscriptions.map((s) => (
                      <tr key={s.subscription_id}>
                        <td className="px-3 py-2">
                          {s.user_display_name} (@{s.username})
                        </td>
                        <td className="px-3 py-2">
                          {s.plan_name} ({s.plan_tier})
                        </td>
                        <td className="px-3 py-2">{SUB_STATUS_LABELS[s.status] ?? s.status}</td>
                        <td className="font-mono-num px-3 py-2 text-[11px] text-[#6B7280]">
                          {s.channel_id || "—"}
                        </td>
                        <td className="font-mono-num px-3 py-2 text-[11px] text-[#6B7280]">
                          {formatDateTime(s.current_period_end)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
