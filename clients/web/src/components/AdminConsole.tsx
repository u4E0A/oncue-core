import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Activity,
  ArrowLeft,
  Check,
  Copy,
  KeyRound,
  Link2,
  Lock,
  LogOut,
  MailCheck,
  RefreshCw,
  Search,
  Send,
  Settings2,
  Shield,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  UserX,
  Users,
} from "lucide-react";
import { adminApi } from "../lib/adminApi";
import { ApiProblemError } from "../lib/api";
import type { AdminAuditLogItem, AdminSettings, AdminStats, AdminUser, User } from "../lib/types";
import { useUIStore } from "../store/uiStore";

interface AdminConsoleProps {
  user: User | null;
  userLoading: boolean;
  adminEnabled: boolean;
  onBackWorkspace: () => void;
  onGoLogin: () => void;
}

type AdminTab = "overview" | "users" | "policy" | "audit";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function AdminConsole({
  user,
  userLoading,
  adminEnabled,
  onBackWorkspace,
  onGoLogin,
}: AdminConsoleProps) {
  const { pushToast } = useUIStore();

  const [stepUpChecking, setStepUpChecking] = useState(true);
  const [stepUpPassword, setStepUpPassword] = useState("");
  const [stepUpError, setStepUpError] = useState<string | null>(null);
  const [stepUpSubmitting, setStepUpSubmitting] = useState(false);

  const [tab, setTab] = useState<AdminTab>("overview");
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [userTotal, setUserTotal] = useState(0);
  const [userQuery, setUserQuery] = useState("");
  const [userStatus, setUserStatus] = useState<"all" | "active" | "disabled" | "unverified" | "admin">("all");
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogItem[]>([]);
  const [loadingData, setLoadingData] = useState(false);

  // User action overlays
  const [issuedLink, setIssuedLink] = useState<{
    username: string;
    email: string;
    token: string;
    verification_url: string;
  } | null>(null);
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState("");
  const [resettingPw, setResettingPw] = useState(false);

  // Policy & SMTP form state
  const [regMode, setRegMode] = useState<"open" | "invite_only" | "closed">("open");
  const [emailVerifReq, setEmailVerifReq] = useState(false);
  const [publicBaseUrl, setPublicBaseUrl] = useState("");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("587");
  const [smtpUsername, setSmtpUsername] = useState("");
  const [smtpPassword, setSmtpPassword] = useState("");
  const [smtpFrom, setSmtpFrom] = useState("");
  const [smtpUseTls, setSmtpUseTls] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [testEmailTo, setTestEmailTo] = useState("");
  const [testingSmtp, setTestingSmtp] = useState(false);

  const syncSettingsForm = useCallback((s: AdminSettings) => {
    setSettings(s);
    setRegMode(s.registration_mode);
    setEmailVerifReq(s.email_verification_required);
    setPublicBaseUrl(s.public_base_url);
    setSmtpHost(s.smtp_host);
    setSmtpPort(String(s.smtp_port || 587));
    setSmtpUsername(s.smtp_username);
    setSmtpPassword("");
    setSmtpFrom(s.smtp_from);
    setSmtpUseTls(s.smtp_use_tls);
  }, []);

  const loadConsoleData = useCallback(async () => {
    setLoadingData(true);
    try {
      const ov = await adminApi.overview();
      setStats(ov.stats);
      syncSettingsForm(ov.settings);
      const [uRes, aRes] = await Promise.all([
        adminApi.listUsers(userQuery, userStatus),
        adminApi.auditLogs(60),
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
  }, [userQuery, userStatus, syncSettingsForm, pushToast]);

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

  const handleStepUp = async (e: FormEvent) => {
    e.preventDefault();
    setStepUpError(null);
    setStepUpSubmitting(true);
    try {
      await adminApi.stepUp(stepUpPassword);
      setStepUpPassword("");
      await loadConsoleData();
      pushToast({ message: "已进入系统管理后台（逻辑隔离会话）", tone: "success" });
    } catch (err) {
      setStepUpError(err instanceof ApiProblemError ? err.detail : "二次验证失败");
    } finally {
      setStepUpSubmitting(false);
    }
  };

  const handleSavePolicy = async (overrideEmailVerif?: boolean) => {
    setSavingSettings(true);
    try {
      const nextVerif = overrideEmailVerif ?? emailVerifReq;
      const res = await adminApi.patchSettings({
        registration_mode: regMode,
        email_verification_required: nextVerif,
        smtp_host: smtpHost,
        smtp_port: Number(smtpPort) || 587,
        smtp_username: smtpUsername,
        smtp_password: smtpPassword || undefined,
        smtp_from: smtpFrom,
        smtp_use_tls: smtpUseTls,
        public_base_url: publicBaseUrl,
      });
      syncSettingsForm(res.settings);
      const ov = await adminApi.overview();
      setStats(ov.stats);
      const logs = await adminApi.auditLogs(60);
      setAuditLogs(logs.items);
      pushToast({ message: "系统策略与邮箱配置已保存", tone: "success" });
    } catch (err) {
      const msg = err instanceof ApiProblemError ? err.detail : "保存配置失败";
      pushToast({ message: msg, tone: "warn" });
    } finally {
      setSavingSettings(false);
    }
  };

  if (userLoading || stepUpChecking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F7F8] text-xs text-[#71717A]">
        正在检查管理员后台状态…
      </div>
    );
  }

  if (!adminEnabled) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F7F7F8] px-4 text-xs text-[#52525B]">
        <ShieldAlert className="h-8 w-8 text-[#D97706]" />
        <p className="text-sm font-semibold text-[#18181B]">系统管理后台已被部署配置禁用（ONCUE_ADMIN_ENABLED=false）</p>
        <button
          type="button"
          onClick={onBackWorkspace}
          className="rounded-lg bg-[#18181B] px-4 py-2 font-medium text-white"
        >
          返回工作台
        </button>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F7F7F8] px-4 text-xs text-[#52525B]">
        <Shield className="h-8 w-8 text-[#4F46E5]" />
        <p className="text-sm font-semibold text-[#18181B]">请先登录管理员账号，再通过二次验证进入系统后台</p>
        <button
          type="button"
          onClick={onGoLogin}
          className="rounded-lg bg-[#18181B] px-4 py-2 font-medium text-white"
        >
          前往登录
        </button>
      </div>
    );
  }

  if (!user.is_instance_admin) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F7F7F8] px-4 text-xs text-[#52525B]">
        <ShieldAlert className="h-8 w-8 text-[#DC2626]" />
        <p className="text-sm font-semibold text-[#18181B]">当前账号 @{user.username} 不具备系统管理员权限</p>
        <button
          type="button"
          onClick={onBackWorkspace}
          className="rounded-lg bg-[#18181B] px-4 py-2 font-medium text-white"
        >
          返回工作台
        </button>
      </div>
    );
  }

  if (!stats || !settings) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F7F8] px-4">
        <div className="w-full max-w-md rounded-2xl border border-[#EAEAEF] bg-white p-6 shadow-sm">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#EEF2FF] text-[#4F46E5]">
                <Lock className="h-4 w-4" />
              </div>
              <div>
                <h1 className="text-sm font-semibold text-[#18181B]">系统管理后台 · 二次验证</h1>
                <p className="text-[11px] text-[#71717A]">独立短时会话（Path=/api/v1/admin）</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onBackWorkspace}
              className="text-xs text-[#71717A] hover:text-[#18181B]"
            >
              返回工作台
            </button>
          </div>

          <div className="mb-4 rounded-xl border border-[#EAEAEF] bg-[#FAFAFB] p-3 text-[11px] leading-relaxed text-[#52525B]">
            已登录身份：<strong className="text-[#18181B]">{user.display_name}</strong>（@{user.username}）。
            为隔离工作台会话与实例高危操作，进入后台前请再次验证登录密码。
          </div>

          <form onSubmit={handleStepUp} className="flex flex-col gap-3 text-xs">
            <label className="text-[#52525B]">
              管理员密码
              <input
                required
                autoFocus
                type="password"
                value={stepUpPassword}
                onChange={(e) => setStepUpPassword(e.target.value)}
                placeholder="输入当前账号登录密码"
                className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2 text-sm text-[#18181B] outline-none focus:border-[#4F46E5]"
              />
            </label>
            {stepUpError && (
              <div role="alert" className="rounded-lg bg-[#FEF2F2] px-3 py-2 text-xs text-[#DC2626]">
                {stepUpError}
              </div>
            )}
            <button
              type="submit"
              disabled={stepUpSubmitting || !stepUpPassword}
              className="rounded-lg bg-[#18181B] py-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-40"
            >
              {stepUpSubmitting ? "验证中…" : "验证并进入系统后台"}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F7F7F8] text-[#18181B]">
      <header className="sticky top-0 z-20 border-b border-[#EAEAEF] bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4 md:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#18181B] text-white">
              <ShieldCheck className="h-4 w-4 text-[#818CF8]" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold">OnCue 系统管理后台</span>
                <span className="rounded bg-[#EEF2FF] px-1.5 py-0.5 text-[10px] font-medium text-[#4F46E5]">
                  逻辑隔离会话
                </span>
              </div>
              <div className="text-[11px] text-[#71717A]">
                当前管理员：{user.display_name} (@{user.username})
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => void loadConsoleData()}
              disabled={loadingData}
              className="inline-flex items-center gap-1 rounded-lg border border-[#EAEAEF] bg-white px-2.5 py-1.5 text-[#52525B] hover:text-[#18181B]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingData ? "animate-spin" : ""}`} />
              刷新
            </button>
            <button
              type="button"
              onClick={onBackWorkspace}
              className="inline-flex items-center gap-1 rounded-lg border border-[#EAEAEF] bg-white px-2.5 py-1.5 text-[#52525B] hover:text-[#18181B]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回工作台
            </button>
            <button
              type="button"
              onClick={async () => {
                await adminApi.logout();
                setStats(null);
                pushToast({ message: "已锁定并退出管理后台", tone: "info" });
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-[#18181B] px-3 py-1.5 font-medium text-white hover:bg-zinc-800"
            >
              <LogOut className="h-3.5 w-3.5" />
              锁定退出后台
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto flex max-w-6xl flex-col gap-5 px-4 py-6 md:px-6">
        <div className="flex items-start gap-2.5 rounded-xl border border-[#C7D2FE] bg-[#EEF2FF]/65 px-4 py-3 text-xs text-[#312E81]">
          <Shield className="mt-0.5 h-4 w-4 shrink-0 text-[#4F46E5]" />
          <div>
            <span className="font-semibold">隐私隔离红线：</span>
            系统后台仅处理账号生命周期、注册策略、邮箱验证开关、实例聚合指标与操作审计，
            <strong>不提供普通成员个人私有日程内容的查看入口</strong>。
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 rounded-xl border border-[#EAEAEF] bg-white p-1.5 text-xs font-medium">
          {(
            [
              { id: "overview", label: "实例概览", icon: Activity },
              { id: "users", label: `账号名录 (${userTotal})`, icon: Users },
              { id: "policy", label: "注册与邮箱验证开关", icon: Settings2 },
              { id: "audit", label: "管理审计日志", icon: ShieldCheck },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition-colors ${
                  tab === item.id
                    ? "bg-[#18181B] text-white"
                    : "text-[#52525B] hover:bg-[#F4F4F5] hover:text-[#18181B]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        {tab === "overview" && (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                { label: "注册账号总数", value: String(stats.total_users), sub: `活跃 ${stats.active_users} / 禁用 ${stats.disabled_users}` },
                { label: "已验证邮箱", value: String(stats.verified_email_users), sub: `开关：${settings.email_verification_required ? "已开启" : "未开启"}` },
                { label: "活跃登录会话", value: String(stats.active_sessions), sub: `后台会话 ${stats.active_admin_sessions}` },
                { label: "数据库占用", value: formatBytes(stats.db_size_bytes), sub: `${stats.total_scopes} 个空间 · ${stats.total_tasks} 张任务卡` },
              ].map((card) => (
                <div key={card.label} className="rounded-xl border border-[#EAEAEF] bg-white p-4">
                  <div className="text-[11px] text-[#71717A]">{card.label}</div>
                  <div className="font-mono-num mt-1 text-2xl font-semibold text-[#18181B]">{card.value}</div>
                  <div className="mt-1 text-[11px] text-[#71717A]">{card.sub}</div>
                </div>
              ))}
            </div>

            <div className="rounded-xl border border-[#EAEAEF] bg-white p-4 text-xs">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-[#18181B]">快速策略状态</div>
                  <div className="text-[11px] text-[#71717A]">
                    邮箱验证保持默认关闭；当需要收紧公网实例安全时可一键开启。
                  </div>
                </div>
                <button
                  type="button"
                  disabled={savingSettings}
                  onClick={() => void handleSavePolicy(!emailVerifReq)}
                  className={`rounded-lg px-3.5 py-2 font-medium transition-colors ${
                    settings.email_verification_required
                      ? "bg-[#FFFBEB] text-[#B45309] hover:bg-[#FEF3C7]"
                      : "bg-[#4F46E5] text-white hover:bg-[#4338CA]"
                  }`}
                >
                  {settings.email_verification_required ? "关闭邮箱验证要求" : "一键开启邮箱验证"}
                </button>
              </div>
              <div className="flex flex-wrap gap-2 text-[11px]">
                <span className="rounded-md bg-[#F4F4F5] px-2.5 py-1 text-[#52525B]">
                  注册策略：<strong>{settings.registration_mode}</strong>
                </span>
                <span
                  className={`rounded-md px-2.5 py-1 ${
                    settings.email_verification_required
                      ? "bg-[#ECFDF5] text-[#047857]"
                      : "bg-[#F4F4F5] text-[#52525B]"
                  }`}
                >
                  邮箱验证开关：{settings.email_verification_required ? "强制开启" : "关闭（注册即登录）"}
                </span>
                <span
                  className={`rounded-md px-2.5 py-1 ${
                    settings.smtp_configured ? "bg-[#ECFDF5] text-[#047857]" : "bg-[#FFFBEB] text-[#B45309]"
                  }`}
                >
                  SMTP 发信：{settings.smtp_configured ? "已配置" : "未配置（可用一次性验证链接）"}
                </span>
              </div>
            </div>
          </div>
        )}

        {tab === "users" && (
          <div className="flex flex-col gap-3 rounded-xl border border-[#EAEAEF] bg-white p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative min-w-[240px] flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#A1A1AA]" />
                <input
                  type="text"
                  value={userQuery}
                  onChange={(e) => setUserQuery(e.target.value)}
                  placeholder="管理员检索：按 @账号、昵称、邮箱或内部 user_id…"
                  className="w-full rounded-lg border border-[#EAEAEF] py-1.5 pl-8 pr-3 text-xs outline-none focus:border-[#4F46E5]"
                />
              </div>
              <div className="flex flex-wrap gap-1">
                {(
                  [
                    { id: "all", label: "全部" },
                    { id: "active", label: "正常" },
                    { id: "disabled", label: "已禁用" },
                    { id: "unverified", label: "未验证邮箱" },
                    { id: "admin", label: "管理员" },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setUserStatus(f.id)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                      userStatus === f.id
                        ? "bg-[#18181B] text-white"
                        : "bg-[#F4F4F5] text-[#52525B] hover:text-[#18181B]"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {issuedLink && (
              <div className="rounded-xl border border-[#C7D2FE] bg-[#EEF2FF]/75 p-3 text-xs text-[#312E81]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">
                    已为 @{issuedLink.username}（{issuedLink.email}）生成 24 小时一次性验证链接
                  </span>
                  <button
                    type="button"
                    onClick={() => setIssuedLink(null)}
                    className="text-[11px] text-[#4F46E5] hover:underline"
                  >
                    关闭
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <code className="max-w-full flex-1 truncate rounded bg-white px-2 py-1 font-mono-num text-[11px] text-[#18181B]">
                    {issuedLink.verification_url}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(issuedLink.verification_url);
                      pushToast({ message: "验证链接已复制", tone: "success" });
                    }}
                    className="inline-flex items-center gap-1 rounded bg-[#18181B] px-2.5 py-1 text-[11px] text-white"
                  >
                    <Copy className="h-3 w-3" />
                    复制链接
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(issuedLink.token);
                      pushToast({ message: "验证令牌已复制", tone: "success" });
                    }}
                    className="inline-flex items-center gap-1 rounded border border-[#C7D2FE] bg-white px-2.5 py-1 text-[11px] text-[#312E81]"
                  >
                    复制令牌
                  </button>
                </div>
              </div>
            )}

            {resetTarget && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-3">
                <span className="font-medium text-[#92400E]">
                  为 @{resetTarget.username} 设置新密码（保存后立即踢出该用户全部会话）：
                </span>
                <input
                  type="password"
                  value={resetPasswordVal}
                  onChange={(e) => setResetPasswordVal(e.target.value)}
                  placeholder="新密码（至少 6 位）"
                  className="rounded-md border border-[#FCD34D] bg-white px-2.5 py-1 text-xs"
                />
                <button
                  type="button"
                  disabled={resettingPw || resetPasswordVal.length < 6}
                  onClick={async () => {
                    setResettingPw(true);
                    try {
                      const res = await adminApi.resetUserPassword(resetTarget.user_id, resetPasswordVal);
                      pushToast({
                        message: `已重置 @${resetTarget.username} 密码（吊销 ${res.revoked_sessions} 个会话）`,
                        tone: "success",
                      });
                      setResetTarget(null);
                      setResetPasswordVal("");
                      await loadConsoleData();
                    } catch (err) {
                      pushToast({
                        message: err instanceof ApiProblemError ? err.detail : "重置失败",
                        tone: "warn",
                      });
                    } finally {
                      setResettingPw(false);
                    }
                  }}
                  className="rounded-md bg-[#18181B] px-3 py-1 text-[11px] font-medium text-white disabled:opacity-40"
                >
                  确认重置
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setResetTarget(null);
                    setResetPasswordVal("");
                  }}
                  className="text-[11px] text-[#71717A]"
                >
                  取消
                </button>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-[#EAEAEF] text-[11px] text-[#71717A]">
                    <th className="py-2 pr-3 font-medium">账号与唯一主键</th>
                    <th className="py-2 pr-3 font-medium">绑定邮箱</th>
                    <th className="py-2 pr-3 font-medium">状态</th>
                    <th className="py-2 text-right font-medium">管理操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F4F4F5]">
                  {users.map((u) => {
                    const isSelf = u.user_id === user.user_id;
                    return (
                      <tr key={u.user_id} className="align-top">
                        <td className="py-2.5 pr-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-[#18181B]">{u.display_name}</span>
                            <span className="font-mono-num text-[11px] text-[#4F46E5]">@{u.username}</span>
                            {u.is_instance_admin && (
                              <span className="rounded bg-[#EEF2FF] px-1.5 py-0.5 text-[10px] font-medium text-[#4F46E5]">
                                管理员
                              </span>
                            )}
                            {isSelf && (
                              <span className="rounded bg-[#F4F4F5] px-1.5 py-0.5 text-[10px] text-[#71717A]">
                                当前
                              </span>
                            )}
                          </div>
                          <div className="font-mono-num mt-0.5 text-[10px] text-[#A1A1AA]">
                            UID: {u.user_id}
                          </div>
                        </td>
                        <td className="py-2.5 pr-3">
                          <div className="font-mono-num text-[11px] text-[#18181B]">
                            {u.email || "未绑定"}
                          </div>
                          {u.email && (
                            <span
                              className={`mt-0.5 inline-block rounded px-1.5 py-0.5 text-[10px] ${
                                u.email_verified
                                  ? "bg-[#ECFDF5] text-[#047857]"
                                  : "bg-[#FFFBEB] text-[#B45309]"
                              }`}
                            >
                              {u.email_verified ? "已验证" : "未验证"}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 pr-3">
                          <span
                            className={`inline-block rounded px-2 py-0.5 text-[10px] font-medium ${
                              u.is_disabled
                                ? "bg-[#FEF2F2] text-[#DC2626]"
                                : "bg-[#ECFDF5] text-[#047857]"
                            }`}
                          >
                            {u.is_disabled ? "已禁用" : "正常"}
                          </span>
                        </td>
                        <td className="py-2.5 text-right">
                          <div className="flex flex-wrap justify-end gap-1.5 text-[11px]">
                            {u.email && (
                              <>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await adminApi.patchUser(u.user_id, { email_verified: !u.email_verified });
                                      pushToast({
                                        message: u.email_verified ? "已重置为未验证" : "已人工验证邮箱",
                                        tone: "success",
                                      });
                                      await loadConsoleData();
                                    } catch (err) {
                                      pushToast({
                                        message: err instanceof ApiProblemError ? err.detail : "操作失败",
                                        tone: "warn",
                                      });
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-[#EAEAEF] px-2 py-1 text-[#52525B] hover:border-[#4F46E5] hover:text-[#4F46E5]"
                                >
                                  <MailCheck className="h-3 w-3" />
                                  {u.email_verified ? "设未验证" : "设已验证"}
                                </button>
                                {!u.email_verified && (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      try {
                                        const res = await adminApi.issueVerificationLink(u.user_id);
                                        setIssuedLink(res);
                                        const logs = await adminApi.auditLogs(60);
                                        setAuditLogs(logs.items);
                                      } catch (err) {
                                        pushToast({
                                          message: err instanceof ApiProblemError ? err.detail : "生成失败",
                                          tone: "warn",
                                        });
                                      }
                                    }}
                                    className="inline-flex items-center gap-1 rounded border border-[#C7D2FE] bg-[#EEF2FF]/60 px-2 py-1 text-[#4F46E5]"
                                  >
                                    <Link2 className="h-3 w-3" />
                                    验证链接
                                  </button>
                                )}
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setResetTarget(u);
                                setResetPasswordVal("");
                              }}
                              className="inline-flex items-center gap-1 rounded border border-[#EAEAEF] px-2 py-1 text-[#52525B] hover:border-[#18181B]"
                            >
                              <KeyRound className="h-3 w-3" />
                              改密
                            </button>
                            <button
                              type="button"
                              disabled={isSelf}
                              onClick={async () => {
                                try {
                                  await adminApi.patchUser(u.user_id, { is_disabled: !u.is_disabled });
                                  pushToast({
                                    message: u.is_disabled ? "已恢复账号" : "已禁用账号",
                                    tone: "success",
                                  });
                                  await loadConsoleData();
                                } catch (err) {
                                  pushToast({
                                    message: err instanceof ApiProblemError ? err.detail : "操作失败",
                                    tone: "warn",
                                  });
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded border border-[#EAEAEF] px-2 py-1 text-[#52525B] hover:border-[#DC2626] hover:text-[#DC2626] disabled:opacity-40"
                            >
                              {u.is_disabled ? <UserCheck className="h-3 w-3" /> : <UserX className="h-3 w-3" />}
                              {u.is_disabled ? "恢复" : "禁用"}
                            </button>
                            <button
                              type="button"
                              disabled={isSelf}
                              onClick={async () => {
                                try {
                                  await adminApi.patchUser(u.user_id, {
                                    is_instance_admin: !u.is_instance_admin,
                                  });
                                  pushToast({
                                    message: u.is_instance_admin ? "已撤销管理员权限" : "已授予管理员权限",
                                    tone: "success",
                                  });
                                  await loadConsoleData();
                                } catch (err) {
                                  pushToast({
                                    message: err instanceof ApiProblemError ? err.detail : "操作失败",
                                    tone: "warn",
                                  });
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded border border-[#EAEAEF] px-2 py-1 text-[#52525B] hover:border-[#4F46E5] disabled:opacity-40"
                            >
                              <Shield className="h-3 w-3" />
                              {u.is_instance_admin ? "撤管" : "设管"}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === "policy" && (
          <div className="flex flex-col gap-4">
            <div className="rounded-xl border border-[#EAEAEF] bg-white p-5 text-xs">
              <h2 className="text-sm font-semibold text-[#18181B]">注册准入与邮箱验证开关</h2>
              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="text-[#52525B]">
                  新用户注册策略
                  <select
                    aria-label="新用户注册策略"
                    value={regMode}
                    onChange={(e) => setRegMode(e.target.value as "open" | "invite_only" | "closed")}
                    className="mt-1 w-full rounded-lg border border-[#EAEAEF] bg-white px-3 py-2 text-xs text-[#18181B]"
                  >
                    <option value="open">开放注册（任何访客可自助注册）</option>
                    <option value="invite_only">仅限邀请（必须携带有效团队邀请码）</option>
                    <option value="closed">关闭注册（仅现有账号可登录）</option>
                  </select>
                </label>

                <label className="text-[#52525B]">
                  对外访问根地址（用于生成验证链接，留空自动跟随请求）
                  <input
                    type="text"
                    value={publicBaseUrl}
                    onChange={(e) => setPublicBaseUrl(e.target.value)}
                    placeholder="https://oncue.example.com"
                    className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2 text-xs text-[#18181B]"
                  />
                </label>
              </div>

              <div className="mt-4 flex items-center justify-between gap-4 rounded-xl border border-[#EAEAEF] bg-[#FAFAFB] p-4">
                <div>
                  <div className="font-semibold text-[#18181B]">开启注册邮箱验证（可选开关）</div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[#71717A]">
                    开启后，新注册的非管理员用户必须完成邮箱验证后才允许登录。若未配置 SMTP，可在「账号名录」中生成一次性验证链接或人工设为已验证。
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={emailVerifReq}
                  aria-label="开启注册邮箱验证"
                  onClick={() => setEmailVerifReq((v) => !v)}
                  className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
                    emailVerifReq ? "bg-[#4F46E5]" : "bg-[#D4D4D8]"
                  }`}
                >
                  <span
                    className={`block h-5 w-5 translate-y-0.5 rounded-full bg-white shadow transition-transform ${
                      emailVerifReq ? "translate-x-5" : "translate-x-0.5"
                    }`}
                  />
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-[#EAEAEF] bg-white p-5 text-xs">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-[#18181B]">SMTP 邮件发送配置（可选）</h2>
                  <p className="mt-0.5 text-[11px] text-[#71717A]">
                    用于自动投递验证邮件；留空时依然可使用管理员一次性验证链接或 CLI 验证。
                  </p>
                </div>
                {settings.has_smtp_password && (
                  <span className="rounded bg-[#ECFDF5] px-2 py-0.5 text-[10px] font-medium text-[#047857]">
                    已加密保存 SMTP 密码
                  </span>
                )}
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="text-[#52525B]">
                  SMTP 主机
                  <input
                    type="text"
                    value={smtpHost}
                    onChange={(e) => setSmtpHost(e.target.value)}
                    placeholder="smtp.example.com"
                    className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2"
                  />
                </label>
                <label className="text-[#52525B]">
                  端口
                  <input
                    type="number"
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2"
                  />
                </label>
                <label className="text-[#52525B]">
                  发件人地址 (From)
                  <input
                    type="email"
                    value={smtpFrom}
                    onChange={(e) => setSmtpFrom(e.target.value)}
                    placeholder="noreply@example.com"
                    className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2"
                  />
                </label>
                <label className="text-[#52525B]">
                  SMTP 用户名
                  <input
                    type="text"
                    value={smtpUsername}
                    onChange={(e) => setSmtpUsername(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2"
                  />
                </label>
                <label className="text-[#52525B]">
                  SMTP 密码 / 授权码
                  <input
                    type="password"
                    value={smtpPassword}
                    onChange={(e) => setSmtpPassword(e.target.value)}
                    placeholder={settings.has_smtp_password ? "留空保持原密码" : "输入密码"}
                    className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2"
                  />
                </label>
                <label className="flex items-center gap-2 pt-5 text-[#52525B]">
                  <input
                    type="checkbox"
                    checked={smtpUseTls}
                    onChange={(e) => setSmtpUseTls(e.target.checked)}
                  />
                  启用 STARTTLS 加密传输
                </label>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#F4F4F5] pt-4">
                <div className="flex items-center gap-2">
                  <input
                    type="email"
                    value={testEmailTo}
                    onChange={(e) => setTestEmailTo(e.target.value)}
                    placeholder="测试收件邮箱…"
                    className="rounded-lg border border-[#EAEAEF] px-3 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    disabled={testingSmtp || !testEmailTo.trim()}
                    onClick={async () => {
                      setTestingSmtp(true);
                      try {
                        const res = await adminApi.testSmtp(testEmailTo.trim());
                        pushToast({
                          message: `测试邮件已投递至 ${res.sent_to} (${res.latency_ms} ms)`,
                          tone: "success",
                        });
                      } catch (err) {
                        pushToast({
                          message: err instanceof ApiProblemError ? err.detail : "SMTP 测试失败",
                          tone: "warn",
                        });
                      } finally {
                        setTestingSmtp(false);
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#EAEAEF] px-3 py-1.5 font-medium text-[#52525B] hover:border-[#4F46E5] hover:text-[#4F46E5] disabled:opacity-40"
                  >
                    <Send className="h-3 w-3" />
                    {testingSmtp ? "发送中…" : "发送测试邮件"}
                  </button>
                </div>

                <button
                  type="button"
                  disabled={savingSettings}
                  onClick={() => void handleSavePolicy()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181B] px-4 py-2 font-medium text-white hover:bg-zinc-800 disabled:opacity-40"
                >
                  <Check className="h-3.5 w-3.5" />
                  {savingSettings ? "保存中…" : "保存系统配置"}
                </button>
              </div>
            </div>
          </div>
        )}

        {tab === "audit" && (
          <div className="rounded-xl border border-[#EAEAEF] bg-white p-4 text-xs">
            <div className="mb-3 font-semibold text-[#18181B]">系统后台操作审计日志（最近 60 条）</div>
            {auditLogs.length === 0 ? (
              <div className="py-6 text-center text-[#A1A1AA]">暂无后台操作记录</div>
            ) : (
              <div className="divide-y divide-[#F4F4F5]">
                {auditLogs.map((log) => (
                  <div key={log.log_id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div>
                      <span className="font-mono-num mr-2 rounded bg-[#F4F4F5] px-1.5 py-0.5 text-[10px] text-[#52525B]">
                        {log.actor_label}
                      </span>
                      <span className="text-[#18181B]">{log.summary}</span>
                    </div>
                    <span className="font-mono-num text-[11px] text-[#A1A1AA]">
                      {log.created_at ? new Date(log.created_at).toLocaleString() : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
