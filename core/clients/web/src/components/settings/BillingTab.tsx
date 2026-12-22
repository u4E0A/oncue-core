import { useCallback, useEffect, useState } from "react";
import { formatFriendlyError } from "../../lib/api";
import { billingApi, formatBillingPrice } from "../../lib/billingApi";
import { resolvePriceCents } from "../../lib/billingLabels";
import { formatBytes } from "../../lib/format";
import type {
  BillingPlan,
  BillingPlansResponse,
  BillingUserSummary,
} from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import {
  BillingCheckoutModal,
  type ActiveCheckoutState,
} from "./billing/BillingCheckoutModal";
import { BillingOrdersList } from "./billing/BillingOrdersList";
import { BillingPlanCards } from "./billing/BillingPlanCards";

interface BillingSettingsTabProps {
  open: boolean;
  onChanged: () => void;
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
  const [activeCheckout, setActiveCheckout] = useState<ActiveCheckoutState | null>(null);

  const loadData = useCallback(
    async (currencyOverride?: string) => {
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
          message: formatFriendlyError(err, "加载订阅信息失败"),
          tone: "warn",
        });
      } finally {
        setLoading(false);
      }
    },
    [pushToast]
  );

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
        message: formatFriendlyError(err, "创建支付订单失败"),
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
                        ? "已过期（当前为免费版）"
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

      {activeCheckout && (
        <BillingCheckoutModal
          activeCheckout={activeCheckout}
          onClose={() => setActiveCheckout(null)}
          onPaid={() => {
            setActiveCheckout((prev) => (prev ? { ...prev, paid: true } : null));
            void loadData(selectedCurrency);
            onChanged();
          }}
        />
      )}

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
        onCheckout={(plan) => void handleCheckout(plan)}
      />

      {summary && <BillingOrdersList orders={summary.orders} currencies={currencies} />}
    </div>
  );
}
