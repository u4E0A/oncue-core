import { lazy, Suspense, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { api, resolvePublicBaseUrl } from "../lib/api";
import { copyTextWithToast } from "../lib/clipboard";
import type {
  AIQuotaInfo,
  AuthSessionInfo,
  Capabilities,
  Scope,
  ScopeMember,
  User,
} from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { AccountTab } from "./settings/AccountTab";
import { AiServiceTab } from "./settings/AiServiceTab";
import {
  DeveloperTab,
  type DeveloperTokenItem,
  type DeveloperWebhookItem,
} from "./settings/DeveloperTab";
import { PrefsTab } from "./settings/PrefsTab";
import { ScopesTab } from "./settings/ScopesTab";

const LazyBillingSettingsTab = lazy(() =>
  import("./settings/BillingTab").then((m) => ({ default: m.BillingTab }))
);

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: User;
  scopes: Scope[];
  membersByScope: Record<string, ScopeMember[]>;
  capabilities: Capabilities | undefined;
  onChanged: () => void;
  onOpenAdmin?: () => void;
}

export function SettingsDialog({
  open,
  onOpenChange,
  user,
  scopes,
  membersByScope,
  capabilities,
  onChanged,
  onOpenAdmin,
}: SettingsDialogProps) {
  const { settingsTab, openSettings, pushToast } = useUIStore(
    useShallow((s) => ({
      settingsTab: s.settingsTab,
      openSettings: s.openSettings,
      pushToast: s.pushToast,
    }))
  );

  const [sessions, setSessions] = useState<AuthSessionInfo[]>([]);
  const [llmConfigured, setLlmConfigured] = useState<boolean>(Boolean(capabilities?.llm_configured));
  const [llmSource, setLlmSource] = useState<string>(capabilities?.llm_source || "none");
  const [llmAllowByok, setLlmAllowByok] = useState<boolean>(Boolean(capabilities?.allow_user_byok));
  const [aiQuota, setAiQuota] = useState<AIQuotaInfo | null>(capabilities?.ai_quota ?? null);
  const [baseUrl, setBaseUrl] = useState("");
  const [modelName, setModelName] = useState("");
  const [planningModel, setPlanningModel] = useState("");
  const [negModel, setNegModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [hasKey, setHasKey] = useState(false);

  const [tokens, setTokens] = useState<DeveloperTokenItem[]>([]);
  const [webhooks, setWebhooks] = useState<DeveloperWebhookItem[]>([]);

  useEffect(() => {
    if (!open) return;
    setLlmConfigured(Boolean(capabilities?.llm_configured));
    setLlmSource(capabilities?.llm_source || "none");
    setLlmAllowByok(Boolean(capabilities?.allow_user_byok));
    setAiQuota(capabilities?.ai_quota ?? null);
  }, [open, capabilities]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    if (settingsTab === "account") {
      api
        .listSessions()
        .then((r) => {
          if (!cancelled) setSessions(r.items);
        })
        .catch(() => {});
    } else if (settingsTab === "llm") {
      api
        .getLLMConfig()
        .then((cfg) => {
          if (cancelled) return;
          setLlmConfigured(cfg.configured);
          setLlmSource(cfg.source);
          setLlmAllowByok(Boolean(cfg.allow_user_byok ?? capabilities?.allow_user_byok));
          setAiQuota(cfg.ai_quota ?? capabilities?.ai_quota ?? null);
          setBaseUrl(cfg.base_url);
          setModelName(cfg.model);
          setPlanningModel(cfg.planning_model);
          setNegModel(cfg.negotiation_model);
          setHasKey(cfg.has_api_key);
        })
        .catch(() => {});
    } else if (settingsTab === "dev") {
      api
        .listTokens()
        .then((r) => {
          if (!cancelled) setTokens(r.items);
        })
        .catch(() => {});
      api
        .listWebhooks()
        .then((r) => {
          if (!cancelled) setWebhooks(r.items);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [open, settingsTab]); // eslint-disable-line react-hooks/exhaustive-deps

  const copyText = async (txt: string, label: string) => {
    await copyTextWithToast(txt, label, pushToast);
  };

  const billingEnabled = Boolean(capabilities?.commercial?.billing_enabled);
  const quotaEnabled = Boolean(capabilities?.quota_enforcement_enabled) || billingEnabled;
  const publicBaseUrl = resolvePublicBaseUrl(capabilities?.site?.public_base_url);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/20 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-[94vw] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-2xl">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-3.5">
            <Dialog.Title className="text-sm font-semibold text-[#0F172A]">
              设置
            </Dialog.Title>
            <Dialog.Close className="rounded-lg p-1 text-[#64748B] hover:bg-[#F1F5F9]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>

          <div className="flex flex-wrap border-b border-[#E2E8F0] bg-[#F4F7FA] px-4 text-xs font-medium">
            {(
              [
                { id: "account", label: "账号与安全" },
                { id: "prefs", label: "日程偏好" },
                { id: "llm", label: quotaEnabled ? "AI 服务与额度" : "AI 模型服务" },
                ...(billingEnabled ? [{ id: "billing" as const, label: "套餐与账单" }] : []),
                { id: "scopes", label: "工作区与成员" },
                { id: "dev", label: "开发者" },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => openSettings(t.id)}
                className={`border-b-2 px-3 py-2.5 transition-colors ${
                  settingsTab === t.id
                    ? "border-[#0E7490] text-[#0F172A]"
                    : "border-transparent text-[#64748B] hover:text-[#0F172A]"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-5 text-xs">
            {settingsTab === "account" && (
              <AccountTab
                user={user}
                capabilities={capabilities}
                sessions={sessions}
                setSessions={setSessions}
                onChanged={onChanged}
                onCloseDialog={() => onOpenChange(false)}
              />
            )}

            {settingsTab === "prefs" && (
              <PrefsTab user={user} open={open} onChanged={onChanged} />
            )}

            {settingsTab === "llm" && (
              <AiServiceTab
                user={user}
                quotaEnabled={quotaEnabled}
                billingEnabled={billingEnabled}
                llmConfigured={llmConfigured}
                setLlmConfigured={setLlmConfigured}
                llmSource={llmSource}
                setLlmSource={setLlmSource}
                llmAllowByok={llmAllowByok}
                aiQuota={aiQuota}
                baseUrl={baseUrl}
                setBaseUrl={setBaseUrl}
                modelName={modelName}
                setModelName={setModelName}
                planningModel={planningModel}
                setPlanningModel={setPlanningModel}
                negModel={negModel}
                setNegModel={setNegModel}
                apiKey={apiKey}
                setApiKey={setApiKey}
                hasKey={hasKey}
                setHasKey={setHasKey}
                onChanged={onChanged}
                onCloseDialog={() => onOpenChange(false)}
                onOpenAdmin={onOpenAdmin}
                onOpenBilling={() => openSettings("billing")}
              />
            )}

            {settingsTab === "billing" && billingEnabled && (
              <Suspense
                fallback={
                  <div className="py-10 text-center text-xs text-[#64748B]">正在加载…</div>
                }
              >
                <LazyBillingSettingsTab open={open} onChanged={onChanged} />
              </Suspense>
            )}

            {settingsTab === "scopes" && (
              <ScopesTab
                open={open}
                scopes={scopes}
                membersByScope={membersByScope}
                currentUserId={user.user_id}
                publicBaseUrl={publicBaseUrl}
                onCopyText={copyText}
                onChanged={onChanged}
              />
            )}

            {settingsTab === "dev" && (
              <DeveloperTab
                tokens={tokens}
                setTokens={setTokens}
                webhooks={webhooks}
                setWebhooks={setWebhooks}
                scopes={scopes}
                publicBaseUrl={publicBaseUrl}
                onCopyText={copyText}
              />
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
