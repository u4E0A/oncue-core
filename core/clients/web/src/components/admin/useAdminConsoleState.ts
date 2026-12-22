import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { adminApi, setAdminUnauthorizedHandler } from "../../lib/adminApi";
import { ApiProblemError, formatFriendlyError } from "../../lib/api";
import type {
  AdminAuditLogItem,
  AdminPromptItem,
  AdminSettings,
  AdminStats,
  AdminUser,
  CommercialInfo,
  User,
} from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { formatBytes, type AdminNav } from "./adminShared";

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
  const [commercial, setCommercial] = useState<CommercialInfo | null>(null);

  const [users, setUsers] = useState<AdminUser[]>([]);
  const [userTotal, setUserTotal] = useState(0);
  const [userPage, setUserPage] = useState(0);
  const [userQuery, setUserQuery] = useState("");
  const [userStatus, setUserStatus] = useState<
    "all" | "active" | "disabled" | "unverified" | "admin"
  >("all");
  const [auditFilter, setAuditFilter] = useState("");
  const [auditQuery, setAuditQuery] = useState("");
  const [auditPage, setAuditPage] = useState(0);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogItem[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);

  // Auth policy form
  const [regMode, setRegMode] = useState<"open" | "invite_only" | "closed">("open");
  const [emailVerifReq, setEmailVerifReq] = useState(false);
  const [savingAuth, setSavingAuth] = useState(false);

  // Site settings form
  const [publicBaseUrl, setPublicBaseUrl] = useState("");
  const [siteName, setSiteName] = useState("OnCue");
  const [siteSubtitle, setSiteSubtitle] = useState("团队协作与日程协调系统");
  const [announcementBanner, setAnnouncementBanner] = useState("");
  const [notifyOnBanner, setNotifyOnBanner] = useState(false);
  const [footerText, setFooterText] = useState("");
  const [icpNumber, setIcpNumber] = useState("");
  const [icpUrl, setIcpUrl] = useState("");
  const [defaultTimezone, setDefaultTimezone] = useState("Asia/Shanghai");
  const [savingSite, setSavingSite] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState(false);

  // Mail / SMTP form
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("587");
  const [smtpUsername, setSmtpUsername] = useState("");
  const [smtpPassword, setSmtpPassword] = useState("");
  const [clearSmtpPassword, setClearSmtpPassword] = useState(false);
  const [smtpFrom, setSmtpFrom] = useState("");
  const [smtpUseTls, setSmtpUseTls] = useState(true);
  const [savingMail, setSavingMail] = useState(false);

  // Official AI & Quota form
  const [llmBaseUrl, setLlmBaseUrl] = useState("");
  const [llmModel, setLlmModel] = useState("");
  const [llmPlanningModel, setLlmPlanningModel] = useState("");
  const [llmNegModel, setLlmNegModel] = useState("");
  const [llmApiKey, setLlmApiKey] = useState("");
  const [clearLlmApiKey, setClearLlmApiKey] = useState(false);
  const [allowUserByok, setAllowUserByok] = useState(false);
  const [freeDailyAiLimit, setFreeDailyAiLimit] = useState("20");
  const [proDailyAiLimit, setProDailyAiLimit] = useState("200");
  const [savingAi, setSavingAi] = useState(false);
  const [testingAi, setTestingAi] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  // Prompt Strategy state
  const [prompts, setPrompts] = useState<AdminPromptItem[]>([]);
  const [promptsLoading, setPromptsLoading] = useState(false);
  const [selectedPromptKey, setSelectedPromptKey] = useState<string>("ingest_extract");
  const [promptDraft, setPromptDraft] = useState("");
  const [promptNote, setPromptNote] = useState("");
  const [savingPrompt, setSavingPrompt] = useState(false);

  const syncSettingsForms = useCallback((s: AdminSettings) => {
    setSettings(s);
    setRegMode(s.registration_mode);
    setEmailVerifReq(s.email_verification_required);
    setPublicBaseUrl(s.public_base_url || "");
    setSiteName(s.site_name || "OnCue");
    setSiteSubtitle(s.site_subtitle ?? "团队协作与日程协调系统");
    setAnnouncementBanner(s.announcement_banner || "");
    setFooterText(s.footer_text || "");
    setIcpNumber(s.icp_number || "");
    setIcpUrl(s.icp_url || "");
    setDefaultTimezone(s.default_timezone || "Asia/Shanghai");
    setSmtpHost(s.smtp_host);
    setSmtpPort(String(s.smtp_port || 587));
    setSmtpUsername(s.smtp_username);
    setSmtpPassword("");
    setClearSmtpPassword(false);
    setSmtpFrom(s.smtp_from);
    setSmtpUseTls(s.smtp_use_tls);
    setLlmBaseUrl(s.llm_base_url || "");
    setLlmModel(s.llm_model || "");
    setLlmPlanningModel(s.llm_planning_model || "");
    setLlmNegModel(s.llm_negotiation_model || "");
    setLlmApiKey("");
    setClearLlmApiKey(false);
    setAllowUserByok(Boolean(s.allow_user_byok));
    setFreeDailyAiLimit(String(s.free_daily_ai_limit ?? 20));
    setProDailyAiLimit(String(s.pro_daily_ai_limit ?? 200));
  }, []);

  const siteDirty =
    settings !== null &&
    (publicBaseUrl.trim().replace(/\/+$/, "") !== (settings.public_base_url || "") ||
      (siteName.trim() || "OnCue") !== (settings.site_name || "OnCue") ||
      siteSubtitle.trim() !== (settings.site_subtitle ?? "团队协作与日程协调系统") ||
      announcementBanner.trim() !== (settings.announcement_banner || "") ||
      footerText.trim() !== (settings.footer_text || "") ||
      icpNumber.trim() !== (settings.icp_number || "") ||
      icpUrl.trim().replace(/\/+$/, "") !== (settings.icp_url || "") ||
      defaultTimezone !== (settings.default_timezone || "Asia/Shanghai"));

  const authDirty =
    settings !== null &&
    (regMode !== settings.registration_mode ||
      emailVerifReq !== settings.email_verification_required);

  const mailDirty =
    settings !== null &&
    (smtpHost.trim() !== settings.smtp_host ||
      (Number(smtpPort) || 587) !== settings.smtp_port ||
      smtpUsername.trim() !== settings.smtp_username ||
      smtpFrom.trim() !== settings.smtp_from ||
      smtpUseTls !== settings.smtp_use_tls ||
      smtpPassword.trim().length > 0 ||
      clearSmtpPassword);

  const billingEnabled = Boolean(commercial?.billing_enabled);
  const quotaEnabled = Boolean(settings?.quota_enforcement_enabled) || billingEnabled;

  const aiDirty =
    settings !== null &&
    (llmBaseUrl.trim().replace(/\/+$/, "") !== (settings.llm_base_url || "") ||
      llmModel.trim() !== (settings.llm_model || "") ||
      llmPlanningModel.trim() !== (settings.llm_planning_model || "") ||
      llmNegModel.trim() !== (settings.llm_negotiation_model || "") ||
      llmApiKey.trim().length > 0 ||
      clearLlmApiKey ||
      allowUserByok !== Boolean(settings.allow_user_byok) ||
      (quotaEnabled &&
        ((Number(freeDailyAiLimit) || 0) !== (settings.free_daily_ai_limit ?? 20) ||
          (Number(proDailyAiLimit) || 0) !== (settings.pro_daily_ai_limit ?? 200))));

  const loadConsoleData = useCallback(
    async ({ preserveDirty = false }: { preserveDirty?: boolean } = {}) => {
      try {
        const ov = await adminApi.overview();
        setStats(ov.stats);
        statsRef.current = ov.stats;
        setStorageBackend(ov.storage_backend ?? "sqlite");
        setBlobBackend(ov.blob_backend ?? "local");
        setCommercial(ov.commercial ?? null);
        if (!preserveDirty) {
          syncSettingsForms(ov.settings);
        } else {
          setSettings(ov.settings);
          if (!siteDirty) {
            setPublicBaseUrl(ov.settings.public_base_url || "");
            setSiteName(ov.settings.site_name || "OnCue");
            setSiteSubtitle(ov.settings.site_subtitle ?? "团队协作与日程协调系统");
            setAnnouncementBanner(ov.settings.announcement_banner || "");
            setFooterText(ov.settings.footer_text || "");
            setIcpNumber(ov.settings.icp_number || "");
            setIcpUrl(ov.settings.icp_url || "");
            setDefaultTimezone(ov.settings.default_timezone || "Asia/Shanghai");
          }
          if (!authDirty) {
            setRegMode(ov.settings.registration_mode);
            setEmailVerifReq(ov.settings.email_verification_required);
          }
          if (!mailDirty) {
            setSmtpHost(ov.settings.smtp_host);
            setSmtpPort(String(ov.settings.smtp_port || 587));
            setSmtpUsername(ov.settings.smtp_username);
            setSmtpFrom(ov.settings.smtp_from);
            setSmtpUseTls(ov.settings.smtp_use_tls);
          }
          if (!aiDirty) {
            setLlmBaseUrl(ov.settings.llm_base_url || "");
            setLlmModel(ov.settings.llm_model || "");
            setLlmPlanningModel(ov.settings.llm_planning_model || "");
            setLlmNegModel(ov.settings.llm_negotiation_model || "");
            setAllowUserByok(Boolean(ov.settings.allow_user_byok));
            setFreeDailyAiLimit(String(ov.settings.free_daily_ai_limit ?? 20));
            setProDailyAiLimit(String(ov.settings.pro_daily_ai_limit ?? 200));
          }
        }
        const [uRes, aRes] = await Promise.all([
          adminApi.listUsers(userQuery, userStatus, USER_PAGE_SIZE, userPage * USER_PAGE_SIZE),
          adminApi.auditLogs(
            AUDIT_PAGE_SIZE,
            auditFilter || undefined,
            auditQuery,
            auditPage * AUDIT_PAGE_SIZE
          ),
        ]);
        setUsers(uRes.items);
        setUserTotal(uRes.total);
        setAuditLogs(aRes.items);
        setAuditTotal(aRes.total ?? aRes.items.length);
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
        pushToast({ message: formatFriendlyError(err, "加载后台数据失败"), tone: "warn" });
        return false;
      }
    },
    [
      userQuery,
      userStatus,
      userPage,
      auditFilter,
      auditQuery,
      auditPage,
      syncSettingsForms,
      pushToast,
      siteDirty,
      authDirty,
      mailDirty,
      aiDirty,
    ]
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
  }, [user?.user_id, user?.is_instance_admin, adminEnabled]); // eslint-disable-line react-hooks/exhaustive-deps

  // Silent SSE broadcast sync (no polling, no manual refresh button)
  useEffect(() => {
    if (adminSyncTick === 0 || !stats) return;
    let cancelled = false;
    void loadConsoleData({ preserveDirty: true });
    if (nav === "prompts") {
      void adminApi
        .listPrompts()
        .then((res) => {
          if (!cancelled) setPrompts(res.items);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [adminSyncTick]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!stats) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      adminApi
        .listUsers(userQuery, userStatus, USER_PAGE_SIZE, userPage * USER_PAGE_SIZE)
        .then((res) => {
          if (cancelled) return;
          setUsers(res.items);
          setUserTotal(res.total);
        })
        .catch(() => {});
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [userQuery, userStatus, userPage]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!stats) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      adminApi
        .auditLogs(
          AUDIT_PAGE_SIZE,
          auditFilter || undefined,
          auditQuery,
          auditPage * AUDIT_PAGE_SIZE
        )
        .then((res) => {
          if (cancelled) return;
          setAuditLogs(res.items);
          setAuditTotal(res.total ?? res.items.length);
        })
        .catch(() => {});
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [auditFilter, auditQuery, auditPage]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadPrompts = useCallback(async () => {
    setPromptsLoading(true);
    try {
      const res = await adminApi.listPrompts();
      setPrompts(res.items);
      const current = res.items.find((p) => p.prompt_key === selectedPromptKey) || res.items[0];
      if (current) {
        setSelectedPromptKey(current.prompt_key);
        setPromptDraft(current.active_content);
      }
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, "加载 Prompt 策略失败"),
        tone: "warn",
      });
    } finally {
      setPromptsLoading(false);
    }
  }, [selectedPromptKey, pushToast]);

  useEffect(() => {
    if (nav === "prompts" && stats) {
      void loadPrompts();
    }
  }, [nav, stats]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleStepUp = async (e: FormEvent) => {
    e.preventDefault();
    setStepUpError(null);
    setStepUpSubmitting(true);
    try {
      await adminApi.stepUp(stepUpPassword);
      setStepUpPassword("");
      await loadConsoleData();
    } catch (err) {
      setStepUpError(formatFriendlyError(err, "密码验证未通过"));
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
      pushToast({ message: "管理会话已续期，未保存的修改已保留", tone: "success" });
    } catch (err) {
      setReAuthError(formatFriendlyError(err, "密码验证未通过"));
    } finally {
      setReAuthSubmitting(false);
    }
  };

  const handleLogoutSession = async () => {
    await adminApi.logout();
    statsRef.current = null;
    setStats(null);
  };

  const handleSaveSite = async () => {
    setSavingSite(true);
    try {
      const res = await adminApi.patchSettings({
        public_base_url: publicBaseUrl,
        site_name: siteName,
        site_subtitle: siteSubtitle,
        announcement_banner: announcementBanner,
        footer_text: footerText,
        icp_number: icpNumber,
        icp_url: icpUrl,
        default_timezone: defaultTimezone,
        notify_users_on_banner: notifyOnBanner,
      });
      syncSettingsForms(res.settings);
      setNotifyOnBanner(false);
      await loadConsoleData({ preserveDirty: true });
      onSettingsUpdated?.();
      pushToast({ message: "站点设置已保存", tone: "success" });
    } catch (err) {
      pushToast({ message: formatFriendlyError(err, "保存失败"), tone: "warn" });
    } finally {
      setSavingSite(false);
    }
  };

  const handleDownloadBackup = async () => {
    setDownloadingBackup(true);
    try {
      const res = await adminApi.downloadBackup();
      await loadConsoleData({ preserveDirty: true });
      pushToast({
        message: `已下载数据库热备份 ${res.filename}（${formatBytes(res.size)}）`,
        tone: "success",
      });
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, "下载备份失败"),
        tone: "warn",
      });
    } finally {
      setDownloadingBackup(false);
    }
  };

  const handleSaveAuthPolicy = async () => {
    setSavingAuth(true);
    try {
      const res = await adminApi.patchSettings({
        registration_mode: regMode,
        email_verification_required: emailVerifReq,
      });
      syncSettingsForms(res.settings);
      await loadConsoleData({ preserveDirty: true });
      onSettingsUpdated?.();
      pushToast({ message: "认证策略已更新", tone: "success" });
    } catch (err) {
      pushToast({ message: formatFriendlyError(err, "保存失败"), tone: "warn" });
    } finally {
      setSavingAuth(false);
    }
  };

  const handleSaveMail = async () => {
    setSavingMail(true);
    try {
      const res = await adminApi.patchSettings({
        smtp_host: smtpHost,
        smtp_port: Number(smtpPort) || 587,
        smtp_username: smtpUsername,
        smtp_password: smtpPassword || undefined,
        clear_smtp_password: clearSmtpPassword,
        smtp_from: smtpFrom,
        smtp_use_tls: smtpUseTls,
      });
      syncSettingsForms(res.settings);
      await loadConsoleData({ preserveDirty: true });
      onSettingsUpdated?.();
      pushToast({ message: "邮件服务配置已保存", tone: "success" });
    } catch (err) {
      pushToast({ message: formatFriendlyError(err, "保存失败"), tone: "warn" });
    } finally {
      setSavingMail(false);
    }
  };

  const handleSaveAi = async () => {
    setSavingAi(true);
    setAiTestResult(null);
    try {
      const res = await adminApi.patchSettings({
        llm_base_url: llmBaseUrl,
        llm_model: llmModel,
        llm_planning_model: llmPlanningModel,
        llm_negotiation_model: llmNegModel,
        llm_api_key: llmApiKey.trim() || undefined,
        clear_llm_api_key: clearLlmApiKey,
        allow_user_byok: allowUserByok,
        ...(quotaEnabled
          ? {
              free_daily_ai_limit: Math.max(0, Number(freeDailyAiLimit) || 0),
              pro_daily_ai_limit: Math.max(0, Number(proDailyAiLimit) || 0),
            }
          : {}),
      });
      syncSettingsForms(res.settings);
      await loadConsoleData({ preserveDirty: true });
      onSettingsUpdated?.();
      pushToast({
        message: quotaEnabled ? "站点 AI 模型与额度设置已保存" : "AI 模型配置已保存",
        tone: "success",
      });
    } catch (err) {
      pushToast({ message: formatFriendlyError(err, "保存失败"), tone: "warn" });
    } finally {
      setSavingAi(false);
    }
  };

  const selectedPrompt =
    prompts.find((p) => p.prompt_key === selectedPromptKey) ?? prompts[0] ?? null;

  const applyUpdatedPrompt = (updated: AdminPromptItem) => {
    setPrompts((prev) => prev.map((p) => (p.prompt_key === updated.prompt_key ? updated : p)));
    setSelectedPromptKey(updated.prompt_key);
    setPromptDraft(updated.active_content);
    setPromptNote("");
    adminApi
      .auditLogs(
        AUDIT_PAGE_SIZE,
        auditFilter || undefined,
        auditQuery,
        auditPage * AUDIT_PAGE_SIZE
      )
      .then((res) => {
        setAuditLogs(res.items);
        setAuditTotal(res.total ?? res.items.length);
      })
      .catch(() => {});
  };

  const handleSavePrompt = async () => {
    if (!selectedPrompt || !promptDraft.trim()) return;
    setSavingPrompt(true);
    try {
      const res = await adminApi.updatePrompt(selectedPrompt.prompt_key, {
        content: promptDraft,
        change_note: promptNote.trim(),
      });
      applyUpdatedPrompt(res.prompt);
      pushToast({
        message: `已保存 ${selectedPrompt.prompt_key} v${res.prompt.active_version}（立即生效）`,
        tone: "success",
      });
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, "保存 Prompt 失败"),
        tone: "warn",
      });
    } finally {
      setSavingPrompt(false);
    }
  };

  const handleRollbackPrompt = async (version?: number) => {
    if (!selectedPrompt) return;
    setSavingPrompt(true);
    try {
      const res = await adminApi.rollbackPrompt(selectedPrompt.prompt_key, version ?? 0);
      applyUpdatedPrompt(res.prompt);
      pushToast({
        message: version ? `已回滚至 v${version}` : "已恢复内置多语言默认模板",
        tone: "success",
      });
    } catch (err) {
      pushToast({ message: formatFriendlyError(err, "回滚失败"), tone: "warn" });
    } finally {
      setSavingPrompt(false);
    }
  };

  return {
    adminSyncTick,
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
    commercial,
    billingEnabled,
    quotaEnabled,
    users,
    userTotal,
    userPage,
    setUserPage,
    userQuery,
    setUserQuery,
    userStatus,
    setUserStatus,
    auditFilter,
    setAuditFilter,
    auditQuery,
    setAuditQuery,
    auditPage,
    setAuditPage,
    auditTotal,
    auditLogs,
    selectedUserId,
    setSelectedUserId,
    regMode,
    setRegMode,
    emailVerifReq,
    setEmailVerifReq,
    savingAuth,
    authDirty,
    publicBaseUrl,
    setPublicBaseUrl,
    siteName,
    setSiteName,
    siteSubtitle,
    setSiteSubtitle,
    announcementBanner,
    setAnnouncementBanner,
    notifyOnBanner,
    setNotifyOnBanner,
    footerText,
    setFooterText,
    icpNumber,
    setIcpNumber,
    icpUrl,
    setIcpUrl,
    defaultTimezone,
    setDefaultTimezone,
    siteDirty,
    savingSite,
    downloadingBackup,
    smtpHost,
    setSmtpHost,
    smtpPort,
    setSmtpPort,
    smtpUsername,
    setSmtpUsername,
    smtpPassword,
    setSmtpPassword,
    clearSmtpPassword,
    setClearSmtpPassword,
    smtpFrom,
    setSmtpFrom,
    smtpUseTls,
    setSmtpUseTls,
    mailDirty,
    savingMail,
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
    prompts,
    promptsLoading,
    selectedPromptKey,
    setSelectedPromptKey,
    promptDraft,
    setPromptDraft,
    promptNote,
    setPromptNote,
    savingPrompt,
    loadConsoleData,
    handleStepUp,
    handleInlineReAuth,
    handleLogoutSession,
    handleSaveSite,
    handleDownloadBackup,
    handleSaveAuthPolicy,
    handleSaveMail,
    handleSaveAi,
    handleSavePrompt,
    handleRollbackPrompt,
  };
}
