import type { ChangeEvent, Dispatch, SetStateAction } from "react";
import type { BillingCurrency, PlanTier } from "../../../lib/types";
import type { PlanFormState } from "./billingTypes";

interface BillingPlanFormProps {
  planForm: PlanFormState;
  setPlanForm: Dispatch<SetStateAction<PlanFormState | null>>;
  enabledCurrencies: BillingCurrency[];
  savingPlan: boolean;
  onSavePlan: () => Promise<void>;
}

export function BillingPlanForm({
  planForm,
  setPlanForm,
  enabledCurrencies,
  savingPlan,
  onSavePlan,
}: BillingPlanFormProps) {
  const priceInput = (code: string, cycle: "monthly" | "yearly") => ({
    value: planForm.prices[code]?.[cycle] ?? "",
    inputMode: "decimal" as const,
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      const value = event.target.value;
      setPlanForm((form) => {
        if (!form) return form;
        const price = form.prices[code] ?? { monthly: "", yearly: "" };
        return { ...form, prices: { ...form.prices, [code]: { ...price, [cycle]: value } } };
      });
    },
  });

  return (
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
              .map((c) => (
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
              ))}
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
          onClick={() => void onSavePlan()}
          className="rounded-md bg-[#111827] px-4 py-1.5 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
        >
          {savingPlan ? "保存中…" : "保存套餐"}
        </button>
      </div>
    </section>
  );
}
