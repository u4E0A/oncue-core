import { useState } from "react";
import { Check, ListFilter } from "lucide-react";
import { adminApi } from "../../lib/adminApi";
import { ApiProblemError, formatFriendlyError } from "../../lib/api";
import type { AdminSettings } from "../../lib/types";
import { ModelCombobox } from "../ui/ModelCombobox";

interface AiConfigTabProps {
  settings: AdminSettings;
  quotaEnabled: boolean;
  llmBaseUrl: string;
  setLlmBaseUrl: (v: string) => void;
  llmModel: string;
  setLlmModel: (v: string) => void;
  llmPlanningModel: string;
  setLlmPlanningModel: (v: string) => void;
  llmNegModel: string;
  setLlmNegModel: (v: string) => void;
  llmApiKey: string;
  setLlmApiKey: (v: string) => void;
  clearLlmApiKey: boolean;
  setClearLlmApiKey: (v: boolean) => void;
  allowUserByok: boolean;
  setAllowUserByok: (v: boolean | ((prev: boolean) => boolean)) => void;
  freeDailyAiLimit: string;
  setFreeDailyAiLimit: (v: string) => void;
  proDailyAiLimit: string;
  setProDailyAiLimit: (v: string) => void;
  aiDirty: boolean;
  savingAi: boolean;
  testingAi: boolean;
  setTestingAi: (v: boolean) => void;
  aiTestResult: { ok: boolean; msg: string } | null;
  setAiTestResult: (v: { ok: boolean; msg: string } | null) => void;
  onSaveAi: () => Promise<void>;
}

const ADMIN_PROVIDER_PRESETS: Array<{ label: string; baseUrl: string; model: string }> = [
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
  { label: "Ollama 本机", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" },
];

export function AiConfigTab({
  settings,
  quotaEnabled,
  llmBaseUrl,
  setLlmBaseUrl,
  llmModel,
  setLlmModel,
  llmPlanningModel,
  setLlmPlanningModel,
  llmNegModel,
  setLlmNegModel,
  llmApiKey,
  setLlmApiKey,
  clearLlmApiKey,
  setClearLlmApiKey,
  allowUserByok,
  setAllowUserByok,
  freeDailyAiLimit,
  setFreeDailyAiLimit,
  proDailyAiLimit,
  setProDailyAiLimit,
  aiDirty,
  savingAi,
  testingAi,
  setTestingAi,
  aiTestResult,
  setAiTestResult,
  onSaveAi,
}: AiConfigTabProps) {
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [modelsHint, setModelsHint] = useState<{ ok: boolean; text: string } | null>(null);

  const handleFetchModels = async () => {
    setFetchingModels(true);
    setModelsHint(null);
    try {
      const res = await adminApi.fetchLlmModels({
        base_url: llmBaseUrl.trim() || undefined,
        api_key: llmApiKey.trim() || undefined,
      });
      if (res.ok && res.models.length > 0) {
        setFetchedModels(res.models);
        setModelsHint({
          ok: true,
          text: `已获取 ${res.models.length} 个模型（${res.latency_ms} ms），可点击输入框右侧下拉选择或手动填写。`,
        });
      } else {
        setModelsHint({
          ok: false,
          text: res.error || "未能获取模型列表，可直接在模型输入框中手动填写。",
        });
      }
    } catch (err) {
      const msg = formatFriendlyError(err, "获取模型列表失败");
      setModelsHint({
        ok: false,
        text:
          err instanceof ApiProblemError
            ? `${msg}，可继续手动填写模型名称。`
            : `${msg}，可直接在输入框中手动填写模型名称。`,
      });
    } finally {
      setFetchingModels(false);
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
          {settings.has_llm_api_key && !clearLlmApiKey && (
            <span className="text-[11px] text-[#047857]">已加密存储服务端密钥</span>
          )}
        </div>

        <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-[#6B7280]">常用预设：</span>
          {ADMIN_PROVIDER_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => {
                setLlmBaseUrl(p.baseUrl);
                if (!llmModel.trim()) setLlmModel(p.model);
              }}
              className="rounded border border-[#E5E7EB] bg-[#F9FAFB] px-2 py-0.5 text-[#374151] hover:border-[#111827]"
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-4 rounded-lg border border-[#E5E7EB] p-4 sm:grid-cols-2">
          <label className="text-[#374151] sm:col-span-2">
            Base URL
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <input
                type="url"
                value={llmBaseUrl}
                onChange={(e) => setLlmBaseUrl(e.target.value)}
                placeholder="https://api.openai.com/v1"
                className="font-mono-num min-w-[220px] flex-1 rounded-md border border-[#D1D5DB] px-3 py-1.5"
              />
              <button
                type="button"
                disabled={fetchingModels || (!llmBaseUrl.trim() && !settings.llm_base_url)}
                onClick={() => void handleFetchModels()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-40"
              >
                <ListFilter className="h-3.5 w-3.5 text-[#6B7280]" />
                {fetchingModels ? "获取中…" : "获取模型列表"}
              </button>
            </div>
          </label>
          <div className="text-[#374151]">
            <label className="block">
              默认模型（提取与日常解析）
              <ModelCombobox
                ariaLabel="默认模型（提取与日常解析）"
                value={llmModel}
                onChange={setLlmModel}
                models={fetchedModels}
                placeholder="gpt-4o-mini / deepseek-chat"
              />
            </label>
          </div>
          <label className="text-[#374151]">
            服务端 API Key
            <input
              type="password"
              value={llmApiKey}
              onChange={(e) => {
                setLlmApiKey(e.target.value);
                setClearLlmApiKey(false);
              }}
              placeholder={settings.has_llm_api_key ? "留空保持原密钥" : "sk-..."}
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5 font-mono-num"
            />
          </label>
          <div className="text-[#374151]">
            <label className="block">
              规划拆分模型（可选）
              <ModelCombobox
                ariaLabel="规划拆分模型（可选）"
                value={llmPlanningModel}
                onChange={setLlmPlanningModel}
                models={fetchedModels}
                placeholder="留空跟随默认模型"
              />
            </label>
          </div>
          <div className="text-[#374151]">
            <label className="block">
              跨组协商模型（可选）
              <ModelCombobox
                ariaLabel="跨组协商模型（可选）"
                value={llmNegModel}
                onChange={setLlmNegModel}
                models={fetchedModels}
                placeholder="留空跟随默认模型"
              />
            </label>
          </div>
        </div>

        {modelsHint && (
          <div
            className={`mt-2.5 rounded-md px-3 py-2 text-[11px] ${
              modelsHint.ok
                ? "border border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]"
                : "border border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]"
            }`}
          >
            {modelsHint.text}
          </div>
        )}

        {aiTestResult && (
          <div
            className={`mt-3 rounded-md px-3 py-2 ${
              aiTestResult.ok
                ? "bg-[#ECFDF5] text-[#047857]"
                : "bg-[#FEF2F2] text-[#B91C1C]"
            }`}
          >
            {aiTestResult.msg}
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            {settings.has_llm_api_key && !clearLlmApiKey && (
              <button
                type="button"
                onClick={() => {
                  setClearLlmApiKey(true);
                  setLlmApiKey("");
                }}
                className="text-[#6B7280] hover:text-[#B91C1C]"
              >
                清除已保存密钥
              </button>
            )}
            <button
              type="button"
              disabled={testingAi || (!settings.llm_configured && (!llmBaseUrl.trim() || !llmModel.trim()))}
              onClick={async () => {
                setTestingAi(true);
                setAiTestResult(null);
                try {
                  const res = await adminApi.testLlm({
                    base_url: llmBaseUrl.trim() || undefined,
                    api_key: llmApiKey.trim() || undefined,
                    model: llmModel.trim() || undefined,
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
              }}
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
              <div className="font-medium text-[#111827]">
                允许用户自定义 API Key（BYOK）
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-[#6B7280]">
                关闭后网页端仅可使用站点默认模型；开启后可在个人设置中填写自有接口。
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={allowUserByok}
              aria-label="允许用户自定义个人 API Key"
              onClick={() => setAllowUserByok((v) => !v)}
              className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                allowUserByok ? "bg-[#111827]" : "bg-[#D1D5DB]"
              }`}
            >
              <span
                className={`block h-4 w-4 translate-y-0.5 rounded-full bg-white shadow-2xs transition-transform ${
                  allowUserByok ? "translate-x-4.5" : "translate-x-0.5"
                }`}
              />
            </button>
          </div>

          {quotaEnabled ? (
            <div className="grid grid-cols-1 gap-4 border-t border-[#E5E7EB] pt-4 sm:grid-cols-2">
              <label className="text-[#374151]">
                免费版每日 AI 额度（次/天）
                <input
                  type="number"
                  min={0}
                  max={100000}
                  value={freeDailyAiLimit}
                  onChange={(e) => setFreeDailyAiLimit(e.target.value)}
                  className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5 font-mono-num"
                />
              </label>
              <label className="text-[#374151]">
                专业版每日 AI 额度（次/天）
                <input
                  type="number"
                  min={0}
                  max={1000000}
                  value={proDailyAiLimit}
                  onChange={(e) => setProDailyAiLimit(e.target.value)}
                  className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5 font-mono-num"
                />
              </label>
            </div>
          ) : (
            <div className="border-t border-[#E5E7EB] pt-3 text-[11px] text-[#6B7280]">
              当前未启用每日调用限额；如需开启配额控制，请配置环境变量{" "}
              <code className="font-mono-num text-[#111827]">ONCUE_QUOTA_ENFORCEMENT_ENABLED=true</code>。
            </div>
          )}
        </div>
      </section>

      <div className="flex items-center justify-end gap-3 border-t border-[#E5E7EB] pt-4">
        <button
          type="button"
          disabled={!aiDirty || savingAi}
          onClick={() => void onSaveAi()}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#111827] px-4 py-2 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
        >
          <Check className="h-3.5 w-3.5" />
          {savingAi ? "保存中…" : "保存 AI 配置"}
        </button>
      </div>
    </div>
  );
}
