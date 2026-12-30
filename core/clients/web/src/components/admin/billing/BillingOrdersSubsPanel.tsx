import { ShieldAlert } from "lucide-react";
import { useT } from "../../../i18n";
import { formatFriendlyError } from "../../../lib/api";
import { adminBillingApi, formatBillingPrice } from "../../../lib/billingApi";
import { ORDER_STATUS_LABELS, SUB_STATUS_LABELS } from "../../../lib/billingLabels";
import type {
  AdminBillingOrderItem,
  AdminBillingOverview,
  AdminBillingSubscriptionItem,
  BillingChannelAdmin,
  BillingCurrency,
  BillingPlan,
  SubjectType,
} from "../../../lib/types";
import { useUIStore } from "../../../store/uiStore";
import { CueSelect } from "../../ui/CueSelect";
import { InlineConfirm } from "../../ui/InlineConfirm";
import { formatDateTime } from "../adminShared";

interface BillingOrdersSubsPanelProps {
  overview: AdminBillingOverview;
  plans: BillingPlan[];
  channels: BillingChannelAdmin[];
  currencies: BillingCurrency[];
  orders: AdminBillingOrderItem[];
  subscriptions: AdminBillingSubscriptionItem[];
  orderStatusFilter: string;
  setOrderStatusFilter: (v: string) => void;
  orderChannelFilter: string;
  setOrderChannelFilter: (v: string) => void;
  subjectTypeFilter: string;
  setSubjectTypeFilter: (v: string) => void;
  grantSubjectType: SubjectType;
  setGrantSubjectType: (v: SubjectType) => void;
  grantIdent: string;
  setGrantIdent: (v: string) => void;
  grantPlanId: string;
  setGrantPlanId: (v: string) => void;
  grantDays: string;
  setGrantDays: (v: string) => void;
  granting: boolean;
  setGranting: (v: boolean) => void;
  confirmRevokeSub: boolean;
  setConfirmRevokeSub: (v: boolean) => void;
  onReload: () => Promise<void>;
  onMutated?: () => void;
}

export function BillingOrdersSubsPanel({
  overview,
  plans,
  channels,
  currencies,
  orders,
  subscriptions,
  orderStatusFilter,
  setOrderStatusFilter,
  orderChannelFilter,
  setOrderChannelFilter,
  subjectTypeFilter,
  setSubjectTypeFilter,
  grantSubjectType,
  setGrantSubjectType,
  grantIdent,
  setGrantIdent,
  grantPlanId,
  setGrantPlanId,
  grantDays,
  setGrantDays,
  granting,
  setGranting,
  confirmRevokeSub,
  setConfirmRevokeSub,
  onReload,
  onMutated,
}: BillingOrdersSubsPanelProps) {
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <div className="rounded-lg border border-[#E5E7EB] bg-white p-3.5">
          <div className="text-[11px] text-[#6B7280]">{t("billing.admOrders.revenue")}</div>
          <div className="font-mono-num mt-1 text-base font-semibold text-[#111827]">
            {Object.keys(overview.stats.revenue_by_currency).length === 0
              ? "0"
              : Object.entries(overview.stats.revenue_by_currency)
                  .map(([cur, cents]) => formatBillingPrice(cents, cur, currencies))
                  .join(" · ")}
          </div>
        </div>
        <div className="rounded-lg border border-[#E5E7EB] bg-white p-3.5">
          <div className="text-[11px] text-[#6B7280]">{t("billing.admOrders.paidRatio")}</div>
          <div className="font-mono-num mt-1 text-base font-semibold text-[#111827]">
            {overview.stats.paid_orders} / {overview.stats.total_orders}
          </div>
        </div>
        <div className="rounded-lg border border-[#E5E7EB] bg-white p-3.5">
          <div className="text-[11px] text-[#6B7280]">
            {t("billing.admOrders.deferredConflictOrders")}
          </div>
          <div className="font-mono-num mt-1 text-base font-semibold text-[#92400E]">
            {overview.stats.deferred_conflict_orders ?? 0}
          </div>
        </div>
        <div className="rounded-lg border border-[#E5E7EB] bg-white p-3.5">
          <div className="text-[11px] text-[#6B7280]">{t("billing.admOrders.activeSubs")}</div>
          <div className="font-mono-num mt-1 text-base font-semibold text-[#111827]">
            {overview.stats.active_subscriptions}
          </div>
        </div>
      </div>

      <section className="rounded-lg border border-[#E5E7EB] bg-white p-4">
        <div className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-[#111827]">
          <ShieldAlert className="h-3.5 w-3.5 text-[#0E7490]" />
          <span>{t("billing.admOrders.grantHeading")}</span>
        </div>
        <div className="flex flex-wrap items-end gap-2.5">
          <label className="flex flex-col gap-1 text-[11px] text-[#374151]">
            {t("billing.form.subjectType")}
            <CueSelect<SubjectType>
              ariaLabel={t("billing.form.subjectType")}
              size="sm"
              value={grantSubjectType}
              onValueChange={setGrantSubjectType}
              className="w-32"
              options={[
                { value: "user", label: t("billing.subject.user") },
                { value: "organization", label: t("billing.subject.organization") },
              ]}
            />
          </label>
          <label className="text-[11px] text-[#374151]">
            {grantSubjectType === "organization"
              ? t("billing.admOrders.orgIdLabel")
              : t("billing.admOrders.userLabel")}
            <input
              type="text"
              value={grantIdent}
              onChange={(e) => setGrantIdent(e.target.value)}
              placeholder={
                grantSubjectType === "organization"
                  ? "org_..."
                  : t("billing.admOrders.userPlaceholder")
              }
              className="mt-1 block w-48 rounded border border-[#D1D5DB] px-2.5 py-1.5 text-xs"
            />
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-[#374151]">
            {t("billing.admOrders.planLabel")}
            <CueSelect
              ariaLabel={t("billing.admOrders.planLabel")}
              size="sm"
              value={grantPlanId}
              onValueChange={setGrantPlanId}
              className="w-44"
              options={plans.map((p) => ({
                value: p.plan_id,
                label: `${p.display_name} (${p.plan_id})`,
              }))}
            />
          </label>
          <label className="text-[11px] text-[#374151]">
            {t("billing.admOrders.daysLabel")}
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
                  subject_type: grantSubjectType,
                  target_ident: grantIdent.trim(),
                  plan_id: grantPlanId,
                  duration_days: Number(grantDays) || 30,
                  action: "grant",
                });
                setGrantIdent("");
                await onReload();
                onMutated?.();
                pushToast({ message: t("billing.admOrders.grantDone"), tone: "success" });
              } catch (err) {
                pushToast({
                  message: formatFriendlyError(err, t("billing.admOrders.grantFailed")),
                  tone: "warn",
                });
              } finally {
                setGranting(false);
              }
            }}
            className="rounded-md bg-[#111827] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
          >
            {t("billing.admOrders.grantBtn")}
          </button>
          <InlineConfirm
            confirming={confirmRevokeSub}
            onConfirmingChange={setConfirmRevokeSub}
            disabled={granting || !grantIdent.trim()}
            busy={granting}
            onConfirm={async () => {
              setGranting(true);
              try {
                await adminBillingApi.grantSubscription({
                  subject_type: grantSubjectType,
                  target_ident: grantIdent.trim(),
                  action: "revoke",
                });
                setGrantIdent("");
                await onReload();
                onMutated?.();
                pushToast({ message: t("billing.admOrders.revokeDone"), tone: "info" });
              } catch (err) {
                pushToast({
                  message: formatFriendlyError(err, t("admin.err.actionFailed")),
                  tone: "warn",
                });
                return false;
              } finally {
                setGranting(false);
              }
            }}
            triggerLabel={t("billing.admOrders.revokeTrigger")}
            promptText={t("billing.admOrders.revokePrompt", { ident: grantIdent.trim() })}
            confirmLabel={t("billing.admOrders.revokeConfirm")}
            cancelLabel={t("common.action.cancel")}
            triggerClassName="rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-1.5 text-xs font-medium text-[#B91C1C] disabled:opacity-40"
            confirmWrapperClassName="flex items-center gap-1.5 rounded-md border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1 text-[11px]"
            confirmClassName="rounded bg-[#DC2626] px-2 py-0.5 font-medium text-white disabled:opacity-40"
            cancelClassName="rounded px-1.5 py-0.5 text-[#4B5563] hover:bg-white"
          />
        </div>
      </section>

      <section>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-[#111827]">
            {t("billing.admOrders.ordersHeading")}
          </h3>
          <div className="flex items-center gap-2">
            <CueSelect
              ariaLabel={t("billing.admOrders.allSubjects")}
              size="sm"
              align="end"
              value={subjectTypeFilter}
              onValueChange={setSubjectTypeFilter}
              options={[
                { value: "all", label: t("billing.admOrders.allSubjects") },
                { value: "user", label: t("billing.subject.user") },
                { value: "organization", label: t("billing.subject.organization") },
              ]}
            />
            <CueSelect
              ariaLabel={t("billing.admOrders.allStatuses")}
              size="sm"
              align="end"
              value={orderStatusFilter}
              onValueChange={setOrderStatusFilter}
              options={[
                { value: "all", label: t("billing.admOrders.allStatuses") },
                { value: "paid", label: ORDER_STATUS_LABELS.paid },
                { value: "deferred_conflict", label: t("billing.admOrders.filterDeferredConflict") },
                { value: "pending", label: ORDER_STATUS_LABELS.pending },
                { value: "failed", label: ORDER_STATUS_LABELS.failed },
                { value: "expired", label: ORDER_STATUS_LABELS.expired },
                { value: "canceled", label: ORDER_STATUS_LABELS.canceled },
                { value: "refunded", label: ORDER_STATUS_LABELS.refunded },
              ]}
            />
            <CueSelect
              ariaLabel={t("billing.admOrders.allChannels")}
              size="sm"
              align="end"
              value={orderChannelFilter}
              onValueChange={setOrderChannelFilter}
              options={[
                { value: "all", label: t("billing.admOrders.allChannels") },
                ...channels.map((c) => ({
                  value: c.channel_id,
                  label: c.display_name,
                })),
              ]}
            />
          </div>
        </div>
        <div className="overflow-x-auto rounded-lg border border-[#E5E7EB]">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F8F9FA] text-[11px] text-[#6B7280]">
                <th className="px-3 py-2 font-medium">{t("billing.admOrders.colOrderId")}</th>
                <th className="px-3 py-2 font-medium">{t("billing.admOrders.colUser")}</th>
                <th className="px-3 py-2 font-medium">{t("billing.admOrders.colPlanCycle")}</th>
                <th className="px-3 py-2 font-medium">{t("billing.admOrders.colChannelAmount")}</th>
                <th className="px-3 py-2 font-medium">{t("billing.admOrders.colStatus")}</th>
                <th className="px-3 py-2 font-medium">{t("billing.admOrders.colTime")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {orders.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-[#9CA3AF]">
                    {t("billing.admOrders.emptyOrders")}
                  </td>
                </tr>
              ) : (
                orders.map((o) => (
                  <tr key={o.order_id}>
                    <td className="font-mono-num px-3 py-2 text-[11px] text-[#111827]">
                      {o.order_id}
                    </td>
                    <td className="px-3 py-2">
                      {o.subject_label || o.subject_id}
                      {o.buyer_username && (
                        <span className="font-mono-num ml-1 text-[11px] text-[#6B7280]">
                          @{o.buyer_username}
                        </span>
                      )}
                      <span className="ml-1 rounded bg-[#F1F5F9] px-1 py-0.5 text-[10px] text-[#475569]">
                        {t(`billing.subject.${o.subject_type}`)}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      {o.plan_name_snapshot} ·{" "}
                      {o.billing_cycle === "yearly"
                        ? t("billing.orders.cycleYearly")
                        : t("billing.orders.cycleMonthly")}
                    </td>
                    <td className="font-mono-num px-3 py-2">
                      <div>
                        {o.channel_id} · {formatBillingPrice(o.amount_cents, o.currency, currencies)}
                      </div>
                      {o.refunded_amount_cents > 0 && (
                        <div className="text-[10px] text-[#92400E]">
                          {t("billing.orders.refundedTag", {
                            amount: formatBillingPrice(o.refunded_amount_cents, o.currency, currencies),
                          })}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {o.deferred_conflict ? (
                        <div className="flex flex-col gap-1">
                          <span className="inline-flex w-fit rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] font-medium text-[#92400E]">
                            {ORDER_STATUS_LABELS[o.status] ?? o.status} ·{" "}
                            {t("billing.orderStatus.deferredConflict")}
                          </span>
                          {o.conflict_message && (
                            <span className="text-[10px] text-[#92400E]">
                              {o.conflict_message}
                            </span>
                          )}
                          <div className="flex flex-wrap gap-1.5 pt-0.5">
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await adminBillingApi.reconcileOrder(o.order_id, {
                                    action: "mark_resolved",
                                  });
                                  await onReload();
                                  onMutated?.();
                                  pushToast({
                                    message: t("billing.admOrders.reconciledToast"),
                                    tone: "success",
                                  });
                                } catch (err) {
                                  pushToast({
                                    message: formatFriendlyError(err, t("admin.err.actionFailed")),
                                    tone: "warn",
                                  });
                                }
                              }}
                              className="rounded border border-[#CBD5E1] bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#0F172A] hover:border-[#0E7490]"
                            >
                              {t("billing.admOrders.reconcileResolve")}
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await adminBillingApi.reconcileOrder(o.order_id, {
                                    action: "mark_refunded",
                                  });
                                  await onReload();
                                  onMutated?.();
                                  pushToast({
                                    message: t("billing.admOrders.reconciledToast"),
                                    tone: "info",
                                  });
                                } catch (err) {
                                  pushToast({
                                    message: formatFriendlyError(err, t("admin.err.actionFailed")),
                                    tone: "warn",
                                  });
                                }
                              }}
                              className="rounded border border-[#FECACA] bg-[#FEF2F2] px-1.5 py-0.5 text-[10px] font-medium text-[#B91C1C]"
                            >
                              {t("billing.admOrders.reconcileRefund")}
                            </button>
                          </div>
                        </div>
                      ) : (
                        (ORDER_STATUS_LABELS[o.status] ?? o.status)
                      )}
                    </td>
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
        <h3 className="mb-2 text-xs font-semibold text-[#111827]">
          {t("billing.admOrders.subsHeading")}
        </h3>
        <div className="overflow-x-auto rounded-lg border border-[#E5E7EB]">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F8F9FA] text-[11px] text-[#6B7280]">
                <th className="px-3 py-2 font-medium">{t("billing.admOrders.colUser")}</th>
                <th className="px-3 py-2 font-medium">{t("billing.admOrders.colPlan")}</th>
                <th className="px-3 py-2 font-medium">{t("billing.admOrders.colStatus")}</th>
                <th className="px-3 py-2 font-medium">{t("billing.admOrders.colSource")}</th>
                <th className="px-3 py-2 font-medium">{t("billing.admOrders.colExpiry")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {subscriptions.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-[#9CA3AF]">
                    {t("billing.admOrders.emptySubs")}
                  </td>
                </tr>
              ) : (
                subscriptions.map((s) => (
                  <tr key={s.subscription_id}>
                    <td className="px-3 py-2">
                      {s.subject_label} ({s.subject_handle}) · {t(`billing.subject.${s.subject_type}`)}
                    </td>
                    <td className="px-3 py-2">
                      {s.plan_name} ({s.plan_id})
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
  );
}
