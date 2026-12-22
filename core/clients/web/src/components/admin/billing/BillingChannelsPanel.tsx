import type { Dispatch, SetStateAction } from "react";
import { Check, Copy, CreditCard } from "lucide-react";
import { useT } from "../../../i18n";
import { copyTextWithToast } from "../../../lib/clipboard";
import type { BillingChannelAdmin, BillingGatewayFieldSpec } from "../../../lib/types";
import { useUIStore } from "../../../store/uiStore";
import { CueSwitch } from "../../ui/CueSwitch";
import type { ChannelDraft } from "./billingTypes";

interface BillingChannelsPanelProps {
  channels: BillingChannelAdmin[];
  channelDrafts: Record<string, ChannelDraft>;
  setChannelDrafts: Dispatch<SetStateAction<Record<string, ChannelDraft>>>;
  savingChannelId: string | null;
  testingChannelId: string | null;
  channelTestResults: Record<string, { ok: boolean; msg: string }>;
  onSaveChannel: (ch: BillingChannelAdmin) => Promise<void>;
  onTestChannel: (channelId: string) => Promise<void>;
}

export function BillingChannelsPanel({
  channels,
  channelDrafts,
  setChannelDrafts,
  savingChannelId,
  testingChannelId,
  channelTestResults,
  onSaveChannel,
  onTestChannel,
}: BillingChannelsPanelProps) {
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);

  const renderSchemaField = (
    ch: BillingChannelAdmin,
    spec: BillingGatewayFieldSpec,
    isSecret: boolean
  ) => {
    const draft = channelDrafts[ch.channel_id];
    if (!draft) return null;
    const val = isSecret ? draft.secrets[spec.key] || "" : draft.public_config[spec.key] || "";
    const isSet = isSecret ? Boolean(ch.secret_fields_set[spec.key]) : false;
    const isCleared = isSecret ? draft.clear_secrets.includes(spec.key) : false;

    const updateVal = (next: string) => {
      setChannelDrafts((prev) => {
        const cur = prev[ch.channel_id];
        if (!cur) return prev;
        if (isSecret) {
          return {
            ...prev,
            [ch.channel_id]: {
              ...cur,
              secrets: { ...cur.secrets, [spec.key]: next },
              clear_secrets: next
                ? cur.clear_secrets.filter((k) => k !== spec.key)
                : cur.clear_secrets,
            },
          };
        }
        return {
          ...prev,
          [ch.channel_id]: {
            ...cur,
            public_config: { ...cur.public_config, [spec.key]: next },
          },
        };
      });
    };

    return (
      <div key={spec.key} className={spec.input_type === "textarea" ? "sm:col-span-2" : ""}>
        <div className="mb-1 flex items-center justify-between gap-2">
          <label className="text-[#374151]">
            {spec.label}
            {spec.required && <span className="ml-1 text-[#DC2626]">*</span>}
          </label>
          {isSecret && isSet && !isCleared && (
            <div className="flex items-center gap-2 text-[11px]">
              <span className="text-[#047857]">{t("billing.channels.savedEncrypted")}</span>
              <button
                type="button"
                onClick={() => {
                  setChannelDrafts((prev) => ({
                    ...prev,
                    [ch.channel_id]: {
                      ...prev[ch.channel_id],
                      secrets: { ...prev[ch.channel_id].secrets, [spec.key]: "" },
                      clear_secrets: [
                        ...new Set([...prev[ch.channel_id].clear_secrets, spec.key]),
                      ],
                    },
                  }));
                }}
                className="text-[#6B7280] hover:text-[#DC2626]"
              >
                {t("billing.channels.clear")}
              </button>
            </div>
          )}
          {isSecret && isCleared && (
            <span className="text-[11px] text-[#B45309]">{t("billing.channels.willClear")}</span>
          )}
        </div>

        {spec.input_type === "select" ? (
          <select
            aria-label={spec.label}
            value={val || spec.default_value}
            onChange={(e) => updateVal(e.target.value)}
            className="w-full rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5 text-xs text-[#111827]"
          >
            {spec.options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        ) : spec.input_type === "textarea" ? (
          <textarea
            aria-label={spec.label}
            rows={3}
            value={val}
            onChange={(e) => updateVal(e.target.value)}
            placeholder={
              isSet && !isCleared
                ? t("billing.channels.secretPlaceholderSaved")
                : spec.placeholder
            }
            className="font-mono-num w-full rounded-md border border-[#D1D5DB] px-3 py-1.5 text-[11px]"
          />
        ) : (
          <input
            aria-label={spec.label}
            type={spec.input_type === "password" ? "password" : "text"}
            value={val}
            onChange={(e) => updateVal(e.target.value)}
            placeholder={
              isSet && !isCleared
                ? t("billing.channels.secretPlaceholderSaved")
                : spec.placeholder
            }
            className="font-mono-num w-full rounded-md border border-[#D1D5DB] px-3 py-1.5 text-xs"
          />
        )}
        {spec.help_text && <p className="mt-1 text-[11px] text-[#6B7280]">{spec.help_text}</p>}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-5">
      {channels.map((ch) => {
        const draft = channelDrafts[ch.channel_id];
        if (!draft) return null;
        const testRes = channelTestResults[ch.channel_id];
        return (
          <section
            key={ch.channel_id}
            className="rounded-lg border border-[#E5E7EB] bg-white p-4"
          >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[#F3F4F6] pb-3">
              <div className="flex items-center gap-2.5">
                <CreditCard className="h-4 w-4 text-[#4B5563]" />
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-[#111827]">
                      {ch.display_name}
                    </span>
                    <code className="font-mono-num rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[10px] text-[#4B5563]">
                      {ch.channel_id}
                    </code>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        draft.enabled
                          ? "bg-[#ECFDF5] text-[#047857]"
                          : "bg-[#F3F4F6] text-[#6B7280]"
                      }`}
                    >
                      {draft.enabled
                        ? t("billing.channels.enabled")
                        : t("billing.channels.disabled")}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[#6B7280]">
                    <span>Webhook: {ch.webhook_url}</span>
                    <button
                      type="button"
                      onClick={() =>
                        void copyTextWithToast(
                          ch.webhook_url,
                          t("billing.channels.callbackLabel"),
                          pushToast
                        )
                      }
                      className="inline-flex items-center gap-0.5 text-[#0E7490] hover:underline"
                    >
                      <Copy className="h-3 w-3" />
                      {t("common.action.copy")}
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <select
                  aria-label={t("billing.channels.envAria", { name: ch.display_name })}
                  value={draft.environment}
                  onChange={(e) =>
                    setChannelDrafts((prev) => ({
                      ...prev,
                      [ch.channel_id]: {
                        ...prev[ch.channel_id],
                        environment: e.target.value as "production" | "sandbox",
                      },
                    }))
                  }
                  className="rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1 text-xs"
                >
                  <option value="production">{t("billing.channels.envProd")}</option>
                  <option value="sandbox">{t("billing.channels.envSandbox")}</option>
                </select>
                <CueSwitch
                  checked={draft.enabled}
                  onCheckedChange={(checked) =>
                    setChannelDrafts((prev) => ({
                      ...prev,
                      [ch.channel_id]: {
                        ...prev[ch.channel_id],
                        enabled: checked,
                      },
                    }))
                  }
                  ariaLabel={t("billing.channels.enableAria", { name: ch.display_name })}
                  tone="ink"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[#374151]">
                  {t("billing.channels.displayName")}
                </label>
                <input
                  type="text"
                  value={draft.display_name}
                  onChange={(e) =>
                    setChannelDrafts((prev) => ({
                      ...prev,
                      [ch.channel_id]: { ...prev[ch.channel_id], display_name: e.target.value },
                    }))
                  }
                  className="w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                />
              </div>
              <div>
                <label className="mb-1 block text-[#374151]">
                  {t("billing.channels.currencies")}
                </label>
                <input
                  type="text"
                  value={draft.supported_currencies.join(", ")}
                  onChange={(e) =>
                    setChannelDrafts((prev) => ({
                      ...prev,
                      [ch.channel_id]: {
                        ...prev[ch.channel_id],
                        supported_currencies: e.target.value
                          .split(",")
                          .map((s) => s.trim().toUpperCase())
                          .filter(Boolean),
                      },
                    }))
                  }
                  className="font-mono-num w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                />
              </div>
              {ch.schema.public_fields.map((f) => renderSchemaField(ch, f, false))}
              {ch.schema.secret_fields.map((f) => renderSchemaField(ch, f, true))}
            </div>

            {testRes && (
              <div
                className={`mt-3 rounded-md px-3 py-2 text-xs ${
                  testRes.ok ? "bg-[#ECFDF5] text-[#047857]" : "bg-[#FEF2F2] text-[#B91C1C]"
                }`}
              >
                {testRes.msg}
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-[#F3F4F6] pt-3">
              <button
                type="button"
                disabled={testingChannelId === ch.channel_id}
                onClick={() => void onTestChannel(ch.channel_id)}
                className="rounded-md border border-[#D1D5DB] bg-white px-3 py-1.5 font-medium text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-40"
              >
                {testingChannelId === ch.channel_id
                  ? t("billing.channels.testing")
                  : t("billing.channels.testBtn")}
              </button>
              <button
                type="button"
                disabled={savingChannelId === ch.channel_id}
                onClick={() => void onSaveChannel(ch)}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#111827] px-3.5 py-1.5 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" />
                {savingChannelId === ch.channel_id
                  ? t("common.action.saving")
                  : t("billing.channels.saveBtn")}
              </button>
            </div>
          </section>
        );
      })}
    </div>
  );
}
