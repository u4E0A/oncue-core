import { ListFilter } from "lucide-react";
import { useT } from "../../i18n";
import { ModelCombobox } from "./ModelCombobox";

export interface ProviderPreset {
  readonly label: string;
  readonly baseUrl: string;
  readonly model: string;
}

interface LlmProviderFieldsProps {
  variant: "admin" | "settings";
  presets: readonly ProviderPreset[];
  presetTrailingNote?: string;
  baseUrl: string;
  onBaseUrlChange: (value: string) => void;
  model: string;
  onModelChange: (value: string) => void;
  planningModel: string;
  onPlanningModelChange: (value: string) => void;
  negotiationModel: string;
  onNegotiationModelChange: (value: string) => void;
  apiKey: string;
  onApiKeyChange: (value: string) => void;
  apiKeyLabel: string;
  apiKeyPlaceholder: string;
  fetchingModels: boolean;
  fetchModelsDisabled: boolean;
  fetchedModels: string[];
  modelsHint: { ok: boolean; text: string } | null;
  onDiscoverModels: () => void | Promise<void>;
  testResult?: { ok: boolean; msg: string } | null;
}

export function LlmProviderFields({
  variant,
  presets,
  presetTrailingNote,
  baseUrl,
  onBaseUrlChange,
  model,
  onModelChange,
  planningModel,
  onPlanningModelChange,
  negotiationModel,
  onNegotiationModelChange,
  apiKey,
  onApiKeyChange,
  apiKeyLabel,
  apiKeyPlaceholder,
  fetchingModels,
  fetchModelsDisabled,
  fetchedModels,
  modelsHint,
  onDiscoverModels,
  testResult,
}: LlmProviderFieldsProps) {
  const { t } = useT();
  const isAdmin = variant === "admin";
  const labelCls = isAdmin ? "text-[#374151]" : "text-[#475569]";
  const inputCls = isAdmin
    ? "font-mono-num w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
    : "cue-field font-mono-num w-full rounded-lg px-3 py-2";
  const presetBtnCls = isAdmin
    ? "rounded border border-[#E5E7EB] bg-[#F9FAFB] px-2 py-0.5 text-[#374151] hover:border-[#111827]"
    : "rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 text-[#334155] hover:border-[#0E7490] hover:bg-[#ECFEFF]";
  const discoverBtnCls = isAdmin
    ? "inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-40"
    : "inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-2 text-[11px] font-medium text-[#0F172A] hover:border-[#0E7490] disabled:opacity-40";
  const hintRound = isAdmin ? "rounded-md" : "rounded-lg";

  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className={isAdmin ? "text-[#6B7280]" : "text-[#64748B]"}>{t("common.llm.presetsLabel")}</span>
        {presets.map((p) => (
          <button
            key={p.label}
            type="button"
            onClick={() => {
              onBaseUrlChange(p.baseUrl);
              if (!model.trim()) onModelChange(p.model);
            }}
            className={presetBtnCls}
          >
            {p.label}
          </button>
        ))}
        {presetTrailingNote && <span className="text-[#94A3B8]">{presetTrailingNote}</span>}
      </div>

      <div
        className={
          isAdmin
            ? "grid grid-cols-1 gap-4 rounded-lg border border-[#E5E7EB] p-4 sm:grid-cols-2"
            : "flex flex-col gap-3"
        }
      >
        <label className={`${labelCls} ${isAdmin ? "sm:col-span-2" : ""}`.trim()}>
          Base URL
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <input
              type="url"
              value={baseUrl}
              onChange={(e) => onBaseUrlChange(e.target.value)}
              placeholder="https://api.openai.com/v1"
              className={
                isAdmin
                  ? "font-mono-num min-w-[220px] flex-1 rounded-md border border-[#D1D5DB] px-3 py-1.5"
                  : "cue-field font-mono-num min-w-[200px] flex-1 rounded-lg px-3 py-2"
              }
            />
            <button
              type="button"
              disabled={fetchModelsDisabled}
              onClick={() => void onDiscoverModels()}
              className={discoverBtnCls}
            >
              <ListFilter className={`h-3.5 w-3.5 ${isAdmin ? "text-[#6B7280]" : "text-[#64748B]"}`} />
              {fetchingModels ? t("common.llm.fetchingModels") : t("common.llm.fetchModels")}
            </button>
          </div>
        </label>

        <div className={isAdmin ? "contents" : "grid grid-cols-1 gap-3 sm:grid-cols-2"}>
          <div className={labelCls}>
            <label className="block">
              {t("common.llm.defaultModelLabel")}
              <ModelCombobox
                ariaLabel={t("common.llm.defaultModelLabel")}
                value={model}
                onChange={onModelChange}
                models={fetchedModels}
                placeholder="gpt-4o-mini / deepseek-chat"
                inputClassName={inputCls}
              />
            </label>
          </div>
          <label className={labelCls}>
            {apiKeyLabel}
            <input
              type="password"
              value={apiKey}
              onChange={(e) => onApiKeyChange(e.target.value)}
              placeholder={apiKeyPlaceholder}
              className={`mt-1 ${inputCls}`}
            />
          </label>
          <div className={labelCls}>
            <label className="block">
              {t("common.llm.planningModelLabel")}
              <ModelCombobox
                ariaLabel={t("common.llm.planningModelLabel")}
                value={planningModel}
                onChange={onPlanningModelChange}
                models={fetchedModels}
                placeholder={isAdmin ? t("common.llm.followDefaultAdmin") : t("common.llm.followDefaultSettings")}
                inputClassName={inputCls}
              />
            </label>
          </div>
          <div className={labelCls}>
            <label className="block">
              {t("common.llm.negotiationModelLabel")}
              <ModelCombobox
                ariaLabel={t("common.llm.negotiationModelLabel")}
                value={negotiationModel}
                onChange={onNegotiationModelChange}
                models={fetchedModels}
                placeholder={isAdmin ? t("common.llm.followDefaultAdmin") : t("common.llm.followDefaultSettings")}
                inputClassName={inputCls}
              />
            </label>
          </div>
        </div>
      </div>

      {modelsHint && (
        <div
          className={`mt-2.5 ${hintRound} px-3 py-2 text-[11px] ${
            modelsHint.ok
              ? "border border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]"
              : "border border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]"
          }`}
        >
          {modelsHint.text}
        </div>
      )}

      {testResult && (
        <div
          className={`mt-3 ${hintRound} px-3 py-2 ${
            testResult.ok
              ? "bg-[#ECFDF5] text-[#047857]"
              : isAdmin
                ? "bg-[#FEF2F2] text-[#B91C1C]"
                : "bg-[#FEF2F2] text-[#DC2626]"
          }`}
        >
          {testResult.msg}
        </div>
      )}
    </>
  );
}
