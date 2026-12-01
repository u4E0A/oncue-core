import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  Bell,
  BellOff,
  Check,
  Copy,
  Cpu,
  ExternalLink,
  Link2,
  LogOut,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  UserPlus,
  Webhook,
  X,
} from "lucide-react";
import { api, ApiProblemError, resolvePublicBaseUrl, setStoredToken } from "../lib/api";
import { IANA_TIMEZONE_OPTIONS } from "../lib/dateUtils";
import {
  type DesktopPermissionState,
  getDesktopNotificationEnabled,
  getDesktopNotificationPermission,
  isDesktopNotificationSupported,
  requestDesktopNotificationPermission,
  setDesktopNotificationEnabled,
  showDesktopNotification,
} from "../lib/desktopNotifications";
import type {
  AIQuotaInfo,
  AuthSessionInfo,
  Capabilities,
  DirectoryUser,
  PlanTier,
  Scope,
  ScopeMember,
  ScopeTier,
  User,
} from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { CueSelect } from "./ui/CueSelect";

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

const PLAN_LABELS: Record<PlanTier, string> = {
  free: "免费版",
  pro: "专业版",
  unlimited: "无限额",
};

function minsToTime(m: number | null): string {
  if (m === null) return "";
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function timeToMins(t: string): number | null {
  if (!t) return null;
  const [h, m] = t.split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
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
  const { settingsTab, openSettings, pushToast } = useUIStore();

  // Tab 0: Account & Security
  const [profileUsername, setProfileUsername] = useState(user.username);
  const [profileDisplayName, setProfileDisplayName] = useState(user.display_name);
  const [profileEmail, setProfileEmail] = useState(user.email || "");
  const [savingProfile, setSavingProfile] = useState(false);
  const [resendingVerif, setResendingVerif] = useState(false);
  const [currentPw, setCurrentPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmNewPw, setConfirmNewPw] = useState("");
  const [revokeOthers, setRevokeOthers] = useState(true);
  const [changingPw, setChangingPw] = useState(false);
  const [sessions, setSessions] = useState<AuthSessionInfo[]>([]);

  // Tab 1: Preferences
  const [preset, setPreset] = useState(user.preferences.work_preset);
  const [workStart, setWorkStart] = useState(minsToTime(user.preferences.work_start_min));
  const [workEnd, setWorkEnd] = useState(minsToTime(user.preferences.work_end_min));
  const [timezone, setTimezone] = useState(user.preferences.timezone);
  const [quietStart, setQuietStart] = useState(minsToTime(user.preferences.quiet_start_min));
  const [quietEnd, setQuietEnd] = useState(minsToTime(user.preferences.quiet_end_min));
  const [cooldown, setCooldown] = useState(user.preferences.cooldown_minutes);
  const [dueSoonMinutes, setDueSoonMinutes] = useState(user.preferences.due_soon_minutes ?? 120);
  const [desktopEnabled, setDesktopEnabled] = useState(() => getDesktopNotificationEnabled());
  const [desktopPerm, setDesktopPerm] = useState<DesktopPermissionState>(() =>
    getDesktopNotificationPermission()
  );

  // Tab 2: Managed AI & Optional Developer BYOK Config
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
  const [llmTestResult, setLlmTestResult] = useState<{
    ok: boolean;
    msg: string;
  } | null>(null);
  const [testingLlm, setTestingLlm] = useState(false);

  // Tab 3: Scopes & Members
  const [selectedScopeId, setSelectedScopeId] = useState(
    scopes.find((s) => s.effective_tier !== "PERSONAL")?.scope_id || scopes[0]?.scope_id || ""
  );
  const [memberSearchQ, setMemberSearchQ] = useState("");
  const [memberSearchResults, setMemberSearchResults] = useState<DirectoryUser[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [addingUsername, setAddingUsername] = useState<string | null>(null);
  const [claimShadowId, setClaimShadowId] = useState("");
  const [shadowName, setShadowName] = useState("");
  const [shadowAliases, setShadowAliases] = useState("");
  const [generatedInvite, setGeneratedInvite] = useState<string | null>(null);
  const [linkTargetScope, setLinkTargetScope] = useState("");
  const [linkTier, setLinkTier] = useState<ScopeTier>("SCOPED");
  const [bridgeTitle, setBridgeTitle] = useState("");
  const [createdBridgeSecret, setCreatedBridgeSecret] = useState<string | null>(null);

  // Tab 4: Developer (Tokens, Webhooks, ICS, MCP)
  const [tokens, setTokens] = useState<
    Array<{ token_id: string; token_type: string; name: string; token_prefix: string; revoked_at: string | null }>
  >([]);
  const [newTokenName, setNewTokenName] = useState("");
  const [newTokenType, setNewTokenType] = useState<"pat" | "bot">("pat");
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [webhooks, setWebhooks] = useState<
    Array<{ webhook_id: string; url: string; events: string[]; active: boolean }>
  >([]);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [revealedWebhookSecret, setRevealedWebhookSecret] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setProfileUsername(user.username);
    setProfileDisplayName(user.display_name);
    setProfileEmail(user.email || "");
    setPreset(user.preferences.work_preset);
    setWorkStart(minsToTime(user.preferences.work_start_min));
    setWorkEnd(minsToTime(user.preferences.work_end_min));
    setTimezone(user.preferences.timezone);
    setQuietStart(minsToTime(user.preferences.quiet_start_min));
    setQuietEnd(minsToTime(user.preferences.quiet_end_min));
    setCooldown(user.preferences.cooldown_minutes);
    setDueSoonMinutes(user.preferences.due_soon_minutes ?? 120);
    setDesktopEnabled(getDesktopNotificationEnabled());
    setDesktopPerm(getDesktopNotificationPermission());
    setLlmConfigured(Boolean(capabilities?.llm_configured));
    setLlmSource(capabilities?.llm_source || "none");
    setLlmAllowByok(Boolean(capabilities?.allow_user_byok));
    setAiQuota(capabilities?.ai_quota ?? null);
  }, [open, user.username, user.display_name, user.email, user.preferences, capabilities]);

  useEffect(() => {
    if (!open) return;
    if (settingsTab === "account") {
      api.listSessions().then((r) => setSessions(r.items)).catch(() => {});
    } else if (settingsTab === "llm") {
      api.getLLMConfig()
        .then((cfg) => {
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
      api.listTokens().then((r) => setTokens(r.items)).catch(() => {});
      api.listWebhooks().then((r) => setWebhooks(r.items)).catch(() => {});
    }
  }, [open, settingsTab, capabilities]);

  const copyText = async (txt: string, label: string) => {
    try {
      await navigator.clipboard.writeText(txt);
      pushToast({ message: `已复制${label}`, tone: "success" });
    } catch {
      pushToast({ message: "请手动复制下方内容", tone: "info" });
    }
  };

  const activeScope = scopes.find((s) => s.scope_id === selectedScopeId) || scopes[0];
  const activeMembers = (activeScope && membersByScope[activeScope.scope_id]) || [];

  useEffect(() => {
    if (!open || settingsTab !== "scopes" || !activeScope) return;
    const q = memberSearchQ.trim();
    if (!q) {
      setMemberSearchResults([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      setSearchingUsers(true);
      try {
        const res = await api.searchUsers(q, activeScope.scope_id);
        setMemberSearchResults(res.items);
      } catch {
        setMemberSearchResults([]);
      } finally {
        setSearchingUsers(false);
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [open, settingsTab, memberSearchQ, activeScope?.scope_id]);

  const quotaEnabled = Boolean(capabilities?.quota_enforcement_enabled);
  const publicBaseUrl = resolvePublicBaseUrl(capabilities?.site?.public_base_url);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/20 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-[94vw] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-2xl">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-3.5">
            <Dialog.Title className="text-sm font-semibold text-[#0F172A]">
              偏好设置与开放能力
            </Dialog.Title>
            <Dialog.Close className="rounded-lg p-1 text-[#64748B] hover:bg-[#F1F5F9]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>

          <div className="flex flex-wrap border-b border-[#E2E8F0] bg-[#F4F7FA] px-4 text-xs font-medium">
            {(
              [
                { id: "account", label: "账号与安全" },
                { id: "prefs", label: "工作节奏与偏好" },
                { id: "llm", label: quotaEnabled ? "AI 服务与额度" : "AI 模型服务" },
                { id: "scopes", label: "空间成员与隐私边界" },
                { id: "dev", label: "开发者（Token / Webhook / MCP）" },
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
            {/* TAB 0: ACCOUNT & SECURITY */}
            {settingsTab === "account" && (
              <div className="flex flex-col gap-5">
                <div className="rounded-xl border border-[#E2E8F0] p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#0F172A]">基本资料与账号标识</span>
                    {user.email && (
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded px-2 py-0.5 text-[10px] font-medium ${
                            user.email_verified
                              ? "bg-[#ECFDF5] text-[#047857]"
                              : "bg-[#F1F5F9] text-[#64748B]"
                          }`}
                        >
                          {user.email_verified ? "邮箱已验证" : "邮箱未验证"}
                        </span>
                        {!user.email_verified && capabilities?.smtp_configured && (
                          <button
                            type="button"
                            disabled={resendingVerif}
                            onClick={async () => {
                              setResendingVerif(true);
                              try {
                                const res = await api.resendVerification(user.username);
                                pushToast({ message: res.message, tone: res.sent ? "success" : "info" });
                              } catch (err) {
                                const msg = err instanceof ApiProblemError ? err.detail : "发送失败";
                                pushToast({ message: msg, tone: "warn" });
                              } finally {
                                setResendingVerif(false);
                              }
                            }}
                            className="text-[11px] font-medium text-[#0E7490] hover:underline disabled:opacity-50"
                          >
                            {resendingVerif ? "发送中…" : "重发验证邮件"}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="text-[#475569]">
                      账号 ID（@handle）
                      <div className="relative mt-1">
                        <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 font-mono-num text-[#94A3B8]">
                          @
                        </span>
                        <input
                          type="text"
                          value={profileUsername}
                          onChange={(e) => setProfileUsername(e.target.value)}
                          className="cue-field w-full rounded-lg py-2 pl-6 pr-2.5 font-mono-num"
                        />
                      </div>
                    </label>
                    <label className="text-[#475569]">
                      显示昵称
                      <input
                        type="text"
                        value={profileDisplayName}
                        onChange={(e) => setProfileDisplayName(e.target.value)}
                        className="cue-field mt-1 w-full rounded-lg px-2.5 py-2"
                      />
                    </label>
                    <label className="text-[#475569]">
                      绑定邮箱（可用于登录）
                      <input
                        type="email"
                        value={profileEmail}
                        onChange={(e) => setProfileEmail(e.target.value)}
                        placeholder="未绑定邮箱"
                        className="cue-field mt-1 w-full rounded-lg px-2.5 py-2"
                      />
                    </label>
                  </div>
                  <div className="mt-3 flex justify-end">
                    <button
                      type="button"
                      disabled={savingProfile || !profileDisplayName.trim() || !profileUsername.trim()}
                      onClick={async () => {
                        setSavingProfile(true);
                        try {
                          await api.updateProfile({
                            username: profileUsername.trim(),
                            display_name: profileDisplayName.trim(),
                            email: profileEmail.trim(),
                            clear_email: !profileEmail.trim(),
                          });
                          pushToast({ message: "个人资料已更新", tone: "success" });
                          onChanged();
                        } catch (err) {
                          const msg = err instanceof ApiProblemError ? err.detail : "保存失败";
                          pushToast({ message: msg, tone: "warn" });
                        } finally {
                          setSavingProfile(false);
                        }
                      }}
                      className="rounded-lg bg-[#0F172A] px-4 py-1.5 font-medium text-white disabled:opacity-40"
                    >
                      保存资料
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-[#E2E8F0] p-4">
                  <div className="mb-3 flex items-center gap-1.5 font-semibold text-[#0F172A]">
                    <ShieldCheck className="h-4 w-4 text-[#0E7490]" />
                    <span>修改登录密码</span>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="text-[#475569]">
                      当前密码
                      <input
                        type="password"
                        value={currentPw}
                        onChange={(e) => setCurrentPw(e.target.value)}
                        className="cue-field mt-1 w-full rounded-lg px-2.5 py-2"
                      />
                    </label>
                    <label className="text-[#475569]">
                      新密码（至少 6 位）
                      <input
                        type="password"
                        value={newPw}
                        onChange={(e) => setNewPw(e.target.value)}
                        className="cue-field mt-1 w-full rounded-lg px-2.5 py-2"
                      />
                    </label>
                    <label className="text-[#475569]">
                      确认新密码
                      <input
                        type="password"
                        value={confirmNewPw}
                        onChange={(e) => setConfirmNewPw(e.target.value)}
                        className="cue-field mt-1 w-full rounded-lg px-2.5 py-2"
                      />
                    </label>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-[#475569]">
                      <input
                        type="checkbox"
                        checked={revokeOthers}
                        onChange={(e) => setRevokeOthers(e.target.checked)}
                        className="accent-[#0E7490]"
                      />
                      <span>改密后同时注销其他设备会话</span>
                    </label>
                    <button
                      type="button"
                      disabled={
                        changingPw ||
                        !currentPw ||
                        newPw.length < 6 ||
                        newPw !== confirmNewPw
                      }
                      onClick={async () => {
                        setChangingPw(true);
                        try {
                          const res = await api.changePassword({
                            current_password: currentPw,
                            new_password: newPw,
                            revoke_other_sessions: revokeOthers,
                          });
                          setCurrentPw("");
                          setNewPw("");
                          setConfirmNewPw("");
                          const list = await api.listSessions();
                          setSessions(list.items);
                          pushToast({
                            message:
                              res.revoked_other_sessions > 0
                                ? `密码已修改，并已注销 ${res.revoked_other_sessions} 个其他会话`
                                : "登录密码已更新",
                            tone: "success",
                          });
                        } catch (err) {
                          const msg = err instanceof ApiProblemError ? err.detail : "密码修改失败";
                          pushToast({ message: msg, tone: "warn" });
                        } finally {
                          setChangingPw(false);
                        }
                      }}
                      className="rounded-lg border border-[#E2E8F0] bg-white px-3.5 py-1.5 font-medium text-[#0F172A] hover:border-[#0E7490] disabled:opacity-40"
                    >
                      更新密码
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-[#E2E8F0] p-4">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#0F172A]">活跃登录会话 ({sessions.length})</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await api.logoutAll(true);
                          const list = await api.listSessions();
                          setSessions(list.items);
                          pushToast({
                            message: `已退出其他 ${res.revoked_sessions} 个设备会话`,
                            tone: "info",
                          });
                        }}
                        className="rounded-lg border border-[#E2E8F0] px-2.5 py-1 text-[11px] text-[#475569] hover:border-[#0F172A]"
                      >
                        退出其他设备
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await api.logoutAll(false).catch(() => {});
                          setStoredToken(null);
                          onOpenChange(false);
                          onChanged();
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1 text-[11px] font-medium text-[#DC2626]"
                      >
                        <LogOut className="h-3 w-3" />
                        退出所有设备
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {sessions.map((s) => (
                      <div
                        key={s.session_id}
                        className="flex items-center justify-between rounded-lg bg-[#F4F7FA] px-3 py-2"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono-num text-[11px] text-[#0F172A]">
                              {s.session_id}
                            </span>
                            {s.is_current && (
                              <span className="rounded bg-[#ECFDF5] px-1.5 py-0.5 text-[10px] font-medium text-[#047857]">
                                当前设备
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-[10px] text-[#64748B]">
                            登录于 {new Date(s.created_at).toLocaleString("zh-CN")} · 过期{" "}
                            {new Date(s.expires_at).toLocaleDateString("zh-CN")}
                          </div>
                        </div>
                        {!s.is_current && (
                          <button
                            type="button"
                            onClick={async () => {
                              await api.revokeSession(s.session_id);
                              const list = await api.listSessions();
                              setSessions(list.items);
                            }}
                            className="text-[11px] text-[#DC2626] hover:underline"
                          >
                            注销
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 1: PREFS */}
            {settingsTab === "prefs" && (
              <div className="flex flex-col gap-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="text-[#475569]">
                    默认作息节奏
                    <CueSelect
                      ariaLabel="默认作息节奏"
                      className="mt-1 w-full"
                      value={preset}
                      onValueChange={(v) => {
                        setPreset(v);
                        if (v === "STANDARD_9_18") {
                          setWorkStart("09:00");
                          setWorkEnd("18:00");
                        } else if (v === "DEV_10_20") {
                          setWorkStart("10:00");
                          setWorkEnd("20:00");
                        }
                      }}
                      options={[
                        { value: "STANDARD_9_18", label: "朝九晚六（09:00–18:00）" },
                        { value: "DEV_10_20", label: "弹性研发（10:00–20:00）" },
                        { value: "CUSTOM", label: "自定义起止时间" },
                      ]}
                    />
                  </label>
                  <label className="text-[#475569]">
                    本地时区
                    <CueSelect
                      ariaLabel="本地时区"
                      className="mt-1 w-full"
                      value={timezone}
                      onValueChange={setTimezone}
                      options={IANA_TIMEZONE_OPTIONS.map((tz) => ({ value: tz, label: tz }))}
                    />
                  </label>
                  <label className="text-[#475569]">
                    工作开始
                    <input
                      type="time"
                      value={workStart}
                      onChange={(e) => {
                        setPreset("CUSTOM");
                        setWorkStart(e.target.value);
                      }}
                      className="cue-field font-mono-num mt-1 w-full rounded-lg px-2.5 py-2"
                    />
                  </label>
                  <label className="text-[#475569]">
                    工作结束
                    <input
                      type="time"
                      value={workEnd}
                      onChange={(e) => {
                        setPreset("CUSTOM");
                        setWorkEnd(e.target.value);
                      }}
                      className="cue-field font-mono-num mt-1 w-full rounded-lg px-2.5 py-2"
                    />
                  </label>
                  <label className="text-[#475569]">
                    免打扰开始（选填）
                    <input
                      type="time"
                      value={quietStart}
                      onChange={(e) => setQuietStart(e.target.value)}
                      className="cue-field font-mono-num mt-1 w-full rounded-lg px-2.5 py-2"
                    />
                  </label>
                  <label className="text-[#475569]">
                    免打扰结束（选填）
                    <input
                      type="time"
                      value={quietEnd}
                      onChange={(e) => setQuietEnd(e.target.value)}
                      className="cue-field font-mono-num mt-1 w-full rounded-lg px-2.5 py-2"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="text-[#475569]">
                    连环催促冷却窗口（分钟）
                    <input
                      type="number"
                      min={0}
                      max={1440}
                      value={cooldown}
                      onChange={(e) => setCooldown(Number(e.target.value) || 0)}
                      className="cue-field font-mono-num mt-1 w-full rounded-lg px-2.5 py-2"
                    />
                  </label>
                  <label className="text-[#475569]">
                    到期前提醒提前量
                    <CueSelect
                      ariaLabel="到期前提醒提前量"
                      className="mt-1 w-full"
                      value={String(dueSoonMinutes)}
                      onValueChange={(v) => setDueSoonMinutes(Number(v))}
                      options={[
                        { value: "0", label: "关闭到期前提醒" },
                        { value: "15", label: "到期前 15 分钟" },
                        { value: "30", label: "到期前 30 分钟" },
                        { value: "60", label: "到期前 1 小时" },
                        { value: "120", label: "到期前 2 小时" },
                        { value: "240", label: "到期前 4 小时" },
                      ]}
                    />
                  </label>
                </div>

                {/* System / OS Desktop Notification Card */}
                <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {desktopEnabled && desktopPerm === "granted" ? (
                        <Bell className="h-4 w-4 text-[#0E7490]" />
                      ) : (
                        <BellOff className="h-4 w-4 text-[#64748B]" />
                      )}
                      <div>
                        <div className="font-semibold text-[#0F172A]">系统桌面消息框提醒</div>
                        <div className="mt-0.5 text-[11px] text-[#64748B]">
                          日程临近截止或前置任务就绪时，调用系统/浏览器消息框推送提醒（遵循免打扰时段）。
                        </div>
                      </div>
                    </div>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                        desktopPerm === "unsupported"
                          ? "bg-[#F1F5F9] text-[#64748B]"
                          : desktopPerm === "denied"
                            ? "bg-[#FEF2F2] text-[#DC2626]"
                            : desktopEnabled && desktopPerm === "granted"
                              ? "bg-[#ECFDF5] text-[#047857]"
                              : "bg-[#F1F5F9] text-[#475569]"
                      }`}
                    >
                      {desktopPerm === "unsupported"
                        ? "当前环境不支持"
                        : desktopPerm === "denied"
                          ? "浏览器已拦截权限"
                          : desktopEnabled && desktopPerm === "granted"
                            ? "已开启系统弹窗"
                            : "未开启"}
                    </span>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {isDesktopNotificationSupported() && (
                      <button
                        type="button"
                        onClick={async () => {
                          if (desktopEnabled && desktopPerm === "granted") {
                            setDesktopNotificationEnabled(false);
                            setDesktopEnabled(false);
                            pushToast({ message: "已关闭桌面系统消息框提醒", tone: "info" });
                            return;
                          }
                          const perm = await requestDesktopNotificationPermission();
                          setDesktopPerm(perm);
                          if (perm === "granted") {
                            setDesktopNotificationEnabled(true);
                            setDesktopEnabled(true);
                            pushToast({ message: "已开启桌面系统消息框提醒", tone: "success" });
                          } else if (perm === "denied") {
                            pushToast({
                              message: "浏览器已阻止通知权限，请在地址栏右侧站点设置中手动允许通知。",
                              tone: "warn",
                            });
                          }
                        }}
                        className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-[11px] font-medium text-[#0F172A] hover:border-[#0E7490]"
                      >
                        {desktopEnabled && desktopPerm === "granted"
                          ? "关闭桌面弹窗"
                          : "授权并开启系统弹窗"}
                      </button>
                    )}

                    {desktopEnabled && desktopPerm === "granted" && (
                      <button
                        type="button"
                        onClick={() => {
                          const sent = showDesktopNotification({
                            title: "OnCue 日程提醒测试",
                            body: "到期前与前置就绪提醒将通过此系统消息框通知您。",
                          });
                          if (sent) {
                            pushToast({ message: "已发送测试系统通知", tone: "success" });
                          } else {
                            pushToast({ message: "系统通知未能弹出，请检查系统勿扰模式", tone: "warn" });
                          }
                        }}
                        className="rounded-lg bg-[#0E7490] px-3 py-1.5 text-[11px] font-medium text-white hover:bg-[#155E75]"
                      >
                        发送测试通知
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={async () => {
                      await api.patchPreferences({
                        work_preset: preset,
                        work_start_min: timeToMins(workStart) ?? 540,
                        work_end_min: timeToMins(workEnd) ?? 1080,
                        timezone,
                        quiet_start_min: timeToMins(quietStart),
                        quiet_end_min: timeToMins(quietEnd),
                        clear_quiet_hours: !quietStart && !quietEnd,
                        cooldown_minutes: cooldown,
                        due_soon_minutes: dueSoonMinutes,
                      });
                      pushToast({ message: "偏好设置已保存", tone: "success" });
                      onChanged();
                    }}
                    className="rounded-lg bg-[#0F172A] px-4 py-2 font-medium text-white hover:bg-[#1E293B]"
                  >
                    保存偏好
                  </button>
                </div>
              </div>
            )}

            {/* TAB 2: MANAGED AI SERVICE & OPTIONAL DEVELOPER BYOK */}
            {settingsTab === "llm" && (() => {
              const quota = aiQuota;
              const tier: PlanTier = quota?.plan_tier ?? user.plan_tier ?? "free";
              const dailyLimit = quota?.daily_limit ?? null;
              const usedToday = quota?.used_today ?? 0;
              const pct =
                dailyLimit && dailyLimit > 0
                  ? Math.min(100, Math.round((usedToday / dailyLimit) * 100))
                  : 0;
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
                            {quotaEnabled ? "官方托管 AI 编排服务" : "AI 智能编排服务"}
                          </div>
                          <div className="text-[11px] text-[#64748B]">
                            由服务端统一调用大模型解析与协商，密钥与模型路由不暴露至浏览器前端。
                          </div>
                        </div>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                          llmConfigured
                            ? "bg-[#ECFDF5] text-[#047857]"
                            : "bg-[#FFFBEB] text-[#B45309]"
                        }`}
                      >
                        {llmConfigured
                          ? llmSource === "user_byok"
                            ? "已就绪 · 开发者覆盖"
                            : quotaEnabled
                              ? "已就绪 · 官方托管"
                              : "已就绪 · 服务端托管"
                          : "站点尚未配置模型"}
                      </span>
                    </div>

                    {quotaEnabled ? (
                      <div className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-[#E2E8F0] bg-white p-3.5 sm:grid-cols-2">
                        <div>
                          <div className="text-[11px] text-[#64748B]">当前方案</div>
                          <div className="mt-1 flex items-center gap-2">
                            <span className="text-sm font-semibold text-[#0F172A]">
                              {PLAN_LABELS[tier]}
                            </span>
                            {quota?.unlimited_reason === "admin" && (
                              <span className="rounded bg-[#ECFEFF] px-1.5 py-0.5 text-[10px] font-medium text-[#0E7490]">
                                管理员无限制
                              </span>
                            )}
                            {quota?.unlimited_reason === "user_byok" && (
                              <span className="rounded bg-[#ECFEFF] px-1.5 py-0.5 text-[10px] font-medium text-[#0E7490]">
                                使用个人 API Key
                              </span>
                            )}
                          </div>
                        </div>

                        <div>
                          <div className="text-[11px] text-[#64748B]">今日 AI 智能拆解与协商额度</div>
                          {dailyLimit !== null ? (
                            <div className="mt-1">
                              <div className="flex items-center justify-between font-mono-num text-[11px] font-medium text-[#0F172A]">
                                <span>
                                  已用 {usedToday} / {dailyLimit} 次
                                </span>
                                <span className="text-[#0E7490]">
                                  剩余 {quota?.remaining_today ?? Math.max(0, dailyLimit - usedToday)} 次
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
                              无每日调用次数限制
                            </div>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-[#E2E8F0] bg-white p-3.5 sm:grid-cols-2">
                        <div>
                          <div className="text-[11px] text-[#64748B]">服务运行模式</div>
                          <div className="mt-1 text-xs font-semibold text-[#0F172A]">
                            {llmSource === "user_byok"
                              ? "个人自定义模型（BYOK）"
                              : llmConfigured
                                ? "服务端统一 AI 服务"
                                : "等待管理员配置模型"}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[#64748B]">调用限制</div>
                          <div className="mt-1 text-xs font-medium text-[#047857]">
                            开源自托管模式 · 无每日调用次数限制
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B]">
                      <span>
                        {quotaEnabled
                          ? "网页版默认由官方服务提供稳定额度；付费专业版与团队扩额通道将在后续云端版中提供自助开通。确定性“快速直建”不消耗任何额度。"
                          : "小团队自托管默认不限制每日 AI 调用次数；简单确定性条目也可直接使用「快速直建」即时入表。"}
                      </span>
                      {user.is_instance_admin && onOpenAdmin && (
                        <button
                          type="button"
                          onClick={() => {
                            onOpenChange(false);
                            onOpenAdmin();
                          }}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#A5F3FC] bg-white px-2.5 py-1 font-medium text-[#0E7490] hover:bg-[#ECFEFF]"
                        >
                          <span>
                            {quotaEnabled ? "去系统后台配置官方模型与额度" : "去系统后台配置 AI 模型"}
                          </span>
                          <ExternalLink className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {llmAllowByok && (
                    <div className="flex flex-col gap-3 rounded-xl border border-[#E2E8F0] bg-white p-4">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="font-semibold text-[#0F172A]">
                            开发者高级选项 · 自定义个人 API (BYOK)
                          </div>
                          <div className="mt-0.5 text-[11px] text-[#64748B]">
                            当前实例已允许开发者/桌面客户端覆盖个人模型配置。留空或清除后将回落至官方托管服务。
                          </div>
                        </div>
                        {llmSource === "user_byok" && (
                          <button
                            type="button"
                            onClick={async () => {
                              await api.deleteLLMConfig();
                              setBaseUrl("");
                              setModelName("");
                              setPlanningModel("");
                              setNegModel("");
                              setHasKey(false);
                              setApiKey("");
                              setLlmSource("managed_official");
                              pushToast({ message: "已清除个人覆盖，恢复使用官方托管模型", tone: "info" });
                              onChanged();
                            }}
                            className="rounded border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1 text-[11px] font-medium text-[#DC2626]"
                          >
                            恢复官方默认
                          </button>
                        )}
                      </div>

                      <label className="text-[#475569]">
                        Base URL
                        <input
                          type="url"
                          value={baseUrl}
                          onChange={(e) => setBaseUrl(e.target.value)}
                          placeholder="https://api.openai.com/v1"
                          className="cue-field font-mono-num mt-1 w-full rounded-lg px-3 py-2"
                        />
                      </label>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <label className="text-[#475569]">
                          默认模型（提取与日常解析）
                          <input
                            type="text"
                            value={modelName}
                            onChange={(e) => setModelName(e.target.value)}
                            placeholder="gpt-4o-mini / deepseek-chat"
                            className="cue-field font-mono-num mt-1 w-full rounded-lg px-3 py-2"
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
                          <input
                            type="text"
                            value={planningModel}
                            onChange={(e) => setPlanningModel(e.target.value)}
                            placeholder="留空则跟随默认模型"
                            className="cue-field font-mono-num mt-1 w-full rounded-lg px-3 py-2"
                          />
                        </label>
                        <label className="text-[#475569]">
                          跨组协商模型（可选）
                          <input
                            type="text"
                            value={negModel}
                            onChange={(e) => setNegModel(e.target.value)}
                            placeholder="留空则跟随默认模型"
                            className="cue-field font-mono-num mt-1 w-full rounded-lg px-3 py-2"
                          />
                        </label>
                      </div>

                      {llmTestResult && (
                        <div
                          className={`rounded-lg px-3 py-2 ${
                            llmTestResult.ok
                              ? "bg-[#ECFDF5] text-[#047857]"
                              : "bg-[#FEF2F2] text-[#DC2626]"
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
                              const res = await api.testLLMConfig();
                              setLlmTestResult({
                                ok: true,
                                msg: `连接成功 (${res.model}, ${res.latency_ms} ms)：${res.preview}`,
                              });
                            } catch (err) {
                              const msg =
                                err instanceof ApiProblemError ? err.detail : "连通性验证失败";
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
                            await api.putLLMConfig({
                              base_url: baseUrl.trim(),
                              model: modelName.trim(),
                              api_key: apiKey.trim(),
                              planning_model: planningModel.trim() || undefined,
                              negotiation_model: negModel.trim() || undefined,
                            });
                            setHasKey(true);
                            setApiKey("");
                            setLlmSource("user_byok");
                            setLlmConfigured(true);
                            pushToast({ message: "开发者模型配置已更新", tone: "success" });
                            onChanged();
                          }}
                          className="rounded-lg bg-[#0F172A] px-4 py-2 font-medium text-white disabled:opacity-40"
                        >
                          保存个人覆盖
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* TAB 3: SCOPES & MEMBERS */}
            {settingsTab === "scopes" && activeScope && (
              <div className="flex flex-col gap-5">
                <div className="flex items-center justify-between gap-2">
                  <CueSelect
                    ariaLabel="选择管理的工作区"
                    variant="subtle"
                    value={activeScope.scope_id}
                    onValueChange={(val) => {
                      setSelectedScopeId(val);
                      setGeneratedInvite(null);
                      setCreatedBridgeSecret(null);
                    }}
                    options={scopes.map((s) => ({
                      value: s.scope_id,
                      label: s.effective_tier === "PERSONAL" ? "个人私有空间" : s.name,
                      dotColor: s.accent_color || "#0E7490",
                    }))}
                    className="min-w-[180px]"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const inv = await api.createInvite(activeScope.scope_id);
                      const link = `${publicBaseUrl}/?invite=${inv.invite_code}`;
                      setGeneratedInvite(link);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    生成成员邀请链接
                  </button>
                </div>

                {generatedInvite && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[#A5F3FC] bg-[#ECFEFF]/75 px-3 py-2">
                    <span className="truncate font-mono-num text-[11px] text-[#0E7490]">
                      {generatedInvite}
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText(generatedInvite, "邀请链接")}
                      className="inline-flex shrink-0 items-center gap-1 rounded bg-white px-2 py-1 text-[11px] font-medium text-[#0F172A]"
                    >
                      <Copy className="h-3 w-3" />
                      复制
                    </button>
                  </div>
                )}

                <div>
                  <div className="mb-2 font-semibold text-[#0F172A]">
                    成员名录（可搜索账号直接拉入，或先添加待认领席位）
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {activeMembers.map((m) => (
                      <div
                        key={m.user_id}
                        className="flex items-center justify-between rounded-lg border border-[#E2E8F0] px-3 py-2"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-[#0F172A]">{m.display_name}</span>
                          {m.username && (
                            <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 font-mono-num text-[10px] text-[#475569]">
                              @{m.username}
                            </span>
                          )}
                          {m.unique_aliases.length > 0 && (
                            <span className="text-[11px] text-[#64748B]">
                              别名：{m.unique_aliases.join("、")}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] ${
                              m.status === "SHADOW"
                                ? "bg-[#FEF3C7] text-[#92400E]"
                                : "bg-[#ECFDF5] text-[#047857]"
                            }`}
                          >
                            {m.status === "SHADOW" ? "待认领席位" : "已激活"}
                          </span>
                          {m.status === "SHADOW" && (
                            <button
                              type="button"
                              onClick={async () => {
                                const inv = await api.createInvite(activeScope.scope_id, m.user_id);
                                setGeneratedInvite(
                                  `${publicBaseUrl}/?invite=${inv.invite_code}`
                                );
                              }}
                              className="text-[11px] text-[#0E7490] hover:underline"
                            >
                              生成专属认领链接
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {activeScope.effective_tier !== "PERSONAL" && (
                    <div className="mt-4 rounded-xl border border-[#E2E8F0] bg-[#F4F7FA] p-3">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#0F172A]">搜索已注册账号并直接拉入团队</span>
                        {activeMembers.some((m) => m.status === "SHADOW") && (
                          <CueSelect
                            ariaLabel="可选替换待认领席位"
                            size="sm"
                            value={claimShadowId}
                            onValueChange={setClaimShadowId}
                            options={[
                              { value: "", label: "直接作为新成员加入" },
                              ...activeMembers
                                .filter((m) => m.status === "SHADOW")
                                .map((sh) => ({
                                  value: sh.user_id,
                                  label: `接管待认领席位「${sh.display_name}」`,
                                })),
                            ]}
                            align="end"
                          />
                        )}
                      </div>
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8]" />
                        <input
                          type="text"
                          value={memberSearchQ}
                          onChange={(e) => setMemberSearchQ(e.target.value)}
                          placeholder="输入 @账号ID、昵称或完整绑定邮箱搜索…"
                          className="cue-field w-full rounded-lg py-1.5 pl-8 pr-3 text-xs"
                        />
                      </div>
                      {memberSearchQ.trim() && (
                        <div className="mt-2 flex flex-col gap-1.5">
                          {searchingUsers ? (
                            <div className="py-2 text-center text-[11px] text-[#94A3B8]">检索中…</div>
                          ) : memberSearchResults.length === 0 ? (
                            <div className="py-2 text-center text-[11px] text-[#94A3B8]">
                              未找到匹配的已注册账号
                            </div>
                          ) : (
                            memberSearchResults.map((u) => (
                              <div
                                key={u.username}
                                className="flex items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-medium text-[#0F172A]">{u.display_name}</span>
                                    <span className="font-mono-num text-[11px] text-[#0E7490]">
                                      @{u.username}
                                    </span>
                                  </div>
                                  {u.email_masked && (
                                    <div className="font-mono-num text-[10px] text-[#64748B]">
                                      {u.email_masked}
                                    </div>
                                  )}
                                </div>
                                {u.already_in_scope ? (
                                  <span className="rounded bg-[#ECFDF5] px-2 py-0.5 text-[10px] font-medium text-[#047857]">
                                    已在团队
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={addingUsername === u.username}
                                    onClick={async () => {
                                      setAddingUsername(u.username);
                                      try {
                                        const res = await api.addRegisteredMember(activeScope.scope_id, {
                                          target_username: u.username,
                                          claim_shadow_user_id: claimShadowId || null,
                                        });
                                        pushToast({
                                          message:
                                            res.reclaimed_tasks > 0
                                              ? `已将「${u.display_name}」拉入团队并接管 ${res.reclaimed_tasks} 项任务`
                                              : `已将「${u.display_name}」拉入团队`,
                                          tone: "success",
                                        });
                                        setMemberSearchQ("");
                                        setMemberSearchResults([]);
                                        setClaimShadowId("");
                                        onChanged();
                                      } catch (err) {
                                        const msg = err instanceof ApiProblemError ? err.detail : "拉入失败";
                                        pushToast({ message: msg, tone: "warn" });
                                      } finally {
                                        setAddingUsername(null);
                                      }
                                    }}
                                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#0E7490] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#155E75] disabled:opacity-50"
                                  >
                                    <UserPlus className="h-3 w-3" />
                                    拉入团队
                                  </button>
                                )}
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="mt-2.5 flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={shadowName}
                      onChange={(e) => setShadowName(e.target.value)}
                      placeholder="新成员名称"
                      className="cue-field flex-1 min-w-[120px] rounded-lg px-2.5 py-1.5"
                    />
                    <input
                      type="text"
                      value={shadowAliases}
                      onChange={(e) => setShadowAliases(e.target.value)}
                      placeholder="别名（逗号分隔，选填）"
                      className="cue-field flex-1 min-w-[140px] rounded-lg px-2.5 py-1.5"
                    />
                    <button
                      type="button"
                      disabled={!shadowName.trim()}
                      onClick={async () => {
                        await api.addShadowMember(activeScope.scope_id, {
                          display_name: shadowName.trim(),
                          unique_aliases: shadowAliases
                            .split(/[,，]/)
                            .map((x) => x.trim())
                            .filter(Boolean),
                        });
                        setShadowName("");
                        setShadowAliases("");
                        pushToast({ message: "已添加待认领成员", tone: "success" });
                        onChanged();
                      }}
                      className="rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white disabled:opacity-40"
                    >
                      添加成员席位
                    </button>
                  </div>
                </div>

                {/* 隐私层级 ScopeLink + FederationBridge */}
                {scopes.length > 1 && (
                  <div className="border-t border-[#E2E8F0] pt-4">
                    <div className="mb-2 font-semibold text-[#0F172A]">
                      跨空间可见度分级（ScopeLink）
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[#64748B]">对目标空间</span>
                      <CueSelect
                        ariaLabel="目标关联空间"
                        size="sm"
                        value={linkTargetScope}
                        onValueChange={setLinkTargetScope}
                        placeholder="选择空间…"
                        options={scopes
                          .filter((s) => s.scope_id !== activeScope.scope_id)
                          .map((s) => ({
                            value: s.scope_id,
                            label: s.name,
                            dotColor: s.accent_color || "#0E7490",
                          }))}
                      />
                      <CueSelect
                        ariaLabel="隐私分级"
                        size="sm"
                        value={linkTier}
                        onValueChange={setLinkTier}
                        options={[
                          { value: "SHARED", label: "共享详情（同级团队）" },
                          { value: "SCOPED", label: "仅交换空闲窗口（隔离层）" },
                          { value: "FEDERATED", label: "外部桥接（脱敏里程碑）" },
                        ]}
                      />
                      <button
                        type="button"
                        disabled={!linkTargetScope}
                        onClick={async () => {
                          await api.setScopeLink(activeScope.scope_id, linkTargetScope, linkTier);
                          pushToast({ message: "跨空间隐私规则已更新", tone: "success" });
                          onChanged();
                        }}
                        className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 font-medium hover:border-[#0E7490]"
                      >
                        应用规则
                      </button>
                    </div>
                  </div>
                )}

                <div className="border-t border-[#E2E8F0] pt-4">
                  <div className="mb-2 font-semibold text-[#0F172A]">
                    外部协作者契约桥接（Federation Bridge）
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={bridgeTitle}
                      onChange={(e) => setBridgeTitle(e.target.value)}
                      placeholder="例如：外包设计团队 - 视觉终稿交付桥接"
                      className="cue-field flex-1 rounded-lg px-2.5 py-1.5"
                    />
                    <button
                      type="button"
                      disabled={!bridgeTitle.trim()}
                      onClick={async () => {
                        const res = await api.createBridge(activeScope.scope_id, {
                          contract_title: bridgeTitle.trim(),
                        });
                        setCreatedBridgeSecret(
                          `Bridge ID: ${res.bridge.bridge_id} | Token: ${res.bridge_token}`
                        );
                        setBridgeTitle("");
                      }}
                      className="rounded-lg border border-[#E2E8F0] px-3 py-1.5 font-medium hover:border-[#0E7490]"
                    >
                      签发外部桥接令牌
                    </button>
                  </div>
                  {createdBridgeSecret && (
                    <div className="mt-2 rounded-lg bg-[#ECFDF5] px-3 py-2 font-mono-num text-[11px] text-[#047857]">
                      请立即保存（仅展示一次）：{createdBridgeSecret}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 4: DEVELOPER API, WEBHOOKS, ICS, MCP */}
            {settingsTab === "dev" && (
              <div className="flex flex-col gap-5">
                {/* PAT / Bot Tokens */}
                <div>
                  <div className="mb-2 font-semibold text-[#0F172A]">
                    个人访问令牌与机器人凭据（PAT / Bot Token）
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <CueSelect
                      ariaLabel="令牌类型"
                      size="sm"
                      value={newTokenType}
                      onValueChange={setNewTokenType}
                      options={[
                        { value: "pat", label: "个人 PAT" },
                        { value: "bot", label: "Webhook / IM Bot" },
                      ]}
                    />
                    <input
                      type="text"
                      value={newTokenName}
                      onChange={(e) => setNewTokenName(e.target.value)}
                      placeholder="用途名称，如 CLI / 飞书同步器"
                      className="cue-field flex-1 rounded-lg px-2.5 py-1.5"
                    />
                    <button
                      type="button"
                      disabled={!newTokenName.trim()}
                      onClick={async () => {
                        const res = await api.createToken({
                          token_type: newTokenType,
                          name: newTokenName.trim(),
                          permissions: [
                            "tasks:read",
                            "tasks:write",
                            "schedule:read",
                            "facts:read",
                            "facts:write",
                            "ingest:run",
                          ],
                        });
                        setRevealedToken(res.token);
                        setNewTokenName("");
                        const list = await api.listTokens();
                        setTokens(list.items);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white disabled:opacity-40"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      签发令牌
                    </button>
                  </div>

                  {revealedToken && (
                    <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-[#10B981]/40 bg-[#ECFDF5] px-3 py-2">
                      <span className="truncate font-mono-num text-[11px] text-[#047857]">
                        {revealedToken}
                      </span>
                      <button
                        type="button"
                        onClick={() => void copyText(revealedToken, "访问令牌")}
                        className="shrink-0 rounded bg-white px-2 py-0.5 text-[11px] font-medium text-[#0F172A]"
                      >
                        复制（仅展示一次）
                      </button>
                    </div>
                  )}

                  {tokens.length > 0 && (
                    <div className="mt-2 flex flex-col gap-1">
                      {tokens.map((t) => (
                        <div
                          key={t.token_id}
                          className="flex items-center justify-between rounded-lg border border-[#E2E8F0] px-3 py-1.5"
                        >
                          <div>
                            <span className="font-medium text-[#0F172A]">{t.name}</span>
                            <span className="ml-2 font-mono-num text-[11px] text-[#64748B]">
                              {t.token_prefix}… · {t.token_type.toUpperCase()}
                            </span>
                          </div>
                          {t.revoked_at ? (
                            <span className="text-[11px] text-[#94A3B8]">已吊销</span>
                          ) : (
                            <button
                              type="button"
                              onClick={async () => {
                                await api.revokeToken(t.token_id);
                                const list = await api.listTokens();
                                setTokens(list.items);
                              }}
                              className="text-[11px] text-[#DC2626] hover:underline"
                            >
                              吊销
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Webhooks */}
                <div className="border-t border-[#E2E8F0] pt-4">
                  <div className="mb-2 flex items-center gap-1.5 font-semibold text-[#0F172A]">
                    <Webhook className="h-3.5 w-3.5" />
                    <span>出站 Webhook 订阅（HMAC-SHA256 签名）</span>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="url"
                      value={webhookUrl}
                      onChange={(e) => setWebhookUrl(e.target.value)}
                      placeholder="https://your-service.example.com/hooks/oncue"
                      className="cue-field font-mono-num flex-1 rounded-lg px-2.5 py-1.5"
                    />
                    <button
                      type="button"
                      disabled={!webhookUrl.trim()}
                      onClick={async () => {
                        const res = await api.createWebhook({
                          url: webhookUrl.trim(),
                          events: ["*"],
                        });
                        setRevealedWebhookSecret(res.secret);
                        setWebhookUrl("");
                        const list = await api.listWebhooks();
                        setWebhooks(list.items);
                      }}
                      className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 font-medium hover:border-[#0E7490]"
                    >
                      添加订阅
                    </button>
                  </div>
                  {revealedWebhookSecret && (
                    <div className="mt-2 rounded-lg bg-[#FFFBEB] px-3 py-2 font-mono-num text-[11px] text-[#92400E]">
                      签名密钥：{revealedWebhookSecret}
                    </div>
                  )}
                  {webhooks.length > 0 && (
                    <div className="mt-2 flex flex-col gap-1">
                      {webhooks.map((w) => (
                        <div
                          key={w.webhook_id}
                          className="flex items-center justify-between rounded-lg border border-[#E2E8F0] px-3 py-1.5"
                        >
                          <span className="truncate font-mono-num text-[11px] text-[#0F172A]">
                            {w.url}
                          </span>
                          <button
                            type="button"
                            onClick={async () => {
                              await api.deleteWebhook(w.webhook_id);
                              const list = await api.listWebhooks();
                              setWebhooks(list.items);
                            }}
                            className="text-[#94A3B8] hover:text-[#DC2626]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* ICS & MCP */}
                <div className="grid grid-cols-1 gap-3 border-t border-[#E2E8F0] pt-4 sm:grid-cols-2">
                  <div className="rounded-xl border border-[#E2E8F0] bg-[#F4F7FA] p-3">
                    <div className="font-semibold text-[#0F172A]">日历订阅（.ics）</div>
                    <p className="mt-1 text-[11px] text-[#64748B]">
                      可订阅到 Apple 日历 / Outlook / Google 日历。
                    </p>
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void copyText(
                            `${publicBaseUrl}/api/v1/me/calendar.ics?privacy=full`,
                            "完整日程订阅地址"
                          )
                        }
                        className="inline-flex items-center gap-1 rounded bg-white px-2 py-1 text-[11px] font-medium text-[#0F172A]"
                      >
                        <Check className="h-3 w-3 text-[#10B981]" />
                        完整标题地址
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void copyText(
                            `${publicBaseUrl}/api/v1/me/calendar.ics?privacy=busy_only`,
                            "仅忙闲订阅地址"
                          )
                        }
                        className="rounded bg-white px-2 py-1 text-[11px] font-medium text-[#475569]"
                      >
                        脱敏忙闲地址
                      </button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-[#E2E8F0] bg-[#F4F7FA] p-3">
                    <div className="font-semibold text-[#0F172A]">MCP 客户端接入</div>
                    <p className="mt-1 text-[11px] text-[#64748B]">
                      让桌面 AI 助手直接读写你的 OnCue 日程与待办。
                    </p>
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(
                          JSON.stringify(
                            {
                              mcpServers: {
                                oncue: {
                                  command: "python",
                                  args: ["-m", "oncue", "mcp"],
                                },
                              },
                            },
                            null,
                            2
                          ),
                          "MCP 配置片段"
                        )
                      }
                      className="mt-2 inline-flex items-center gap-1 rounded bg-white px-2.5 py-1 text-[11px] font-medium text-[#0F172A]"
                    >
                      <Copy className="h-3 w-3" />
                      复制 MCP JSON
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
