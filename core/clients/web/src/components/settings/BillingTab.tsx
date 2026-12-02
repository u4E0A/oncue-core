import { useCallback, useEffect, useState } from "react";
import { Check, CreditCard, ExternalLink, QrCode, RefreshCw } from "lucide-react";
import { ApiProblemError } from "../../lib/api";
import { billingApi, formatBillingPrice } from "../../lib/billingApi";
import { formatBytes } from "../../lib/format";
import type {
  BillingCheckoutResponse,
  BillingOrderItem,
  BillingPlan,
  BillingPlansResponse,
  BillingUserSummary,
} from "../../lib/types";
import { useUIStore } from "../../store/uiStore";

interface BillingSettingsTabProps {
  open: boolean;
  onChanged: () => void;
}

const ORDER_STATUS_LABEL: Record<BillingOrderItem["status"], string> = {
  pending: "待支付",
  paid: "已支付",
  failed: "下单失败",
  expired: "已超时",
  refunded: "已退款",
  canceled: "已取消",
};

function resolvePriceCents(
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

export function BillingTab({ open, onChanged }: BillingSettingsTabProps) {
  const pushToast = useUIStore((s) => s.pushToast);

  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<BillingUserSummary | null>(null);
  const [catalog, setCatalog] = useState<BillingPlansResponse | null>(null);
  const [billingCycle, setBillingCycle] = useState<"monthly" | "yearly">("monthly");
  const [selectedCurrency, setSelectedCurrency] = useState<string>("CNY");
  const [selectedChannel, setSelectedChannel] = useState<string>("");
  const [submittingPlanId, setSubmittingPlanId] = useState<string | null>(null);

  const [activeCheckout, setActiveCheckout] = useState<{
    orderId: string;
    planName: string;
    amountLabel: string;
    channelId: string;
    res: BillingCheckoutResponse;
    paid: boolean;
  } | null>(null);

  const loadData = useCallback(async (currencyOverride?: string) => {
    try {
      const [meRes, planRes] = await Promise.all([
        billingApi.getMe(),
        billingApi.listPlans(currencyOverride),
      ]);
      setSummary(meRes);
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
        message: err instanceof ApiProblemError ? err.detail : "加载订阅信息失败",
        tone: "warn",
      });
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    void loadData();
  }, [open, loadData]);

  // Poll QR checkout order status every 3s while pending modal is open
  useEffect(() => {
    if (!activeCheckout || activeCheckout.paid) return;
    const timer = window.setInterval(() => {
      billingApi
        .getOrder(activeCheckout.orderId)
        .then((res) => {
          if (res.order.status === "paid") {
            setActiveCheckout((prev) => (prev ? { ...prev, paid: true } : null));
            pushToast({ message: "支付成功，订阅权益已生效", tone: "success" });
            void loadData(selectedCurrency);
            onChanged();
          }
        })
        .catch(() => {});
    }, 3000);
    return () => window.clearInterval(timer);
  }, [activeCheckout, loadData, selectedCurrency, onChanged, pushToast]);

  const handleCurrencyChange = async (cur: string) => {
    setSelectedCurrency(cur);
    try {
      const planRes = await billingApi.listPlans(cur);
      setCatalog(planRes);
      const validChannels = planRes.channels.filter((c) =>
        c.supported_currencies.includes(cur)
      );
      setSelectedChannel(validChannels[0]?.channel_id || "");
    } catch {
      // keep existing catalog
    }
  };

  const handleCheckout = async (plan: BillingPlan) => {
    const priceInfo = resolvePriceCents(plan, billingCycle, selectedCurrency);
    if (!priceInfo.supported || priceInfo.cents === null || priceInfo.cents <= 0) return;
    if (!selectedChannel) {
      pushToast({
        message: "当前币种暂无可用的在线支付渠道，请联系管理员配置或使用人工开通。",
        tone: "warn",
      });
      return;
    }

    setSubmittingPlanId(plan.plan_id);
    try {
      const idemKey = `chk_${plan.plan_id}_${billingCycle}_${selectedCurrency}_${Date.now()}`;
      const res = await billingApi.checkout(
        {
          plan_id: plan.plan_id,
          billing_cycle: billingCycle,
          payment_channel: selectedChannel,
          currency: selectedCurrency,
        },
        idemKey
      );
      if (res.checkout_mode === "qrcode" && res.qr_code_url) {
        setActiveCheckout({
          orderId: res.order_id,
          planName: plan.display_name,
          amountLabel: formatBillingPrice(
            priceInfo.cents,
            selectedCurrency,
            catalog?.enabled_currencies
          ),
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
          amountLabel: formatBillingPrice(
            priceInfo.cents,
            selectedCurrency,
            catalog?.enabled_currencies
          ),
          channelId: res.channel,
          res,
          paid: false,
        });
      }
      await loadData(selectedCurrency);
    } catch (err) {
      pushToast({
        message: err instanceof ApiProblemError ? err.detail : "创建支付订单失败",
        tone: "warn",
      });
    } finally {
      setSubmittingPlanId(null);
    }
  };

  if (loading && !summary) {
    return <div className="py-10 text-center text-xs text-[#64748B]">加载订阅与账单…</div>;
  }

  const currencies = catalog?.enabled_currencies || summary?.settings.enabled_currencies || [];
  const ent = summary?.entitlement;
  const sub = summary?.subscription;
  const availableChannels = (catalog?.channels || []).filter((c) =>
    c.supported_currencies.includes(selectedCurrency)
  );

  return (
    <div className="flex flex-col gap-5">
      {/* Current Subscription & Usage */}
      {ent && sub && (
        <div className="rounded-xl border border-[#CBD5E1] bg-gradient-to-br from-[#F8FAFC] via-white to-[#ECFEFF]/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-[#0F172A]">
                  {ent.plan_name || "当前方案"}
                </span>
                <span className="rounded-full bg-[#ECFEFF] px-2 py-0.5 text-[10px] font-medium text-[#0E7490]">
                  {sub.status === "active"
                    ? "生效中"
                    : sub.status === "past_due"
                      ? "宽限期"
                      : sub.status === "expired"
                        ? "已过期（回落免费档）"
                        : "免费版"}
                </span>
              </div>
              {sub.current_period_end && (
                <div className="mt-0.5 text-[11px] text-[#64748B]">
                  有效期至 {new Date(sub.current_period_end).toLocaleDateString("zh-CN")}
                </div>
              )}
            </div>
            {summary?.settings.contact_email && (
              <span className="text-[11px] text-[#64748B]">
                账单咨询：{summary.settings.contact_email}
              </span>
            )}
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5">
              <div className="text-[10px] text-[#64748B]">今日 AI 编排</div>
              <div className="font-mono-num mt-0.5 text-xs font-semibold text-[#0F172A]">
                {ent.daily_ai_limit !== null
                  ? `${ent.used_ai_today} / ${ent.daily_ai_limit}`
                  : `${ent.used_ai_today} / 不限`}
              </div>
            </div>
            <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5">
              <div className="text-[10px] text-[#64748B]">单工作区成员上限</div>
              <div className="font-mono-num mt-0.5 text-xs font-semibold text-[#0F172A]">
                {ent.max_team_members !== null ? `${ent.max_team_members} 人` : "不限"}
              </div>
            </div>
            <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5">
              <div className="text-[10px] text-[#64748B]">单附件上限</div>
              <div className="font-mono-num mt-0.5 text-xs font-semibold text-[#0F172A]">
                {ent.max_attachment_bytes !== null
                  ? formatBytes(ent.max_attachment_bytes)
                  : "不限"}
              </div>
            </div>
            <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5">
              <div className="text-[10px] text-[#64748B]">已用附件空间</div>
              <div className="font-mono-num mt-0.5 text-xs font-semibold text-[#0F172A]">
                {ent.max_storage_bytes !== null
                  ? `${formatBytes(ent.used_storage_bytes)} / ${formatBytes(ent.max_storage_bytes)}`
                  : `${formatBytes(ent.used_storage_bytes)} / 不限`}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Checkout Modal / Active QR Banner */}
      {activeCheckout && (
        <div className="rounded-xl border border-[#A5F3FC] bg-[#ECFEFF]/55 p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              {activeCheckout.res.checkout_mode === "qrcode" ? (
                <QrCode className="h-4 w-4 text-[#0E7490]" />
              ) : (
                <CreditCard className="h-4 w-4 text-[#0E7490]" />
              )}
              <div>
                <div className="font-semibold text-[#0F172A]">
                  {activeCheckout.paid
                    ? `支付成功 · ${activeCheckout.planName}`
                    : `待支付 · ${activeCheckout.planName}（${activeCheckout.amountLabel}）`}
                </div>
                <div className="font-mono-num text-[11px] text-[#64748B]">
                  订单号：{activeCheckout.orderId}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveCheckout(null)}
              className="text-[11px] text-[#64748B] hover:text-[#0F172A]"
            >
              关闭
            </button>
          </div>

          {activeCheckout.paid ? (
            <div className="mt-3 flex items-center gap-2 rounded-lg bg-[#ECFDF5] px-3 py-2 text-[#047857]">
              <Check className="h-4 w-4" />
              <span>您的套餐订阅已激活，页面配额已实时更新。</span>
            </div>
          ) : activeCheckout.res.checkout_mode === "qrcode" && activeCheckout.res.qr_code_url ? (
            <div className="mt-3 flex flex-col items-center gap-2.5 sm:flex-row">
              <img
                src={activeCheckout.res.qr_code_url}
                alt="支付二维码"
                className="h-44 w-44 rounded-lg border border-[#E2E8F0] bg-white p-2 shadow-2xs"
              />
              <div className="flex flex-col gap-2 text-[11px] text-[#475569]">
                <p>请使用对应客户端扫码完成支付，系统会自动同步支付结果。</p>
                {activeCheckout.res.expires_at && (
                  <p className="font-mono-num text-[#64748B]">
                    二维码有效期至 {new Date(activeCheckout.res.expires_at).toLocaleTimeString("zh-CN")}
                  </p>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    const res = await billingApi.getOrder(activeCheckout.orderId);
                    if (res.order.status === "paid") {
                      setActiveCheckout((prev) => (prev ? { ...prev, paid: true } : null));
                      void loadData(selectedCurrency);
                      onChanged();
                    } else {
                      pushToast({ message: `当前订单状态：${ORDER_STATUS_LABEL[res.order.status]}`, tone: "info" });
                    }
                  }}
                  className="inline-flex w-fit items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1 font-medium text-[#0F172A]"
                >
                  <RefreshCw className="h-3 w-3" />
                  刷新支付状态
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <a
                href={activeCheckout.res.checkout_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md bg-[#0E7490] px-3 py-1.5 font-medium text-white hover:bg-[#155E75]"
              >
                前往支付收银台
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
              <button
                type="button"
                onClick={async () => {
                  const res = await billingApi.getOrder(activeCheckout.orderId);
                  if (res.order.status === "paid") {
                    setActiveCheckout((prev) => (prev ? { ...prev, paid: true } : null));
                    void loadData(selectedCurrency);
                    onChanged();
                  } else {
                    pushToast({ message: `当前订单状态：${ORDER_STATUS_LABEL[res.order.status]}`, tone: "info" });
                  }
                }}
                className="rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1.5 font-medium text-[#0F172A]"
              >
                已完成支付？刷新状态
              </button>
            </div>
          )}
        </div>
      )}

      {/* Cycle, Currency & Channel Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-0.5">
          <button
            type="button"
            onClick={() => setBillingCycle("monthly")}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
              billingCycle === "monthly"
                ? "bg-white text-[#0F172A] shadow-2xs"
                : "text-[#64748B]"
            }`}
          >
            按月订阅
          </button>
          <button
            type="button"
            onClick={() => setBillingCycle("yearly")}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
              billingCycle === "yearly"
                ? "bg-white text-[#0F172A] shadow-2xs"
                : "text-[#64748B]"
            }`}
          >
            按年订阅
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {currencies.length > 1 && (
            <select
              aria-label="选择结算币种"
              value={selectedCurrency}
              onChange={(e) => void handleCurrencyChange(e.target.value)}
              className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs text-[#0F172A]"
            >
              {currencies.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} · {c.name} ({c.symbol})
                </option>
              ))}
            </select>
          )}
          {availableChannels.length > 0 && (
            <select
              aria-label="选择支付方式"
              value={selectedChannel}
              onChange={(e) => setSelectedChannel(e.target.value)}
              className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs text-[#0F172A]"
            >
              {availableChannels.map((ch) => (
                <option key={ch.channel_id} value={ch.channel_id}>
                  {ch.display_name}
                  {ch.environment === "sandbox" ? " (测试)" : ""}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Plans Grid */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {(catalog?.plans || []).map((plan) => {
          const price = resolvePriceCents(plan, billingCycle, selectedCurrency);
          const isCurrent = sub?.plan_id === plan.plan_id && sub?.status === "active";
          const isFree = price.cents !== null && price.cents <= 0;
          return (
            <div
              key={plan.plan_id}
              className={`flex flex-col justify-between rounded-xl border p-4 ${
                isCurrent
                  ? "border-[#0E7490] bg-[#ECFEFF]/30"
                  : "border-[#E2E8F0] bg-white"
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[#0F172A]">
                    {plan.display_name}
                  </span>
                  {isCurrent && (
                    <span className="rounded bg-[#0E7490] px-1.5 py-0.5 text-[10px] font-medium text-white">
                      当前方案
                    </span>
                  )}
                </div>
                {plan.description && (
                  <p className="mt-1 text-[11px] text-[#64748B]">{plan.description}</p>
                )}
                <div className="font-mono-num mt-3 text-lg font-semibold text-[#0F172A]">
                  {!price.supported || price.cents === null
                    ? "该币种未开放"
                    : price.cents === 0
                      ? formatBillingPrice(0, selectedCurrency, currencies)
                      : `${formatBillingPrice(price.cents, selectedCurrency, currencies)} / ${billingCycle === "yearly" ? "年" : "月"}`}
                </div>
                <ul className="mt-3 flex flex-col gap-1.5 text-[11px] text-[#475569]">
                  {plan.features.map((feat) => (
                    <li key={feat} className="flex items-start gap-1.5">
                      <Check className="mt-0.5 h-3 w-3 shrink-0 text-[#0E7490]" />
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-4 pt-2">
                {isFree ? (
                  <div className="rounded-lg bg-[#F1F5F9] py-1.5 text-center text-[11px] font-medium text-[#64748B]">
                    {isCurrent ? "当前生效中" : "默认基础方案"}
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={
                      !price.supported ||
                      price.cents === null ||
                      availableChannels.length === 0 ||
                      submittingPlanId === plan.plan_id
                    }
                    onClick={() => void handleCheckout(plan)}
                    className="w-full rounded-lg bg-[#0F172A] py-2 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-40"
                  >
                    {submittingPlanId === plan.plan_id
                      ? "下单中…"
                      : availableChannels.length === 0
                        ? "暂未开通在线支付"
                        : isCurrent
                          ? "续费此方案"
                          : "立即开通"}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Order History */}
      {summary && summary.orders.length > 0 && (
        <div className="rounded-xl border border-[#E2E8F0] bg-white p-4">
          <div className="mb-2.5 font-semibold text-[#0F172A]">历史订单</div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[11px]">
              <thead>
                <tr className="border-b border-[#E2E8F0] text-[#64748B]">
                  <th className="py-1.5 pr-3 font-medium">订单号</th>
                  <th className="py-1.5 pr-3 font-medium">方案</th>
                  <th className="py-1.5 pr-3 font-medium">金额</th>
                  <th className="py-1.5 pr-3 font-medium">状态</th>
                  <th className="py-1.5 font-medium">创建时间</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {summary.orders.map((o) => (
                  <tr key={o.order_id}>
                    <td className="font-mono-num py-2 pr-3 text-[#0F172A]">{o.order_id}</td>
                    <td className="py-2 pr-3">
                      {o.plan_name_snapshot} · {o.billing_cycle === "yearly" ? "年付" : "月付"}
                    </td>
                    <td className="font-mono-num py-2 pr-3">
                      {formatBillingPrice(o.amount_cents, o.currency, currencies)}
                    </td>
                    <td className="py-2 pr-3">{ORDER_STATUS_LABEL[o.status]}</td>
                    <td className="font-mono-num py-2 text-[#64748B]">
                      {o.created_at ? new Date(o.created_at).toLocaleString("zh-CN") : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
