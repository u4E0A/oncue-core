import { useCallback, useState } from "react";
import { Check } from "lucide-react";
import { useT } from "../../i18n";
import { useAsyncRunner } from "../../hooks/useAsyncRunner";
import { useLlmModelDiscovery } from "../../hooks/useLlmModelDiscovery";
import { useSettingsForm } from "../../hooks/useSettingsForm";
import { adminApi } from "../../lib/adminApi";
import { formatFriendlyError } from "../../lib/api";
import { ADMIN_PROVIDER_PRESETS } from "../../lib/constants";
import type { AdminSettings } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { CueSwitch } from "../ui/CueSwitch";
import { LlmProviderFields } from "../ui/LlmProviderFields";

interface AiConfigDraft {
  llmBaseUrl: string;
  llmModel: string;
  llmPlanningModel: string;
  llmNegModel: string;
  llmApiKey: string;
  clearLlmApiKey: boolean;
  allowUserByok: boolean;
  freeDailyAiLimit: string;
  proDailyAiLimit: string;
}

const toAiDraft = (s: AdminSettings): AiConfigDraft => ({
  llmBaseUrl: s.llm_base_url || "",
  llmModel: s.llm_model || "",
  llmPlanningModel: s.llm_planning_model || "",
  llmNegModel: s.llm_negotiation_model || "",
  llmApiKey: "",
  clearLlmApiKey: false,
  allowUserByok: Boolean(s.allow_user_byok),
  freeDailyAiLimit: String(s.free_daily_ai_limit ?? 20),
  proDailyAiLimit: String(s.pro_daily_ai_limit ?? 200),
});

interface AiConfigTabProps {
  settings: AdminSettings;
  quotaEnabled: boolean;
  onSettingsSaved: (nextSettings: AdminSettings) => Promise<void> | void;
}

export function AiConfigTab({ settings, quotaEnabled, onSettingsSaved }: AiConfigTabProps) {
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const { busy: savingAi, run } = useAsyncRunner(t("admin.err.saveFailed"));
  const [testingAi, setTestingAi] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  const isAiDirty = useCallback(
    (d: AiConfigDraft, s: AdminSettings) =>
      d.llmBaseUrl.trim().replace(/\/+$/, "") !== (s.llm_base_url || "") ||
      d.llmModel.trim() !== (s.llm_model || "") ||
      d.llmPlanningModel.trim() !== (s.llm_planning_model || "") ||
      d.llmNegModel.trim() !== (s.llm_negotiation_model || "") ||
      d.llmApiKey.trim().length > 0 ||
      d.clearLlmApiKey ||
      d.allowUserByok !== Boolean(s.allow_user_byok) ||
      (quotaEnabled &&
        ((Number(d.freeDailyAiLimit) || 0) !== (s.free_daily_ai_limit ?? 20) ||
          (Number(d.proDailyAiLimit) || 0) !== (s.pro_daily_ai_limit ?? 200))),
    [quotaEnabled]
  );

  const { draft, setDraft, dirty: aiDirty, resetFrom } = useSettingsForm(
    settings,
    useCallback(toAiDraft, []),
    isAiDirty
  );

  const { fetchingModels, fetchedModels, modelsHint, discoverModels } = useLlmModelDiscovery({
    fetchModels: (params) => adminApi.fetchLlmModels(params),
    modelNoun: t("admin.ai.modelNoun"),
    successHintSuffix: t("admin.ai.modelSuffix"),
  });

  const handleSaveAi = async () => {
    setAiTestResult(null);
    await run(async () => {
      const res = await adminApi.patchSettings({
        llm_base_url: draft.llmBaseUrl,
        llm_model: draft.llmModel,
        llm_planning_model: draft.llmPlanningModel,
        llm_negotiation_model: draft.llmNegModel,
        llm_api_key: draft.llmApiKey.trim() || undefined,
        clear_llm_api_key: draft.clearLlmApiKey,
        allow_user_byok: draft.allowUserByok,
        ...(quotaEnabled
          ? {
              free_daily_ai_limit: Math.max(0, Number(draft.freeDailyAiLimit) || 0),
              pro_daily_ai_limit: Math.max(0, Number(draft.proDailyAiLimit) || 0),
            }
          : {}),
      });
      resetFrom(res.settings);
      await onSettingsSaved(res.settings);
      pushToast({
        message: quotaEnabled ? t("admin.ai.savedQuota") : t("admin.ai.saved"),
        tone: "success",
      });
    });
  };

  const handleTestAi = async () => {
    setTestingAi(true);
    setAiTestResult(null);
    try {
      const res = await adminApi.testLlm({
        base_url: draft.llmBaseUrl.trim() || undefined,
        api_key: draft.llmApiKey.trim() || undefined,
        model: draft.llmModel.trim() || undefined,
      });
      setAiTestResult({
        ok: true,
        msg: t("admin.ai.testOk", {
          model: res.model,
          latency: res.latency_ms,
          preview: res.preview,
        }),
      });
    } catch (err) {
      setAiTestResult({
        ok: false,
        msg: formatFriendlyError(err, t("admin.ai.testFailed")),
      });
    } finally {
      setTestingAi(false);
    }
  };

  return (
    <div className="flex max-w-2xl flex-col gap-6 text-xs">
      <section>
        <div className="mb-3 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#111827]">
              {quotaEnabled ? t("admin.ai.routeHeadingQuota") : t("admin.ai.routeHeading")}
            </h2>
            <p className="mt-0.5 text-[#6B7280]">{t("admin.ai.routeDesc")}</p>
          </div>
          {settings.has_llm_api_key && !draft.clearLlmApiKey && (
            <span className="text-[11px] text-[#047857]">{t("admin.ai.keyStored")}</span>
          )}
        </div>

        <LlmProviderFields
          variant="admin"
          presets={ADMIN_PROVIDER_PRESETS}
          baseUrl={draft.llmBaseUrl}
          onBaseUrlChange={(v) => setDraft((p) => ({ ...p, llmBaseUrl: v }))}
          model={draft.llmModel}
          onModelChange={(v) => setDraft((p) => ({ ...p, llmModel: v }))}
          planningModel={draft.llmPlanningModel}
          onPlanningModelChange={(v) => setDraft((p) => ({ ...p, llmPlanningModel: v }))}
          negotiationModel={draft.llmNegModel}
          onNegotiationModelChange={(v) => setDraft((p) => ({ ...p, llmNegModel: v }))}
          apiKey={draft.llmApiKey}
          onApiKeyChange={(v) =>
            setDraft((p) => ({ ...p, llmApiKey: v, clearLlmApiKey: false }))
          }
          apiKeyLabel={t("admin.ai.apiKeyLabel")}
          apiKeyPlaceholder={settings.has_llm_api_key ? t("admin.ai.apiKeyPlaceholderSaved") : "sk-..."}
          fetchingModels={fetchingModels}
          fetchModelsDisabled={
            fetchingModels || (!draft.llmBaseUrl.trim() && !settings.llm_base_url)
          }
          fetchedModels={fetchedModels}
          modelsHint={modelsHint}
          onDiscoverModels={() => discoverModels(draft.llmBaseUrl, draft.llmApiKey)}
          testResult={aiTestResult}
        />

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            {settings.has_llm_api_key && !draft.clearLlmApiKey && (
              <button
                type="button"
                onClick={() =>
                  setDraft((p) => ({ ...p, clearLlmApiKey: true, llmApiKey: "" }))
                }
                className="text-[#6B7280] hover:text-[#B91C1C]"
              >
                {t("admin.ai.clearKey")}
              </button>
            )}
            <button
              type="button"
              disabled={
                testingAi ||
                (!settings.llm_configured && (!draft.llmBaseUrl.trim() || !draft.llmModel.trim()))
              }
              onClick={() => void handleTestAi()}
              className="rounded-md border border-[#D1D5DB] bg-white px-3 py-1.5 font-medium text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-40"
            >
              {testingAi ? t("admin.ai.testing") : t("admin.ai.testBtn")}
            </button>
          </div>
          <span className="text-[11px] text-[#6B7280]">
            {t("admin.ai.sourceLabel", {
              source:
                settings.llm_source === "admin_db"
                  ? t("admin.ai.sourceDb")
                  : settings.llm_source === "env"
                    ? t("admin.ai.sourceEnv")
                    : t("admin.ai.sourceNone"),
            })}
          </span>
        </div>
      </section>

      <section className="border-t border-[#E5E7EB] pt-6">
        <h2 className="mb-1 text-sm font-semibold text-[#111827]">
          {quotaEnabled ? t("admin.ai.policyHeadingQuota") : t("admin.ai.policyHeading")}
        </h2>
        <p className="mb-3 text-[#6B7280]">
          {quotaEnabled ? t("admin.ai.policyDescQuota") : t("admin.ai.policyDesc")}
        </p>

        <div className="flex flex-col gap-4 rounded-lg border border-[#E5E7EB] p-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="font-medium text-[#111827]">{t("admin.ai.byokTitle")}</div>
              <p className="mt-1 text-[11px] leading-relaxed text-[#6B7280]">
                {t("admin.ai.byokDesc")}
              </p>
            </div>
            <CueSwitch
              checked={draft.allowUserByok}
              onCheckedChange={(checked) => setDraft((p) => ({ ...p, allowUserByok: checked }))}
              ariaLabel={t("admin.ai.byokAria")}
              tone="ink"
            />
          </div>

          {quotaEnabled ? (
            <div className="grid grid-cols-1 gap-4 border-t border-[#E5E7EB] pt-4 sm:grid-cols-2">
              <label className="text-[#374151]">
                {t("admin.ai.freeDailyLimit")}
                <input
                  type="number"
                  min={0}
                  max={100000}
                  value={draft.freeDailyAiLimit}
                  onChange={(e) => setDraft((p) => ({ ...p, freeDailyAiLimit: e.target.value }))}
                  className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5 font-mono-num"
                />
              </label>
              <label className="text-[#374151]">
                {t("admin.ai.proDailyLimit")}
                <input
                  type="number"
                  min={0}
                  max={1000000}
                  value={draft.proDailyAiLimit}
                  onChange={(e) => setDraft((p) => ({ ...p, proDailyAiLimit: e.target.value }))}
                  className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5 font-mono-num"
                />
              </label>
            </div>
          ) : (
            <div className="border-t border-[#E5E7EB] pt-3 text-[11px] text-[#6B7280]">
              {t("admin.ai.quotaOffNote")}
            </div>
          )}
        </div>
      </section>

      <div className="flex items-center justify-end gap-3 border-t border-[#E5E7EB] pt-4">
        <button
          type="button"
          disabled={!aiDirty || savingAi}
          onClick={() => void handleSaveAi()}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#111827] px-4 py-2 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
        >
          <Check className="h-3.5 w-3.5" />
          {savingAi ? t("common.action.saving") : t("admin.ai.saveBtn")}
        </button>
      </div>
    </div>
  );
}
