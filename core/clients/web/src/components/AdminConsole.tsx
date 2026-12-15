import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  Activity,
  ArrowLeft,
  Cpu,
  CreditCard,
  FileCode2,
  Globe,
  LogOut,
  Mail,
  ScrollText,
  ShieldCheck,
  Users,
} from "lucide-react";
import { adminApi, setAdminUnauthorizedHandler } from "../lib/adminApi";
import { ApiProblemError, formatFriendlyError } from "../lib/api";
import type {
  AdminAuditLogItem,
  AdminPromptItem,
  AdminSettings,
  AdminStats,
  AdminUser,
  CommercialInfo,
  User,
} from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { AiConfigTab } from "./admin/AiConfigTab";
import { AuditLogsTab } from "./admin/AuditLogsTab";
import { AuthPolicyTab } from "./admin/AuthPolicyTab";
import { MailTab } from "./admin/MailTab";
import { OverviewTab } from "./admin/OverviewTab";
import { PromptsTab } from "./admin/PromptsTab";
import { SiteSettingsTab } from "./admin/SiteSettingsTab";
import { UserDrawer } from "./admin/UserDrawer";
import { UsersTab } from "./admin/UsersTab";
import { formatBytes, type AdminNav } from "./admin/adminShared";

const LazyBillingTab = lazy(() =>
  import("./admin/BillingTab").then((m) => ({ default: m.BillingTab }))
);

interface AdminConsoleProps {
  user: User | null;
  userLoading: boolean;
  adminEnabled: boolean;
  onSettingsUpdated?: () => void;
  onBackWorkspace: () => void;
  onGoLogin: () => void;
}

export function AdminConsole({
  user,
  userLoading,
  adminEnabled,
  onSettingsUpdated,
  onBackWorkspace,
  onGoLogin,
}: AdminConsoleProps) {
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
  const USER_PAGE_SIZE = 25;
  const AUDIT_PAGE_SIZE = 50;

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
    void loadConsoleData({ preserveDirty: true });
    if (nav === "prompts") {
      void adminApi
        .listPrompts()
        .then((res) => setPrompts(res.items))
        .catch(() => {});
    }
  }, [adminSyncTick]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!stats) return;
    const timer = window.setTimeout(() => {
      adminApi
        .listUsers(userQuery, userStatus, USER_PAGE_SIZE, userPage * USER_PAGE_SIZE)
        .then((res) => {
          setUsers(res.items);
          setUserTotal(res.total);
        })
        .catch(() => {});
    }, 180);
    return () => window.clearTimeout(timer);
  }, [userQuery, userStatus, userPage]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!stats) return;
    const timer = window.setTimeout(() => {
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
    }, 180);
    return () => window.clearTimeout(timer);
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

  if (userLoading || stepUpChecking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8F9FA] text-xs text-[#6B7280]">
        加载中…
      </div>
    );
  }

  if (!adminEnabled) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F8F9FA] px-4 text-xs text-[#4B5563]">
        <p className="text-sm font-medium text-[#111827]">管理后台未启用（ONCUE_ADMIN_ENABLED=false）</p>
        <button
          type="button"
          onClick={onBackWorkspace}
          className="rounded-md bg-[#111827] px-3.5 py-1.5 font-medium text-white"
        >
          返回工作台
        </button>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F8F9FA] px-4 text-xs text-[#4B5563]">
        <p className="text-sm font-medium text-[#111827]">请先登录管理员账号</p>
        <button
          type="button"
          onClick={onGoLogin}
          className="rounded-md bg-[#111827] px-3.5 py-1.5 font-medium text-white"
        >
          前往登录
        </button>
      </div>
    );
  }

  if (!user.is_instance_admin) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F8F9FA] px-4 text-xs text-[#4B5563]">
        <p className="text-sm font-medium text-[#111827]">当前账号无实例管理权限</p>
        <button
          type="button"
          onClick={onBackWorkspace}
          className="rounded-md bg-[#111827] px-3.5 py-1.5 font-medium text-white"
        >
          返回工作台
        </button>
      </div>
    );
  }

  if (!stats || !settings) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8F9FA] px-4">
        <div className="w-full max-w-[360px] rounded-xl border border-[#E5E7EB] bg-white p-6 shadow-xs">
          <div className="mb-5">
            <div className="flex items-center gap-2 text-xs font-medium text-[#6B7280]">
              <span className="h-2 w-2 rounded-full bg-[#111827]" />
              <span>OnCue Admin</span>
            </div>
            <h1 className="mt-2 text-base font-semibold tracking-tight text-[#111827]">
              确认管理员身份
            </h1>
            <p className="mt-1 text-xs leading-relaxed text-[#6B7280]">
              请输入 @{user.username} 的登录密码以继续访问管理后台。
            </p>
          </div>

          <form onSubmit={handleStepUp} className="flex flex-col gap-3 text-xs">
            <label className="text-[#374151]">
              登录密码
              <input
                required
                autoFocus
                type="password"
                value={stepUpPassword}
                onChange={(e) => setStepUpPassword(e.target.value)}
                placeholder="输入密码"
                className="mt-1.5 w-full rounded-md border border-[#D1D5DB] px-3 py-2 text-sm text-[#111827] outline-none focus:border-[#111827]"
              />
            </label>
            {stepUpError && (
              <div role="alert" className="rounded-md bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]">
                {stepUpError}
              </div>
            )}
            <button
              type="submit"
              disabled={stepUpSubmitting || !stepUpPassword}
              className="mt-1 rounded-md bg-[#111827] py-2 text-xs font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
            >
              {stepUpSubmitting ? "验证中…" : "继续"}
            </button>
          </form>

          <button
            type="button"
            onClick={onBackWorkspace}
            className="mt-4 inline-flex items-center gap-1 text-xs text-[#6B7280] hover:text-[#111827]"
          >
            <ArrowLeft className="h-3 w-3" />
            返回工作台
          </button>
        </div>
      </div>
    );
  }

  const NAV_ITEMS: Array<{ id: AdminNav; label: string; icon: typeof Activity; badge?: string }> = [
    { id: "overview", label: "概览", icon: Activity },
    { id: "site", label: "站点设置", icon: Globe },
    { id: "users", label: "用户", icon: Users, badge: String(userTotal) },
    { id: "auth", label: "注册与认证", icon: ShieldCheck },
    { id: "ai", label: quotaEnabled ? "AI 模型与额度" : "AI 模型配置", icon: Cpu },
    { id: "prompts", label: "Prompt 策略", icon: FileCode2 },
    { id: "mail", label: "邮件服务", icon: Mail },
    ...(billingEnabled ? [{ id: "billing" as const, label: "计费与支付", icon: CreditCard }] : []),
    { id: "audit", label: "审计日志", icon: ScrollText },
  ];

  const siteBrandName = settings.site_name?.trim() || "OnCue";
  const activeNavMeta = NAV_ITEMS.find((i) => i.id === nav) ?? NAV_ITEMS[0];
  const selectedUser = selectedUserId
    ? users.find((u) => u.user_id === selectedUserId) ?? null
    : null;

  return (
    <div className="flex min-h-screen flex-col bg-[#FFFFFF] text-[#111827] md:flex-row">
      <aside className="flex w-full shrink-0 flex-col justify-between border-b border-[#E5E7EB] bg-[#F8F9FA] md:sticky md:top-0 md:h-screen md:w-56 md:border-b-0 md:border-r">
        <div>
          <div className="flex h-13 items-center justify-between border-b border-[#E5E7EB] px-4">
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-[#111827] text-[11px] font-semibold text-white">
                {siteBrandName.slice(0, 1).toUpperCase()}
              </span>
              <span className="truncate text-sm font-semibold tracking-tight text-[#111827]">
                {siteBrandName}
              </span>
              <span className="shrink-0 rounded border border-[#E5E7EB] bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#6B7280]">
                Admin
              </span>
            </div>
            <div className="flex items-center gap-2 md:hidden">
              <button
                type="button"
                onClick={async () => {
                  await adminApi.logout();
                  statsRef.current = null;
                  setStats(null);
                }}
                className="text-[11px] text-[#6B7280] hover:text-[#111827]"
              >
                退出会话
              </button>
              <button
                type="button"
                onClick={onBackWorkspace}
                className="text-[11px] text-[#6B7280] hover:text-[#111827]"
              >
                返回工作台
              </button>
            </div>
          </div>

          <nav aria-label="系统管理导航" className="flex gap-1 overflow-x-auto p-2.5 md:flex-col">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = nav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setNav(item.id)}
                  className={`flex shrink-0 items-center justify-between rounded-md px-2.5 py-1.5 text-xs transition-colors ${
                    active
                      ? "bg-[#ECEEF2] font-medium text-[#111827]"
                      : "text-[#4B5563] hover:bg-[#F1F2F4] hover:text-[#111827]"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Icon className="h-3.5 w-3.5 text-[#6B7280]" />
                    <span>{item.label}</span>
                  </span>
                  {item.badge !== undefined && (
                    <span className="font-mono-num ml-2 text-[11px] text-[#6B7280]">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="hidden border-t border-[#E5E7EB] p-3 text-xs md:block">
          <div className="mb-2.5 px-1.5">
            <div className="truncate font-medium text-[#111827]">{user.display_name}</div>
            <div className="font-mono-num truncate text-[11px] text-[#6B7280]">@{user.username}</div>
          </div>
          <div className="flex flex-col gap-0.5">
            <button
              type="button"
              onClick={onBackWorkspace}
              className="flex items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-[#4B5563] hover:bg-[#ECEEF2] hover:text-[#111827]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>返回工作台</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                await adminApi.logout();
                statsRef.current = null;
                setStats(null);
              }}
              className="flex items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-[#4B5563] hover:bg-[#ECEEF2] hover:text-[#111827]"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>退出管理会话</span>
            </button>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-13 items-center justify-between border-b border-[#E5E7EB] bg-white/95 px-6 backdrop-blur-xs">
          <h1 className="m-0 text-sm font-semibold text-[#111827]">{activeNavMeta.label}</h1>
          <span className="text-[11px] text-[#9CA3AF]">实时事件同步</span>
        </header>

        <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-6">
          {nav === "overview" && (
            <OverviewTab
              stats={stats}
              settings={settings}
              storageBackend={storageBackend}
              blobBackend={blobBackend}
              commercial={commercial}
              auditLogs={auditLogs}
              onNavigate={setNav}
            />
          )}

          {nav === "site" && (
            <SiteSettingsTab
              stats={stats}
              storageBackend={storageBackend}
              publicBaseUrl={publicBaseUrl}
              setPublicBaseUrl={setPublicBaseUrl}
              siteName={siteName}
              setSiteName={setSiteName}
              siteSubtitle={siteSubtitle}
              setSiteSubtitle={setSiteSubtitle}
              announcementBanner={announcementBanner}
              setAnnouncementBanner={setAnnouncementBanner}
              notifyOnBanner={notifyOnBanner}
              setNotifyOnBanner={setNotifyOnBanner}
              footerText={footerText}
              setFooterText={setFooterText}
              icpNumber={icpNumber}
              setIcpNumber={setIcpNumber}
              icpUrl={icpUrl}
              setIcpUrl={setIcpUrl}
              defaultTimezone={defaultTimezone}
              setDefaultTimezone={setDefaultTimezone}
              siteDirty={siteDirty}
              savingSite={savingSite}
              onSaveSite={handleSaveSite}
              downloadingBackup={downloadingBackup}
              onDownloadBackup={handleDownloadBackup}
              onBroadcastDone={async () => {
                await loadConsoleData({ preserveDirty: true });
              }}
            />
          )}

          {nav === "users" && (
            <UsersTab
              users={users}
              total={userTotal}
              page={userPage}
              pageSize={USER_PAGE_SIZE}
              onPageChange={setUserPage}
              userQuery={userQuery}
              setUserQuery={(q) => {
                setUserPage(0);
                setUserQuery(q);
              }}
              userStatus={userStatus}
              setUserStatus={(s) => {
                setUserPage(0);
                setUserStatus(s);
              }}
              quotaEnabled={quotaEnabled}
              onSelectUser={setSelectedUserId}
            />
          )}

          {nav === "auth" && (
            <AuthPolicyTab
              settings={settings}
              regMode={regMode}
              setRegMode={setRegMode}
              emailVerifReq={emailVerifReq}
              setEmailVerifReq={setEmailVerifReq}
              authDirty={authDirty}
              savingAuth={savingAuth}
              onSaveAuth={handleSaveAuthPolicy}
              onNavigate={setNav}
            />
          )}

          {nav === "ai" && (
            <AiConfigTab
              settings={settings}
              quotaEnabled={quotaEnabled}
              llmBaseUrl={llmBaseUrl}
              setLlmBaseUrl={setLlmBaseUrl}
              llmModel={llmModel}
              setLlmModel={setLlmModel}
              llmPlanningModel={llmPlanningModel}
              setLlmPlanningModel={setLlmPlanningModel}
              llmNegModel={llmNegModel}
              setLlmNegModel={setLlmNegModel}
              llmApiKey={llmApiKey}
              setLlmApiKey={setLlmApiKey}
              clearLlmApiKey={clearLlmApiKey}
              setClearLlmApiKey={setClearLlmApiKey}
              allowUserByok={allowUserByok}
              setAllowUserByok={setAllowUserByok}
              freeDailyAiLimit={freeDailyAiLimit}
              setFreeDailyAiLimit={setFreeDailyAiLimit}
              proDailyAiLimit={proDailyAiLimit}
              setProDailyAiLimit={setProDailyAiLimit}
              aiDirty={aiDirty}
              savingAi={savingAi}
              testingAi={testingAi}
              setTestingAi={setTestingAi}
              aiTestResult={aiTestResult}
              setAiTestResult={setAiTestResult}
              onSaveAi={handleSaveAi}
            />
          )}

          {nav === "prompts" && (
            <PromptsTab
              prompts={prompts}
              promptsLoading={promptsLoading}
              selectedPromptKey={selectedPromptKey}
              onSelectPromptKey={setSelectedPromptKey}
              promptDraft={promptDraft}
              setPromptDraft={setPromptDraft}
              promptNote={promptNote}
              setPromptNote={setPromptNote}
              savingPrompt={savingPrompt}
              onSavePrompt={handleSavePrompt}
              onRollbackPrompt={handleRollbackPrompt}
            />
          )}

          {nav === "mail" && (
            <MailTab
              settings={settings}
              smtpHost={smtpHost}
              setSmtpHost={setSmtpHost}
              smtpPort={smtpPort}
              setSmtpPort={setSmtpPort}
              smtpUsername={smtpUsername}
              setSmtpUsername={setSmtpUsername}
              smtpPassword={smtpPassword}
              setSmtpPassword={setSmtpPassword}
              clearSmtpPassword={clearSmtpPassword}
              setClearSmtpPassword={setClearSmtpPassword}
              smtpFrom={smtpFrom}
              setSmtpFrom={setSmtpFrom}
              smtpUseTls={smtpUseTls}
              setSmtpUseTls={setSmtpUseTls}
              mailDirty={mailDirty}
              savingMail={savingMail}
              onSaveMail={handleSaveMail}
              onNavigate={setNav}
            />
          )}

          {nav === "billing" && billingEnabled && (
            <Suspense
              fallback={
                <div className="py-10 text-center text-xs text-[#6B7280]">加载商业计费面板…</div>
              }
            >
              <LazyBillingTab
                syncTick={adminSyncTick}
                onMutated={() => {
                  void loadConsoleData({ preserveDirty: true });
                  onSettingsUpdated?.();
                }}
              />
            </Suspense>
          )}

          {nav === "audit" && (
            <AuditLogsTab
              auditFilter={auditFilter}
              setAuditFilter={(val) => {
                setAuditPage(0);
                setAuditFilter(val);
              }}
              auditQuery={auditQuery}
              setAuditQuery={(q) => {
                setAuditPage(0);
                setAuditQuery(q);
              }}
              auditLogs={auditLogs}
              total={auditTotal}
              page={auditPage}
              pageSize={AUDIT_PAGE_SIZE}
              onPageChange={setAuditPage}
            />
          )}
        </main>
      </div>

      <UserDrawer
        selectedUser={selectedUser}
        currentUserId={user.user_id}
        quotaEnabled={quotaEnabled}
        onClose={() => setSelectedUserId(null)}
        onMutated={async () => {
          await loadConsoleData({ preserveDirty: true });
        }}
      />

      <Dialog.Root open={stepUpExpiredModalOpen} onOpenChange={setStepUpExpiredModalOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-[#0F172A]/35 backdrop-blur-[1.5px]" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[92vw] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border border-[#E5E7EB] bg-white p-5 shadow-2xl outline-none">
            <Dialog.Title className="text-sm font-semibold text-[#111827]">
              管理会话已过期，请重新验证
            </Dialog.Title>
            <Dialog.Description className="mt-1 text-xs leading-relaxed text-[#6B7280]">
              验证通过后将直接继续当前操作，你尚未保存的表单内容已完整保留。
            </Dialog.Description>
            <form onSubmit={handleInlineReAuth} className="mt-4 flex flex-col gap-3 text-xs">
              <input
                required
                autoFocus
                type="password"
                value={reAuthPassword}
                onChange={(e) => setReAuthPassword(e.target.value)}
                placeholder="输入当前管理员密码"
                className="w-full rounded-md border border-[#D1D5DB] px-3 py-2 text-sm text-[#111827] outline-none focus:border-[#111827]"
              />
              {reAuthError && (
                <div role="alert" className="rounded-md bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]">
                  {reAuthError}
                </div>
              )}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setStepUpExpiredModalOpen(false)}
                  className="rounded-md border border-[#D1D5DB] px-3 py-1.5 text-xs text-[#4B5563]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={reAuthSubmitting || !reAuthPassword}
                  className="rounded-md bg-[#111827] px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-45"
                >
                  {reAuthSubmitting ? "验证中…" : "验证并继续"}
                </button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
