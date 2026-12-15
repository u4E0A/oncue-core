import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, Eye, EyeOff, Link2, MailCheck, Sparkles, UserCheck } from "lucide-react";
import { api, ApiProblemError, formatFriendlyError, setStoredToken } from "../lib/api";
import type { Capabilities, InvitePreview } from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { CueMark } from "./CueMark";

interface AuthScreenProps {
  initialized: boolean;
  capabilities?: Capabilities;
  initialVerifyToken?: string;
  initialResetToken?: string;
  onVerifyHandled?: () => void;
  onResetHandled?: () => void;
  onAuthenticated: () => void;
}

const USERNAME_RE = /^[a-zA-Z0-9_.-]{2,32}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function suggestHandleFromEmail(emailValue: string): string {
  const local = emailValue.split("@")[0] || "";
  return local.replace(/[^a-zA-Z0-9_.-]+/g, "_").replace(/^[._-]+|[._-]+$/g, "").slice(0, 28);
}

function getPasswordStrength(pw: string): { label: string; color: string; pct: number } {
  if (pw.length === 0) return { label: "", color: "bg-[#E2E8F0]", pct: 0 };
  let score = 0;
  if (pw.length >= 6) score += 1;
  if (pw.length >= 10) score += 1;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score += 1;
  if (/\d/.test(pw)) score += 1;
  if (/[^a-zA-Z0-9]/.test(pw)) score += 1;
  if (score <= 2) return { label: "弱", color: "bg-[#F59E0B]", pct: 33 };
  if (score <= 3) return { label: "中", color: "bg-[#0E7490]", pct: 66 };
  return { label: "强", color: "bg-[#10B981]", pct: 100 };
}

export function AuthScreen({
  initialized,
  capabilities,
  initialVerifyToken = "",
  initialResetToken = "",
  onVerifyHandled,
  onResetHandled,
  onAuthenticated,
}: AuthScreenProps) {
  const { pushToast } = useUIStore();
  const initialUrlInvite =
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("invite") || "" : "";

  const [mode, setMode] = useState<"login" | "register">(
    !initialized || initialUrlInvite ? "register" : "login"
  );
  const [authView, setAuthView] = useState<"auth" | "forgot" | "reset">(
    initialResetToken ? "reset" : "auth"
  );
  const [userEditedMode, setUserEditedMode] = useState(false);

  const [username, setUsername] = useState("");
  const [usernameEdited, setUsernameEdited] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [inviteCode, setInviteCode] = useState(initialUrlInvite);
  const [invitePreview, setInvitePreview] = useState<InvitePreview | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);

  const [pendingVerify, setPendingVerify] = useState<{
    ident: string;
    email: string;
    message: string;
  } | null>(null);
  const [manualVerifyToken, setManualVerifyToken] = useState("");
  const [verifyingManualToken, setVerifyingManualToken] = useState(false);
  const [verifyingUrlToken, setVerifyingUrlToken] = useState(false);
  const [resendingVerif, setResendingVerif] = useState(false);
  const [verifyBanner, setVerifyBanner] = useState<string | null>(null);

  const [forgotIdent, setForgotIdent] = useState("");
  const [forgotResult, setForgotResult] = useState<string | null>(null);
  const [resetTokenInput, setResetTokenInput] = useState(initialResetToken);
  const [resetNewPassword, setResetNewPassword] = useState("");
  const [resetConfirmPassword, setResetConfirmPassword] = useState("");

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (initialResetToken) {
      setAuthView("reset");
      setResetTokenInput(initialResetToken);
      setError(null);
    }
  }, [initialResetToken]);

  useEffect(() => {
    if (!userEditedMode && !initialized && !initialVerifyToken && !initialResetToken) {
      setMode("register");
    }
  }, [initialized, userEditedMode, initialVerifyToken, initialResetToken]);

  useEffect(() => {
    const cleanTok = initialVerifyToken.trim();
    if (!cleanTok) return;
    let cancelled = false;
    setVerifyingUrlToken(true);
    setError(null);
    api
      .verifyEmail(cleanTok)
      .then((res) => {
        if (cancelled) return;
        setUserEditedMode(true);
        setMode("login");
        setUsername(res.username);
        setPendingVerify(null);
        setVerifyBanner(`账号 @${res.username} 的邮箱已完成验证，请输入密码登录。`);
        pushToast({ message: "绑定邮箱验证成功", tone: "success" });
        onVerifyHandled?.();
      })
      .catch((err) => {
        if (cancelled) return;
        setError(formatFriendlyError(err, "邮箱验证链接无效或已过期"));
      })
      .finally(() => {
        if (!cancelled) setVerifyingUrlToken(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialVerifyToken, onVerifyHandled, pushToast]);

  useEffect(() => {
    const code = inviteCode.trim();
    if (!code || code.length < 6) {
      setInvitePreview(null);
      setInviteError(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const info = await api.previewInvite(code);
        setInvitePreview(info);
        setInviteError(null);
        if (info.shadow_display_name) {
          setDisplayName((prev) => (prev.trim() ? prev : info.shadow_display_name || ""));
        }
      } catch (err) {
        setInvitePreview(null);
        setInviteError(formatFriendlyError(err, "邀请码无效或已过期"));
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [inviteCode]);

  const regMode = capabilities?.registration_mode || "open";
  const emailVerifOn = Boolean(capabilities?.email_verification_required);
  const regBlocked =
    initialized &&
    mode === "register" &&
    (regMode === "closed" || (regMode === "invite_only" && !inviteCode.trim()));

  const strength = getPasswordStrength(password);
  const passwordMismatch =
    mode === "register" && confirmPassword.length > 0 && confirmPassword !== password;

  const submitManualVerifyToken = async () => {
    const cleanTok = manualVerifyToken.trim();
    if (!cleanTok) {
      setError("请输入邮箱中的验证令牌");
      return;
    }
    setVerifyingManualToken(true);
    setError(null);
    try {
      const res = await api.verifyEmail(cleanTok);
      setUserEditedMode(true);
      setMode("login");
      setAuthView("auth");
      setUsername(res.username);
      setPendingVerify(null);
      setManualVerifyToken("");
      setVerifyBanner(`账号 @${res.username} 的邮箱已完成验证，请输入密码登录。`);
      pushToast({ message: "绑定邮箱验证成功", tone: "success" });
      onVerifyHandled?.();
    } catch (err) {
      setError(formatFriendlyError(err, "验证令牌无效或已过期"));
    } finally {
      setVerifyingManualToken(false);
    }
  };

  const handleForgotSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setForgotResult(null);
    const ident = forgotIdent.trim();
    if (!ident) {
      setError("请输入用户名或绑定邮箱");
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.forgotPassword(ident);
      setForgotResult(res.message);
    } catch (err) {
      setError(formatFriendlyError(err, "发送重置邮件失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const tok = resetTokenInput.trim();
    if (!tok) {
      setError("请输入密码重置令牌");
      return;
    }
    if (resetNewPassword.length < 6) {
      setError("新密码至少需要 6 位");
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setError("两次输入的新密码不一致");
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.resetPassword({ token: tok, new_password: resetNewPassword });
      setResetTokenInput("");
      setResetNewPassword("");
      setResetConfirmPassword("");
      setAuthView("auth");
      setUserEditedMode(true);
      setMode("login");
      setUsername(res.username);
      setVerifyBanner(`账号 @${res.username} 密码已重置，请使用新密码登录。`);
      pushToast({ message: "密码已重置", tone: "success" });
      onResetHandled?.();
    } catch (err) {
      setError(formatFriendlyError(err, "重设密码失败，请检查令牌是否有效"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setVerifyBanner(null);

    if (mode === "register") {
      if (!EMAIL_RE.test(email.trim())) {
        setError("请输入有效的邮箱地址");
        return;
      }
      if (username.trim() && !USERNAME_RE.test(username.trim())) {
        setError("用户名需为 2–32 位字母、数字、下划线、点或连字符");
        return;
      }
      if (password.length < 6) {
        setError("密码至少需要 6 位");
        return;
      }
      if (password !== confirmPassword) {
        setError("两次输入的密码不一致");
        return;
      }
    }

    setSubmitting(true);
    try {
      const cleanInvite = inviteCode.trim() || undefined;
      if (mode === "login") {
        const res = await api.login(username.trim(), password, cleanInvite);
        setStoredToken(res.session_token);
        if (res.invite_claimed) {
          pushToast({
            message: `已加入工作区，认领 ${res.invite_claimed.reclaimed_tasks} 项待办`,
            tone: "success",
          });
        }
      } else {
        let detectedTz: string | undefined;
        try {
          detectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
        } catch {
          detectedTz = undefined;
        }
        const res = await api.register({
          username: username.trim() || undefined,
          display_name: displayName.trim() || username.trim() || email.trim().split("@")[0],
          password,
          confirm_password: confirmPassword,
          email: email.trim(),
          timezone: detectedTz,
          invite_code: cleanInvite,
        });
        if (res.invite_claimed) {
          pushToast({
            message: `已加入工作区，认领 ${res.invite_claimed.reclaimed_tasks} 项待办`,
            tone: "success",
          });
        }
        if (res.verification_required || !res.session_token) {
          setPendingVerify({
            ident: res.user.username,
            email: res.user.email || email.trim(),
            message: res.message || "账号已创建，请先验证邮箱后再登录",
          });
          setUserEditedMode(true);
          setMode("login");
          setUsername(res.user.username);
          return;
        }
        setStoredToken(res.session_token);
      }
      if (window.location.search.includes("invite=")) {
        window.history.replaceState({}, "", window.location.pathname);
      }
      onAuthenticated();
    } catch (err) {
      if (err instanceof ApiProblemError && err.code === "EMAIL_NOT_VERIFIED") {
        setPendingVerify({
          ident: username.trim(),
          email: String(err.meta?.email || username.trim()),
          message: err.userMessage,
        });
      } else {
        setError(formatFriendlyError(err, "请求失败，请检查账号信息"));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const siteName = capabilities?.site?.site_name?.trim() || "OnCue";
  const siteSubtitle = capabilities?.site?.site_subtitle?.trim() || "团队协作与日程协调系统";
  const announcementBanner = capabilities?.site?.announcement_banner?.trim() || "";
  const footerText = capabilities?.site?.footer_text?.trim() || "";
  const icpNumber = capabilities?.site?.icp_number?.trim() || "";
  const rawIcpUrl = capabilities?.site?.icp_url?.trim() || "";
  const safeIcpUrl =
    rawIcpUrl.startsWith("http://") || rawIcpUrl.startsWith("https://") ? rawIcpUrl : "";

  return (
    <div className="cue-paper-dots flex min-h-screen flex-col items-center justify-center px-4 py-8">
      <div className="w-full max-w-md rounded-2xl border border-[#E2E8F0] bg-white p-6 shadow-[0_8px_30px_rgba(15,23,42,0.06)]">
        <div className="mb-4 flex items-center gap-2.5">
          <CueMark className="h-6 w-6 shrink-0" />
          <span className="text-base font-semibold tracking-tight text-[#0F172A]">{siteName}</span>
          <span className="ml-auto text-xs text-[#64748B]">{siteSubtitle}</span>
        </div>

        {announcementBanner && (
          <div className="mb-4 rounded-xl border border-[#A5F3FC] bg-[#ECFEFF]/70 px-3 py-2 text-xs leading-relaxed text-[#155E75]">
            {announcementBanner}
          </div>
        )}

        {!initialized && (
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-[#A5F3FC] bg-[#ECFEFF]/75 p-3 text-xs text-[#164E63]">
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[#0E7490]" />
            <div>
              <div className="font-semibold">初始化管理员账号</div>
              <p className="mt-0.5 text-[11px] leading-relaxed text-[#155E75]">
                首个注册账号自动成为管理员，后续可随时邀请成员加入
              </p>
            </div>
          </div>
        )}

        {verifyingUrlToken && (
          <div className="mb-4 rounded-xl border border-[#E2E8F0] bg-[#F4F7FA] p-3 text-xs text-[#475569]">
            正在验证绑定邮箱，请稍候…
          </div>
        )}

        {verifyBanner && (
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] p-3 text-xs text-[#065F46]">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#059669]" />
            <span>{verifyBanner}</span>
          </div>
        )}

        {pendingVerify && (
          <div className="mb-4 rounded-xl border border-[#FCD34D] bg-[#FFFBEB] p-3.5 text-xs text-[#92400E]">
            <div className="flex items-start gap-2">
              <MailCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706]" />
              <div className="min-w-0 flex-1">
                <div className="font-semibold">请验证邮箱</div>
                <p className="mt-1 text-[11px] leading-relaxed">{pendingVerify.message}</p>
                <div className="mt-2.5 flex gap-1.5">
                  <input
                    type="text"
                    value={manualVerifyToken}
                    onChange={(e) => setManualVerifyToken(e.target.value)}
                    placeholder="或粘贴邮件中的验证令牌（oc_evf_…）"
                    aria-label="手动输入验证令牌"
                    className="font-mono-num min-w-0 flex-1 rounded-md border border-[#FDE68A] bg-white px-2 py-1 text-[11px] text-[#0F172A] outline-none"
                  />
                  <button
                    type="button"
                    disabled={verifyingManualToken || !manualVerifyToken.trim()}
                    onClick={() => void submitManualVerifyToken()}
                    className="shrink-0 rounded-md bg-[#92400E] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#78350F] disabled:opacity-45"
                  >
                    {verifyingManualToken ? "验证中…" : "提交验证"}
                  </button>
                </div>
                <div className="mt-2.5 flex items-center justify-between text-[11px]">
                  <button
                    type="button"
                    disabled={resendingVerif}
                    onClick={async () => {
                      setResendingVerif(true);
                      try {
                        const res = await api.resendVerification(pendingVerify.ident);
                        setPendingVerify((cur) => (cur ? { ...cur, message: res.message } : null));
                      } catch (err) {
                        setError(formatFriendlyError(err, "重发失败"));
                      } finally {
                        setResendingVerif(false);
                      }
                    }}
                    className="font-medium text-[#92400E] underline hover:text-[#78350F] disabled:opacity-50"
                  >
                    {resendingVerif ? "发送中…" : "重新发送验证邮件"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingVerify(null)}
                    className="text-[#B45309] hover:text-[#78350F]"
                  >
                    返回登录
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {typeof window !== "undefined" &&
          window.location.pathname === "/verify-email" &&
          !verifyingUrlToken &&
          !pendingVerify &&
          !verifyBanner && (
            <div className="mb-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs">
              <div className="font-medium text-[#0F172A]">手动输入邮箱验证令牌</div>
              <div className="mt-2 flex gap-1.5">
                <input
                  type="text"
                  value={manualVerifyToken}
                  onChange={(e) => setManualVerifyToken(e.target.value)}
                  placeholder="oc_evf_..."
                  aria-label="手动输入验证令牌"
                  className="cue-field font-mono-num min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                />
                <button
                  type="button"
                  disabled={verifyingManualToken || !manualVerifyToken.trim()}
                  onClick={() => void submitManualVerifyToken()}
                  className="rounded-lg bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-45"
                >
                  {verifyingManualToken ? "验证中…" : "提交验证"}
                </button>
              </div>
            </div>
          )}

        {invitePreview && (
          <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5]/80 p-3 text-xs text-[#065F46]">
            <Link2 className="mt-0.5 h-4 w-4 shrink-0 text-[#059669]" />
            <div>
              <div className="font-semibold">
                {invitePreview.inviter_name} 邀请你加入「{invitePreview.scope_name}」
              </div>
              {invitePreview.shadow_display_name && (
                <div className="mt-0.5 flex items-center gap-1 text-[11px]">
                  <UserCheck className="h-3.5 w-3.5" />
                  <span>
                    将关联「{invitePreview.shadow_display_name}」及其 {invitePreview.shadow_task_count} 项待办
                  </span>
                </div>
              )}
            </div>
          </div>
        )}

        {inviteError && (
          <div className="mb-4 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]">
            {inviteError}
          </div>
        )}

        {authView === "forgot" ? (
          <form onSubmit={handleForgotSubmit} className="flex flex-col gap-3 text-xs">
            <div className="flex items-center justify-between">
              <h2 className="m-0 text-sm font-semibold text-[#0F172A]">找回密码</h2>
              <button
                type="button"
                onClick={() => {
                  setAuthView("auth");
                  setError(null);
                  setForgotResult(null);
                }}
                className="text-xs text-[#64748B] hover:text-[#0F172A]"
              >
                返回登录
              </button>
            </div>
            {capabilities?.smtp_configured === false ? (
              <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-3 text-xs leading-relaxed text-[#92400E]">
                当前站点尚未配置邮件发送服务，无法通过邮箱自助找回密码。请联系系统管理员在管理后台为您重设密码。
              </div>
            ) : (
              <>
                <p className="text-[11px] leading-relaxed text-[#64748B]">
                  输入账号 ID 或绑定邮箱，系统将发送密码重置链接（1 小时内有效）。
                </p>
                <label className="text-[#475569]">
                  <span>用户名或绑定邮箱</span>
                  <input
                    required
                    type="text"
                    value={forgotIdent}
                    onChange={(e) => setForgotIdent(e.target.value)}
                    placeholder="linxi 或 you@company.com"
                    className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-3 py-2 text-sm text-[#0F172A] outline-none focus:border-[#0E7490]"
                  />
                </label>
                {forgotResult && (
                  <div className="rounded-lg border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2 text-xs text-[#065F46]">
                    {forgotResult}
                  </div>
                )}
                {error && (
                  <div role="alert" className="rounded-lg bg-[#FEF2F2] px-3 py-2 text-xs text-[#DC2626]">
                    {error}
                  </div>
                )}
                <button
                  type="submit"
                  disabled={submitting || !forgotIdent.trim()}
                  className="rounded-lg bg-[#0F172A] py-2.5 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-50"
                >
                  {submitting ? "发送中…" : "发送重置邮件"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthView("reset");
                    setError(null);
                  }}
                  className="text-center text-[11px] text-[#0E7490] hover:underline"
                >
                  已收到重置令牌？去设置新密码
                </button>
              </>
            )}
          </form>
        ) : authView === "reset" ? (
          <form onSubmit={handleResetSubmit} className="flex flex-col gap-3 text-xs">
            <div className="flex items-center justify-between">
              <h2 className="m-0 text-sm font-semibold text-[#0F172A]">重设密码</h2>
              <button
                type="button"
                onClick={() => {
                  setAuthView("auth");
                  setError(null);
                  onResetHandled?.();
                }}
                className="text-xs text-[#64748B] hover:text-[#0F172A]"
              >
                返回登录
              </button>
            </div>
            <label className="text-[#475569]">
              <span>重置令牌</span>
              <input
                required
                type="text"
                value={resetTokenInput}
                onChange={(e) => setResetTokenInput(e.target.value)}
                placeholder="oc_rst_..."
                className="font-mono-num mt-1 w-full rounded-lg border border-[#E2E8F0] px-3 py-2 text-xs text-[#0F172A] outline-none focus:border-[#0E7490]"
              />
            </label>
            <label className="text-[#475569]">
              <span>新密码</span>
              <input
                required
                type="password"
                value={resetNewPassword}
                onChange={(e) => setResetNewPassword(e.target.value)}
                placeholder="至少 6 位"
                className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-3 py-2 text-sm text-[#0F172A] outline-none focus:border-[#0E7490]"
              />
            </label>
            <label className="text-[#475569]">
              <span>确认新密码</span>
              <input
                required
                type="password"
                value={resetConfirmPassword}
                onChange={(e) => setResetConfirmPassword(e.target.value)}
                placeholder="再次输入新密码"
                className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-3 py-2 text-sm text-[#0F172A] outline-none focus:border-[#0E7490]"
              />
            </label>
            {error && (
              <div role="alert" className="rounded-lg bg-[#FEF2F2] px-3 py-2 text-xs text-[#DC2626]">
                {error}
              </div>
            )}
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-[#0F172A] py-2.5 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-50"
            >
              {submitting ? "提交中…" : "确认重设密码"}
            </button>
          </form>
        ) : (
          <>
            <div className="mb-4 flex rounded-xl bg-[#F1F5F9] p-1 text-xs font-medium">
              <button
                type="button"
                onClick={() => {
                  setUserEditedMode(true);
                  setMode("login");
                  setError(null);
                }}
                className={`flex-1 rounded-lg py-1.5 transition-colors ${
                  mode === "login" ? "bg-white text-[#0F172A] shadow-2xs" : "text-[#64748B]"
                }`}
              >
                登录
              </button>
              <button
                type="button"
                onClick={() => {
                  setUserEditedMode(true);
                  setMode("register");
                  setError(null);
                }}
                className={`flex-1 rounded-lg py-1.5 transition-colors ${
                  mode === "register" ? "bg-white text-[#0F172A] shadow-2xs" : "text-[#64748B]"
                }`}
              >
                注册
              </button>
            </div>

            {initialized && mode === "register" && regMode === "closed" && (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]">
                <span>当前未开放注册，请联系管理员</span>
                {inviteCode.trim() && (
                  <button
                    type="button"
                    onClick={() => {
                      setUserEditedMode(true);
                      setMode("login");
                      setError(null);
                    }}
                    className="font-medium text-[#0E7490] underline hover:text-[#155E75]"
                  >
                    已有账号？切换登录并加入工作区
                  </button>
                )}
              </div>
            )}

            {initialized && mode === "register" && regMode === "invite_only" && !inviteCode.trim() && (
              <div className="mb-3 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]">
                当前仅限邀请注册，请填写下方邀请码
              </div>
            )}

            {initialized && mode === "register" && emailVerifOn && regMode !== "closed" && (
              <div className="mb-3 rounded-xl border border-[#A5F3FC] bg-[#ECFEFF]/75 px-3 py-2 text-[11px] text-[#164E63]">
                注册后需先<strong>验证邮箱</strong>才能登录
              </div>
            )}

            <form onSubmit={handleSubmit} className="flex flex-col gap-3 text-xs">
              {mode === "login" ? (
                <label className="text-[#475569]">
                  <span>用户名或邮箱</span>
                  <input
                    required
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="linxi 或 you@company.com"
                    className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-3 py-2 text-sm text-[#0F172A] outline-none focus:border-[#0E7490]"
                  />
                </label>
              ) : (
                <>
                  <label className="text-[#475569]">
                    <div className="flex items-center justify-between">
                      <span>邮箱</span>
                      <span className="text-[11px] text-[#94A3B8]">用于登录和接收通知</span>
                    </div>
                    <input
                      required
                      type="email"
                      value={email}
                      onChange={(e) => {
                        const nextEmail = e.target.value;
                        setEmail(nextEmail);
                        if (!usernameEdited) {
                          setUsername(suggestHandleFromEmail(nextEmail));
                        }
                      }}
                      placeholder="you@company.com"
                      className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-3 py-2 text-sm text-[#0F172A] outline-none focus:border-[#0E7490]"
                    />
                  </label>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="text-[#475569]">
                      <div className="flex items-center justify-between">
                        <span>用户名（选填）</span>
                      </div>
                      <div className="relative mt-1">
                        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-mono-num text-xs text-[#94A3B8]">
                          @
                        </span>
                        <input
                          type="text"
                          value={username}
                          onChange={(e) => {
                            setUsernameEdited(true);
                            setUsername(e.target.value);
                          }}
                          placeholder="例如 linxi"
                          className="w-full rounded-lg border border-[#E2E8F0] py-2 pl-7 pr-3 font-mono-num text-sm text-[#0F172A] outline-none focus:border-[#0E7490]"
                        />
                      </div>
                    </label>

                    <label className="text-[#475569]">
                      <span>昵称</span>
                      <input
                        required
                        type="text"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="例如 林希"
                        className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-3 py-2 text-sm text-[#0F172A] outline-none focus:border-[#0E7490]"
                      />
                    </label>
                  </div>
                </>
              )}

              <div className="flex flex-col text-[#475569]">
                <div className="flex items-center justify-between">
                  <label htmlFor="auth-password-input">密码</label>
                  {mode === "login" && initialized && (
                    <button
                      type="button"
                      onClick={() => {
                        setAuthView("forgot");
                        setForgotIdent(username.trim());
                        setForgotResult(null);
                        setError(null);
                      }}
                      className="text-[11px] font-medium text-[#0E7490] hover:underline"
                    >
                      忘记密码？
                    </button>
                  )}
                  {mode === "register" && strength.label && (
                    <span className="text-[11px] text-[#64748B]">强度：{strength.label}</span>
                  )}
                </div>
                <div className="relative mt-1">
                  <input
                    id="auth-password-input"
                    required
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="至少 6 位"
                    className="w-full rounded-lg border border-[#E2E8F0] py-2 pl-3 pr-9 text-sm text-[#0F172A] outline-none focus:border-[#0E7490]"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? "隐藏密码" : "显示密码"}
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#0F172A]"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {mode === "register" && password.length > 0 && (
                  <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[#F1F5F9]">
                    <div
                      className={`h-full transition-all ${strength.color}`}
                      style={{ width: `${strength.pct}%` }}
                    />
                  </div>
                )}
              </div>

              {mode === "register" && (
                <label className="text-[#475569]">
                  确认密码
                  <div className="relative mt-1">
                    <input
                      required
                      type={showConfirm ? "text" : "password"}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="再次输入密码"
                      className={`w-full rounded-lg border py-2 pl-3 pr-9 text-sm text-[#0F172A] outline-none ${
                        passwordMismatch
                          ? "border-[#DC2626] focus:border-[#DC2626]"
                          : "border-[#E2E8F0] focus:border-[#0E7490]"
                      }`}
                    />
                    <button
                      type="button"
                      aria-label={showConfirm ? "隐藏确认密码" : "显示确认密码"}
                      onClick={() => setShowConfirm((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#0F172A]"
                    >
                      {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  {passwordMismatch && (
                    <div className="mt-1 text-[11px] text-[#DC2626]">两次输入的密码不一致</div>
                  )}
                </label>
              )}

              {initialized && (
                <label className="text-[#475569]">
                  团队邀请码{regMode === "invite_only" && mode === "register" ? "（必填）" : "（选填）"}
                  <input
                    type="text"
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                    placeholder="填写邀请码"
                    className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-3 py-2 text-xs text-[#0F172A] outline-none focus:border-[#0E7490]"
                  />
                </label>
              )}

              {error && (
                <div role="alert" className="rounded-lg bg-[#FEF2F2] px-3 py-2 text-xs text-[#DC2626]">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || passwordMismatch || regBlocked}
                className="mt-1 rounded-lg bg-[#0F172A] py-2.5 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-50"
              >
                {submitting
                  ? "处理中…"
                  : mode === "login"
                    ? invitePreview
                      ? `登录并加入「${invitePreview.scope_name}」`
                      : "立即登录"
                    : invitePreview
                      ? `注册并加入「${invitePreview.scope_name}」`
                      : "创建账号"}
              </button>
            </form>
          </>
        )}
      </div>

      {(footerText || icpNumber) && (
        <footer className="mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-center text-[11px] text-[#64748B]">
          {footerText && <span>{footerText}</span>}
          {icpNumber &&
            (safeIcpUrl ? (
              <a
                href={safeIcpUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-[#0F172A] hover:underline"
              >
                {icpNumber}
              </a>
            ) : (
              <span>{icpNumber}</span>
            ))}
        </footer>
      )}
    </div>
  );
}
