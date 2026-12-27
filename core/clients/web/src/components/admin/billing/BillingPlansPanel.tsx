import type { Dispatch, SetStateAction } from "react";
import { Plus, Trash2 } from "lucide-react";
import { useT } from "../../../i18n";
import { formatFriendlyError } from "../../../lib/api";
import { adminBillingApi, formatBillingPrice } from "../../../lib/billingApi";
import { formatBytes } from "../../../lib/format";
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
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-[#111827]">{t("billing.admPlans.heading")}</h2>
          <p className="mt-0.5 text-[#6B7280]">{t("billing.admPlans.desc")}</p>
        </div>
        <button
          type="button"
          onClick={() => setPlanForm(makePlanForm(null, defaultCurrency, currencies))}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#111827] px-3 py-1.5 font-medium text-white hover:bg-[#1F2937]"
        >
          <Plus className="h-3.5 w-3.5" />
          {t("billing.admPlans.newBtn")}
        </button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-[#E5E7EB]">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[#E5E7EB] bg-[#F8F9FA] text-[11px] text-[#6B7280]">
              <th className="px-4 py-2.5 font-medium">{t("billing.admPlans.colPlan")}</th>
              <th className="px-4 py-2.5 font-medium">{t("billing.admPlans.colPrice")}</th>
              <th className="px-4 py-2.5 font-medium">{t("billing.admPlans.colAiMembers")}</th>
              <th className="px-4 py-2.5 font-medium">{t("billing.admPlans.colAttachStorage")}</th>
              <th className="px-4 py-2.5 font-medium">{t("billing.admPlans.colStatus")}</th>
              <th className="px-4 py-2.5 text-right font-medium">
                {t("billing.admPlans.colActions")}
              </th>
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
                        {t("billing.admPlans.defaultFreeBadge")}
                      </span>
                    )}
                  </div>
                  <div className="font-mono-num text-[11px] text-[#6B7280]">
                    {p.plan_id} · {t(`billing.subject.${p.subject_type}`)}
                  </div>
                </td>
                <td className="font-mono-num px-4 py-3 text-[#111827]">
                  {formatBillingPrice(p.monthly_price_cents, p.currency, currencies)}
                  {" / "}
                  {p.yearly_price_cents !== null
                    ? formatBillingPrice(p.yearly_price_cents, p.currency, currencies)
                    : t("billing.admPlans.unavailableShort")}
                  {Object.keys(p.pricing_overrides).length > 0 && (
                    <div className="text-[11px] text-[#6B7280]">
                      {t("billing.admPlans.overrides", {
                        codes: Object.keys(p.pricing_overrides).join(", "),
                      })}
                    </div>
                  )}
                </td>
                <td className="font-mono-num px-4 py-3 text-[#374151]">
                  {p.daily_ai_limit !== null
                    ? t("billing.admPlans.dailyAiVal", { count: p.daily_ai_limit })
                    : t("billing.user.unlimited")}
                  {" · "}
                  {p.subject_type === "organization"
                    ? p.max_org_seats !== null
                      ? t("billing.admPlans.seatsVal", { count: p.max_org_seats })
                      : t("billing.user.unlimited")
                    : p.max_team_members !== null
                      ? t("billing.admPlans.membersVal", { count: p.max_team_members })
                      : t("billing.user.unlimited")}
                </td>
                <td className="font-mono-num px-4 py-3 text-[#374151]">
                  {p.max_attachment_bytes !== null
                    ? formatBytes(p.max_attachment_bytes)
                    : t("billing.user.unlimited")}
                  {" / "}
                  {p.max_storage_bytes !== null
                    ? formatBytes(p.max_storage_bytes)
                    : t("billing.user.unlimited")}
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`rounded px-2 py-0.5 text-[11px] ${
                      p.is_active
                        ? "bg-[#ECFDF5] text-[#047857]"
                        : "bg-[#F3F4F6] text-[#6B7280]"
                    }`}
                  >
                    {p.is_active
                      ? t("billing.admPlans.active")
                      : t("billing.admPlans.inactive")}
                  </span>
                </td>
                <td className="px-4 py-3 text-right">
                  <div className="inline-flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPlanForm(makePlanForm(p, defaultCurrency, currencies))}
                      className="text-[#0E7490] hover:underline"
                    >
                      {t("common.action.edit")}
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
                            pushToast({ message: t("billing.admPlans.deleted"), tone: "info" });
                          } catch (err) {
                            pushToast({
                              message: formatFriendlyError(err, t("billing.admPlans.deleteFailed")),
                              tone: "warn",
                            });
                            return false;
                          }
                        }}
                        triggerLabel=""
                        triggerAriaLabel={t("billing.admPlans.deleteAria", {
                          name: p.display_name,
                        })}
                        triggerIcon={<Trash2 className="h-3.5 w-3.5" />}
                        triggerClassName="text-[#9CA3AF] hover:text-[#DC2626]"
                        confirmLabel={t("common.action.delete")}
                        cancelLabel={t("common.action.cancel")}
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
