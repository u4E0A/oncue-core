import { ShieldAlert } from "lucide-react";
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
} from "../../../lib/types";
import { useUIStore } from "../../../store/uiStore";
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
  const pushToast = useUIStore((s) => s.pushToast);

  return (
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
                await onReload();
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
          <InlineConfirm
            confirming={confirmRevokeSub}
            onConfirmingChange={setConfirmRevokeSub}
            disabled={granting || !grantIdent.trim()}
            busy={granting}
            onConfirm={async () => {
              setGranting(true);
              try {
                await adminBillingApi.grantSubscription({
                  target_ident: grantIdent.trim(),
                  action: "revoke",
                });
                setGrantIdent("");
                await onReload();
                onMutated?.();
                pushToast({ message: "已回收至免费版", tone: "info" });
              } catch (err) {
                pushToast({
                  message: formatFriendlyError(err, "操作失败"),
                  tone: "warn",
                });
                return false;
              } finally {
                setGranting(false);
              }
            }}
            triggerLabel="回收至免费版"
            promptText={`确认回收「${grantIdent.trim()}」订阅？`}
            confirmLabel="确认回收"
            cancelLabel="取消"
            triggerClassName="rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-1.5 text-xs font-medium text-[#B91C1C] disabled:opacity-40"
            confirmWrapperClassName="flex items-center gap-1.5 rounded-md border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1 text-[11px]"
            confirmClassName="rounded bg-[#DC2626] px-2 py-0.5 font-medium text-white disabled:opacity-40"
            cancelClassName="rounded px-1.5 py-0.5 text-[#4B5563] hover:bg-white"
          />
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
  );
}
