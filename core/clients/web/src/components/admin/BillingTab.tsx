import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../../i18n";
import { formatFriendlyError } from "../../lib/api";
import {
  adminBillingApi,
  type AdminPlanUpsertPayload,
} from "../../lib/billingApi";
import { PriceInputError } from "../../lib/billingPrice";
import type {
  AdminBillingOrderItem,
  AdminBillingOverview,
  AdminBillingSubscriptionItem,
  BillingChannelAdmin,
  BillingPlan,
  BillingSettings,
  SubjectType,
} from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { BillingChannelsPanel } from "./billing/BillingChannelsPanel";
import { BillingCurrenciesPanel } from "./billing/BillingCurrenciesPanel";
import { BillingOrdersSubsPanel } from "./billing/BillingOrdersSubsPanel";
import { BillingPlansPanel } from "./billing/BillingPlansPanel";
import {
  parseMibBytes,
  parseSortOrder,
  planPrices,
  type BillingSubTab,
  type ChannelDraft,
  type PlanFormState,
} from "./billing/billingTypes";

interface BillingTabProps {
  syncTick: number;
  onMutated?: () => void;
}

export function BillingTab({ syncTick, onMutated }: BillingTabProps) {
  const { t } = useT();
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

  const [orders, setOrders] = useState<AdminBillingOrderItem[]>([]);
  const [subscriptions, setSubscriptions] = useState<AdminBillingSubscriptionItem[]>([]);
  const [orderStatusFilter, setOrderStatusFilter] = useState("all");
  const [orderChannelFilter, setOrderChannelFilter] = useState("all");
  const [subjectTypeFilter, setSubjectTypeFilter] = useState("all");
  const [grantSubjectType, setGrantSubjectType] = useState<SubjectType>("user");
  const [grantIdent, setGrantIdent] = useState("");
  const [grantPlanId, setGrantPlanId] = useState("pro");
  const [grantDays, setGrantDays] = useState("30");
  const [granting, setGranting] = useState(false);
  const [confirmDeletePlanId, setConfirmDeletePlanId] = useState<string | null>(null);
  const [confirmRevokeSub, setConfirmRevokeSub] = useState(false);
  const prevChannelsRef = useRef<Record<string, BillingChannelAdmin>>({});

  const buildChannelDraft = useCallback((ch: BillingChannelAdmin): ChannelDraft => {
    const pub: Record<string, string> = {};
    for (const f of ch.schema.public_fields) {
      const val = ch.public_config[f.key];
      pub[f.key] = val !== undefined && val !== null ? String(val) : f.default_value || "";
    }
    return {
      display_name: ch.display_name,
      enabled: ch.enabled,
      environment: ch.environment,
      supported_currencies: [...ch.supported_currencies],
      public_config: pub,
      secrets: {},
      clear_secrets: [],
    };
  }, []);

  const hydrateChannelDrafts = useCallback(
    (items: BillingChannelAdmin[], forceReset = false) => {
      const prevChannels = prevChannelsRef.current;
      setChannelDrafts((prev) => {
        const next: Record<string, ChannelDraft> = {};
        for (const ch of items) {
          const fresh = buildChannelDraft(ch);
          const existing = prev[ch.channel_id];
          const prevServer = prevChannels[ch.channel_id];
          const isDirty =
            Boolean(existing) &&
            (!prevServer ||
              Object.keys(existing.secrets).length > 0 ||
              existing.clear_secrets.length > 0 ||
              JSON.stringify(existing) !== JSON.stringify(buildChannelDraft(prevServer)));
          next[ch.channel_id] = !forceReset && isDirty ? existing : fresh;
        }
        return next;
      });
      prevChannelsRef.current = Object.fromEntries(items.map((c) => [c.channel_id, c]));
    },
    [buildChannelDraft]
  );

  const loadOverviewAndChannels = useCallback(
    async ({ resetChannelDrafts = false }: { resetChannelDrafts?: boolean } = {}) => {
      try {
        const [ov, chRes, subRes] = await Promise.all([
          adminBillingApi.overview(),
          adminBillingApi.listChannels(),
          adminBillingApi.listSubscriptions("all", subjectTypeFilter),
        ]);
        setOverview(ov);
        setPlans(ov.plans);
        setSettingsDraft(ov.settings);
        setChannels(chRes.items);
        hydrateChannelDrafts(chRes.items, resetChannelDrafts);
        setSubscriptions(subRes.items);
        if (ov.plans.length > 0) {
          const paid = ov.plans.find((p) => p.monthly_price_cents > 0) || ov.plans[0];
          setGrantPlanId((prev) =>
            ov.plans.some((p) => p.plan_id === prev) ? prev : paid.plan_id
          );
        }
      } catch (err) {
        pushToast({
          message: formatFriendlyError(err, t("billing.admin.loadFailed")),
          tone: "warn",
        });
      } finally {
        setLoading(false);
      }
    },
    [hydrateChannelDrafts, pushToast, subjectTypeFilter, t]
  );

  const loadOrders = useCallback(async () => {
    try {
      const ordRes = await adminBillingApi.listOrders(
        orderStatusFilter,
        orderChannelFilter,
        subjectTypeFilter
      );
      setOrders(ordRes.items);
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, t("billing.admin.loadOrdersFailed")),
        tone: "warn",
      });
    }
  }, [orderStatusFilter, orderChannelFilter, subjectTypeFilter, pushToast, t]);

  const reloadAll = useCallback(async () => {
    await Promise.all([loadOverviewAndChannels({ resetChannelDrafts: true }), loadOrders()]);
  }, [loadOverviewAndChannels, loadOrders]);

  useEffect(() => {
    void loadOverviewAndChannels();
  }, [loadOverviewAndChannels, syncTick]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders, syncTick]);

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
      pushToast({
        message: t("billing.admin.channelSaved", { name: res.channel.display_name }),
        tone: "success",
      });
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, t("billing.admin.channelSaveFailed")),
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
        [channelId]: { ok: Boolean(res.ok), msg: res.message || t("billing.admin.testPassed") },
      }));
    } catch (err) {
      setChannelTestResults((prev) => ({
        ...prev,
        [channelId]: {
          ok: false,
          msg: formatFriendlyError(err, t("billing.admin.testFailed")),
        },
      }));
    } finally {
      setTestingChannelId(null);
    }
  };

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
        subject_type: planForm.subject_type,
        display_name: planForm.display_name.trim(),
        description: planForm.description.trim(),
        currency: planForm.currency,
        ...planPrices(planForm, settingsDraft.enabled_currencies),
        gateway_price_map: gwMap,
        daily_ai_limit: planForm.daily_ai_limit.trim() ? Number(planForm.daily_ai_limit) : null,
        max_team_members: planForm.max_team_members.trim() ? Number(planForm.max_team_members) : null,
        max_org_seats: planForm.max_org_seats.trim() ? Number(planForm.max_org_seats) : null,
        max_free_orgs: planForm.max_free_orgs.trim() ? Number(planForm.max_free_orgs) : null,
        max_attachment_bytes: parseMibBytes(
          planForm.max_attachment_mb,
          planForm.initial_max_attachment_mb,
          planForm.orig_max_attachment_bytes,
          t("billing.form.maxAttachMb")
        ),
        max_storage_bytes: parseMibBytes(
          planForm.max_storage_mb,
          planForm.initial_max_storage_mb,
          planForm.orig_max_storage_bytes,
          t("billing.form.maxStorageMb")
        ),
        features: planForm.features_text
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
        is_active: planForm.is_default_free ? true : planForm.is_active,
        is_default_free: planForm.is_default_free,
        sort_order: parseSortOrder(planForm.sort_order, t("billing.form.sortOrder")),
      };

      if (planForm.creating) {
        await adminBillingApi.createPlan(payload);
      } else {
        await adminBillingApi.updatePlan(payload.plan_id, payload);
      }
      setPlanForm(null);
      await loadOverviewAndChannels();
      onMutated?.();
      pushToast({ message: t("billing.admin.planSaved"), tone: "success" });
    } catch (err) {
      pushToast({
        message:
          err instanceof PriceInputError
            ? err.message
            : formatFriendlyError(err, t("billing.admin.planSaveFailed")),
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
        subscription_management_enabled: settingsDraft.subscription_management_enabled,
        checkout_enabled: settingsDraft.subscription_management_enabled
          ? settingsDraft.checkout_enabled
          : false,
        contact_email: settingsDraft.contact_email,
        invoice_note: settingsDraft.invoice_note,
      });
      setSettingsDraft(res.settings);
      await loadOverviewAndChannels();
      onMutated?.();
      pushToast({ message: t("billing.admin.settingsSaved"), tone: "success" });
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, t("billing.admin.settingsSaveFailed")),
        tone: "warn",
      });
    } finally {
      setSavingSettings(false);
    }
  };

  if (loading && !overview) {
    return (
      <div className="py-10 text-center text-xs text-[#6B7280]">{t("billing.admin.loading")}</div>
    );
  }

  const currencies = settingsDraft?.enabled_currencies || [];
  const enabledCurrencies = currencies.filter((c) => c.enabled);

  return (
    <div className="flex flex-col gap-6 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5E7EB] pb-3">
        <div className="inline-flex rounded-md border border-[#E5E7EB] bg-[#F8F9FA] p-0.5">
          {(
            [
              { id: "channels", label: t("billing.admin.tabChannels") },
              { id: "plans", label: t("billing.admin.tabPlans") },
              { id: "currencies", label: t("billing.admin.tabCurrencies") },
              { id: "orders", label: t("billing.admin.tabOrders") },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSubTab(item.id)}
              className={`rounded px-3 py-1.5 text-xs transition-colors ${
                subTab === item.id
                  ? "bg-white font-medium text-[#111827] shadow-2xs"
                  : "text-[#6B7280] hover:text-[#111827]"
              }`}
            >
              {item.label}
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
              ? t("billing.admin.enforcementOn", { currency: settingsDraft.default_currency })
              : t("billing.admin.enforcementOff")}
          </span>
        )}
      </div>

      {subTab === "channels" && (
        <BillingChannelsPanel
          channels={channels}
          channelDrafts={channelDrafts}
          setChannelDrafts={setChannelDrafts}
          savingChannelId={savingChannelId}
          testingChannelId={testingChannelId}
          channelTestResults={channelTestResults}
          onSaveChannel={handleSaveChannel}
          onTestChannel={handleTestChannel}
        />
      )}

      {subTab === "plans" && (
        <BillingPlansPanel
          plans={plans}
          currencies={currencies}
          enabledCurrencies={enabledCurrencies}
          defaultCurrency={settingsDraft?.default_currency || "CNY"}
          planForm={planForm}
          setPlanForm={setPlanForm}
          savingPlan={savingPlan}
          onSavePlan={handleSavePlan}
          confirmDeletePlanId={confirmDeletePlanId}
          setConfirmDeletePlanId={setConfirmDeletePlanId}
          onReload={loadOverviewAndChannels}
          onMutated={onMutated}
        />
      )}

      {subTab === "currencies" && settingsDraft && (
        <BillingCurrenciesPanel
          settingsDraft={settingsDraft}
          setSettingsDraft={setSettingsDraft}
          currencies={currencies}
          enabledCurrencies={enabledCurrencies}
          savingSettings={savingSettings}
          onSaveSettings={handleSaveSettings}
        />
      )}

      {subTab === "orders" && overview && (
        <BillingOrdersSubsPanel
          overview={overview}
          plans={plans}
          channels={channels}
          currencies={currencies}
          orders={orders}
          subscriptions={subscriptions}
          orderStatusFilter={orderStatusFilter}
          setOrderStatusFilter={setOrderStatusFilter}
          orderChannelFilter={orderChannelFilter}
          setOrderChannelFilter={setOrderChannelFilter}
          subjectTypeFilter={subjectTypeFilter}
          setSubjectTypeFilter={setSubjectTypeFilter}
          grantSubjectType={grantSubjectType}
          setGrantSubjectType={setGrantSubjectType}
          grantIdent={grantIdent}
          setGrantIdent={setGrantIdent}
          grantPlanId={grantPlanId}
          setGrantPlanId={setGrantPlanId}
          grantDays={grantDays}
          setGrantDays={setGrantDays}
          granting={granting}
          setGranting={setGranting}
          confirmRevokeSub={confirmRevokeSub}
          setConfirmRevokeSub={setConfirmRevokeSub}
          onReload={reloadAll}
          onMutated={onMutated}
        />
      )}
    </div>
  );
}
