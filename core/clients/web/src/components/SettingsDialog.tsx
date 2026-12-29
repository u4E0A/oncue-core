import { lazy, Suspense } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { resolvePublicBaseUrl } from "../lib/api";
import { copyTextWithToast } from "../lib/clipboard";
import type { Capabilities, Scope, ScopeMember, User } from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { AccountTab } from "./settings/AccountTab";
import { AiServiceTab } from "./settings/AiServiceTab";
import { DeveloperTab } from "./settings/DeveloperTab";
import { PrefsTab } from "./settings/PrefsTab";
import { ScopesTab } from "./settings/ScopesTab";

import { ensureOptionalNamespace, useT } from "../i18n";

const LazyBillingSettingsTab = lazy(() =>
  Promise.all([
    ensureOptionalNamespace("billing"),
    import("./settings/BillingTab"),
  ]).then(([, m]) => ({ default: m.BillingTab }))
);

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: User;
  scopes: Scope[];
  membersByScope: Record<string, ScopeMember[]>;
  capabilities?: Capabilities;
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
  const { t } = useT();
  const { settingsTab, openSettings, pushToast } = useUIStore(
    useShallow((s) => ({
      settingsTab: s.settingsTab,
      openSettings: s.openSettings,
      pushToast: s.pushToast,
    }))
  );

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
              {t("settings.title")}
            </Dialog.Title>
            <Dialog.Close className="rounded-lg p-1 text-[#64748B] hover:bg-[#F1F5F9]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>

          <div className="flex flex-wrap border-b border-[#E2E8F0] bg-[#F4F7FA] px-4 text-xs font-medium">
            {(
              [
                { id: "account", label: t("settings.tab.account") },
                { id: "prefs", label: t("settings.tab.prefs") },
                { id: "llm", label: quotaEnabled ? t("settings.tab.llmQuota") : t("settings.tab.llm") },
                ...(billingEnabled ? [{ id: "billing" as const, label: t("settings.tab.billing") }] : []),
                { id: "scopes", label: t("settings.tab.scopes") },
                { id: "dev", label: t("settings.tab.dev") },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => openSettings(tab.id)}
                className={`border-b-2 px-3 py-2.5 transition-colors ${
                  settingsTab === tab.id
                    ? "border-[#0E7490] text-[#0F172A]"
                    : "border-transparent text-[#64748B] hover:text-[#0F172A]"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-5 text-xs">
            {settingsTab === "account" && (
              <AccountTab
                open={open}
                user={user}
                capabilities={capabilities}
                onChanged={onChanged}
                onCloseDialog={() => onOpenChange(false)}
              />
            )}

            {settingsTab === "prefs" && (
              <PrefsTab user={user} open={open} onChanged={onChanged} />
            )}

            {settingsTab === "llm" && (
              <AiServiceTab
                open={open}
                user={user}
                capabilities={capabilities}
                quotaEnabled={quotaEnabled}
                billingEnabled={billingEnabled}
                onChanged={onChanged}
                onCloseDialog={() => onOpenChange(false)}
                onOpenAdmin={onOpenAdmin}
                onOpenBilling={() => openSettings("billing")}
              />
            )}

            {settingsTab === "billing" && billingEnabled && (
              <Suspense
                fallback={
                  <div className="py-10 text-center text-xs text-[#64748B]">
                    {t("common.action.loading")}
                  </div>
                }
              >
                <LazyBillingSettingsTab
                  open={open}
                  capabilities={capabilities}
                  onChanged={onChanged}
                />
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
                open={open}
                scopes={scopes}
                membersByScope={membersByScope}
                currentUserId={user.user_id}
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
