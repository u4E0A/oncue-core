import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Activity,
  ArrowLeft,
  Check,
  Copy,
  Cpu,
  Download,
  FileCode2,
  Globe,
  History,
  KeyRound,
  LogOut,
  Mail,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Search,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import { adminApi } from "../lib/adminApi";
import { ApiProblemError } from "../lib/api";
import { IANA_TIMEZONE_OPTIONS } from "../lib/dateUtils";
import type {
  AdminAuditLogItem,
  AdminPromptItem,
  AdminSettings,
  AdminStats,
  AdminUser,
  PlanTier,
  User,
} from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { CueSelect } from "./ui/CueSelect";

interface AdminConsoleProps {
  user: User | null;
  userLoading: boolean;
  adminEnabled: boolean;
  onSettingsUpdated?: () => void;
  onBackWorkspace: () => void;
  onGoLogin: () => void;
}

type AdminNav = "overview" | "site" | "users" | "auth" | "ai" | "prompts" | "mail" | "audit";

const REG_LABELS: Record<AdminSettings["registration_mode"], string> = {
  open: "开放注册",
  invite_only: "仅限邀请",
  closed: "关闭注册",
};

const PLAN_LABELS: Record<PlanTier, string> = {
  free: "免费版",
  pro: "专业版",
  unlimited: "无限额",
};

const ACTION_LABELS: Record<string, string> = {
  "admin.step_up_login": "后台登录",
  "admin.backup_downloaded": "下载备份",
  "settings.updated": "策略变更",
  "settings.smtp_tested": "邮件测试",
  "settings.llm_tested": "模型测试",
  "settings.llm_test_failed": "模型测试失败",
  "prompt.updated": "Prompt 更新",
  "prompt.rolled_back": "Prompt 回滚",
  "prompt.reset_default": "Prompt 恢复默认",
  "user.updated": "账号变更",
  "user.password_reset": "重置密码",
  "user.sessions_revoked": "注销会话",
  "cli.admin_role": "CLI 权限",
  "cli.user_disabled": "CLI 启停",
  "cli.password_reset": "CLI 改密",
  "cli.registration_mode": "CLI 注册策略",
  "cli.email_verification": "CLI 邮箱验证",
  "cli.verify_email": "CLI 人工验证",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function formatShortDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
}

export function AdminConsole({
  user,
  userLoading,
  adminEnabled,
  onSettingsUpdated,
  onBackWorkspace,
  onGoLogin,
}: AdminConsoleProps) {
  const { pushToast } = useUIStore();

  const [stepUpChecking, setStepUpChecking] = useState(true);
  const [stepUpPassword, setStepUpPassword] = useState("");
  const [stepUpError, setStepUpError] = useState<string | null>(null);
  const [stepUpSubmitting, setStepUpSubmitting] = useState(false);

  const [nav, setNav] = useState<AdminNav>("overview");
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [userTotal, setUserTotal] = useState(0);
  const [userQuery, setUserQuery] = useState("");
  const [userStatus, setUserStatus] = useState<"all" | "active" | "disabled" | "unverified" | "admin">("all");
  const [auditFilter, setAuditFilter] = useState("");
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogItem[]>([]);
  const [loadingData, setLoadingData] = useState(false);

  // Slide-over user inspector drawer
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetPasswordVal, setResetPasswordVal] = useState("");
  const [busyDrawerAction, setBusyDrawerAction] = useState(false);

  // Registration & auth policy form
  const [regMode, setRegMode] = useState<"open" | "invite_only" | "closed">("open");
  const [emailVerifReq, setEmailVerifReq] = useState(false);
  const [savingAuth, setSavingAuth] = useState(false);

  // Site Settings form (domain, branding, region & online backup)
  const [publicBaseUrl, setPublicBaseUrl] = useState("");
  const [siteName, setSiteName] = useState("OnCue");
  const [siteSubtitle, setSiteSubtitle] = useState("单人 / 团队统一排期工作台");
  const [announcementBanner, setAnnouncementBanner] = useState("");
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
  const [testEmailTo, setTestEmailTo] = useState("");
  const [testingSmtp, setTestingSmtp] = useState(false);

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

  // DB-versioned Prompt Strategy management (lazy-loaded on tab click)
  const [prompts, setPrompts] = useState<AdminPromptItem[]>([]);
  const [promptsLoading, setPromptsLoading] = useState(false);
  const [selectedPromptKey, setSelectedPromptKey] = useState<string>("ingest_extract");
  const [promptDraft, setPromptDraft] = useState("");
  const [promptNote, setPromptNote] = useState("");
  const [savingPrompt, setSavingPrompt] = useState(false);
  const [showPromptHistory, setShowPromptHistory] = useState(true);

  const syncSettingsForms = useCallback((s: AdminSettings) => {
    setSettings(s);
    setRegMode(s.registration_mode);
    setEmailVerifReq(s.email_verification_required);
    setPublicBaseUrl(s.public_base_url || "");
    setSiteName(s.site_name || "OnCue");
    setSiteSubtitle(s.site_subtitle ?? "单人 / 团队统一排期工作台");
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

  const loadConsoleData = useCallback(async () => {
    setLoadingData(true);
    try {
      const ov = await adminApi.overview();
      setStats(ov.stats);
      syncSettingsForms(ov.settings);
      const [uRes, aRes] = await Promise.all([
        adminApi.listUsers(userQuery, userStatus),
        adminApi.auditLogs(100, auditFilter || undefined),
      ]);
      setUsers(uRes.items);
      setUserTotal(uRes.total);
      setAuditLogs(aRes.items);
      return true;
    } catch (err) {
      if (err instanceof ApiProblemError && (err.status === 401 || err.status === 403)) {
        setStats(null);
        return false;
      }
      const msg = err instanceof ApiProblemError ? err.detail : "加载后台数据失败";
      pushToast({ message: msg, tone: "warn" });
      return false;
    } finally {
      setLoadingData(false);
    }
  }, [userQuery, userStatus, auditFilter, syncSettingsForms, pushToast]);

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

  useEffect(() => {
    if (!stats) return;
    const timer = window.setTimeout(() => {
      adminApi
        .listUsers(userQuery, userStatus)
        .then((res) => {
          setUsers(res.items);
          setUserTotal(res.total);
        })
        .catch(() => {});
    }, 180);
    return () => window.clearTimeout(timer);
  }, [userQuery, userStatus]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!stats) return;
    adminApi
      .auditLogs(100, auditFilter || undefined)
      .then((res) => setAuditLogs(res.items))
      .catch(() => {});
  }, [auditFilter]); // eslint-disable-line react-hooks/exhaustive-deps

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
        message: err instanceof ApiProblemError ? err.detail : "加载 Prompt 策略失败",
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
      setStepUpError(err instanceof ApiProblemError ? err.detail : "密码验证未通过");
    } finally {
      setStepUpSubmitting(false);
    }
  };

  const selectedUser = selectedUserId ? users.find((u) => u.user_id === selectedUserId) ?? null : null;
  const quotaEnabled = Boolean(settings?.quota_enforcement_enabled);

  const siteDirty =
    settings !== null &&
    (publicBaseUrl.trim().replace(/\/+$/, "") !== (settings.public_base_url || "") ||
      (siteName.trim() || "OnCue") !== (settings.site_name || "OnCue") ||
      siteSubtitle.trim() !== (settings.site_subtitle ?? "单人 / 团队统一排期工作台") ||
      announcementBanner.trim() !== (settings.announcement_banner || "") ||
      footerText.trim() !== (settings.footer_text || "") ||
      icpNumber.trim() !== (settings.icp_number || "") ||
      icpUrl.trim().replace(/\/+$/, "") !== (settings.icp_url || "") ||
      defaultTimezone !== (settings.default_timezone || "Asia/Shanghai"));

  const authDirty =
    settings !== null &&
    (regMode !== settings.registration_mode || emailVerifReq !== settings.email_verification_required);

  const mailDirty =
    settings !== null &&
    (smtpHost.trim() !== settings.smtp_host ||
      (Number(smtpPort) || 587) !== settings.smtp_port ||
      smtpUsername.trim() !== settings.smtp_username ||
      smtpFrom.trim() !== settings.smtp_from ||
      smtpUseTls !== settings.smtp_use_tls ||
      smtpPassword.trim().length > 0 ||
      clearSmtpPassword);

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
      });
      syncSettingsForms(res.settings);
      await loadConsoleData();
      onSettingsUpdated?.();
      pushToast({ message: "站点设置已保存", tone: "success" });
    } catch (err) {
      pushToast({ message: err instanceof ApiProblemError ? err.detail : "保存失败", tone: "warn" });
    } finally {
      setSavingSite(false);
    }
  };

  const handleDownloadBackup = async () => {
    setDownloadingBackup(true);
    try {
      const res = await adminApi.downloadBackup();
      await loadConsoleData();
      pushToast({
        message: `已下载数据库热备份 ${res.filename}（${formatBytes(res.size)}）`,
        tone: "success",
      });
    } catch (err) {
      pushToast({
        message: err instanceof ApiProblemError ? err.detail : "下载备份失败",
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
      await loadConsoleData();
      onSettingsUpdated?.();
      pushToast({ message: "认证策略已更新", tone: "success" });
    } catch (err) {
      pushToast({ message: err instanceof ApiProblemError ? err.detail : "保存失败", tone: "warn" });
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
      await loadConsoleData();
      onSettingsUpdated?.();
      pushToast({ message: "邮件服务配置已保存", tone: "success" });
    } catch (err) {
      pushToast({ message: err instanceof ApiProblemError ? err.detail : "保存失败", tone: "warn" });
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
      await loadConsoleData();
      onSettingsUpdated?.();
      pushToast({
        message: quotaEnabled ? "官方 AI 模型与额度设置已保存" : "AI 模型配置已保存",
        tone: "success",
      });
    } catch (err) {
      pushToast({ message: err instanceof ApiProblemError ? err.detail : "保存失败", tone: "warn" });
    } finally {
      setSavingAi(false);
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

  const selectedPrompt = prompts.find((p) => p.prompt_key === selectedPromptKey) ?? prompts[0] ?? null;
  const promptDirty = selectedPrompt !== null && promptDraft.trim() !== selectedPrompt.active_content.trim();

  const applyUpdatedPrompt = (updated: AdminPromptItem) => {
    setPrompts((prev) => prev.map((p) => (p.prompt_key === updated.prompt_key ? updated : p)));
    setSelectedPromptKey(updated.prompt_key);
    setPromptDraft(updated.active_content);
    setPromptNote("");
    adminApi
      .auditLogs(100, auditFilter || undefined)
      .then((res) => setAuditLogs(res.items))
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
      pushToast({ message: err instanceof ApiProblemError ? err.detail : "保存 Prompt 失败", tone: "warn" });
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
      pushToast({ message: err instanceof ApiProblemError ? err.detail : "回滚失败", tone: "warn" });
    } finally {
      setSavingPrompt(false);
    }
  };

  const NAV_ITEMS: Array<{ id: AdminNav; label: string; icon: typeof Activity; badge?: string }> = [
    { id: "overview", label: "概览", icon: Activity },
    { id: "site", label: "站点设置", icon: Globe },
    { id: "users", label: "用户", icon: Users, badge: String(userTotal) },
    { id: "auth", label: "注册与认证", icon: ShieldCheck },
    { id: "ai", label: quotaEnabled ? "AI 模型与额度" : "AI 模型配置", icon: Cpu },
    { id: "prompts", label: "Prompt 策略", icon: FileCode2 },
    { id: "mail", label: "邮件服务", icon: Mail },
    { id: "audit", label: "审计日志", icon: ScrollText },
  ];

  const browserOrigin =
    typeof window !== "undefined" ? window.location.origin.replace(/\/+$/, "") : "";
  const normalizedBaseUrl = publicBaseUrl.trim().replace(/\/+$/, "");
  const siteBrandName = settings.site_name?.trim() || "OnCue";
  const timezoneOptions = IANA_TIMEZONE_OPTIONS.includes(
    defaultTimezone as (typeof IANA_TIMEZONE_OPTIONS)[number]
  )
    ? [...IANA_TIMEZONE_OPTIONS]
    : [defaultTimezone, ...IANA_TIMEZONE_OPTIONS];

  const activeNavMeta = NAV_ITEMS.find((i) => i.id === nav)!;

  return (
    <div className="flex min-h-screen flex-col bg-[#FFFFFF] text-[#111827] md:flex-row">
      {/* Left Rail Navigation */}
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
            <button
              type="button"
              onClick={onBackWorkspace}
              className="text-[11px] text-[#6B7280] hover:text-[#111827] md:hidden"
            >
              返回工作台
            </button>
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
                    <span className="font-mono-num ml-2 text-[11px] text-[#6B7280]">{item.badge}</span>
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

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-13 items-center justify-between border-b border-[#E5E7EB] bg-white/95 px-6 backdrop-blur-xs">
          <h1 className="m-0 text-sm font-semibold text-[#111827]">{activeNavMeta.label}</h1>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadConsoleData()}
              disabled={loadingData}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#E5E7EB] bg-white px-2.5 py-1 text-xs text-[#4B5563] hover:text-[#111827]"
            >
              <RefreshCw className={`h-3 w-3 ${loadingData ? "animate-spin" : ""}`} />
              刷新
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-6">
          {/* OVERVIEW */}
          {nav === "overview" && (
            <div className="flex flex-col gap-6">
              <div className="grid grid-cols-2 divide-y divide-[#E5E7EB] overflow-hidden rounded-lg border border-[#E5E7EB] bg-white md:grid-cols-4 md:divide-x md:divide-y-0">
                <div className="p-4">
                  <div className="text-[11px] text-[#6B7280]">用户总数</div>
                  <div className="font-mono-num mt-1 text-2xl font-semibold text-[#111827]">
                    {stats.total_users}
                  </div>
                  <div className="mt-1 text-[11px] text-[#6B7280]">
                    {stats.active_users} 正常 · {stats.disabled_users} 禁用
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-[11px] text-[#6B7280]">活跃会话</div>
                  <div className="font-mono-num mt-1 text-2xl font-semibold text-[#111827]">
                    {stats.active_sessions}
                  </div>
                  <div className="mt-1 text-[11px] text-[#6B7280]">
                    管理会话 {stats.active_admin_sessions}
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-[11px] text-[#6B7280]">空间与任务</div>
                  <div className="font-mono-num mt-1 text-2xl font-semibold text-[#111827]">
                    {stats.total_tasks}
                  </div>
                  <div className="mt-1 text-[11px] text-[#6B7280]">{stats.total_scopes} 个工作空间</div>
                </div>
                <div className="p-4">
                  <div className="text-[11px] text-[#6B7280]">数据库体积</div>
                  <div className="font-mono-num mt-1 text-2xl font-semibold text-[#111827]">
                    {formatBytes(stats.db_size_bytes)}
                  </div>
                  <div className="mt-1 text-[11px] text-[#6B7280]">SQLite WAL</div>
                </div>
              </div>

              <section>
                <h2 className="mb-2.5 text-xs font-semibold text-[#111827]">系统配置状态</h2>
                <div className="divide-y divide-[#E5E7EB] rounded-lg border border-[#E5E7EB] text-xs">
                  <div className="flex items-center justify-between px-4 py-3">
                    <span className="text-[#6B7280]">站点名称与公开域名</span>
                    <div className="flex items-center gap-4">
                      <span className="font-mono-num text-[#111827]">
                        {siteBrandName}
                        {settings.public_base_url ? ` · ${settings.public_base_url}` : " · 跟随当前访问地址"}
                      </span>
                      <button
                        type="button"
                        onClick={() => setNav("site")}
                        className="text-[#0E7490] hover:underline"
                      >
                        配置
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between px-4 py-3">
                    <span className="text-[#6B7280]">注册策略</span>
                    <div className="flex items-center gap-4">
                      <span className="font-medium text-[#111827]">
                        {REG_LABELS[settings.registration_mode]}
                      </span>
                      <button
                        type="button"
                        onClick={() => setNav("auth")}
                        className="text-[#0E7490] hover:underline"
                      >
                        配置
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between px-4 py-3">
                    <span className="text-[#6B7280]">注册邮箱验证</span>
                    <div className="flex items-center gap-4">
                      <span className="font-medium text-[#111827]">
                        {settings.email_verification_required ? "已开启" : "未开启"}
                      </span>
                      <button
                        type="button"
                        onClick={() => setNav("auth")}
                        className="text-[#0E7490] hover:underline"
                      >
                        配置
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between px-4 py-3">
                    <span className="text-[#6B7280]">SMTP 发信</span>
                    <div className="flex items-center gap-4">
                      <span className="font-mono-num text-[#111827]">
                        {settings.smtp_configured
                          ? `${settings.smtp_host}:${settings.smtp_port}`
                          : "未配置"}
                      </span>
                      <button
                        type="button"
                        onClick={() => setNav("mail")}
                        className="text-[#0E7490] hover:underline"
                      >
                        配置
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between px-4 py-3">
                    <span className="text-[#6B7280]">官方 AI 模型</span>
                    <div className="flex items-center gap-4">
                      <span className="font-mono-num text-[#111827]">
                        {settings.llm_configured
                          ? `${settings.llm_model || "环境变量"} (${settings.llm_source === "admin_db" ? "后台托管" : "环境默认"})`
                          : "未配置"}
                      </span>
                      <button
                        type="button"
                        onClick={() => setNav("ai")}
                        className="text-[#0E7490] hover:underline"
                      >
                        配置
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between px-4 py-3">
                    <span className="text-[#6B7280]">客户端自定义 API Key (BYOK)</span>
                    <div className="flex items-center gap-4">
                      <span className="font-medium text-[#111827]">
                        {settings.allow_user_byok ? "已开放" : "已关闭（仅官方托管）"}
                      </span>
                      <button
                        type="button"
                        onClick={() => setNav("ai")}
                        className="text-[#0E7490] hover:underline"
                      >
                        配置
                      </button>
                    </div>
                  </div>
                </div>
              </section>

              <section>
                <div className="mb-2.5 flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-[#111827]">最近操作</h2>
                  <button
                    type="button"
                    onClick={() => setNav("audit")}
                    className="text-xs text-[#6B7280] hover:text-[#111827]"
                  >
                    查看全部 →
                  </button>
                </div>
                <div className="overflow-hidden rounded-lg border border-[#E5E7EB]">
                  {auditLogs.length === 0 ? (
                    <div className="px-4 py-6 text-center text-xs text-[#9CA3AF]">暂无记录</div>
                  ) : (
                    <table className="w-full border-collapse text-left text-xs">
                      <tbody className="divide-y divide-[#E5E7EB]">
                        {auditLogs.slice(0, 5).map((log) => (
                          <tr key={log.log_id}>
                            <td className="font-mono-num w-36 px-4 py-2.5 text-[#6B7280]">
                              {formatDateTime(log.created_at)}
                            </td>
                            <td className="font-mono-num w-28 px-4 py-2.5 text-[#111827]">
                              {log.actor_label}
                            </td>
                            <td className="w-24 px-4 py-2.5 text-[#6B7280]">
                              {ACTION_LABELS[log.action] || log.action}
                            </td>
                            <td className="px-4 py-2.5 text-[#111827]">{log.summary}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </section>
            </div>
          )}

          {/* SITE SETTINGS */}
          {nav === "site" && (
            <div className="flex max-w-2xl flex-col gap-6 text-xs">
              <section>
                <div className="mb-3">
                  <h2 className="text-sm font-semibold text-[#111827]">站点域名与访问地址</h2>
                  <p className="mt-0.5 text-[#6B7280]">
                    配置对外访问域名后，邮箱验证链接、团队成员邀请链接（/?invite=...）以及日历订阅（.ics）地址将统一使用该公开地址。
                  </p>
                </div>

                <div className="rounded-lg border border-[#E5E7EB] p-4">
                  <label className="block text-[#374151]">
                    站点公开域名 / 访问地址
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      <input
                        type="url"
                        value={publicBaseUrl}
                        onChange={(e) => setPublicBaseUrl(e.target.value)}
                        placeholder="https://oncue.example.com（留空则跟随浏览器当前访问地址）"
                        className="font-mono-num min-w-[240px] flex-1 rounded-md border border-[#D1D5DB] px-3 py-1.5"
                      />
                      {browserOrigin && (
                        <button
                          type="button"
                          onClick={() => setPublicBaseUrl(browserOrigin)}
                          className="shrink-0 rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#374151] hover:bg-[#F9FAFB]"
                        >
                          填入当前访问地址
                        </button>
                      )}
                    </div>
                  </label>

                  {normalizedBaseUrl && browserOrigin && normalizedBaseUrl !== browserOrigin && (
                    <div className="mt-3 rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[11px] text-[#92400E]">
                      当前浏览器访问地址为 <code className="font-mono-num">{browserOrigin}</code>，与所设公开域名不一致；反代上线后系统链接将按所设公开域名生成。
                    </div>
                  )}
                  {normalizedBaseUrl && browserOrigin && normalizedBaseUrl === browserOrigin && (
                    <div className="mt-3 rounded-md border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2 text-[11px] text-[#047857]">
                      公开访问域名与当前浏览器访问地址一致。
                    </div>
                  )}
                  <p className="mt-2.5 text-[11px] text-[#6B7280]">
                    当用户经由 HTTPS 或反向代理（<code className="font-mono-num">X-Forwarded-Proto: https</code>）访问时，系统会自动为会话 Cookie 启用 <code className="font-mono-num">Secure</code> 安全标记。
                  </p>
                </div>
              </section>

              <section className="border-t border-[#E5E7EB] pt-6">
                <div className="mb-3">
                  <h2 className="text-sm font-semibold text-[#111827]">站点品牌、公告与默认区域</h2>
                  <p className="mt-0.5 text-[#6B7280]">
                    自定义团队工作台名称、登录页展示文案、全站公告横幅与新注册成员默认时区。
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-4 rounded-lg border border-[#E5E7EB] p-4 sm:grid-cols-2">
                  <label className="text-[#374151]">
                    站点名称
                    <input
                      type="text"
                      maxLength={40}
                      value={siteName}
                      onChange={(e) => setSiteName(e.target.value)}
                      placeholder="OnCue"
                      className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                    />
                  </label>
                  <label className="text-[#374151]">
                    新用户默认时区
                    <CueSelect
                      ariaLabel="新用户默认时区"
                      size="sm"
                      value={defaultTimezone}
                      onValueChange={setDefaultTimezone}
                      options={timezoneOptions.map((tz) => ({ value: tz, label: tz }))}
                      className="mt-1 w-full"
                    />
                  </label>
                  <label className="text-[#374151] sm:col-span-2">
                    登录页副标题
                    <input
                      type="text"
                      maxLength={80}
                      value={siteSubtitle}
                      onChange={(e) => setSiteSubtitle(e.target.value)}
                      placeholder="单人 / 团队统一排期工作台"
                      className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                    />
                  </label>
                  <label className="text-[#374151] sm:col-span-2">
                    全站公告横幅（留空不显示）
                    <input
                      type="text"
                      maxLength={240}
                      value={announcementBanner}
                      onChange={(e) => setAnnouncementBanner(e.target.value)}
                      placeholder="例如：本周五 22:00 进行例行维护升级"
                      className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                    />
                  </label>
                  <label className="text-[#374151] sm:col-span-2">
                    登录页页脚文案（选填）
                    <input
                      type="text"
                      maxLength={160}
                      value={footerText}
                      onChange={(e) => setFooterText(e.target.value)}
                      placeholder="例如：内部协作排期系统 · 仅供团队成员使用"
                      className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                    />
                  </label>
                  <label className="text-[#374151]">
                    网站备案号（选填）
                    <input
                      type="text"
                      maxLength={64}
                      value={icpNumber}
                      onChange={(e) => setIcpNumber(e.target.value)}
                      placeholder="例如：京ICP备2026000001号"
                      className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                    />
                  </label>
                  <label className="text-[#374151]">
                    备案跳转链接（选填）
                    <input
                      type="url"
                      maxLength={200}
                      value={icpUrl}
                      onChange={(e) => setIcpUrl(e.target.value)}
                      placeholder="https://beian.miit.gov.cn/"
                      className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                    />
                  </label>
                </div>

                <div className="mt-3 flex justify-end">
                  <button
                    type="button"
                    disabled={!siteDirty || savingSite}
                    onClick={() => void handleSaveSite()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#111827] px-4 py-2 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {savingSite ? "保存中…" : "保存站点设置"}
                  </button>
                </div>
              </section>

              <section className="border-t border-[#E5E7EB] pt-6">
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#E5E7EB] p-4">
                  <div>
                    <div className="font-medium text-[#111827]">数据库在线热备份</div>
                    <p className="mt-1 text-[11px] leading-relaxed text-[#6B7280]">
                      通过 SQLite Online Backup API 在服务不停机的情况下导出一致的数据库快照（当前体积{" "}
                      <span className="font-mono-num text-[#111827]">{formatBytes(stats.db_size_bytes)}</span>
                      ）。建议定期下载归档。
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={downloadingBackup}
                    onClick={() => void handleDownloadBackup()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[#D1D5DB] bg-white px-3.5 py-2 font-medium text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-40"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {downloadingBackup ? "打包备份中…" : "下载数据库热备份 (.db)"}
                  </button>
                </div>
              </section>
            </div>
          )}

          {/* USERS */}
          {nav === "users" && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="relative min-w-[240px] flex-1 max-w-sm">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9CA3AF]" />
                  <input
                    type="text"
                    value={userQuery}
                    onChange={(e) => setUserQuery(e.target.value)}
                    placeholder="搜索用户名、昵称、邮箱或 UID…"
                    className="w-full rounded-md border border-[#E5E7EB] py-1.5 pl-8 pr-3 text-xs outline-none focus:border-[#111827]"
                  />
                </div>
                <div className="inline-flex rounded-md border border-[#E5E7EB] bg-[#F8F9FA] p-0.5 text-xs">
                  {(
                    [
                      { id: "all", label: "全部" },
                      { id: "active", label: "正常" },
                      { id: "disabled", label: "已禁用" },
                      { id: "unverified", label: "未验证" },
                      { id: "admin", label: "管理员" },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setUserStatus(f.id)}
                      className={`rounded px-2.5 py-1 text-[11px] transition-colors ${
                        userStatus === f.id
                          ? "bg-white font-medium text-[#111827] shadow-2xs"
                          : "text-[#6B7280] hover:text-[#111827]"
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="overflow-x-auto rounded-lg border border-[#E5E7EB]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E5E7EB] bg-[#F8F9FA] text-[11px] text-[#6B7280]">
                      <th className="px-4 py-2.5 font-medium">用户</th>
                      <th className="px-4 py-2.5 font-medium">邮箱</th>
                      <th className="px-4 py-2.5 font-medium">角色</th>
                      <th className="px-4 py-2.5 font-medium">状态</th>
                      <th className="px-4 py-2.5 font-medium">创建时间</th>
                      <th className="px-4 py-2.5 text-right font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5E7EB]">
                    {users.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-[#9CA3AF]">
                          无匹配账号
                        </td>
                      </tr>
                    ) : (
                      users.map((u) => (
                        <tr
                          key={u.user_id}
                          onClick={() => {
                            setSelectedUserId(u.user_id);
                            setResetOpen(false);
                            setResetPasswordVal("");
                          }}
                          className="cursor-pointer transition-colors hover:bg-[#F9FAFB]"
                        >
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#F3F4F6] text-[11px] font-medium text-[#374151]">
                                {u.display_name.slice(0, 1)}
                              </span>
                              <div>
                                <div className="font-medium text-[#111827]">{u.display_name}</div>
                                <div className="font-mono-num text-[11px] text-[#6B7280]">
                                  @{u.username}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            {u.email ? (
                              <div>
                                <div className="font-mono-num text-[#111827]">{u.email}</div>
                                <div className="mt-0.5 text-[11px] text-[#6B7280]">
                                  {u.email_verified ? "已验证" : "未验证"}
                                </div>
                              </div>
                            ) : (
                              <span className="text-[#9CA3AF]">—</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-[#4B5563]">
                            <div>{u.is_instance_admin ? "管理员" : "成员"}</div>
                            {quotaEnabled && (
                              <div className="text-[11px] text-[#6B7280]">
                                {PLAN_LABELS[u.plan_tier || "free"]}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <span className="inline-flex items-center gap-1.5">
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  u.is_disabled ? "bg-[#DC2626]" : "bg-[#10B981]"
                                }`}
                              />
                              <span className={u.is_disabled ? "text-[#B91C1C]" : "text-[#374151]"}>
                                {u.is_disabled ? "已禁用" : "正常"}
                              </span>
                            </span>
                          </td>
                          <td className="font-mono-num px-4 py-3 text-[#6B7280]">
                            {formatShortDate(u.created_at)}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedUserId(u.user_id);
                                setResetOpen(false);
                                setResetPasswordVal("");
                              }}
                              className="rounded border border-[#E5E7EB] bg-white px-2.5 py-1 text-[11px] font-medium text-[#374151] hover:border-[#D1D5DB] hover:bg-[#F9FAFB]"
                            >
                              管理
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* REGISTRATION & AUTH */}
          {nav === "auth" && (
            <div className="flex max-w-2xl flex-col gap-6 text-xs">
              <section>
                <h2 className="mb-1 text-sm font-semibold text-[#111827]">注册策略</h2>
                <p className="mb-3 text-[#6B7280]">控制新用户如何创建账号加入本实例。</p>
                <div className="divide-y divide-[#E5E7EB] rounded-lg border border-[#E5E7EB]">
                  {(
                    [
                      {
                        value: "open",
                        title: "开放注册",
                        desc: "任何访问登录页的用户均可注册账号。",
                      },
                      {
                        value: "invite_only",
                        title: "仅限邀请",
                        desc: "访客必须通过团队成员分享的邀请码才能注册。",
                      },
                      {
                        value: "closed",
                        title: "关闭注册",
                        desc: "停止接收任何新账号注册，仅已有账号可登录。",
                      },
                    ] as const
                  ).map((opt) => (
                    <label
                      key={opt.value}
                      className="flex cursor-pointer items-start gap-3 px-4 py-3 hover:bg-[#F9FAFB]"
                    >
                      <input
                        type="radio"
                        name="registration_mode"
                        value={opt.value}
                        checked={regMode === opt.value}
                        onChange={() => setRegMode(opt.value)}
                        className="mt-0.5"
                      />
                      <div>
                        <div className="font-medium text-[#111827]">{opt.title}</div>
                        <div className="mt-0.5 text-[11px] text-[#6B7280]">{opt.desc}</div>
                      </div>
                    </label>
                  ))}
                </div>
              </section>

              <section className="border-t border-[#E5E7EB] pt-6">
                <div className="flex items-start justify-between gap-4 rounded-lg border border-[#E5E7EB] p-4">
                  <div>
                    <div className="font-medium text-[#111827]">新用户注册需验证邮箱</div>
                    <p className="mt-1 text-[11px] leading-relaxed text-[#6B7280]">
                      开启后，新注册的非管理员用户需点击验证邮件中的链接完成激活后方可登录。
                    </p>
                    {!settings.smtp_configured && (
                      <div className="mt-2 flex items-center gap-2 text-[11px] text-[#B45309]">
                        <span>需先配置 SMTP 发信服务后开启</span>
                        <button
                          type="button"
                          onClick={() => setNav("mail")}
                          className="font-medium text-[#0E7490] hover:underline"
                        >
                          前往邮件服务 →
                        </button>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={emailVerifReq}
                    aria-label="开启注册邮箱验证"
                    disabled={!settings.smtp_configured && !emailVerifReq}
                    onClick={() => setEmailVerifReq((v) => !v)}
                    className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                      emailVerifReq ? "bg-[#111827]" : "bg-[#D1D5DB]"
                    }`}
                  >
                    <span
                      className={`block h-4 w-4 translate-y-0.5 rounded-full bg-white shadow-2xs transition-transform ${
                        emailVerifReq ? "translate-x-4.5" : "translate-x-0.5"
                      }`}
                    />
                  </button>
                </div>
              </section>

              <div className="flex items-center justify-end gap-3 border-t border-[#E5E7EB] pt-4">
                <button
                  type="button"
                  disabled={!authDirty || savingAuth}
                  onClick={() => void handleSaveAuthPolicy()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#111827] px-4 py-2 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
                >
                  <Check className="h-3.5 w-3.5" />
                  {savingAuth ? "保存中…" : "保存更改"}
                </button>
              </div>
            </div>
          )}

          {/* OFFICIAL AI & QUOTA */}
          {nav === "ai" && (
            <div className="flex max-w-2xl flex-col gap-6 text-xs">
              <section>
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-[#111827]">官方服务端大模型路由</h2>
                    <p className="mt-0.5 text-[#6B7280]">
                      由后端统一持有 API Key 并驱动 LangGraph 解析与协商；留空且未清除时回落至环境变量。
                    </p>
                  </div>
                  {settings.has_llm_api_key && !clearLlmApiKey && (
                    <span className="text-[11px] text-[#047857]">已加密存储服务端密钥</span>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-4 rounded-lg border border-[#E5E7EB] p-4 sm:grid-cols-2">
                  <label className="text-[#374151] sm:col-span-2">
                    Base URL
                    <input
                      type="url"
                      value={llmBaseUrl}
                      onChange={(e) => setLlmBaseUrl(e.target.value)}
                      placeholder="https://api.openai.com/v1"
                      className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5 font-mono-num"
                    />
                  </label>
                  <label className="text-[#374151]">
                    默认模型（提取与日常解析）
                    <input
                      type="text"
                      value={llmModel}
                      onChange={(e) => setLlmModel(e.target.value)}
                      placeholder="gpt-4o-mini / deepseek-chat"
                      className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5 font-mono-num"
                    />
                  </label>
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
                  <label className="text-[#374151]">
                    规划拆分模型（可选）
                    <input
                      type="text"
                      value={llmPlanningModel}
                      onChange={(e) => setLlmPlanningModel(e.target.value)}
                      placeholder="留空跟随默认模型"
                      className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5 font-mono-num"
                    />
                  </label>
                  <label className="text-[#374151]">
                    跨组协商模型（可选）
                    <input
                      type="text"
                      value={llmNegModel}
                      onChange={(e) => setLlmNegModel(e.target.value)}
                      placeholder="留空跟随默认模型"
                      className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5 font-mono-num"
                    />
                  </label>
                </div>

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
                      disabled={testingAi || !settings.llm_configured}
                      onClick={async () => {
                        setTestingAi(true);
                        setAiTestResult(null);
                        try {
                          const res = await adminApi.testLlm();
                          setAiTestResult({
                            ok: true,
                            msg: `连通正常 (${res.model}, ${res.latency_ms} ms)：${res.preview}`,
                          });
                        } catch (err) {
                          setAiTestResult({
                            ok: false,
                            msg: err instanceof ApiProblemError ? err.detail : "模型测试失败",
                          });
                        } finally {
                          setTestingAi(false);
                        }
                      }}
                      className="rounded-md border border-[#D1D5DB] bg-white px-3 py-1.5 font-medium text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-40"
                    >
                      {testingAi ? "测试中…" : "测试官方模型连通"}
                    </button>
                  </div>
                  <span className="text-[11px] text-[#6B7280]">
                    当前来源：{settings.llm_source === "admin_db" ? "后台托管配置" : settings.llm_source === "env" ? "环境变量默认值" : "未配置"}
                  </span>
                </div>
              </section>

              <section className="border-t border-[#E5E7EB] pt-6">
                <h2 className="mb-1 text-sm font-semibold text-[#111827]">
                  {quotaEnabled ? "配额与客户端覆盖策略" : "调用权限与客户端覆盖"}
                </h2>
                <p className="mb-3 text-[#6B7280]">
                  {quotaEnabled
                    ? "控制网页端与桌面客户端的权限边界，以及不同套餐等级的每日 AI 调用限额（管理员账号默认无限制）。"
                    : "控制网页端与桌面客户端的 API Key 覆盖权限；开源自托管版本默认不限制成员的每日 AI 调用次数。"}
                </p>

                <div className="flex flex-col gap-4 rounded-lg border border-[#E5E7EB] p-4">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <div className="font-medium text-[#111827]">
                        允许客户端 / 开发者自带个人 API Key (BYOK)
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-[#6B7280]">
                        默认关闭：网页端用户仅可使用官方后端 AI 服务，个人设置中不显示 API Key 表单；开启后可在“开发者高级选项”中覆盖。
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
                      开源版不启用免费版 / 专业版调用条数限制；如需在商业或官方托管实例中开启配额管控，可配置{" "}
                      <code className="font-mono-num text-[#111827]">ONCUE_QUOTA_ENFORCEMENT_ENABLED=true</code>。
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
          )}

          {/* PROMPTS */}
          {nav === "prompts" && (
            <div className="flex flex-col gap-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E5E7EB] bg-[#F8F9FA] px-4 py-3">
                <div>
                  <div className="font-semibold text-[#111827]">数据库版本化 Prompt 策略</div>
                  <p className="mt-0.5 text-[#6B7280]">
                    所有 LangGraph 提取与规划节点直接读取此处生效的版本，保存或回滚后热更新生效，无需重启服务。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadPrompts()}
                  disabled={promptsLoading}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#E5E7EB] bg-white px-2.5 py-1 text-[11px] font-medium text-[#374151] hover:bg-[#F9FAFB]"
                >
                  <RefreshCw className={`h-3 w-3 ${promptsLoading ? "animate-spin" : ""}`} />
                  刷新模板
                </button>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-[260px_1fr]">
                {/* Prompt key list */}
                <div className="flex flex-col gap-1.5 rounded-lg border border-[#E5E7EB] bg-[#F8F9FA] p-2">
                  {prompts.length === 0 ? (
                    <div className="px-3 py-6 text-center text-[#9CA3AF]">
                      {promptsLoading ? "加载 Prompt 策略中…" : "暂无可配置模板"}
                    </div>
                  ) : (
                    prompts.map((item) => {
                      const active = selectedPrompt?.prompt_key === item.prompt_key;
                      return (
                        <button
                          key={item.prompt_key}
                          type="button"
                          onClick={() => {
                            setSelectedPromptKey(item.prompt_key);
                            setPromptDraft(item.active_content);
                            setPromptNote("");
                          }}
                          className={`flex flex-col gap-1 rounded-md px-3 py-2 text-left transition-colors ${
                            active
                              ? "border border-[#D1D5DB] bg-white shadow-2xs"
                              : "border border-transparent hover:bg-white/70"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-medium text-[#111827]">{item.title}</span>
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                item.is_override
                                  ? "bg-[#FEF3C7] text-[#92400E]"
                                  : "bg-[#E5E7EB]/70 text-[#4B5563]"
                              }`}
                            >
                              {item.is_override ? `自定义 v${item.active_version}` : "内置默认"}
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-[10px] text-[#6B7280]">
                            <code className="font-mono-num">{item.prompt_key}</code>
                            <span>{item.role}</span>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>

                {/* Active prompt editor + version history */}
                {selectedPrompt && (
                  <div className="flex flex-col gap-4 rounded-lg border border-[#E5E7EB] bg-white p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#F3F4F6] pb-3">
                      <div>
                        <h2 className="text-sm font-semibold text-[#111827]">{selectedPrompt.title}</h2>
                        <p className="mt-0.5 text-[#6B7280]">{selectedPrompt.description}</p>
                      </div>
                      <div className="text-right text-[11px] text-[#6B7280]">
                        <div>
                          当前生效：
                          <span className="font-medium text-[#111827]">
                            {selectedPrompt.is_override ? `v${selectedPrompt.active_version}` : "内置默认模板"}
                          </span>
                        </div>
                        {selectedPrompt.updated_by && (
                          <div className="font-mono-num">
                            {selectedPrompt.updated_by} · {formatDateTime(selectedPrompt.updated_at)}
                          </div>
                        )}
                      </div>
                    </div>

                    {selectedPrompt.variables.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-[#6B7280]">可用占位符（点击插入）：</span>
                        {selectedPrompt.variables.map((v) => (
                          <button
                            key={v}
                            type="button"
                            onClick={() => setPromptDraft((prev) => `${prev}\n{{${v}}}`)}
                            className="font-mono-num rounded border border-[#E5E7EB] bg-[#F8F9FA] px-1.5 py-0.5 text-[11px] text-[#111827] hover:border-[#9CA3AF] hover:bg-white"
                          >
                            {`{{${v}}}`}
                          </button>
                        ))}
                      </div>
                    )}

                    <textarea
                      aria-label="Prompt 模板正文"
                      rows={13}
                      value={promptDraft}
                      onChange={(e) => setPromptDraft(e.target.value)}
                      className="font-mono-num w-full rounded-md border border-[#D1D5DB] bg-[#FCFCFD] p-3 text-[11px] leading-relaxed text-[#111827] outline-none focus:border-[#111827]"
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <input
                        type="text"
                        value={promptNote}
                        onChange={(e) => setPromptNote(e.target.value)}
                        placeholder="变更说明（可选，例如：强化日语敬语委派提示）"
                        className="min-w-[200px] flex-1 rounded-md border border-[#D1D5DB] px-3 py-1.5 text-xs"
                      />
                      <div className="flex items-center gap-2">
                        {selectedPrompt.is_override && (
                          <button
                            type="button"
                            disabled={savingPrompt}
                            onClick={() => void handleRollbackPrompt(0)}
                            className="inline-flex items-center gap-1 rounded-md border border-[#D1D5DB] bg-white px-3 py-1.5 font-medium text-[#374151] hover:bg-[#F9FAFB] disabled:opacity-40"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            恢复内置默认
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={savingPrompt || !promptDraft.trim() || !promptDirty}
                          onClick={() => void handleSavePrompt()}
                          className="inline-flex items-center gap-1.5 rounded-md bg-[#111827] px-4 py-1.5 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
                        >
                          <Check className="h-3.5 w-3.5" />
                          {savingPrompt ? "保存中…" : "保存新版本"}
                        </button>
                      </div>
                    </div>

                    {/* Version history */}
                    <div className="border-t border-[#E5E7EB] pt-3">
                      <button
                        type="button"
                        onClick={() => setShowPromptHistory((v) => !v)}
                        className="inline-flex items-center gap-1.5 font-medium text-[#374151] hover:text-[#111827]"
                      >
                        <History className="h-3.5 w-3.5 text-[#6B7280]" />
                        <span>版本历史（{selectedPrompt.versions.length}）</span>
                      </button>
                      {showPromptHistory && (
                        <div className="mt-2.5 flex flex-col gap-1.5">
                          {selectedPrompt.versions.length === 0 ? (
                            <p className="text-[#9CA3AF]">当前使用系统内置多语言默认版本，尚无数据库覆盖历史。</p>
                          ) : (
                            selectedPrompt.versions.map((ver) => (
                              <div
                                key={ver.version}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#E5E7EB] bg-[#F8F9FA] px-3 py-2"
                              >
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-mono-num font-semibold text-[#111827]">
                                    v{ver.version}
                                  </span>
                                  {ver.is_active && (
                                    <span className="rounded bg-[#ECFDF5] px-1.5 py-0.5 text-[10px] font-medium text-[#047857]">
                                      当前生效
                                    </span>
                                  )}
                                  <span className="text-[#4B5563]">{ver.change_note || "未填写备注"}</span>
                                  <span className="font-mono-num text-[10px] text-[#9CA3AF]">
                                    {ver.updated_by || "—"} · {formatDateTime(ver.created_at)}
                                  </span>
                                </div>
                                {!ver.is_active && (
                                  <button
                                    type="button"
                                    disabled={savingPrompt}
                                    onClick={() => void handleRollbackPrompt(ver.version)}
                                    className="rounded border border-[#D1D5DB] bg-white px-2.5 py-1 text-[11px] font-medium text-[#111827] hover:bg-[#F9FAFB]"
                                  >
                                    回滚到此版本
                                  </button>
                                )}
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* MAIL / SMTP */}
          {nav === "mail" && (
            <div className="flex max-w-2xl flex-col gap-6 text-xs">
              <section>
                <div className="mb-3 flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-semibold text-[#111827]">SMTP 发信配置</h2>
                    <p className="mt-0.5 text-[#6B7280]">
                      用于发送注册邮箱验证链接等系统事务邮件。
                    </p>
                  </div>
                  {settings.has_smtp_password && !clearSmtpPassword && (
                    <span className="text-[11px] text-[#047857]">已加密存储密码</span>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-4 rounded-lg border border-[#E5E7EB] p-4 sm:grid-cols-2">
                  <label className="text-[#374151]">
                    SMTP 主机
                    <input
                      type="text"
                      value={smtpHost}
                      onChange={(e) => setSmtpHost(e.target.value)}
                      placeholder="smtp.example.com"
                      className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                    />
                  </label>
                  <label className="text-[#374151]">
                    端口
                    <input
                      type="number"
                      value={smtpPort}
                      onChange={(e) => setSmtpPort(e.target.value)}
                      className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                    />
                  </label>
                  <label className="text-[#374151]">
                    发件人地址 (From)
                    <input
                      type="email"
                      value={smtpFrom}
                      onChange={(e) => setSmtpFrom(e.target.value)}
                      placeholder="noreply@example.com"
                      className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                    />
                  </label>
                  <div className="flex flex-col justify-between rounded-md border border-[#E5E7EB] bg-[#F8F9FA] px-3 py-2 text-[#4B5563]">
                    <div className="flex items-center justify-between gap-2">
                      <span>验证邮件链接域名</span>
                      <button
                        type="button"
                        onClick={() => setNav("site")}
                        className="font-medium text-[#0E7490] hover:underline"
                      >
                        前往站点设置 →
                      </button>
                    </div>
                    <div className="font-mono-num mt-1 truncate text-[11px] text-[#111827]">
                      {settings.public_base_url || "未固定（跟随浏览器访问地址）"}
                    </div>
                  </div>
                  <label className="text-[#374151]">
                    用户名
                    <input
                      type="text"
                      value={smtpUsername}
                      onChange={(e) => setSmtpUsername(e.target.value)}
                      className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                    />
                  </label>
                  <label className="text-[#374151]">
                    密码 / 授权码
                    <input
                      type="password"
                      value={smtpPassword}
                      onChange={(e) => {
                        setSmtpPassword(e.target.value);
                        setClearSmtpPassword(false);
                      }}
                      placeholder={settings.has_smtp_password ? "留空保持原密码" : "输入密码"}
                      className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
                    />
                  </label>
                  <label className="flex items-center gap-2 text-[#374151] sm:col-span-2">
                    <input
                      type="checkbox"
                      checked={smtpUseTls}
                      onChange={(e) => setSmtpUseTls(e.target.checked)}
                    />
                    启用 STARTTLS 传输加密
                  </label>
                </div>

                <div className="mt-3 flex items-center justify-end gap-3">
                  {settings.has_smtp_password && !clearSmtpPassword && (
                    <button
                      type="button"
                      onClick={() => {
                        setClearSmtpPassword(true);
                        setSmtpPassword("");
                      }}
                      className="text-[#6B7280] hover:text-[#B91C1C]"
                    >
                      清除已保存密码
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!mailDirty || savingMail}
                    onClick={() => void handleSaveMail()}
                    className="rounded-md bg-[#111827] px-4 py-2 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
                  >
                    {savingMail ? "保存中…" : "保存配置"}
                  </button>
                </div>
              </section>

              <section className="border-t border-[#E5E7EB] pt-6">
                <h2 className="mb-1 text-sm font-semibold text-[#111827]">发信测试</h2>
                <p className="mb-3 text-[#6B7280]">发送一封测试邮件以验证连通性（需先保存配置）。</p>
                <div className="flex items-center gap-2">
                  <input
                    type="email"
                    value={testEmailTo}
                    onChange={(e) => setTestEmailTo(e.target.value)}
                    placeholder="收件人邮箱…"
                    className="min-w-0 flex-1 max-w-xs rounded-md border border-[#D1D5DB] px-3 py-1.5"
                  />
                  <button
                    type="button"
                    disabled={!settings.smtp_configured || testingSmtp || !testEmailTo.trim()}
                    onClick={async () => {
                      setTestingSmtp(true);
                      try {
                        const res = await adminApi.testSmtp(testEmailTo.trim());
                        pushToast({
                          message: `已投递至 ${res.sent_to} (${res.latency_ms} ms)`,
                          tone: "success",
                        });
                      } catch (err) {
                        pushToast({
                          message: err instanceof ApiProblemError ? err.detail : "发送测试失败",
                          tone: "warn",
                        });
                      } finally {
                        setTestingSmtp(false);
                      }
                    }}
                    className="rounded-md border border-[#D1D5DB] bg-white px-3.5 py-1.5 font-medium text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-40"
                  >
                    {testingSmtp ? "发送中…" : "发送测试邮件"}
                  </button>
                </div>
              </section>
            </div>
          )}

          {/* AUDIT LOGS */}
          {nav === "audit" && (
            <div className="flex flex-col gap-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-md border border-[#E5E7EB] bg-[#F8F9FA] p-0.5">
                  {[
                    { value: "", label: "全部" },
                    { value: "admin.", label: "后台管理" },
                    { value: "settings.", label: "策略与邮件" },
                    { value: "prompt.", label: "Prompt 策略" },
                    { value: "user.", label: "账号管理" },
                    { value: "cli.", label: "CLI 操作" },
                  ].map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => setAuditFilter(opt.value)}
                      className={`rounded px-2.5 py-1 text-[11px] transition-colors ${
                        auditFilter === opt.value
                          ? "bg-white font-medium text-[#111827] shadow-2xs"
                          : "text-[#6B7280] hover:text-[#111827]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <span className="text-[11px] text-[#6B7280]">最近 {auditLogs.length} 条记录</span>
              </div>

              <div className="overflow-x-auto rounded-lg border border-[#E5E7EB]">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-[#E5E7EB] bg-[#F8F9FA] text-[11px] text-[#6B7280]">
                      <th className="w-40 px-4 py-2.5 font-medium">时间</th>
                      <th className="w-32 px-4 py-2.5 font-medium">操作者</th>
                      <th className="w-28 px-4 py-2.5 font-medium">事件</th>
                      <th className="px-4 py-2.5 font-medium">详情</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5E7EB]">
                    {auditLogs.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="px-4 py-8 text-center text-[#9CA3AF]">
                          暂无审计记录
                        </td>
                      </tr>
                    ) : (
                      auditLogs.map((log) => (
                        <tr key={log.log_id}>
                          <td className="font-mono-num px-4 py-2.5 text-[#6B7280]">
                            {formatDateTime(log.created_at)}
                          </td>
                          <td className="font-mono-num px-4 py-2.5 text-[#111827]">
                            {log.actor_label}
                          </td>
                          <td className="px-4 py-2.5 text-[#4B5563]">
                            {ACTION_LABELS[log.action] || log.action}
                          </td>
                          <td className="px-4 py-2.5 text-[#111827]">{log.summary}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Slide-over User Drawer */}
      {selectedUser && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            onClick={() => setSelectedUserId(null)}
            className="fixed inset-0 bg-black/15"
            aria-hidden="true"
          />
          <aside
            aria-label={`用户管理抽屉：${selectedUser.display_name}`}
            className="relative z-10 flex h-full w-full max-w-[400px] flex-col border-l border-[#E5E7EB] bg-white shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-[#E5E7EB] px-5 py-4">
              <div>
                <div className="text-sm font-semibold text-[#111827]">{selectedUser.display_name}</div>
                <div className="font-mono-num text-xs text-[#6B7280]">@{selectedUser.username}</div>
              </div>
              <button
                type="button"
                aria-label="关闭用户抽屉"
                onClick={() => setSelectedUserId(null)}
                className="rounded-md p-1 text-[#6B7280] hover:bg-[#F3F4F6] hover:text-[#111827]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4 text-xs">
              <section className="pb-4">
                <h3 className="mb-2.5 font-semibold text-[#111827]">账号信息</h3>
                <dl className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#6B7280]">内部 ID</dt>
                    <dd className="flex items-center gap-1.5">
                      <code className="font-mono-num text-[11px] text-[#111827]">{selectedUser.user_id}</code>
                      <button
                        type="button"
                        aria-label="复制内部 ID"
                        onClick={() => {
                          void navigator.clipboard.writeText(selectedUser.user_id);
                          pushToast({ message: "已复制内部 ID", tone: "info" });
                        }}
                        className="rounded p-1 text-[#9CA3AF] hover:bg-[#F3F4F6] hover:text-[#111827]"
                      >
                        <Copy className="h-3 w-3" />
                      </button>
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#6B7280]">绑定邮箱</dt>
                    <dd className="font-mono-num text-[#111827]">{selectedUser.email || "未绑定"}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#6B7280]">注册时间</dt>
                    <dd className="font-mono-num text-[#111827]">{formatDateTime(selectedUser.created_at)}</dd>
                  </div>
                </dl>
              </section>

              <section className="border-t border-[#E5E7EB] py-4">
                <h3 className="mb-3 font-semibold text-[#111827]">权限与认证</h3>
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="font-medium text-[#111827]">系统管理员</div>
                      <div className="text-[11px] text-[#6B7280]">允许进入 /admin 并修改实例配置</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={selectedUser.is_instance_admin}
                      aria-label="系统管理员开关"
                      disabled={busyDrawerAction || selectedUser.user_id === user.user_id}
                      onClick={async () => {
                        setBusyDrawerAction(true);
                        try {
                          await adminApi.patchUser(selectedUser.user_id, {
                            is_instance_admin: !selectedUser.is_instance_admin,
                          });
                          await loadConsoleData();
                          pushToast({
                            message: selectedUser.is_instance_admin ? "已撤销管理员权限" : "已设为管理员",
                            tone: "success",
                          });
                        } catch (err) {
                          pushToast({
                            message: err instanceof ApiProblemError ? err.detail : "操作失败",
                            tone: "warn",
                          });
                        } finally {
                          setBusyDrawerAction(false);
                        }
                      }}
                      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-40 ${
                        selectedUser.is_instance_admin ? "bg-[#111827]" : "bg-[#D1D5DB]"
                      }`}
                    >
                      <span
                        className={`block h-4 w-4 translate-y-0.5 rounded-full bg-white shadow-2xs transition-transform ${
                          selectedUser.is_instance_admin ? "translate-x-4.5" : "translate-x-0.5"
                        }`}
                      />
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="font-medium text-[#111827]">邮箱已验证</div>
                      <div className="text-[11px] text-[#6B7280]">
                        {selectedUser.email ? "管理员人工核验状态覆盖" : "该账号未绑定邮箱"}
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={selectedUser.email_verified}
                      aria-label="邮箱已验证开关"
                      disabled={busyDrawerAction || !selectedUser.email}
                      onClick={async () => {
                        setBusyDrawerAction(true);
                        try {
                          await adminApi.patchUser(selectedUser.user_id, {
                            email_verified: !selectedUser.email_verified,
                          });
                          await loadConsoleData();
                          pushToast({
                            message: selectedUser.email_verified ? "已重置为未验证" : "已标记邮箱已验证",
                            tone: "success",
                          });
                        } catch (err) {
                          pushToast({
                            message: err instanceof ApiProblemError ? err.detail : "操作失败",
                            tone: "warn",
                          });
                        } finally {
                          setBusyDrawerAction(false);
                        }
                      }}
                      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-40 ${
                        selectedUser.email_verified ? "bg-[#111827]" : "bg-[#D1D5DB]"
                      }`}
                    >
                      <span
                        className={`block h-4 w-4 translate-y-0.5 rounded-full bg-white shadow-2xs transition-transform ${
                          selectedUser.email_verified ? "translate-x-4.5" : "translate-x-0.5"
                        }`}
                      />
                    </button>
                  </div>

                  {quotaEnabled && (
                    <div className="flex items-center justify-between gap-3 border-t border-[#F3F4F6] pt-3">
                      <div>
                        <div className="font-medium text-[#111827]">AI 服务套餐</div>
                        <div className="text-[11px] text-[#6B7280]">调整该账号每日官方 AI 编排额度</div>
                      </div>
                      <CueSelect
                        ariaLabel="用户 AI 套餐等级"
                        size="sm"
                        disabled={busyDrawerAction}
                        value={(selectedUser.plan_tier || "free") as PlanTier}
                        onValueChange={async (nextTier) => {
                          setBusyDrawerAction(true);
                          try {
                            await adminApi.patchUser(selectedUser.user_id, {
                              plan_tier: nextTier,
                            });
                            await loadConsoleData();
                            pushToast({
                              message: `已将 AI 套餐调整为「${PLAN_LABELS[nextTier]}」`,
                              tone: "success",
                            });
                          } catch (err) {
                            pushToast({
                              message: err instanceof ApiProblemError ? err.detail : "操作失败",
                              tone: "warn",
                            });
                          } finally {
                            setBusyDrawerAction(false);
                          }
                        }}
                        options={[
                          { value: "free", label: "免费版" },
                          { value: "pro", label: "专业版" },
                          { value: "unlimited", label: "无限额" },
                        ]}
                        className="w-28"
                        align="end"
                      />
                    </div>
                  )}
                </div>
              </section>

              <section className="border-t border-[#E5E7EB] py-4">
                <h3 className="mb-3 font-semibold text-[#111827]">会话与安全</h3>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busyDrawerAction}
                    onClick={async () => {
                      setBusyDrawerAction(true);
                      try {
                        const res = await adminApi.revokeUserSessions(selectedUser.user_id);
                        await loadConsoleData();
                        pushToast({
                          message: `已注销 ${res.revoked_sessions} 个活跃会话`,
                          tone: "success",
                        });
                      } catch (err) {
                        pushToast({
                          message: err instanceof ApiProblemError ? err.detail : "操作失败",
                          tone: "warn",
                        });
                      } finally {
                        setBusyDrawerAction(false);
                      }
                    }}
                    className="rounded-md border border-[#E5E7EB] bg-white px-3 py-1.5 font-medium text-[#374151] hover:bg-[#F9FAFB]"
                  >
                    注销全部会话
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setResetOpen((v) => !v);
                      setResetPasswordVal("");
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-[#E5E7EB] bg-white px-3 py-1.5 font-medium text-[#374151] hover:bg-[#F9FAFB]"
                  >
                    <KeyRound className="h-3 w-3" />
                    重置密码
                  </button>
                </div>

                {resetOpen && (
                  <div className="mt-3 flex items-center gap-2 rounded-md border border-[#E5E7EB] bg-[#F8F9FA] p-2.5">
                    <input
                      type="password"
                      value={resetPasswordVal}
                      onChange={(e) => setResetPasswordVal(e.target.value)}
                      placeholder="新密码（至少 6 位）"
                      className="min-w-0 flex-1 rounded border border-[#D1D5DB] bg-white px-2.5 py-1 text-xs"
                    />
                    <button
                      type="button"
                      disabled={busyDrawerAction || resetPasswordVal.length < 6}
                      onClick={async () => {
                        setBusyDrawerAction(true);
                        try {
                          const res = await adminApi.resetUserPassword(
                            selectedUser.user_id,
                            resetPasswordVal
                          );
                          setResetOpen(false);
                          setResetPasswordVal("");
                          await loadConsoleData();
                          pushToast({
                            message: `密码已重置并吊销 ${res.revoked_sessions} 个会话`,
                            tone: "success",
                          });
                        } catch (err) {
                          pushToast({
                            message: err instanceof ApiProblemError ? err.detail : "重置失败",
                            tone: "warn",
                          });
                        } finally {
                          setBusyDrawerAction(false);
                        }
                      }}
                      className="rounded bg-[#111827] px-3 py-1 text-[11px] font-medium text-white disabled:opacity-40"
                    >
                      确认
                    </button>
                  </div>
                )}
              </section>

              <section className="border-t border-[#E5E7EB] pt-4">
                <h3 className="mb-2 font-semibold text-[#111827]">账号状态</h3>
                <button
                  type="button"
                  disabled={busyDrawerAction || selectedUser.user_id === user.user_id}
                  onClick={async () => {
                    setBusyDrawerAction(true);
                    try {
                      await adminApi.patchUser(selectedUser.user_id, {
                        is_disabled: !selectedUser.is_disabled,
                      });
                      await loadConsoleData();
                      pushToast({
                        message: selectedUser.is_disabled ? "已恢复该账号" : "已禁用该账号",
                        tone: "success",
                      });
                    } catch (err) {
                      pushToast({
                        message: err instanceof ApiProblemError ? err.detail : "操作失败",
                        tone: "warn",
                      });
                    } finally {
                      setBusyDrawerAction(false);
                    }
                  }}
                  className={`rounded-md border px-3 py-1.5 font-medium disabled:opacity-40 ${
                    selectedUser.is_disabled
                      ? "border-[#E5E7EB] bg-white text-[#111827] hover:bg-[#F9FAFB]"
                      : "border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C] hover:bg-[#FEE2E2]"
                  }`}
                >
                  {selectedUser.is_disabled ? "恢复此账号" : "禁用此账号"}
                </button>
              </section>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
