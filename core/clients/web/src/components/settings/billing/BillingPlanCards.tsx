import { Check } from "lucide-react";
import { formatBillingPrice } from "../../../lib/billingApi";
import { resolvePriceCents } from "../../../lib/billingLabels";
import type {
  BillingChannelPublic,
  BillingCurrency,
  BillingPlan,
  BillingUserSummary,
} from "../../../lib/types";

interface BillingPlanCardsProps {
  plans: BillingPlan[];
  sub?: BillingUserSummary["subscription"];
  billingCycle: "monthly" | "yearly";
  setBillingCycle: (cycle: "monthly" | "yearly") => void;
  selectedCurrency: string;
  onCurrencyChange: (cur: string) => void;
  currencies: BillingCurrency[];
  availableChannels: BillingChannelPublic[];
  selectedChannel: string;
  setSelectedChannel: (channelId: string) => void;
  submittingPlanId: string | null;
  onCheckout: (plan: BillingPlan) => void;
}

export function BillingPlanCards({
  plans,
  sub,
  billingCycle,
  setBillingCycle,
  selectedCurrency,
  onCurrencyChange,
  currencies,
  availableChannels,
  selectedChannel,
  setSelectedChannel,
  submittingPlanId,
  onCheckout,
}: BillingPlanCardsProps) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-0.5">
          <button
            type="button"
            onClick={() => setBillingCycle("monthly")}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
              billingCycle === "monthly" ? "bg-white text-[#0F172A] shadow-2xs" : "text-[#64748B]"
            }`}
          >
            按月订阅
          </button>
          <button
            type="button"
            onClick={() => setBillingCycle("yearly")}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
              billingCycle === "yearly" ? "bg-white text-[#0F172A] shadow-2xs" : "text-[#64748B]"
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
              onChange={(e) => onCurrencyChange(e.target.value)}
              className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs text-[#0F172A]"
            >
              {currencies.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} · {c.name}（{c.symbol}）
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
                  {ch.environment === "sandbox" ? "（测试）" : ""}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {plans.map((plan) => {
          const price = resolvePriceCents(plan, billingCycle, selectedCurrency);
          const isCurrent = sub?.plan_id === plan.plan_id && sub?.status === "active";
          const isFree = price.cents !== null && price.cents <= 0;
          return (
            <div
              key={plan.plan_id}
              className={`flex flex-col justify-between rounded-xl border p-4 ${
                isCurrent ? "border-[#0E7490] bg-[#ECFEFF]/30" : "border-[#E2E8F0] bg-white"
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
                    onClick={() => onCheckout(plan)}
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
    </>
  );
}
