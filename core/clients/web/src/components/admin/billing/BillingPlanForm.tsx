import type { ChangeEvent, Dispatch, SetStateAction } from "react";
import { useT } from "../../../i18n";
import type { BillingCurrency, SubjectType } from "../../../lib/types";
import { CueSelect } from "../../ui/CueSelect";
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
  const { t } = useT();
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
          {planForm.creating
            ? t("billing.form.createTitle")
            : t("billing.form.editTitle", { id: planForm.plan_id })}
        </h3>
        <button
          type="button"
          onClick={() => setPlanForm(null)}
          className="text-xs text-[#6B7280] hover:text-[#111827]"
        >
          {t("common.action.cancel")}
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="text-[#374151]">
          {t("billing.form.planId")}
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
          {t("billing.form.displayName")}
          <input
            type="text"
            value={planForm.display_name}
            onChange={(e) => setPlanForm({ ...planForm, display_name: e.target.value })}
            placeholder={t("billing.form.displayNamePlaceholder")}
            className="mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
          />
        </label>
        <label className="text-[#374151]">
          {t("billing.form.subjectType")}
          <CueSelect<SubjectType>
            ariaLabel={t("billing.form.subjectType")}
            size="sm"
            disabled={!planForm.creating}
            value={planForm.subject_type}
            onValueChange={(v) => setPlanForm({ ...planForm, subject_type: v })}
            className="mt-1 w-full"
            options={[
              { value: "user", label: t("billing.subject.user") },
              { value: "organization", label: t("billing.subject.organization") },
            ]}
          />
        </label>

        <label className="text-[#374151]">
          {t("billing.form.currency")}
          <CueSelect
            ariaLabel={t("billing.form.currency")}
            size="sm"
            value={planForm.currency}
            onValueChange={(v) => setPlanForm({ ...planForm, currency: v })}
            className="mt-1 w-full"
            options={enabledCurrencies.map((c) => ({
              value: c.code,
              label: `${c.code} (${c.symbol})`,
            }))}
          />
        </label>
        <label className="text-[#374151]">
          {t("billing.form.monthlyPrice", { currency: planForm.currency })}
          <input
            type="text"
            {...priceInput(planForm.currency, "monthly")}
            className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
          />
        </label>
        <label className="text-[#374151]">
          {t("billing.form.yearlyPrice")}
          <input
            type="text"
            {...priceInput(planForm.currency, "yearly")}
            className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
          />
        </label>

        <label className="text-[#374151]">
          {t("billing.form.dailyAi")}
          <input
            type="number"
            min={0}
            value={planForm.daily_ai_limit}
            onChange={(e) => setPlanForm({ ...planForm, daily_ai_limit: e.target.value })}
            className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
          />
        </label>
        <label className="text-[#374151]">
          {t("billing.form.maxMembers")}
          <input
            type="number"
            min={0}
            value={planForm.max_team_members}
            onChange={(e) => setPlanForm({ ...planForm, max_team_members: e.target.value })}
            className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
          />
        </label>
        {planForm.subject_type === "organization" ? (
          <label className="text-[#374151]">
            {t("billing.form.maxOrgSeats")}
            <input
              type="number"
              min={0}
              value={planForm.max_org_seats}
              onChange={(e) => setPlanForm({ ...planForm, max_org_seats: e.target.value })}
              className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
            />
          </label>
        ) : (
          <label className="text-[#374151]">
            {t("billing.form.maxFreeOrgs")}
            <input
              type="number"
              min={0}
              value={planForm.max_free_orgs}
              onChange={(e) => setPlanForm({ ...planForm, max_free_orgs: e.target.value })}
              className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
            />
          </label>
        )}
        <label className="text-[#374151]">
          {t("billing.form.maxAttachMb")}
          <input
            type="number"
            min={0}
            step="any"
            value={planForm.max_attachment_mb}
            onChange={(e) => setPlanForm({ ...planForm, max_attachment_mb: e.target.value })}
            className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
          />
        </label>
        <label className="text-[#374151]">
          {t("billing.form.maxStorageMb")}
          <input
            type="number"
            min={0}
            step="any"
            value={planForm.max_storage_mb}
            onChange={(e) => setPlanForm({ ...planForm, max_storage_mb: e.target.value })}
            className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
          />
        </label>
        <label className="text-[#374151]">
          {t("billing.form.sortOrder")}
          <input
            type="number"
            min={0}
            max={10000}
            step={1}
            value={planForm.sort_order}
            onChange={(e) => setPlanForm({ ...planForm, sort_order: e.target.value })}
            className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5"
          />
        </label>
        <label className="text-[#374151]">
          {t("billing.form.desc")}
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
          <div className="mb-2 font-medium text-[#111827]">
            {t("billing.form.overridesHeading")}
          </div>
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
                    placeholder={t("billing.form.monthlyShort")}
                    aria-label={t("billing.form.monthlyPriceLabel", { currency: c.code })}
                    {...priceInput(c.code, "monthly")}
                    className="font-mono-num w-24 rounded border border-[#D1D5DB] px-2 py-1 text-[11px]"
                  />
                  <input
                    type="text"
                    placeholder={t("billing.form.yearlyShort")}
                    aria-label={t("billing.form.yearlyPriceLabel", { currency: c.code })}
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
          {t("billing.form.featuresLabel")}
          <textarea
            rows={3}
            value={planForm.features_text}
            onChange={(e) => setPlanForm({ ...planForm, features_text: e.target.value })}
            className="mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5 text-xs"
          />
        </label>
        <label className="text-[#374151]">
          {t("billing.form.gatewayMapLabel")}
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
              disabled={planForm.is_default_free}
              checked={planForm.is_default_free || planForm.is_active}
              onChange={(e) => setPlanForm({ ...planForm, is_active: e.target.checked })}
            />
            {t("billing.form.isActive")}
          </label>
          <label className="flex items-center gap-1.5 text-[#374151]">
            <input
              type="checkbox"
              disabled={planForm.was_default_free}
              checked={planForm.is_default_free}
              onChange={(e) =>
                setPlanForm({
                  ...planForm,
                  is_default_free: e.target.checked,
                  is_active: e.target.checked ? true : planForm.is_active,
                })
              }
            />
            {t("billing.form.isDefaultFree")}
          </label>
        </div>
        <button
          type="button"
          disabled={savingPlan || !planForm.plan_id.trim() || !planForm.display_name.trim()}
          onClick={() => void onSavePlan()}
          className="rounded-md bg-[#111827] px-4 py-1.5 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
        >
          {savingPlan ? t("common.action.saving") : t("billing.form.saveBtn")}
        </button>
      </div>
    </section>
  );
}
