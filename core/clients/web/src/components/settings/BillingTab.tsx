import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Check, ShieldCheck } from "lucide-react";
import { formatIntlDate, useT } from "../../i18n";
import { api, formatFriendlyError } from "../../lib/api";
import { billingApi, formatBillingPrice } from "../../lib/billingApi";
import { resolvePriceCents } from "../../lib/billingLabels";
import { formatBytes } from "../../lib/format";
import type {
  BillingCheckoutQuote,
  BillingPlan,
  BillingPlansResponse,
  BillingUserSummary,
  Capabilities,
  Organization,
  SubjectType,
} from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { CueSelect } from "../ui/CueSelect";
import {
  BillingCheckoutModal,
  type ActiveCheckoutState,
} from "./billing/BillingCheckoutModal";
import { BillingOrdersList } from "./billing/BillingOrdersList";
import { BillingPlanCards } from "./billing/BillingPlanCards";

interface BillingSettingsTabProps {
  open: boolean;
  capabilities?: Capabilities;
  onChanged: () => void;
}

export function BillingTab({ open, capabilities, onChanged }: BillingSettingsTabProps) {
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const billingSyncTick = useUIStore((s) => s.billingSyncTick);

  const subMgmtEnabled = Boolean(capabilities?.commercial?.subscription_management);
  const checkoutEnabled = subMgmtEnabled && Boolean(capabilities?.commercial?.checkout_enabled);

  const [loading, setLoading] = useState(true);
  const [ownerOrgs, setOwnerOrgs] = useState<Organization[]>([]);
  const [subjectKey, setSubjectKey] = useState<string>("user");
  const [summary, setSummary] = useState<BillingUserSummary | null>(null);
  const [catalog, setCatalog] = useState<BillingPlansResponse | null>(null);
  const [billingCycle, setBillingCycle] = useState<"monthly" | "yearly">("monthly");
  const [selectedCurrency, setSelectedCurrency] = useState<string>("CNY");
  const [selectedChannel, setSelectedChannel] = useState<string>("");
  const [submittingPlanId, setSubmittingPlanId] = useState<string | null>(null);
  const [activeCheckout, setActiveCheckout] = useState<ActiveCheckoutState | null>(null);
  const [pendingQuote, setPendingQuote] = useState<{
    plan: BillingPlan;
    quote: BillingCheckoutQuote;
    ackDecrease: boolean;
  } | null>(null);

  const subjectType: SubjectType = subjectKey === "user" ? "user" : "organization";
  const subjectId = subjectKey === "user" ? undefined : subjectKey;

  const loadData = useCallback(
    async (currencyOverride?: string, targetKey = subjectKey) => {
      const st: SubjectType = targetKey === "user" ? "user" : "organization";
      try {
        const sumPromise =
          st === "organization" ? billingApi.getOrgBilling(targetKey) : billingApi.getMe();
        if (!subMgmtEnabled) {
          const sumRes = await sumPromise;
          setSummary(sumRes);
          setCatalog(null);
          return;
        }
        const [sumRes, planRes] = await Promise.all([
          sumPromise,
          billingApi.listPlans(currencyOverride, st),
        ]);
        setSummary(sumRes);
        setCatalog(planRes);
        const nextCur = currencyOverride || planRes.default_currency || "CNY";
        setSelectedCurrency(nextCur);
        const validChannels = planRes.channels.filter((c) =>
          c.supported_currencies.includes(nextCur)
        );
        setSelectedChannel((prev) =>
          validChannels.some((c) => c.channel_id === prev)
            ? prev
            : validChannels[0]?.channel_id || ""
        );
      } catch (err) {
        pushToast({
          message: formatFriendlyError(err, t("billing.user.loadFailed")),
          tone: "warn",
        });
      } finally {
        setLoading(false);
      }
    },
    [pushToast, subMgmtEnabled, subjectKey, t]
  );

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setPendingQuote(null);
    api
      .listOrganizations()
      .then((res) => {
        if (!cancelled) {
          setOwnerOrgs(res.items.filter((o) => o.my_role === "OWNER"));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setOwnerOrgs([]);
        }
      });
    void loadData(undefined, subjectKey);
    return () => {
      cancelled = true;
    };
  }, [open, loadData, subjectKey, billingSyncTick]);

  // Poll QR checkout order status every 3s while pending modal is open
  useEffect(() => {
    if (
      !activeCheckout ||
      activeCheckout.paid ||
      activeCheckout.deferredConflict ||
      activeCheckout.terminalStatus
    ) {
      return;
    }
    const pollingOrderId = activeCheckout.orderId;
    const timer = window.setInterval(() => {
      billingApi
        .getOrder(pollingOrderId)
        .then((res) => {
          const ord = res.order;
          if (ord.status === "paid") {
            if (ord.deferred_conflict) {
              setActiveCheckout((prev) =>
                prev && prev.orderId === pollingOrderId
                  ? {
                      ...prev,
                      deferredConflict: true,
                      conflictMessage: ord.conflict_message || null,
                    }
                  : prev
              );
              pushToast({
                message: ord.conflict_message || t("billing.user.deferredConflictToast"),
                tone: "warn",
              });
            } else {
              setActiveCheckout((prev) =>
                prev && prev.orderId === pollingOrderId ? { ...prev, paid: true } : prev
              );
              pushToast({ message: t("billing.user.paidToast"), tone: "success" });
            }
            void loadData(selectedCurrency);
            onChanged();
          } else if (
            ord.status === "failed" ||
            ord.status === "expired" ||
            ord.status === "refunded" ||
            ord.status === "canceled"
          ) {
            setActiveCheckout((prev) =>
              prev && prev.orderId === pollingOrderId
                ? { ...prev, terminalStatus: ord.status }
                : prev
            );
            void loadData(selectedCurrency);
          }
        })
        .catch(() => {});
    }, 3000);
    return () => window.clearInterval(timer);
  }, [activeCheckout, loadData, selectedCurrency, onChanged, pushToast, t]);

  const handleCurrencyChange = async (cur: string) => {
    setSelectedCurrency(cur);
    if (!subMgmtEnabled) return;
    try {
      const planRes = await billingApi.listPlans(cur, subjectType);
      setCatalog(planRes);
      const validChannels = planRes.channels.filter((c) =>
        c.supported_currencies.includes(cur)
      );
      setSelectedChannel(validChannels[0]?.channel_id || "");
    } catch {
      // keep existing catalog
    }
  };

  const handleRequestQuote = async (plan: BillingPlan) => {
    if (!checkoutEnabled) return;
    const priceInfo = resolvePriceCents(plan, billingCycle, selectedCurrency);
    if (!priceInfo.supported || priceInfo.cents === null || priceInfo.cents <= 0) return;
    if (!selectedChannel) {
      pushToast({ message: t("billing.user.noChannel"), tone: "warn" });
      return;
    }

    setSubmittingPlanId(plan.plan_id);
    try {
      const res = await billingApi.quoteCheckout({
        subject_type: subjectType,
        subject_id: subjectId,
        plan_id: plan.plan_id,
        billing_cycle: billingCycle,
        currency: selectedCurrency,
      });
      setPendingQuote({ plan, quote: res.quote, ackDecrease: false });
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, t("billing.user.checkoutFailed")),
        tone: "warn",
      });
    } finally {
      setSubmittingPlanId(null);
    }
  };

  const handleConfirmCheckout = async () => {
    if (!pendingQuote || !pendingQuote.quote.eligible) return;
    const { plan, quote, ackDecrease } = pendingQuote;
    if (quote.requires_quota_decrease_ack && !ackDecrease) return;
    setSubmittingPlanId(plan.plan_id);
    try {
      const idemKey = `chk_${subjectType}_${plan.plan_id}_${billingCycle}_${selectedCurrency}_${Date.now()}`;
      const res = await billingApi.checkout(
        {
          subject_type: subjectType,
          subject_id: subjectId,
          plan_id: plan.plan_id,
          billing_cycle: billingCycle,
          payment_channel: selectedChannel,
          currency: selectedCurrency,
          quote_snapshot_hash: quote.quote_snapshot_hash,
          ack_quota_decrease: ackDecrease,
        },
        idemKey
      );
      setPendingQuote(null);
      const amountLabel = formatBillingPrice(
        quote.amount_cents,
        quote.currency,
        catalog?.enabled_currencies
      );
      if (res.checkout_mode === "qrcode" && res.qr_code_url) {
        setActiveCheckout({
          orderId: res.order_id,
          planName: plan.display_name,
          amountLabel,
          channelId: res.channel,
          res,
          paid: false,
        });
      } else if (res.checkout_url) {
        if (typeof window !== "undefined") {
          window.open(res.checkout_url, "_blank", "noopener,noreferrer");
        }
        setActiveCheckout({
          orderId: res.order_id,
          planName: plan.display_name,
          amountLabel,
          channelId: res.channel,
          res,
          paid: false,
        });
      }
      await loadData(selectedCurrency);
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, t("billing.user.checkoutFailed")),
        tone: "warn",
      });
    } finally {
      setSubmittingPlanId(null);
    }
  };

  if (loading && !summary) {
    return (
      <div className="py-10 text-center text-xs text-[#64748B]">{t("billing.user.loading")}</div>
    );
  }

  const currencies = catalog?.enabled_currencies || summary?.settings.enabled_currencies || [];
  const ent = summary?.entitlement;
  const sub = summary?.subscription;
  const availableChannels = (catalog?.channels || []).filter((c) =>
    c.supported_currencies.includes(selectedCurrency)
  );

  return (
    <div className="flex flex-col gap-5">
      {ownerOrgs.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2">
          <span className="text-[11px] font-medium text-[#475569]">
            {t("billing.subject.switcherLabel")}
          </span>
          <CueSelect
            ariaLabel={t("billing.subject.switcherLabel")}
            size="sm"
            value={subjectKey}
            onValueChange={(nextKey) => {
              setSubjectKey(nextKey);
              setPendingQuote(null);
              setActiveCheckout(null);
              setLoading(true);
            }}
            options={[
              { value: "user", label: t("billing.subject.user") },
              ...ownerOrgs.map((o) => ({ value: o.org_id, label: `${o.name} (${t("billing.subject.organization")})` })),
            ]}
          />
        </div>
      )}

      {ent && sub && (
        <div className="rounded-xl border border-[#CBD5E1] bg-gradient-to-br from-[#F8FAFC] via-white to-[#ECFEFF]/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-[#0F172A]">
                  {ent.plan_name || t("billing.user.currentPlanFallback")}
                </span>
                <span className="rounded-full bg-[#ECFEFF] px-2 py-0.5 text-[10px] font-medium text-[#0E7490]">
                  {sub.status === "active"
                    ? t("billing.subStatus.active")
                    : sub.status === "past_due"
                      ? t("billing.subStatus.past_due")
                      : sub.status === "expired"
                        ? t("billing.user.statusExpiredFree")
                        : t("billing.subStatus.free")}
                </span>
              </div>
              {sub.current_period_end && (
                <div className="mt-0.5 text-[11px] text-[#64748B]">
                  {t("billing.user.validUntil", {
                    date: formatIntlDate(new Date(sub.current_period_end), {
                      year: "numeric",
                      month: "2-digit",
                      day: "2-digit",
                    }),
                  })}
                </div>
              )}
            </div>
            {summary?.settings.contact_email && (
              <span className="text-[11px] text-[#64748B]">
                {t("billing.user.contact", { email: summary.settings.contact_email })}
              </span>
            )}
          </div>

          <div
            className={`mt-3 grid grid-cols-2 gap-2.5 ${
              subjectType === "user" && ent.max_free_orgs !== null
                ? "sm:grid-cols-5"
                : "sm:grid-cols-4"
            }`}
          >
            <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5">
              <div className="text-[10px] text-[#64748B]">{t("billing.user.quotaAi")}</div>
              <div className="font-mono-num mt-0.5 text-xs font-semibold text-[#0F172A]">
                {ent.daily_ai_limit !== null
                  ? `${ent.used_ai_today} / ${ent.daily_ai_limit}`
                  : `${ent.used_ai_today} / ${t("billing.user.unlimited")}`}
              </div>
            </div>
            <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5">
              <div className="text-[10px] text-[#64748B]">
                {subjectType === "organization"
                  ? t("billing.user.quotaOrgSeats")
                  : t("billing.user.quotaMembers")}
              </div>
              <div className="font-mono-num mt-0.5 text-xs font-semibold text-[#0F172A]">
                {subjectType === "organization"
                  ? ent.max_org_seats !== null
                    ? `${ent.seat_count ?? 0} / ${ent.max_org_seats}`
                    : t("billing.user.unlimited")
                  : ent.max_team_members !== null
                    ? t("billing.user.quotaMembersVal", { count: ent.max_team_members })
                    : t("billing.user.unlimited")}
              </div>
            </div>
            <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5">
              <div className="text-[10px] text-[#64748B]">{t("billing.user.quotaMaxAttach")}</div>
              <div className="font-mono-num mt-0.5 text-xs font-semibold text-[#0F172A]">
                {ent.max_attachment_bytes !== null
                  ? formatBytes(ent.max_attachment_bytes)
                  : t("billing.user.unlimited")}
              </div>
            </div>
            <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5">
              <div className="text-[10px] text-[#64748B]">{t("billing.user.quotaStorage")}</div>
              <div className="font-mono-num mt-0.5 text-xs font-semibold text-[#0F172A]">
                {ent.max_storage_bytes !== null
                  ? `${formatBytes(ent.used_storage_bytes)} / ${formatBytes(ent.max_storage_bytes)}`
                  : `${formatBytes(ent.used_storage_bytes)} / ${t("billing.user.unlimited")}`}
              </div>
            </div>
            {subjectType === "user" && ent.max_free_orgs !== null && (
              <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5">
                <div className="text-[10px] text-[#64748B]">{t("billing.user.quotaFreeOrgs")}</div>
                <div className="font-mono-num mt-0.5 text-xs font-semibold text-[#0F172A]">
                  {`${ent.free_orgs_count ?? ent.owned_orgs_count ?? 0} / ${ent.max_free_orgs}`}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {!subMgmtEnabled && (
        <div className="flex items-center gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2.5 text-[11px] text-[#475569]">
          <ShieldCheck className="h-4 w-4 shrink-0 text-[#0E7490]" />
          <span>{t("billing.user.freeHostedReadonly")}</span>
        </div>
      )}

      {subMgmtEnabled && !checkoutEnabled && (
        <div className="flex items-center gap-2 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2.5 text-[11px] text-[#92400E]">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{t("billing.user.checkoutPausedNotice")}</span>
        </div>
      )}

      {pendingQuote && (
        <div className="rounded-xl border border-[#0E7490] bg-[#ECFEFF]/50 p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-semibold text-[#0F172A]">
              {t("billing.quote.title", {
                plan: pendingQuote.quote.plan_name,
                kind:
                  pendingQuote.quote.order_kind === "renewal" ||
                  pendingQuote.quote.order_kind === "renew"
                    ? t("billing.quote.kind.renewal")
                    : pendingQuote.quote.order_kind === "upgrade"
                      ? t("billing.quote.kind.upgrade")
                      : pendingQuote.quote.order_kind === "monthly_to_yearly"
                        ? t("billing.quote.kind.monthly_to_yearly")
                        : t("billing.quote.kind.new"),
              })}
            </div>
            <button
              type="button"
              onClick={() => setPendingQuote(null)}
              className="text-[11px] text-[#64748B] hover:text-[#0F172A]"
            >
              {t("common.action.cancel")}
            </button>
          </div>
          {!pendingQuote.quote.eligible ? (
            <p className="mt-2 text-xs text-[#B91C1C]">
              {pendingQuote.quote.reason_message || t("billing.quote.ineligible")}
            </p>
          ) : (
            <div className="mt-3 flex flex-col gap-2 text-xs text-[#334155]">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div>
                  <span className="text-[#64748B]">{t("billing.quote.standardPrice")}: </span>
                  <strong className="font-mono-num">
                    {formatBillingPrice(
                      pendingQuote.quote.standard_price_cents,
                      pendingQuote.quote.currency,
                      currencies
                    )}
                  </strong>
                </div>
                <div>
                  <span className="text-[#64748B]">{t("billing.quote.creditApplied")}: </span>
                  <strong className="font-mono-num">
                    {formatBillingPrice(
                      pendingQuote.quote.credit_applied_cents,
                      pendingQuote.quote.currency,
                      currencies
                    )}
                  </strong>
                </div>
                <div>
                  <span className="text-[#64748B]">{t("billing.quote.netDue")}: </span>
                  <strong className="font-mono-num text-[#0E7490]">
                    {formatBillingPrice(
                      pendingQuote.quote.amount_cents,
                      pendingQuote.quote.currency,
                      currencies
                    )}
                  </strong>
                </div>
                {pendingQuote.quote.next_renewal_price_cents !== null && (
                  <div>
                    <span className="text-[#64748B]">{t("billing.quote.nextRenewal")}: </span>
                    <strong className="font-mono-num">
                      {formatBillingPrice(
                        pendingQuote.quote.next_renewal_price_cents,
                        pendingQuote.quote.currency,
                        currencies
                      )}
                    </strong>
                  </div>
                )}
              </div>
              {pendingQuote.quote.credit_items && pendingQuote.quote.credit_items.length > 0 && (
                <ul className="flex flex-col gap-0.5 rounded-lg bg-[#F8FAFC] px-2.5 py-2 text-[11px] text-[#475569]">
                  {pendingQuote.quote.credit_items.map((ci, idx) => {
                    const label =
                      ci.kind === "active_prorated"
                        ? t("billing.quote.creditActiveProrated")
                        : ci.kind === "scheduled_full"
                          ? t("billing.quote.creditScheduledFull")
                          : t("billing.quote.creditGeneric");
                    const cents = Number(ci.credit_cents ?? 0);
                    return (
                      <li key={`${ci.segment_id || ci.kind || "c"}-${idx}`} className="flex justify-between">
                        <span>{label}</span>
                        <span className="font-mono-num">
                          -{formatBillingPrice(cents, pendingQuote.quote.currency, currencies)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
              {(pendingQuote.quote.current_period_end || pendingQuote.quote.projected_period_end) && (
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[#475569]">
                  {pendingQuote.quote.current_period_end && (
                    <span>
                      {t("billing.quote.currentEnd", {
                        date: formatIntlDate(new Date(pendingQuote.quote.current_period_end), {
                          year: "numeric",
                          month: "2-digit",
                          day: "2-digit",
                        }),
                      })}
                    </span>
                  )}
                  {pendingQuote.quote.projected_period_end && (
                    <span>
                      {t("billing.quote.projectedEnd", {
                        date: formatIntlDate(new Date(pendingQuote.quote.projected_period_end), {
                          year: "numeric",
                          month: "2-digit",
                          day: "2-digit",
                        }),
                      })}
                    </span>
                  )}
                </div>
              )}
              {pendingQuote.quote.quota_decreases.length > 0 && (
                <div className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] p-2.5 text-[11px] text-[#92400E]">
                  <div className="font-semibold">{t("billing.quote.decreaseHeading")}</div>
                  <ul className="mt-1 list-disc pl-4">
                    {pendingQuote.quote.quota_decreases.map((d) => {
                      const isByteField =
                        d.field === "max_attachment_bytes" || d.field === "max_storage_bytes";
                      const fmtLimit = (val: number | null) =>
                        val === null
                          ? t("billing.user.unlimited")
                          : isByteField
                            ? formatBytes(val)
                            : String(val);
                      const fieldLabel =
                        d.field === "daily_ai_limit"
                          ? t("billing.quota.daily_ai_limit")
                          : d.field === "max_team_members"
                            ? t("billing.quota.max_team_members")
                            : d.field === "max_org_seats"
                              ? t("billing.quota.max_org_seats")
                              : d.field === "max_free_orgs"
                                ? t("billing.quota.max_free_orgs")
                                : d.field === "max_attachment_bytes"
                                  ? t("billing.quota.max_attachment_bytes")
                                  : d.field === "max_storage_bytes"
                                    ? t("billing.quota.max_storage_bytes")
                                    : d.field;
                      return (
                        <li key={d.field}>
                          {fieldLabel}: {fmtLimit(d.current_limit)} → {fmtLimit(d.new_limit)}
                        </li>
                      );
                    })}
                  </ul>
                  {pendingQuote.quote.requires_quota_decrease_ack && (
                    <label className="mt-2 flex items-center gap-2 font-medium">
                      <input
                        type="checkbox"
                        checked={pendingQuote.ackDecrease}
                        onChange={(e) =>
                          setPendingQuote({ ...pendingQuote, ackDecrease: e.target.checked })
                        }
                      />
                      <span>{t("billing.quote.decreaseAckLabel")}</span>
                    </label>
                  )}
                </div>
              )}
              <div className="mt-1 flex justify-end">
                <button
                  type="button"
                  disabled={
                    submittingPlanId === pendingQuote.plan.plan_id ||
                    (pendingQuote.quote.requires_quota_decrease_ack && !pendingQuote.ackDecrease)
                  }
                  onClick={() => void handleConfirmCheckout()}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#0E7490] px-3.5 py-1.5 font-medium text-white disabled:opacity-40"
                >
                  <Check className="h-3.5 w-3.5" />
                  {t("billing.quote.confirmPay")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {activeCheckout && (
        <BillingCheckoutModal
          activeCheckout={activeCheckout}
          onClose={() => setActiveCheckout(null)}
          onPaid={() => {
            setActiveCheckout((prev) => (prev ? { ...prev, paid: true } : null));
            void loadData(selectedCurrency);
            onChanged();
          }}
          onDeferredConflict={(conflictMessage) => {
            setActiveCheckout((prev) =>
              prev ? { ...prev, deferredConflict: true, conflictMessage: conflictMessage || null } : null
            );
            pushToast({
              message: conflictMessage || t("billing.user.deferredConflictToast"),
              tone: "warn",
            });
            void loadData(selectedCurrency);
            onChanged();
          }}
          onTerminalStatus={(status) => {
            setActiveCheckout((prev) => (prev ? { ...prev, terminalStatus: status } : null));
            void loadData(selectedCurrency);
          }}
        />
      )}

      {subMgmtEnabled && (
        <BillingPlanCards
          plans={catalog?.plans || []}
          sub={sub}
          billingCycle={billingCycle}
          setBillingCycle={setBillingCycle}
          selectedCurrency={selectedCurrency}
          onCurrencyChange={(cur) => void handleCurrencyChange(cur)}
          currencies={currencies}
          availableChannels={availableChannels}
          selectedChannel={selectedChannel}
          setSelectedChannel={setSelectedChannel}
          submittingPlanId={submittingPlanId}
          checkoutEnabled={checkoutEnabled}
          onCheckout={(plan) => void handleRequestQuote(plan)}
        />
      )}

      {subMgmtEnabled && summary?.orders && (
        <BillingOrdersList orders={summary.orders} currencies={currencies} />
      )}
    </div>
  );
}
