import { useEffect, useRef, useState } from "react";
import { Cpu, ExternalLink } from "lucide-react";
import { useT } from "../../i18n";
import { useLlmModelDiscovery } from "../../hooks/useLlmModelDiscovery";
import { api, formatFriendlyError, validateHttpUrlInput } from "../../lib/api";
import { PLAN_TIER_LABELS, USER_PROVIDER_PRESETS } from "../../lib/constants";
import type { AIQuotaInfo, Capabilities, PlanTier, User } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { LlmProviderFields } from "../ui/LlmProviderFields";

interface AiServiceTabProps {
  open?: boolean;
  user: User;
  capabilities?: Capabilities;
  quotaEnabled: boolean;
  billingEnabled?: boolean;
  initialAllowByok?: boolean;
  onChanged: () => void;
  onCloseDialog: () => void;
  onOpenAdmin?: () => void;
  onOpenBilling?: () => void;
}

export function AiServiceTab({
  open = true,
  user,
  capabilities,
  quotaEnabled,
  billingEnabled = false,
  initialAllowByok,
  onChanged,
  onCloseDialog,
  onOpenAdmin,
  onOpenBilling,
}: AiServiceTabProps) {
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);

  const [llmConfigured, setLlmConfigured] = useState(Boolean(capabilities?.llm_configured));
  const [llmSource, setLlmSource] = useState<string>(capabilities?.llm_source || "none");
  const [llmAllowByok, setLlmAllowByok] = useState(
    initialAllowByok ?? Boolean(capabilities?.allow_user_byok)
  );
  const [aiQuota, setAiQuota] = useState<AIQuotaInfo | null>(capabilities?.ai_quota ?? null);

  const [baseUrl, setBaseUrl] = useState("");
  const [modelName, setModelName] = useState("");
  const [planningModel, setPlanningModel] = useState("");
  const [negModel, setNegModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [hasKey, setHasKey] = useState(false);

  const [llmTestResult, setLlmTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [testingLlm, setTestingLlm] = useState(false);

  const dirtyRef = useRef(false);
  const formDirty =
    Boolean(baseUrl || modelName || planningModel || negModel || apiKey) && dirtyRef.current;

  useEffect(() => {
    if (!open) {
      dirtyRef.current = false;
      return;
    }
    let cancelled = false;
    api
      .getLLMConfig()
      .then((cfg) => {
        if (cancelled) return;
        setLlmConfigured(cfg.configured);
        setLlmSource(cfg.source);
        if (initialAllowByok === undefined) {
          setLlmAllowByok(Boolean(cfg.allow_user_byok ?? capabilities?.allow_user_byok));
        }
        setAiQuota(cfg.ai_quota ?? capabilities?.ai_quota ?? null);
        if (!dirtyRef.current) {
          setBaseUrl(cfg.base_url);
          setModelName(cfg.model);
          setPlanningModel(cfg.planning_model);
          setNegModel(cfg.negotiation_model);
          setHasKey(cfg.has_api_key);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync non-form metadata from SSE capabilities without clobbering user BYOK edits
  useEffect(() => {
    if (!open || !capabilities) return;
    if (initialAllowByok === undefined) {
      setLlmAllowByok(Boolean(capabilities.allow_user_byok));
    }
    setAiQuota(capabilities.ai_quota ?? null);
    if (!dirtyRef.current && llmSource !== "user_byok") {
      setLlmConfigured(Boolean(capabilities.llm_configured));
      setLlmSource(capabilities.llm_source || "none");
    }
  }, [open, capabilities, initialAllowByok, llmSource]);

  const { fetchingModels, fetchedModels, modelsHint, discoverModels } = useLlmModelDiscovery({
    fetchModels: (params) => api.fetchLLMModels(params),
    pushToast,
    validateUrl: true,
  });

  const tier: PlanTier = aiQuota?.plan_tier ?? user.plan_tier ?? "free";
  const dailyLimit = aiQuota?.daily_limit ?? null;
  const usedToday = aiQuota?.used_today ?? 0;
  const pct =
    dailyLimit && dailyLimit > 0 ? Math.min(100, Math.round((usedToday / dailyLimit) * 100)) : 0;

  const badgeText = quotaEnabled
    ? llmConfigured
      ? llmSource === "user_byok"
        ? t("settings.ai.badgeByok")
        : t("settings.ai.badgeManaged")
      : t("settings.ai.badgeNotConfiguredServer")
    : llmConfigured
      ? llmSource === "user_byok"
        ? t("settings.ai.badgeCustom")
        : t("settings.ai.badgeReady")
      : t("settings.ai.badgeUnconfigured");

  const markDirty = () => {
    dirtyRef.current = true;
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
                {quotaEnabled ? t("settings.ai.titleManaged") : t("settings.ai.titleDefault")}
              </div>
              <div className="text-[11px] text-[#64748B]">
                {t("settings.ai.subtitle")}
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
              <div className="text-[11px] text-[#64748B]">{t("settings.ai.currentPlan")}</div>
              <div className="mt-1 flex items-center gap-2">
                <span className="text-sm font-semibold text-[#0F172A]">
                  {PLAN_TIER_LABELS[tier]}
                </span>
                {aiQuota?.unlimited_reason === "admin" && (
                  <span className="rounded bg-[#ECFEFF] px-1.5 py-0.5 text-[10px] font-medium text-[#0E7490]">
                    {t("settings.ai.adminUnlimited")}
                  </span>
                )}
                {aiQuota?.unlimited_reason === "user_byok" && (
                  <span className="rounded bg-[#ECFEFF] px-1.5 py-0.5 text-[10px] font-medium text-[#0E7490]">
                    {t("settings.ai.badgeCustom")}
                  </span>
                )}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-[#64748B]">{t("settings.ai.quotaHeading")}</div>
              {dailyLimit !== null ? (
                <div className="mt-1">
                  <div className="flex items-center justify-between font-mono-num text-[11px] font-medium text-[#0F172A]">
                    <span>
                      {t("settings.ai.quotaUsed", { used: usedToday, limit: dailyLimit })}
                    </span>
                    <span className="text-[#0E7490]">
                      {t("settings.ai.quotaRemaining", {
                        remaining: aiQuota?.remaining_today ?? Math.max(0, dailyLimit - usedToday),
                      })}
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
                <div className="mt-1 text-xs font-medium text-[#047857]">
                  {t("settings.ai.unlimited")}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-[#E2E8F0] bg-white p-3.5 sm:grid-cols-2">
            <div>
              <div className="text-[11px] text-[#64748B]">{t("settings.ai.connectionMode")}</div>
              <div className="mt-1 text-xs font-semibold text-[#0F172A]">
                {llmSource === "user_byok"
                  ? t("settings.ai.badgeCustom")
                  : llmConfigured
                    ? t("settings.ai.serverDefault")
                    : t("settings.ai.badgeUnconfigured")}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#64748B]">{t("settings.ai.quotaLabel")}</div>
              <div className="mt-1 text-xs font-medium text-[#047857]">
                {t("settings.ai.unlimited")}
              </div>
            </div>
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B]">
          <span>{t("settings.ai.quickAddHint")}</span>
          <div className="flex flex-wrap items-center gap-2">
            {billingEnabled && onOpenBilling && (
              <button
                type="button"
                onClick={onOpenBilling}
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#0E7490] px-2.5 py-1 font-medium text-white hover:bg-[#155E75]"
              >
                {t("settings.ai.openBilling")}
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
                <span>
                  {quotaEnabled
                    ? t("settings.ai.openAdminQuota")
                    : t("settings.ai.openAdmin")}
                </span>
                <ExternalLink className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      </div>

      {llmAllowByok && (
        <div
          data-dirty={formDirty ? "true" : "false"}
          className="flex flex-col gap-3 rounded-xl border border-[#E2E8F0] bg-white p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="font-semibold text-[#0F172A]">{t("settings.ai.byokTitle")}</div>
              <div className="mt-0.5 text-[11px] text-[#64748B]">
                {t("settings.ai.byokDesc")}
              </div>
            </div>
            {llmSource === "user_byok" && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    await api.deleteLLMConfig();
                    dirtyRef.current = false;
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
                    pushToast({ message: t("settings.ai.resetDone"), tone: "info" });
                    onChanged();
                  } catch (err) {
                    pushToast({
                      message: formatFriendlyError(err, t("settings.ai.resetFailed")),
                      tone: "warn",
                    });
                  }
                }}
                className="rounded border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1 text-[11px] font-medium text-[#DC2626]"
              >
                {t("settings.ai.resetDefault")}
              </button>
            )}
          </div>

          <LlmProviderFields
            variant="settings"
            presets={USER_PROVIDER_PRESETS}
            presetTrailingNote={t("settings.ai.presetLocalNote")}
            baseUrl={baseUrl}
            onBaseUrlChange={(v) => {
              markDirty();
              setBaseUrl(v);
            }}
            model={modelName}
            onModelChange={(v) => {
              markDirty();
              setModelName(v);
            }}
            planningModel={planningModel}
            onPlanningModelChange={(v) => {
              markDirty();
              setPlanningModel(v);
            }}
            negotiationModel={negModel}
            onNegotiationModelChange={(v) => {
              markDirty();
              setNegModel(v);
            }}
            apiKey={apiKey}
            onApiKeyChange={(v) => {
              markDirty();
              setApiKey(v);
            }}
            apiKeyLabel="API Key"
            apiKeyPlaceholder={hasKey ? t("settings.ai.apiKeyPlaceholderSaved") : "sk-..."}
            fetchingModels={fetchingModels}
            fetchModelsDisabled={fetchingModels || (!baseUrl.trim() && llmSource !== "user_byok")}
            fetchedModels={fetchedModels}
            modelsHint={modelsHint}
            onDiscoverModels={() => discoverModels(baseUrl, apiKey)}
            testResult={llmTestResult}
          />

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
                    msg: t("settings.ai.testOk", {
                      model: res.model,
                      latency: res.latency_ms,
                      preview: res.preview,
                    }),
                  });
                } catch (err) {
                  const msg = formatFriendlyError(err, t("settings.ai.testFailed"));
                  setLlmTestResult({ ok: false, msg });
                } finally {
                  setTestingLlm(false);
                }
              }}
              className="rounded-lg border border-[#E2E8F0] px-3.5 py-2 font-medium text-[#0F172A] hover:border-[#0E7490]"
            >
              {testingLlm ? t("settings.ai.testing") : t("settings.ai.testBtn")}
            </button>
            <button
              type="button"
              disabled={!baseUrl.trim() || !modelName.trim() || (!apiKey.trim() && !hasKey)}
              onClick={async () => {
                const cleanedUrl = baseUrl.trim();
                const urlErr = validateHttpUrlInput(cleanedUrl, t("settings.ai.urlLabel"));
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
                  dirtyRef.current = false;
                  setHasKey(true);
                  setApiKey("");
                  setLlmSource("user_byok");
                  setLlmConfigured(true);
                  pushToast({ message: t("settings.ai.saved"), tone: "success" });
                  onChanged();
                } catch (err) {
                  const msg = formatFriendlyError(err, t("settings.ai.saveFailed"));
                  setLlmTestResult({ ok: false, msg });
                  pushToast({ message: msg, tone: "warn" });
                }
              }}
              className="rounded-lg bg-[#0F172A] px-4 py-2 font-medium text-white disabled:opacity-40"
            >
              {t("settings.ai.saveBtn")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
