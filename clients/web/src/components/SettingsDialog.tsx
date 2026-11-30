import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, Copy, Link2, LogOut, Plus, Search, ShieldCheck, Trash2, UserPlus, Webhook, X } from "lucide-react";
import { api, ApiProblemError, setStoredToken } from "../lib/api";
import type { AuthSessionInfo, Capabilities, DirectoryUser, Scope, ScopeMember, ScopeTier, User } from "../lib/types";
import { useUIStore } from "../store/uiStore";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: User;
  scopes: Scope[];
  membersByScope: Record<string, ScopeMember[]>;
  capabilities: Capabilities | undefined;
  onChanged: () => void;
}

const TIMEZONE_OPTIONS = [
  "Asia/Shanghai",
  "UTC",
  "America/Los_Angeles",
  "America/New_York",
  "Europe/London",
  "Asia/Tokyo",
];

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
  capabilities: _capabilities,
  onChanged,
}: SettingsDialogProps) {
  const { settingsTab, openSettings, pushToast } = useUIStore();

  // Tab 0: Account & Security
  const [profileUsername, setProfileUsername] = useState(user.username);
  const [profileDisplayName, setProfileDisplayName] = useState(user.display_name);
  const [profileEmail, setProfileEmail] = useState(user.email || "");
  const [savingProfile, setSavingProfile] = useState(false);
  const [verifCode, setVerifCode] = useState("");
  const [resendingVerif, setResendingVerif] = useState(false);
  const [verifyingCode, setVerifyingCode] = useState(false);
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

  // Tab 2: LLM Config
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
  }, [open, user.display_name, user.email, user.preferences]);

  useEffect(() => {
    if (!open) return;
    if (settingsTab === "account") {
      api.listSessions().then((r) => setSessions(r.items)).catch(() => {});
    } else if (settingsTab === "llm") {
      api.getLLMConfig()
        .then((cfg) => {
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
  }, [open, settingsTab]);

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

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/20 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-[94vw] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[#EAEAEF] bg-white shadow-2xl">
          <div className="flex items-center justify-between border-b border-[#EAEAEF] px-5 py-3.5">
            <Dialog.Title className="text-sm font-semibold text-[#18181B]">
              偏好设置与开放能力
            </Dialog.Title>
            <Dialog.Close className="rounded-lg p-1 text-[#71717A] hover:bg-[#F4F4F5]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>

          <div className="flex flex-wrap border-b border-[#EAEAEF] bg-[#F7F7F8] px-4 text-xs font-medium">
            {(
              [
                { id: "account", label: "账号与安全" },
                { id: "prefs", label: "工作节奏与偏好" },
                { id: "llm", label: "AI 模型配置" },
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
                    ? "border-[#4F46E5] text-[#18181B]"
                    : "border-transparent text-[#71717A] hover:text-[#18181B]"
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
                <div className="rounded-xl border border-[#EAEAEF] p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#18181B]">基本资料与账号标识</span>
                    {user.email && (
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-medium ${
                          user.email_verified
                            ? "bg-[#ECFDF5] text-[#047857]"
                            : "bg-[#FFFBEB] text-[#B45309]"
                        }`}
                      >
                        {user.email_verified ? "邮箱已验证" : "邮箱未验证"}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="text-[#52525B]">
                      账号 ID（@handle）
                      <div className="relative mt-1">
                        <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 font-mono-num text-[#A1A1AA]">
                          @
                        </span>
                        <input
                          type="text"
                          value={profileUsername}
                          onChange={(e) => setProfileUsername(e.target.value)}
                          className="w-full rounded-lg border border-[#EAEAEF] py-2 pl-6 pr-2.5 font-mono-num text-[#18181B]"
                        />
                      </div>
                    </label>
                    <label className="text-[#52525B]">
                      显示昵称
                      <input
                        type="text"
                        value={profileDisplayName}
                        onChange={(e) => setProfileDisplayName(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-2.5 py-2 text-[#18181B]"
                      />
                    </label>
                    <label className="text-[#52525B]">
                      绑定邮箱（可用于登录）
                      <input
                        type="email"
                        value={profileEmail}
                        onChange={(e) => setProfileEmail(e.target.value)}
                        placeholder="未绑定邮箱"
                        className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-2.5 py-2 text-[#18181B]"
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
                      className="rounded-lg bg-[#18181B] px-4 py-1.5 font-medium text-white disabled:opacity-40"
                    >
                      保存资料
                    </button>
                  </div>
                  {user.email && !user.email_verified && (
                    <div className="mt-3 rounded-lg border border-[#FDE68A] bg-[#FFFBEB]/70 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#92400E]">
                        <span>绑定邮箱「{user.email}」尚未验证。</span>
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
                          className="rounded-md bg-white px-2.5 py-1 font-medium text-[#92400E] shadow-2xs hover:bg-[#FEF3C7] disabled:opacity-50"
                        >
                          {resendingVerif ? "处理中…" : "发送验证邮件"}
                        </button>
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        <input
                          type="text"
                          value={verifCode}
                          onChange={(e) => setVerifCode(e.target.value)}
                          placeholder="或粘贴验证令牌（oc_evf_...）"
                          className="min-w-0 flex-1 rounded-md border border-[#FCD34D] bg-white px-2.5 py-1 font-mono-num text-[11px] text-[#18181B]"
                        />
                        <button
                          type="button"
                          disabled={verifyingCode || !verifCode.trim()}
                          onClick={async () => {
                            setVerifyingCode(true);
                            try {
                              await api.verifyEmail(verifCode.trim());
                              setVerifCode("");
                              pushToast({ message: "绑定邮箱验证成功", tone: "success" });
                              onChanged();
                            } catch (err) {
                              const msg = err instanceof ApiProblemError ? err.detail : "验证失败";
                              pushToast({ message: msg, tone: "warn" });
                            } finally {
                              setVerifyingCode(false);
                            }
                          }}
                          className="rounded-md bg-[#18181B] px-3 py-1 text-[11px] font-medium text-white disabled:opacity-40"
                        >
                          {verifyingCode ? "验证中…" : "验证"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-[#EAEAEF] p-4">
                  <div className="mb-3 flex items-center gap-1.5 font-semibold text-[#18181B]">
                    <ShieldCheck className="h-4 w-4 text-[#4F46E5]" />
                    <span>修改登录密码</span>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="text-[#52525B]">
                      当前密码
                      <input
                        type="password"
                        value={currentPw}
                        onChange={(e) => setCurrentPw(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-2.5 py-2"
                      />
                    </label>
                    <label className="text-[#52525B]">
                      新密码（至少 6 位）
                      <input
                        type="password"
                        value={newPw}
                        onChange={(e) => setNewPw(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-2.5 py-2"
                      />
                    </label>
                    <label className="text-[#52525B]">
                      确认新密码
                      <input
                        type="password"
                        value={confirmNewPw}
                        onChange={(e) => setConfirmNewPw(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-2.5 py-2"
                      />
                    </label>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-[#52525B]">
                      <input
                        type="checkbox"
                        checked={revokeOthers}
                        onChange={(e) => setRevokeOthers(e.target.checked)}
                        className="accent-[#4F46E5]"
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
                      className="rounded-lg border border-[#EAEAEF] bg-white px-3.5 py-1.5 font-medium text-[#18181B] hover:border-[#4F46E5] disabled:opacity-40"
                    >
                      更新密码
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-[#EAEAEF] p-4">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#18181B]">活跃登录会话 ({sessions.length})</span>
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
                        className="rounded-lg border border-[#EAEAEF] px-2.5 py-1 text-[11px] text-[#52525B] hover:border-[#18181B]"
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
                        className="flex items-center justify-between rounded-lg bg-[#F7F7F8] px-3 py-2"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono-num text-[11px] text-[#18181B]">
                              {s.session_id}
                            </span>
                            {s.is_current && (
                              <span className="rounded bg-[#ECFDF5] px-1.5 py-0.5 text-[10px] font-medium text-[#047857]">
                                当前设备
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-[10px] text-[#71717A]">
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
                  <label className="text-[#52525B]">
                    默认作息节奏
                    <select
                      value={preset}
                      onChange={(e) => {
                        const v = e.target.value as typeof preset;
                        setPreset(v);
                        if (v === "STANDARD_9_18") {
                          setWorkStart("09:00");
                          setWorkEnd("18:00");
                        } else if (v === "DEV_10_20") {
                          setWorkStart("10:00");
                          setWorkEnd("20:00");
                        }
                      }}
                      className="mt-1 w-full rounded-lg border border-[#EAEAEF] bg-[#F7F7F8] px-2.5 py-2 text-[#18181B]"
                    >
                      <option value="STANDARD_9_18">朝九晚六（09:00–18:00）</option>
                      <option value="DEV_10_20">弹性研发（10:00–20:00）</option>
                      <option value="CUSTOM">自定义起止时间</option>
                    </select>
                  </label>
                  <label className="text-[#52525B]">
                    本地时区
                    <select
                      value={timezone}
                      onChange={(e) => setTimezone(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#EAEAEF] bg-[#F7F7F8] px-2.5 py-2 text-[#18181B]"
                    >
                      {TIMEZONE_OPTIONS.map((tz) => (
                        <option key={tz} value={tz}>
                          {tz}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-[#52525B]">
                    工作开始
                    <input
                      type="time"
                      value={workStart}
                      onChange={(e) => {
                        setPreset("CUSTOM");
                        setWorkStart(e.target.value);
                      }}
                      className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-2.5 py-2 font-mono-num"
                    />
                  </label>
                  <label className="text-[#52525B]">
                    工作结束
                    <input
                      type="time"
                      value={workEnd}
                      onChange={(e) => {
                        setPreset("CUSTOM");
                        setWorkEnd(e.target.value);
                      }}
                      className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-2.5 py-2 font-mono-num"
                    />
                  </label>
                  <label className="text-[#52525B]">
                    免打扰开始（选填）
                    <input
                      type="time"
                      value={quietStart}
                      onChange={(e) => setQuietStart(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-2.5 py-2 font-mono-num"
                    />
                  </label>
                  <label className="text-[#52525B]">
                    免打扰结束（选填）
                    <input
                      type="time"
                      value={quietEnd}
                      onChange={(e) => setQuietEnd(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-2.5 py-2 font-mono-num"
                    />
                  </label>
                </div>

                <label className="max-w-xs text-[#52525B]">
                  连环催促冷却窗口（分钟）
                  <input
                    type="number"
                    min={0}
                    max={1440}
                    value={cooldown}
                    onChange={(e) => setCooldown(Number(e.target.value) || 0)}
                    className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-2.5 py-2 font-mono-num"
                  />
                </label>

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
                      });
                      pushToast({ message: "偏好设置已保存", tone: "success" });
                      onChanged();
                    }}
                    className="rounded-lg bg-[#18181B] px-4 py-2 font-medium text-white hover:bg-zinc-800"
                  >
                    保存偏好
                  </button>
                </div>
              </div>
            )}

            {/* TAB 2: LLM BYOK */}
            {settingsTab === "llm" && (
              <div className="flex flex-col gap-3">
                <div className="rounded-xl bg-[#F7F7F8] p-3 text-[#52525B]">
                  填写任意兼容 OpenAI Chat Completions 接口的服务商（如 OpenAI、DeepSeek、Qwen、Ollama 等）。密钥将加密存于本地，绝不会自动启用任何模拟假数据。
                </div>

                <label className="text-[#52525B]">
                  Base URL
                  <input
                    type="url"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://api.openai.com/v1"
                    className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2 font-mono-num text-[#18181B]"
                  />
                </label>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="text-[#52525B]">
                    默认模型（提取与日常解析）
                    <input
                      type="text"
                      value={modelName}
                      onChange={(e) => setModelName(e.target.value)}
                      placeholder="gpt-4o-mini / deepseek-chat"
                      className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2 font-mono-num text-[#18181B]"
                    />
                  </label>
                  <label className="text-[#52525B]">
                    API Key
                    <input
                      type="password"
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={hasKey ? "已保存密钥（如需更换请重新输入）" : "sk-..."}
                      className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2 font-mono-num text-[#18181B]"
                    />
                  </label>
                  <label className="text-[#52525B]">
                    规划拆分模型（可选）
                    <input
                      type="text"
                      value={planningModel}
                      onChange={(e) => setPlanningModel(e.target.value)}
                      placeholder="留空则跟随默认模型"
                      className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2 font-mono-num text-[#18181B]"
                    />
                  </label>
                  <label className="text-[#52525B]">
                    跨组协商模型（可选）
                    <input
                      type="text"
                      value={negModel}
                      onChange={(e) => setNegModel(e.target.value)}
                      placeholder="留空则跟随默认模型"
                      className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2 font-mono-num text-[#18181B]"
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

                <div className="mt-2 flex items-center justify-end gap-2">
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
                        const msg = err instanceof ApiProblemError ? err.detail : "连通性验证失败";
                        setLlmTestResult({ ok: false, msg });
                      } finally {
                        setTestingLlm(false);
                      }
                    }}
                    className="rounded-lg border border-[#EAEAEF] px-3.5 py-2 font-medium text-[#18181B] hover:border-[#4F46E5]"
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
                      pushToast({ message: "模型配置已更新", tone: "success" });
                      onChanged();
                    }}
                    className="rounded-lg bg-[#18181B] px-4 py-2 font-medium text-white disabled:opacity-40"
                  >
                    保存配置
                  </button>
                </div>
              </div>
            )}

            {/* TAB 3: SCOPES & MEMBERS */}
            {settingsTab === "scopes" && activeScope && (
              <div className="flex flex-col gap-5">
                <div className="flex items-center justify-between gap-2">
                  <select
                    value={activeScope.scope_id}
                    onChange={(e) => {
                      setSelectedScopeId(e.target.value);
                      setGeneratedInvite(null);
                      setCreatedBridgeSecret(null);
                    }}
                    className="rounded-lg border border-[#EAEAEF] bg-[#F7F7F8] px-3 py-1.5 font-medium text-[#18181B]"
                  >
                    {scopes.map((s) => (
                      <option key={s.scope_id} value={s.scope_id}>
                        {s.effective_tier === "PERSONAL" ? "个人私有空间" : s.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={async () => {
                      const inv = await api.createInvite(activeScope.scope_id);
                      const link = `${window.location.origin}/?invite=${inv.invite_code}`;
                      setGeneratedInvite(link);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181B] px-3 py-1.5 font-medium text-white"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    生成成员邀请链接
                  </button>
                </div>

                {generatedInvite && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[#C7D2FE] bg-[#EEF2FF]/60 px-3 py-2">
                    <span className="truncate font-mono-num text-[11px] text-[#4F46E5]">
                      {generatedInvite}
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText(generatedInvite, "邀请链接")}
                      className="inline-flex shrink-0 items-center gap-1 rounded bg-white px-2 py-1 text-[11px] font-medium text-[#18181B]"
                    >
                      <Copy className="h-3 w-3" />
                      复制
                    </button>
                  </div>
                )}

                <div>
                  <div className="mb-2 font-semibold text-[#18181B]">
                    成员名录（可搜索账号直接拉入，或先添加待认领席位）
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {activeMembers.map((m) => (
                      <div
                        key={m.user_id}
                        className="flex items-center justify-between rounded-lg border border-[#EAEAEF] px-3 py-2"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-[#18181B]">{m.display_name}</span>
                          {m.username && (
                            <span className="rounded bg-[#F4F4F5] px-1.5 py-0.5 font-mono-num text-[10px] text-[#52525B]">
                              @{m.username}
                            </span>
                          )}
                          {m.unique_aliases.length > 0 && (
                            <span className="text-[11px] text-[#71717A]">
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
                                  `${window.location.origin}/?invite=${inv.invite_code}`
                                );
                              }}
                              className="text-[11px] text-[#4F46E5] hover:underline"
                            >
                              生成专属认领链接
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {activeScope.effective_tier !== "PERSONAL" && (
                    <div className="mt-4 rounded-xl border border-[#EAEAEF] bg-[#FAFAFB] p-3">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#18181B]">搜索已注册账号并直接拉入团队</span>
                        {activeMembers.some((m) => m.status === "SHADOW") && (
                          <select
                            aria-label="可选替换待认领席位"
                            value={claimShadowId}
                            onChange={(e) => setClaimShadowId(e.target.value)}
                            className="rounded-md border border-[#EAEAEF] bg-white px-2 py-1 text-[11px] text-[#52525B]"
                          >
                            <option value="">直接作为新成员加入</option>
                            {activeMembers
                              .filter((m) => m.status === "SHADOW")
                              .map((sh) => (
                                <option key={sh.user_id} value={sh.user_id}>
                                  接管待认领席位「{sh.display_name}」
                                </option>
                              ))}
                          </select>
                        )}
                      </div>
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#A1A1AA]" />
                        <input
                          type="text"
                          value={memberSearchQ}
                          onChange={(e) => setMemberSearchQ(e.target.value)}
                          placeholder="输入 @账号ID、昵称或完整绑定邮箱搜索…"
                          className="w-full rounded-lg border border-[#EAEAEF] bg-white py-1.5 pl-8 pr-3 text-xs text-[#18181B] outline-none focus:border-[#4F46E5]"
                        />
                      </div>
                      {memberSearchQ.trim() && (
                        <div className="mt-2 flex flex-col gap-1.5">
                          {searchingUsers ? (
                            <div className="py-2 text-center text-[11px] text-[#A1A1AA]">检索中…</div>
                          ) : memberSearchResults.length === 0 ? (
                            <div className="py-2 text-center text-[11px] text-[#A1A1AA]">
                              未找到匹配的已注册账号
                            </div>
                          ) : (
                            memberSearchResults.map((u) => (
                              <div
                                key={u.username}
                                className="flex items-center justify-between gap-2 rounded-lg border border-[#EAEAEF] bg-white px-3 py-2"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-medium text-[#18181B]">{u.display_name}</span>
                                    <span className="font-mono-num text-[11px] text-[#4F46E5]">
                                      @{u.username}
                                    </span>
                                  </div>
                                  {u.email_masked && (
                                    <div className="font-mono-num text-[10px] text-[#71717A]">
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
                                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#4F46E5] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#4338CA] disabled:opacity-50"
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
                      className="flex-1 min-w-[120px] rounded-lg border border-[#EAEAEF] px-2.5 py-1.5"
                    />
                    <input
                      type="text"
                      value={shadowAliases}
                      onChange={(e) => setShadowAliases(e.target.value)}
                      placeholder="别名（逗号分隔，选填）"
                      className="flex-1 min-w-[140px] rounded-lg border border-[#EAEAEF] px-2.5 py-1.5"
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
                      className="rounded-lg bg-[#18181B] px-3 py-1.5 font-medium text-white disabled:opacity-40"
                    >
                      添加成员席位
                    </button>
                  </div>
                </div>

                {/* 隐私层级 ScopeLink + FederationBridge */}
                {scopes.length > 1 && (
                  <div className="border-t border-[#EAEAEF] pt-4">
                    <div className="mb-2 font-semibold text-[#18181B]">
                      跨空间可见度分级（ScopeLink）
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[#71717A]">对目标空间</span>
                      <select
                        value={linkTargetScope}
                        onChange={(e) => setLinkTargetScope(e.target.value)}
                        className="rounded-lg border border-[#EAEAEF] bg-[#F7F7F8] px-2.5 py-1.5"
                      >
                        <option value="">选择空间…</option>
                        {scopes
                          .filter((s) => s.scope_id !== activeScope.scope_id)
                          .map((s) => (
                            <option key={s.scope_id} value={s.scope_id}>
                              {s.name}
                            </option>
                          ))}
                      </select>
                      <select
                        value={linkTier}
                        onChange={(e) => setLinkTier(e.target.value as ScopeTier)}
                        className="rounded-lg border border-[#EAEAEF] bg-[#F7F7F8] px-2.5 py-1.5"
                      >
                        <option value="SHARED">共享详情（同级团队）</option>
                        <option value="SCOPED">仅交换空闲窗口（隔离层）</option>
                        <option value="FEDERATED">外部桥接（脱敏里程碑）</option>
                      </select>
                      <button
                        type="button"
                        disabled={!linkTargetScope}
                        onClick={async () => {
                          await api.setScopeLink(activeScope.scope_id, linkTargetScope, linkTier);
                          pushToast({ message: "跨空间隐私规则已更新", tone: "success" });
                          onChanged();
                        }}
                        className="rounded-lg border border-[#EAEAEF] bg-white px-3 py-1.5 font-medium hover:border-[#4F46E5]"
                      >
                        应用规则
                      </button>
                    </div>
                  </div>
                )}

                <div className="border-t border-[#EAEAEF] pt-4">
                  <div className="mb-2 font-semibold text-[#18181B]">
                    外部协作者契约桥接（Federation Bridge）
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={bridgeTitle}
                      onChange={(e) => setBridgeTitle(e.target.value)}
                      placeholder="例如：外包设计团队 - 视觉终稿交付桥接"
                      className="flex-1 rounded-lg border border-[#EAEAEF] px-2.5 py-1.5"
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
                      className="rounded-lg border border-[#EAEAEF] px-3 py-1.5 font-medium hover:border-[#4F46E5]"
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
                  <div className="mb-2 font-semibold text-[#18181B]">
                    个人访问令牌与机器人凭据（PAT / Bot Token）
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <select
                      value={newTokenType}
                      onChange={(e) => setNewTokenType(e.target.value as "pat" | "bot")}
                      className="rounded-lg border border-[#EAEAEF] bg-[#F7F7F8] px-2.5 py-1.5"
                    >
                      <option value="pat">个人 PAT</option>
                      <option value="bot">Webhook / IM Bot</option>
                    </select>
                    <input
                      type="text"
                      value={newTokenName}
                      onChange={(e) => setNewTokenName(e.target.value)}
                      placeholder="用途名称，如 CLI / 飞书同步器"
                      className="flex-1 rounded-lg border border-[#EAEAEF] px-2.5 py-1.5"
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
                      className="inline-flex items-center gap-1 rounded-lg bg-[#18181B] px-3 py-1.5 font-medium text-white disabled:opacity-40"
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
                        className="shrink-0 rounded bg-white px-2 py-0.5 text-[11px] font-medium text-[#18181B]"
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
                          className="flex items-center justify-between rounded-lg border border-[#EAEAEF] px-3 py-1.5"
                        >
                          <div>
                            <span className="font-medium text-[#18181B]">{t.name}</span>
                            <span className="ml-2 font-mono-num text-[11px] text-[#71717A]">
                              {t.token_prefix}… · {t.token_type.toUpperCase()}
                            </span>
                          </div>
                          {t.revoked_at ? (
                            <span className="text-[11px] text-[#A1A1AA]">已吊销</span>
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
                <div className="border-t border-[#EAEAEF] pt-4">
                  <div className="mb-2 flex items-center gap-1.5 font-semibold text-[#18181B]">
                    <Webhook className="h-3.5 w-3.5" />
                    <span>出站 Webhook 订阅（HMAC-SHA256 签名）</span>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="url"
                      value={webhookUrl}
                      onChange={(e) => setWebhookUrl(e.target.value)}
                      placeholder="https://your-service.example.com/hooks/oncue"
                      className="flex-1 rounded-lg border border-[#EAEAEF] px-2.5 py-1.5 font-mono-num"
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
                      className="rounded-lg border border-[#EAEAEF] bg-white px-3 py-1.5 font-medium hover:border-[#4F46E5]"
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
                          className="flex items-center justify-between rounded-lg border border-[#EAEAEF] px-3 py-1.5"
                        >
                          <span className="truncate font-mono-num text-[11px] text-[#18181B]">
                            {w.url}
                          </span>
                          <button
                            type="button"
                            onClick={async () => {
                              await api.deleteWebhook(w.webhook_id);
                              const list = await api.listWebhooks();
                              setWebhooks(list.items);
                            }}
                            className="text-[#A1A1AA] hover:text-[#DC2626]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* ICS & MCP */}
                <div className="grid grid-cols-1 gap-3 border-t border-[#EAEAEF] pt-4 sm:grid-cols-2">
                  <div className="rounded-xl border border-[#EAEAEF] bg-[#F7F7F8] p-3">
                    <div className="font-semibold text-[#18181B]">日历订阅（.ics）</div>
                    <p className="mt-1 text-[11px] text-[#71717A]">
                      可订阅到 Apple 日历 / Outlook / Google 日历。
                    </p>
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void copyText(
                            `${window.location.origin}/api/v1/me/calendar.ics?privacy=full`,
                            "完整日程订阅地址"
                          )
                        }
                        className="inline-flex items-center gap-1 rounded bg-white px-2 py-1 text-[11px] font-medium text-[#18181B]"
                      >
                        <Check className="h-3 w-3 text-[#10B981]" />
                        完整标题地址
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void copyText(
                            `${window.location.origin}/api/v1/me/calendar.ics?privacy=busy_only`,
                            "仅忙闲订阅地址"
                          )
                        }
                        className="rounded bg-white px-2 py-1 text-[11px] font-medium text-[#52525B]"
                      >
                        脱敏忙闲地址
                      </button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-[#EAEAEF] bg-[#F7F7F8] p-3">
                    <div className="font-semibold text-[#18181B]">MCP 客户端接入</div>
                    <p className="mt-1 text-[11px] text-[#71717A]">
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
                      className="mt-2 inline-flex items-center gap-1 rounded bg-white px-2.5 py-1 text-[11px] font-medium text-[#18181B]"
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
