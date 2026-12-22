import { t } from "../i18n";
import { ApiProblemError, formatFriendlyError } from "./api";
import type { Capabilities } from "./types";
import { useUIStore, type ToastItem } from "../store/uiStore";

type PushToastFn = (
  toast: Omit<ToastItem, "id" | "createdAt" | "durationMs"> & { durationMs?: number }
) => string;

type SettingsTabId = "account" | "prefs" | "llm" | "billing" | "scopes" | "dev";

export function formatQuotaProblemMessage(err: ApiProblemError): string {
  let message = err.userMessage;
  if (err.isAiQuotaExceeded) {
    const used = err.meta?.used_today;
    const limit = err.meta?.daily_limit;
    const reqUnits = err.meta?.required_units;
    if (
      typeof used === "number" &&
      typeof limit === "number" &&
      !/\d+\s*\/\s*\d+/.test(message)
    ) {
      const usage =
        typeof reqUnits === "number" && reqUnits > 1
          ? t("common.err.aiQuotaUsageWithUnits", { used, limit, units: reqUnits })
          : t("common.err.aiQuotaUsage", { used, limit });
      message = `${message} ${usage}`;
    }
  }
  return message;
}

export function notifyQuotaOrError(
  err: unknown,
  options: {
    fallback: string;
    capabilities?: Capabilities;
    pushToast?: PushToastFn;
    openSettings?: (tab?: SettingsTabId) => void;
  }
): void {
  const store = useUIStore.getState();
  const toast = options.pushToast ?? store.pushToast;
  const openTab = options.openSettings ?? store.openSettings;

  if (err instanceof ApiProblemError) {
    const message = formatQuotaProblemMessage(err);
    if (Boolean(options.capabilities?.commercial?.billing_enabled) && err.isQuotaOrPlanError) {
      toast({
        message,
        tone: "warn",
        actionLabel: t("common.err.viewPlans"),
        onAction: () => openTab("billing"),
      });
      return;
    }
    toast({ message, tone: "warn" });
    return;
  }
  toast({ message: formatFriendlyError(err, options.fallback), tone: "warn" });
}
