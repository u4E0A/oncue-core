import type { Dispatch, SetStateAction } from "react";
import { Plus, Trash2 } from "lucide-react";
import { formatFriendlyError } from "../../../lib/api";
import { adminBillingApi, formatBillingPrice } from "../../../lib/billingApi";
import type { BillingCurrency, BillingPlan } from "../../../lib/types";
import { useUIStore } from "../../../store/uiStore";
import { InlineConfirm } from "../../ui/InlineConfirm";
import { BillingPlanForm } from "./BillingPlanForm";
import { makePlanForm, type PlanFormState } from "./billingTypes";

interface BillingPlansPanelProps {
  plans: BillingPlan[];
  currencies: BillingCurrency[];
  enabledCurrencies: BillingCurrency[];
  defaultCurrency: string;
  planForm: PlanFormState | null;
  setPlanForm: Dispatch<SetStateAction<PlanFormState | null>>;
  savingPlan: boolean;
  onSavePlan: () => Promise<void>;
  confirmDeletePlanId: string | null;
  setConfirmDeletePlanId: (id: string | null) => void;
  onReload: () => Promise<void>;
  onMutated?: () => void;
}

export function BillingPlansPanel({
  plans,
  currencies,
  enabledCurrencies,
  defaultCurrency,
  planForm,
  setPlanForm,
  savingPlan,
  onSavePlan,
  confirmDeletePlanId,
  setConfirmDeletePlanId,
  onReload,
  onMutated,
}: BillingPlansPanelProps) {
  const pushToast = useUIStore((s) => s.pushToast);

  return (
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
          onClick={() => setPlanForm(makePlanForm(null, defaultCurrency, currencies))}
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
                      onClick={() => setPlanForm(makePlanForm(p, defaultCurrency, currencies))}
                      className="text-[#0E7490] hover:underline"
                    >
                      编辑
                    </button>
                    {!p.is_default_free && (
                      <InlineConfirm
                        confirming={confirmDeletePlanId === p.plan_id}
                        onConfirmingChange={(next) =>
                          setConfirmDeletePlanId(next ? p.plan_id : null)
                        }
                        onConfirm={async () => {
                          try {
                            await adminBillingApi.deletePlan(p.plan_id);
                            await onReload();
                            onMutated?.();
                            pushToast({ message: "套餐已删除", tone: "info" });
                          } catch (err) {
                            pushToast({
                              message: formatFriendlyError(err, "删除失败"),
                              tone: "warn",
                            });
                            return false;
                          }
                        }}
                        triggerLabel=""
                        triggerAriaLabel={`删除套餐 ${p.display_name}`}
                        triggerIcon={<Trash2 className="h-3.5 w-3.5" />}
                        triggerClassName="text-[#9CA3AF] hover:text-[#DC2626]"
                        confirmLabel="确认删除"
                        cancelLabel="取消"
                        confirmClassName="rounded bg-[#DC2626] px-1.5 py-0.5 text-[10px] font-medium text-white"
                        cancelClassName="text-[10px] text-[#6B7280] hover:underline"
                        confirmWrapperClassName="inline-flex items-center gap-1"
                      />
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {planForm && (
        <BillingPlanForm
          planForm={planForm}
          setPlanForm={setPlanForm}
          enabledCurrencies={enabledCurrencies}
          savingPlan={savingPlan}
          onSavePlan={onSavePlan}
        />
      )}
    </div>
  );
}
