import { useState } from "react";
import { useT } from "../../../i18n";
import type { BillingCurrency, BillingSettings } from "../../../lib/types";
import { CueSelect } from "../../ui/CueSelect";
import { CueSwitch } from "../../ui/CueSwitch";

interface BillingCurrenciesPanelProps {
  settingsDraft: BillingSettings;
  setSettingsDraft: (next: BillingSettings) => void;
  currencies: BillingCurrency[];
  enabledCurrencies: BillingCurrency[];
  savingSettings: boolean;
  onSaveSettings: () => Promise<void>;
}

export function BillingCurrenciesPanel({
  settingsDraft,
  setSettingsDraft,
  currencies,
  enabledCurrencies,
  savingSettings,
  onSaveSettings,
}: BillingCurrenciesPanelProps) {
  const { t } = useT();
  const [newCurCode, setNewCurCode] = useState("");
  const [newCurSymbol, setNewCurSymbol] = useState("");
  const [newCurName, setNewCurName] = useState("");
  const [newCurMinor, setNewCurMinor] = useState("2");

  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <section className="rounded-lg border border-[#E5E7EB] bg-white p-4">
        <h2 className="mb-3 text-sm font-semibold text-[#111827]">{t("billing.cur.heading")}</h2>
        <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-[#374151]">
            {t("billing.cur.defaultLabel")}
            <CueSelect
              ariaLabel={t("billing.cur.defaultLabel")}
              size="sm"
              value={settingsDraft.default_currency}
              onValueChange={(v) =>
                setSettingsDraft({ ...settingsDraft, default_currency: v })
              }
              className="mt-1 w-full"
              options={enabledCurrencies.map((c) => ({
                value: c.code,
                label: `${c.code} · ${c.name} (${c.symbol})`,
              }))}
            />
          </label>
        </div>

        <div className="divide-y divide-[#E5E7EB] rounded-md border border-[#E5E7EB]">
          {currencies.map((c, idx) => (
            <div
              key={c.code}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
            >
              <div className="flex items-center gap-3">
                <span className="font-mono-num w-12 font-semibold text-[#111827]">{c.code}</span>
                <span className="w-8 text-[#4B5563]">{c.symbol}</span>
                <span className="text-[#111827]">{c.name}</span>
                <span className="text-[11px] text-[#6B7280]">
                  {t("billing.cur.minorUnit", { minor: c.minor_unit })}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5 text-[11px] text-[#374151]">
                  <input
                    type="checkbox"
                    checked={c.enabled}
                    disabled={c.code === settingsDraft.default_currency && c.enabled}
                    onChange={(e) => {
                      const next = [...currencies];
                      next[idx] = { ...c, enabled: e.target.checked };
                      setSettingsDraft({ ...settingsDraft, enabled_currencies: next });
                    }}
                  />
                  {t("billing.cur.enable")}
                </label>
                {c.code !== settingsDraft.default_currency && (
                  <button
                    type="button"
                    onClick={() =>
                      setSettingsDraft({
                        ...settingsDraft,
                        enabled_currencies: currencies.filter((item) => item.code !== c.code),
                      })
                    }
                    className="text-[#9CA3AF] hover:text-[#DC2626]"
                  >
                    {t("common.action.remove")}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-3 flex flex-wrap items-end gap-2 rounded-md border border-dashed border-[#D1D5DB] p-2.5">
          <label className="text-[11px] text-[#4B5563]">
            {t("billing.cur.code")}
            <input
              type="text"
              value={newCurCode}
              onChange={(e) => setNewCurCode(e.target.value.toUpperCase())}
              placeholder="JPY"
              className="font-mono-num mt-0.5 block w-20 rounded border border-[#D1D5DB] px-2 py-1 text-xs"
            />
          </label>
          <label className="text-[11px] text-[#4B5563]">
            {t("billing.cur.symbol")}
            <input
              type="text"
              value={newCurSymbol}
              onChange={(e) => setNewCurSymbol(e.target.value)}
              placeholder="¥"
              className="mt-0.5 block w-16 rounded border border-[#D1D5DB] px-2 py-1 text-xs"
            />
          </label>
          <label className="text-[11px] text-[#4B5563]">
            {t("billing.cur.name")}
            <input
              type="text"
              value={newCurName}
              onChange={(e) => setNewCurName(e.target.value)}
              placeholder={t("billing.cur.namePlaceholder")}
              className="mt-0.5 block w-24 rounded border border-[#D1D5DB] px-2 py-1 text-xs"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[11px] text-[#4B5563]">
            {t("billing.cur.decimals")}
            <CueSelect
              ariaLabel={t("billing.cur.decimals")}
              size="sm"
              value={newCurMinor}
              onValueChange={setNewCurMinor}
              className="font-mono-num w-16"
              options={[0, 1, 2, 3, 4].map((n) => ({
                value: String(n),
                label: String(n),
              }))}
            />
          </label>
          <button
            type="button"
            disabled={!newCurCode.trim()}
            onClick={() => {
              const code = newCurCode.trim().toUpperCase();
              if (currencies.some((c) => c.code === code)) return;
              setSettingsDraft({
                ...settingsDraft,
                enabled_currencies: [
                  ...currencies,
                  {
                    code,
                    symbol: newCurSymbol.trim() || code,
                    name: newCurName.trim() || code,
                    minor_unit: Number(newCurMinor),
                    enabled: true,
                  },
                ],
              });
              setNewCurCode("");
              setNewCurSymbol("");
              setNewCurName("");
              setNewCurMinor("2");
            }}
            className="rounded border border-[#D1D5DB] bg-white px-2.5 py-1 text-xs font-medium text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-40"
          >
            {t("billing.cur.addBtn")}
          </button>
        </div>
      </section>

      <section className="rounded-lg border border-[#E5E7EB] bg-white p-4">
        <h2 className="mb-3 text-sm font-semibold text-[#111827]">
          {t("billing.cur.rulesHeading")}
        </h2>
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-4 border-b border-[#F3F4F6] pb-3">
            <div>
              <div className="font-medium text-[#111827]">{t("billing.cur.enforceTitle")}</div>
              <div className="text-[11px] text-[#6B7280]">{t("billing.cur.enforceDesc")}</div>
            </div>
            <CueSwitch
              checked={settingsDraft.enforcement_enabled}
              onCheckedChange={(checked) =>
                setSettingsDraft({
                  ...settingsDraft,
                  enforcement_enabled: checked,
                })
              }
              ariaLabel={t("billing.cur.enforceTitle")}
              tone="ink"
            />
          </div>
          <div className="flex items-center justify-between gap-4 border-b border-[#F3F4F6] pb-3">
            <div>
              <div className="font-medium text-[#111827]">{t("billing.cur.subMgmtTitle")}</div>
              <div className="text-[11px] text-[#6B7280]">{t("billing.cur.subMgmtDesc")}</div>
            </div>
            <CueSwitch
              checked={settingsDraft.subscription_management_enabled}
              onCheckedChange={(checked) =>
                setSettingsDraft({
                  ...settingsDraft,
                  subscription_management_enabled: checked,
                  checkout_enabled: checked ? settingsDraft.checkout_enabled : false,
                })
              }
              ariaLabel={t("billing.cur.subMgmtTitle")}
              tone="ink"
            />
          </div>
          <div className="flex items-center justify-between gap-4 border-b border-[#F3F4F6] pb-3">
            <div>
              <div className="font-medium text-[#111827]">{t("billing.cur.checkoutTitle")}</div>
              <div className="text-[11px] text-[#6B7280]">{t("billing.cur.checkoutDesc")}</div>
            </div>
            <CueSwitch
              checked={
                settingsDraft.subscription_management_enabled && settingsDraft.checkout_enabled
              }
              disabled={!settingsDraft.subscription_management_enabled}
              onCheckedChange={(checked) =>
                setSettingsDraft({
                  ...settingsDraft,
                  checkout_enabled: checked,
                })
              }
              ariaLabel={t("billing.cur.checkoutTitle")}
              tone="ink"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-[#374151]">
              {t("billing.cur.orderExpire")}
              <input
                type="number"
                min={5}
                max={1440}
                value={settingsDraft.order_expire_minutes}
                onChange={(e) =>
                  setSettingsDraft({
                    ...settingsDraft,
                    order_expire_minutes: Number(e.target.value) || 30,
                  })
                }
                className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
              />
            </label>
            <label className="text-[#374151]">
              {t("billing.cur.graceDays")}
              <input
                type="number"
                min={0}
                max={30}
                value={settingsDraft.grace_period_days}
                onChange={(e) =>
                  setSettingsDraft({
                    ...settingsDraft,
                    grace_period_days: Number(e.target.value) || 0,
                  })
                }
                className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
              />
            </label>
            <label className="text-[#374151]">
              {t("billing.cur.contactEmail")}
              <input
                type="email"
                value={settingsDraft.contact_email}
                onChange={(e) =>
                  setSettingsDraft({ ...settingsDraft, contact_email: e.target.value })
                }
                placeholder="billing@example.com"
                className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
              />
            </label>
            <label className="text-[#374151]">
              {t("billing.cur.invoiceNote")}
              <input
                type="text"
                value={settingsDraft.invoice_note}
                onChange={(e) =>
                  setSettingsDraft({ ...settingsDraft, invoice_note: e.target.value })
                }
                className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
              />
            </label>
          </div>
        </div>

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            disabled={savingSettings}
            onClick={() => void onSaveSettings()}
            className="rounded-md bg-[#111827] px-4 py-1.5 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
          >
            {savingSettings ? t("common.action.saving") : t("billing.cur.saveBtn")}
          </button>
        </div>
      </section>
    </div>
  );
}
