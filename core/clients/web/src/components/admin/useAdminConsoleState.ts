import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { t } from "../../i18n";
import { adminApi, setAdminUnauthorizedHandler } from "../../lib/adminApi";
import { ApiProblemError, formatFriendlyError } from "../../lib/api";
import type {
  AdminAuditLogItem,
  AdminRuntimeStatus,
  AdminSettings,
  AdminStats,
  AdminUser,
  CommercialInfo,
  User,
} from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { type AdminNav } from "./adminShared";

export const USER_PAGE_SIZE = 25;
export const AUDIT_PAGE_SIZE = 50;

export function useAdminConsoleState({
  user,
  adminEnabled,
  onSettingsUpdated,
}: {
  user: User | null;
  adminEnabled: boolean;
  onSettingsUpdated?: () => void;
}) {
  const pushToast = useUIStore((s) => s.pushToast);
  const adminSyncTick = useUIStore((s) => s.adminSyncTick);

  const [stepUpChecking, setStepUpChecking] = useState(true);
  const [stepUpPassword, setStepUpPassword] = useState("");
  const [stepUpError, setStepUpError] = useState<string | null>(null);
  const [stepUpSubmitting, setStepUpSubmitting] = useState(false);
  const [stepUpExpiredModalOpen, setStepUpExpiredModalOpen] = useState(false);
  const [reAuthPassword, setReAuthPassword] = useState("");
  const [reAuthError, setReAuthError] = useState<string | null>(null);
  const [reAuthSubmitting, setReAuthSubmitting] = useState(false);
  const statsRef = useRef<AdminStats | null>(null);

  const [nav, setNav] = useState<AdminNav>("overview");
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [storageBackend, setStorageBackend] = useState<"sqlite" | "postgresql" | "mysql">("sqlite");
  const [blobBackend, setBlobBackend] = useState<"local" | "s3">("local");
  const [runtime, setRuntime] = useState<AdminRuntimeStatus | null>(null);
  const [commercial, setCommercial] = useState<CommercialInfo | null>(null);
  const [overviewAuditLogs, setOverviewAuditLogs] = useState<AdminAuditLogItem[]>([]);
  const [selectedUser, setSelectedUser] = useState<AdminUser | null>(null);
  const [localRefreshTick, setLocalRefreshTick] = useState(0);

  const billingEnabled = Boolean(commercial?.billing_enabled);
  const quotaEnabled = Boolean(settings?.quota_enforcement_enabled) || billingEnabled;

  const loadConsoleData = useCallback(
    async ({ preserveDirty = false }: { preserveDirty?: boolean } = {}) => {
      try {
        const ov = await adminApi.overview();
        setStats(ov.stats);
        statsRef.current = ov.stats;
        setSettings(ov.settings);
        setStorageBackend(ov.storage_backend ?? "sqlite");
        setBlobBackend(ov.blob_backend ?? "local");
        setRuntime(ov.runtime ?? null);
        setCommercial(ov.commercial ?? null);
        adminApi
          .auditLogs(10)
          .then((aRes) => setOverviewAuditLogs(aRes.items))
          .catch(() => {});
        return true;
      } catch (err) {
        if (err instanceof ApiProblemError && err.status === 401) {
          if (preserveDirty && statsRef.current) {
            setStepUpExpiredModalOpen(true);
            return false;
          }
          setStats(null);
          statsRef.current = null;
          return false;
        }
        if (err instanceof ApiProblemError && err.status === 403) {
          setStats(null);
          statsRef.current = null;
          return false;
        }
        pushToast({ message: formatFriendlyError(err, t("admin.err.loadFailed")), tone: "warn" });
        return false;
      }
    },
    [pushToast]
  );

  useEffect(() => {
    setAdminUnauthorizedHandler(() => {
      if (statsRef.current) {
        setReAuthError(null);
        setStepUpExpiredModalOpen(true);
      }
    });
    return () => setAdminUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    if (!user || !user.is_instance_admin || !adminEnabled) {
      setStepUpChecking(false);
      return;
    }
    let cancelled = false;
    setStepUpChecking(true);
    loadConsoleData().finally(() => {
      if (!cancelled) setStepUpChecking(false);
    });
    return () => {
      cancelled = true;
    };
  }, [user?.user_id, user?.is_instance_admin, adminEnabled, loadConsoleData]);

  // Silent SSE broadcast sync (no polling, no manual refresh button)
  useEffect(() => {
    if (adminSyncTick === 0 || !statsRef.current) return;
    void loadConsoleData({ preserveDirty: true });
  }, [adminSyncTick, loadConsoleData]);

  const handleStepUp = async (e: FormEvent) => {
    e.preventDefault();
    setStepUpError(null);
    setStepUpSubmitting(true);
    try {
      await adminApi.stepUp(stepUpPassword);
      setStepUpPassword("");
      await loadConsoleData();
    } catch (err) {
      setStepUpError(formatFriendlyError(err, t("admin.stepup.verifyFailed")));
    } finally {
      setStepUpSubmitting(false);
    }
  };

  const handleInlineReAuth = async (e: FormEvent) => {
    e.preventDefault();
    setReAuthError(null);
    setReAuthSubmitting(true);
    try {
      await adminApi.stepUp(reAuthPassword);
      setReAuthPassword("");
      setStepUpExpiredModalOpen(false);
      pushToast({ message: t("admin.reauth.renewed"), tone: "success" });
    } catch (err) {
      setReAuthError(formatFriendlyError(err, t("admin.stepup.verifyFailed")));
    } finally {
      setReAuthSubmitting(false);
    }
  };

  const handleLogoutSession = async () => {
    await adminApi.logout();
    statsRef.current = null;
    setStats(null);
    setSettings(null);
  };

  const handleSettingsSaved = useCallback(
    async (nextSettings?: AdminSettings) => {
      if (nextSettings) {
        setSettings(nextSettings);
      }
      await loadConsoleData({ preserveDirty: true });
      setLocalRefreshTick((n) => n + 1);
      onSettingsUpdated?.();
    },
    [loadConsoleData, onSettingsUpdated]
  );

  const triggerMutated = useCallback(async () => {
    await loadConsoleData({ preserveDirty: true });
    setLocalRefreshTick((n) => n + 1);
  }, [loadConsoleData]);

  return {
    syncTick: adminSyncTick + localRefreshTick,
    stepUpChecking,
    stepUpPassword,
    setStepUpPassword,
    stepUpError,
    stepUpSubmitting,
    stepUpExpiredModalOpen,
    setStepUpExpiredModalOpen,
    reAuthPassword,
    setReAuthPassword,
    reAuthError,
    reAuthSubmitting,
    nav,
    setNav,
    stats,
    settings,
    storageBackend,
    blobBackend,
    runtime,
    commercial,
    billingEnabled,
    quotaEnabled,
    overviewAuditLogs,
    selectedUser,
    setSelectedUser,
    handleStepUp,
    handleInlineReAuth,
    handleLogoutSession,
    handleSettingsSaved,
    triggerMutated,
    loadConsoleData,
  };
}
