import { useCallback, useState } from "react";
import { Check } from "lucide-react";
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
  const pushToast = useUIStore((s) => s.pushToast);
  const { busy: savingAi, run } = useAsyncRunner("保存失败");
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
    modelNoun: "模型",
    successHintSuffix: "可点击输入框右侧下拉选择或手动填写。",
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
        message: quotaEnabled ? "站点 AI 模型与额度设置已保存" : "AI 模型配置已保存",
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
        msg: `连通正常（${res.model}，${res.latency_ms} ms）：${res.preview}`,
      });
    } catch (err) {
      setAiTestResult({
        ok: false,
        msg: formatFriendlyError(err, "模型测试失败"),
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
              {quotaEnabled ? "站点大模型路由" : "服务端大模型路由"}
            </h2>
            <p className="mt-0.5 text-[#6B7280]">
              由后端统一持有 API Key 并处理文本解析与协商，留空且未清除时沿用环境变量。
            </p>
          </div>
          {settings.has_llm_api_key && !draft.clearLlmApiKey && (
            <span className="text-[11px] text-[#047857]">已加密存储服务端密钥</span>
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
          apiKeyLabel="服务端 API Key"
          apiKeyPlaceholder={settings.has_llm_api_key ? "留空保持原密钥" : "sk-..."}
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
                清除已保存密钥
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
              {testingAi ? "测试中…" : "测试模型连通"}
            </button>
          </div>
          <span className="text-[11px] text-[#6B7280]">
            当前来源：
            {settings.llm_source === "admin_db"
              ? "后台托管配置"
              : settings.llm_source === "env"
                ? "环境变量默认值"
                : "未配置"}
          </span>
        </div>
      </section>

      <section className="border-t border-[#E5E7EB] pt-6">
        <h2 className="mb-1 text-sm font-semibold text-[#111827]">
          {quotaEnabled ? "配额与客户端覆盖策略" : "客户端权限"}
        </h2>
        <p className="mb-3 text-[#6B7280]">
          {quotaEnabled
            ? "控制网页端与桌面客户端的权限边界，以及不同套餐等级的每日 AI 调用限额（管理员账号默认无限制）。"
            : "控制成员是否可在个人设置中配置自有模型接口。"}
        </p>

        <div className="flex flex-col gap-4 rounded-lg border border-[#E5E7EB] p-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="font-medium text-[#111827]">允许用户自定义 API Key（BYOK）</div>
              <p className="mt-1 text-[11px] leading-relaxed text-[#6B7280]">
                关闭后网页端仅可使用站点默认模型；开启后可在个人设置中填写自有接口。
              </p>
            </div>
            <CueSwitch
              checked={draft.allowUserByok}
              onCheckedChange={(checked) => setDraft((p) => ({ ...p, allowUserByok: checked }))}
              ariaLabel="允许用户自定义个人 API Key"
              tone="ink"
            />
          </div>

          {quotaEnabled ? (
            <div className="grid grid-cols-1 gap-4 border-t border-[#E5E7EB] pt-4 sm:grid-cols-2">
              <label className="text-[#374151]">
                免费版每日 AI 额度（次/天）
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
                专业版每日 AI 额度（次/天）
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
              当前未启用每日调用限额；如需开启配额控制，请配置环境变量{" "}
              <code className="font-mono-num text-[#111827]">
                ONCUE_QUOTA_ENFORCEMENT_ENABLED=true
              </code>
              。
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
          {savingAi ? "保存中…" : "保存 AI 配置"}
        </button>
      </div>
    </div>
  );
}
