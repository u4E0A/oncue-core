import { useState } from "react";
import { Cpu, ExternalLink, ListFilter } from "lucide-react";
import { api, ApiProblemError, formatFriendlyError, validateHttpUrlInput } from "../../lib/api";
import type { AIQuotaInfo, PlanTier, User } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { ModelCombobox } from "../ui/ModelCombobox";

const PLAN_LABELS: Record<PlanTier, string> = {
  free: "免费版",
  pro: "专业版",
  unlimited: "无限额",
};

interface AiServiceTabProps {
  user: User;
  quotaEnabled: boolean;
  billingEnabled?: boolean;
  llmConfigured: boolean;
  setLlmConfigured: (v: boolean) => void;
  llmSource: string;
  setLlmSource: (v: string) => void;
  llmAllowByok: boolean;
  aiQuota: AIQuotaInfo | null;
  baseUrl: string;
  setBaseUrl: (v: string) => void;
  modelName: string;
  setModelName: (v: string) => void;
  planningModel: string;
  setPlanningModel: (v: string) => void;
  negModel: string;
  setNegModel: (v: string) => void;
  apiKey: string;
  setApiKey: (v: string) => void;
  hasKey: boolean;
  setHasKey: (v: boolean) => void;
  onChanged: () => void;
  onCloseDialog: () => void;
  onOpenAdmin?: () => void;
  onOpenBilling?: () => void;
}

const BYOK_PROVIDER_PRESETS: Array<{ label: string; baseUrl: string; model: string }> = [
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
];

export function AiServiceTab({
  user,
  quotaEnabled,
  billingEnabled = false,
  llmConfigured,
  setLlmConfigured,
  llmSource,
  setLlmSource,
  llmAllowByok,
  aiQuota,
  baseUrl,
  setBaseUrl,
  modelName,
  setModelName,
  planningModel,
  setPlanningModel,
  negModel,
  setNegModel,
  apiKey,
  setApiKey,
  hasKey,
  setHasKey,
  onChanged,
  onCloseDialog,
  onOpenAdmin,
  onOpenBilling,
}: AiServiceTabProps) {
  const pushToast = useUIStore((s) => s.pushToast);

  const [llmTestResult, setLlmTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [testingLlm, setTestingLlm] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [modelsHint, setModelsHint] = useState<{ ok: boolean; text: string } | null>(null);

  const tier: PlanTier = aiQuota?.plan_tier ?? user.plan_tier ?? "free";
  const dailyLimit = aiQuota?.daily_limit ?? null;
  const usedToday = aiQuota?.used_today ?? 0;
  const pct =
    dailyLimit && dailyLimit > 0 ? Math.min(100, Math.round((usedToday / dailyLimit) * 100)) : 0;

  const badgeText = quotaEnabled
    ? llmConfigured
      ? llmSource === "user_byok"
        ? "已就绪 · 自定义"
        : "已就绪 · 站点托管"
      : "站点尚未配置模型"
    : llmConfigured
      ? llmSource === "user_byok"
        ? "自定义接口"
        : "已就绪"
      : "未配置";

  const handleFetchModels = async () => {
    const cleanedUrl = baseUrl.trim();
    if (cleanedUrl) {
      const urlErr = validateHttpUrlInput(cleanedUrl, "AI 模型接口地址");
      if (urlErr) {
        setModelsHint({ ok: false, text: urlErr });
        pushToast({ message: urlErr, tone: "warn" });
        return;
      }
    }
    setFetchingModels(true);
    setModelsHint(null);
    try {
      const res = await api.fetchLLMModels({
        base_url: cleanedUrl || undefined,
        api_key: apiKey.trim() || undefined,
      });
      if (res.ok && res.models.length > 0) {
        setFetchedModels(res.models);
        setModelsHint({
          ok: true,
          text: `已获取 ${res.models.length} 个可用模型（${res.latency_ms} ms），可下拉选择或直接手动输入。`,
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
        text: err instanceof ApiProblemError ? `${msg}，可继续手动填写模型名称。` : `${msg}，可直接在输入框中手动填写模型名称。`,
      });
    } finally {
      setFetchingModels(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-xl border border-[#CBD5E1] bg-gradient-to-br from-[#F8FAFC] via-white to-[#ECFEFF]/55 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#ECFEFF] text-[#0E7490]">
              <Cpu className="h-4 w-4" />
            </span>
            <div>
              <div className="font-semibold text-[#0F172A]">
                {quotaEnabled ? "站点托管 AI 服务" : "AI 模型服务"}
              </div>
              <div className="text-[11px] text-[#64748B]">
                由服务端统一接入模型，密钥保存在后端
              </div>
            </div>
          </div>
          <span
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
              llmConfigured ? "bg-[#ECFDF5] text-[#047857]" : "bg-[#FFFBEB] text-[#B45309]"
            }`}
          >
            {badgeText}
          </span>
        </div>

        {quotaEnabled ? (
          <div className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-[#E2E8F0] bg-white p-3.5 sm:grid-cols-2">
            <div>
              <div className="text-[11px] text-[#64748B]">当前方案</div>
              <div className="mt-1 flex items-center gap-2">
                <span className="text-sm font-semibold text-[#0F172A]">{PLAN_LABELS[tier]}</span>
                {aiQuota?.unlimited_reason === "admin" && (
                  <span className="rounded bg-[#ECFEFF] px-1.5 py-0.5 text-[10px] font-medium text-[#0E7490]">
                    管理员无限制
                  </span>
                )}
                {aiQuota?.unlimited_reason === "user_byok" && (
                  <span className="rounded bg-[#ECFEFF] px-1.5 py-0.5 text-[10px] font-medium text-[#0E7490]">
                    自定义接口
                  </span>
                )}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-[#64748B]">今日 AI 拆解与协商额度</div>
              {dailyLimit !== null ? (
                <div className="mt-1">
                  <div className="flex items-center justify-between font-mono-num text-[11px] font-medium text-[#0F172A]">
                    <span>
                      已用 {usedToday} / {dailyLimit} 次
                    </span>
                    <span className="text-[#0E7490]">
                      剩余 {aiQuota?.remaining_today ?? Math.max(0, dailyLimit - usedToday)} 次
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#E2E8F0]">
                    <div
                      className="h-full rounded-full bg-[#0E7490] transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              ) : (
                <div className="mt-1 text-xs font-medium text-[#047857]">不限</div>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-[#E2E8F0] bg-white p-3.5 sm:grid-cols-2">
            <div>
              <div className="text-[11px] text-[#64748B]">接入方式</div>
              <div className="mt-1 text-xs font-semibold text-[#0F172A]">
                {llmSource === "user_byok"
                  ? "自定义接口"
                  : llmConfigured
                    ? "站点默认模型"
                    : "未配置"}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#64748B]">调用配额</div>
              <div className="mt-1 text-xs font-medium text-[#047857]">不限</div>
            </div>
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B]">
          <span>确定性日程可直接使用「快速新建」，无需调用 AI</span>
          <div className="flex flex-wrap items-center gap-2">
            {billingEnabled && onOpenBilling && (
              <button
                type="button"
                onClick={onOpenBilling}
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#0E7490] px-2.5 py-1 font-medium text-white hover:bg-[#155E75]"
              >
                套餐与账单
              </button>
            )}
            {user.is_instance_admin && onOpenAdmin && (
              <button
                type="button"
                onClick={() => {
                  onCloseDialog();
                  onOpenAdmin();
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#A5F3FC] bg-white px-2.5 py-1 font-medium text-[#0E7490] hover:bg-[#ECFEFF]"
              >
                <span>{quotaEnabled ? "前往后台配置模型与额度" : "前往后台配置模型"}</span>
                <ExternalLink className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      </div>

      {llmAllowByok && (
        <div className="flex flex-col gap-3 rounded-xl border border-[#E2E8F0] bg-white p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="font-semibold text-[#0F172A]">
                自定义模型接口
              </div>
              <div className="mt-0.5 text-[11px] text-[#64748B]">
                当前站点允许使用个人模型接口，清除后将恢复使用站点默认模型
              </div>
            </div>
            {llmSource === "user_byok" && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    await api.deleteLLMConfig();
                    setBaseUrl("");
                    setModelName("");
                    setPlanningModel("");
                    setNegModel("");
                    setHasKey(false);
                    setApiKey("");
                    setLlmTestResult(null);
                    try {
                      const refreshed = await api.getLLMConfig();
                      setLlmConfigured(refreshed.configured);
                      setLlmSource(refreshed.source);
                    } catch {
                      setLlmConfigured(false);
                      setLlmSource("none");
                    }
                    pushToast({ message: "已清除个人配置，恢复使用站点默认模型", tone: "info" });
                    onChanged();
                  } catch (err) {
                    pushToast({
                      message: formatFriendlyError(err, "恢复默认配置失败"),
                      tone: "warn",
                    });
                  }
                }}
                className="rounded border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1 text-[11px] font-medium text-[#DC2626]"
              >
                恢复站点默认
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="text-[#64748B]">常用预设：</span>
            {BYOK_PROVIDER_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  setBaseUrl(p.baseUrl);
                  if (!modelName.trim()) setModelName(p.model);
                }}
                className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 text-[#334155] hover:border-[#0E7490] hover:bg-[#ECFEFF]"
              >
                {p.label}
              </button>
            ))}
            <span className="text-[#94A3B8]">· 本机 localhost/Ollama 请在管理员后台配置</span>
          </div>

          <label className="text-[#475569]">
            Base URL
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <input
                type="url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.openai.com/v1"
                className="cue-field font-mono-num min-w-[200px] flex-1 rounded-lg px-3 py-2"
              />
              <button
                type="button"
                disabled={fetchingModels || (!baseUrl.trim() && llmSource !== "user_byok")}
                onClick={() => void handleFetchModels()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-2 text-[11px] font-medium text-[#0F172A] hover:border-[#0E7490] disabled:opacity-40"
              >
                <ListFilter className="h-3.5 w-3.5 text-[#64748B]" />
                {fetchingModels ? "获取中…" : "获取模型列表"}
              </button>
            </div>
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-[#475569]">
              默认模型（提取与日常解析）
              <ModelCombobox
                ariaLabel="默认模型（提取与日常解析）"
                value={modelName}
                onChange={setModelName}
                models={fetchedModels}
                placeholder="gpt-4o-mini / deepseek-chat"
                inputClassName="cue-field font-mono-num w-full rounded-lg px-3 py-2"
              />
            </label>
            <label className="text-[#475569]">
              API Key
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={hasKey ? "已保存密钥（如需更换请重新输入）" : "sk-..."}
                className="cue-field font-mono-num mt-1 w-full rounded-lg px-3 py-2"
              />
            </label>
            <label className="text-[#475569]">
              规划拆分模型（可选）
              <ModelCombobox
                ariaLabel="规划拆分模型（可选）"
                value={planningModel}
                onChange={setPlanningModel}
                models={fetchedModels}
                placeholder="留空则跟随默认模型"
                inputClassName="cue-field font-mono-num w-full rounded-lg px-3 py-2"
              />
            </label>
            <label className="text-[#475569]">
              跨组协商模型（可选）
              <ModelCombobox
                ariaLabel="跨组协商模型（可选）"
                value={negModel}
                onChange={setNegModel}
                models={fetchedModels}
                placeholder="留空则跟随默认模型"
                inputClassName="cue-field font-mono-num w-full rounded-lg px-3 py-2"
              />
            </label>
          </div>

          {modelsHint && (
            <div
              className={`rounded-lg px-3 py-2 text-[11px] ${
                modelsHint.ok
                  ? "border border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]"
                  : "border border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]"
              }`}
            >
              {modelsHint.text}
            </div>
          )}

          {llmTestResult && (
            <div
              className={`rounded-lg px-3 py-2 ${
                llmTestResult.ok ? "bg-[#ECFDF5] text-[#047857]" : "bg-[#FEF2F2] text-[#DC2626]"
              }`}
            >
              {llmTestResult.msg}
            </div>
          )}

          <div className="mt-1 flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={testingLlm}
              onClick={async () => {
                setTestingLlm(true);
                setLlmTestResult(null);
                try {
                  const res = await api.testLLMConfig({
                    base_url: baseUrl.trim() || undefined,
                    api_key: apiKey.trim() || undefined,
                    model: modelName.trim() || undefined,
                  });
                  setLlmTestResult({
                    ok: true,
                    msg: `连接成功（${res.model}，${res.latency_ms} ms）：${res.preview}`,
                  });
                } catch (err) {
                  const msg = formatFriendlyError(err, "连通性验证失败");
                  setLlmTestResult({ ok: false, msg });
                } finally {
                  setTestingLlm(false);
                }
              }}
              className="rounded-lg border border-[#E2E8F0] px-3.5 py-2 font-medium text-[#0F172A] hover:border-[#0E7490]"
            >
              {testingLlm ? "验证中…" : "发送测试请求"}
            </button>
            <button
              type="button"
              disabled={!baseUrl.trim() || !modelName.trim() || (!apiKey.trim() && !hasKey)}
              onClick={async () => {
                const cleanedUrl = baseUrl.trim();
                const urlErr = validateHttpUrlInput(cleanedUrl, "AI 模型接口地址");
                if (urlErr) {
                  setLlmTestResult({ ok: false, msg: urlErr });
                  pushToast({ message: urlErr, tone: "warn" });
                  return;
                }
                setLlmTestResult(null);
                try {
                  await api.putLLMConfig({
                    base_url: cleanedUrl,
                    model: modelName.trim(),
                    api_key: apiKey.trim(),
                    planning_model: planningModel.trim() || undefined,
                    negotiation_model: negModel.trim() || undefined,
                  });
                  setHasKey(true);
                  setApiKey("");
                  setLlmSource("user_byok");
                  setLlmConfigured(true);
                  pushToast({ message: "自定义模型配置已保存", tone: "success" });
                  onChanged();
                } catch (err) {
                  const msg = formatFriendlyError(err, "保存自定义模型配置失败");
                  setLlmTestResult({ ok: false, msg });
                  pushToast({ message: msg, tone: "warn" });
                }
              }}
              className="rounded-lg bg-[#0F172A] px-4 py-2 font-medium text-white disabled:opacity-40"
            >
              保存配置
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
