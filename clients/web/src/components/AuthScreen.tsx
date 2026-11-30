import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, Eye, EyeOff, Link2, MailCheck, Sparkles, UserCheck } from "lucide-react";
import { api, ApiProblemError, setStoredToken } from "../lib/api";
import type { Capabilities, InvitePreview } from "../lib/types";
import { useUIStore } from "../store/uiStore";

interface AuthScreenProps {
  initialized: boolean;
  capabilities?: Capabilities;
  initialVerifyToken?: string;
  onVerifyHandled?: () => void;
  onAuthenticated: () => void;
}

const USERNAME_RE = /^[a-zA-Z0-9_.-]{2,32}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function suggestHandleFromEmail(emailValue: string): string {
  const local = emailValue.split("@")[0] || "";
  return local.replace(/[^a-zA-Z0-9_.-]+/g, "_").replace(/^[._-]+|[._-]+$/g, "").slice(0, 28);
}

function getPasswordStrength(pw: string): { label: string; color: string; pct: number } {
  if (pw.length === 0) return { label: "", color: "bg-[#EAEAEF]", pct: 0 };
  let score = 0;
  if (pw.length >= 6) score += 1;
  if (pw.length >= 10) score += 1;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score += 1;
  if (/\d/.test(pw)) score += 1;
  if (/[^a-zA-Z0-9]/.test(pw)) score += 1;
  if (score <= 2) return { label: "弱", color: "bg-[#F59E0B]", pct: 33 };
  if (score <= 3) return { label: "中", color: "bg-[#4F46E5]", pct: 66 };
  return { label: "强", color: "bg-[#10B981]", pct: 100 };
}

export function AuthScreen({
  initialized,
  capabilities,
  initialVerifyToken = "",
  onVerifyHandled,
  onAuthenticated,
}: AuthScreenProps) {
  const { pushToast } = useUIStore();
  const initialUrlInvite =
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("invite") || "" : "";

  const [mode, setMode] = useState<"login" | "register">(
    !initialized || initialUrlInvite ? "register" : "login"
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
  const [verifyingToken, setVerifyingToken] = useState(false);
  const [resendingVerif, setResendingVerif] = useState(false);
  const [verifyBanner, setVerifyBanner] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!userEditedMode && !initialized && !initialVerifyToken) {
      setMode("register");
    }
  }, [initialized, userEditedMode, initialVerifyToken]);

  useEffect(() => {
    const cleanTok = initialVerifyToken.trim();
    if (!cleanTok) return;
    let cancelled = false;
    setVerifyingToken(true);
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
        setError(err instanceof ApiProblemError ? err.detail : "邮箱验证链接无效或已过期");
      })
      .finally(() => {
        if (!cancelled) setVerifyingToken(false);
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
        setInviteError(err instanceof ApiProblemError ? err.detail : "邀请码无效或已过期");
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

  const verifyManualToken = async () => {
    const tok = manualVerifyToken.trim();
    if (!tok) return;
    setVerifyingToken(true);
    setError(null);
    try {
      const res = await api.verifyEmail(tok);
      setPendingVerify(null);
      setManualVerifyToken("");
      setUserEditedMode(true);
      setMode("login");
      setUsername(res.username);
      setVerifyBanner(`账号 @${res.username} 的邮箱已完成验证，请输入密码登录。`);
      pushToast({ message: "邮箱验证成功，现在可以登录", tone: "success" });
      onVerifyHandled?.();
    } catch (err) {
      setError(err instanceof ApiProblemError ? err.detail : "邮箱验证失败");
    } finally {
      setVerifyingToken(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setVerifyBanner(null);

    if (mode === "register") {
      if (!EMAIL_RE.test(email.trim())) {
        setError("请输入有效的绑定邮箱地址。");
        return;
      }
      if (username.trim() && !USERNAME_RE.test(username.trim())) {
        setError("账号 ID 需为 2–32 位字母、数字、下划线、点或连字符。");
        return;
      }
      if (password.length < 6) {
        setError("密码至少需要 6 位。");
        return;
      }
      if (password !== confirmPassword) {
        setError("两次输入的密码不一致。");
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
            message: `已接受邀请加入团队，并自动认领 ${res.invite_claimed.reclaimed_tasks} 条待认领任务`,
            tone: "success",
          });
        }
      } else {
        const res = await api.register({
          username: username.trim() || undefined,
          display_name: displayName.trim() || username.trim() || email.trim().split("@")[0],
          password,
          confirm_password: confirmPassword,
          email: email.trim(),
          invite_code: cleanInvite,
        });
        if (res.invite_claimed) {
          pushToast({
            message: `已接受邀请加入团队，并自动认领 ${res.invite_claimed.reclaimed_tasks} 条待认领任务`,
            tone: "success",
          });
        }
        if (res.verification_required || !res.session_token) {
          setPendingVerify({
            ident: res.user.username,
            email: res.user.email || email.trim(),
            message: res.message || "账号已创建，请先完成邮箱验证后再登录。",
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
      if (err instanceof ApiProblemError) {
        if (err.code === "EMAIL_NOT_VERIFIED") {
          setPendingVerify({
            ident: username.trim(),
            email: String(err.meta?.email || username.trim()),
            message: err.detail,
          });
        } else {
          setError(err.detail);
        }
      } else {
        setError("请求失败，请检查账号信息");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F7F7F8] px-4 py-8">
      <div className="w-full max-w-md rounded-2xl border border-[#EAEAEF] bg-white p-6 shadow-sm">
        <div className="mb-4 flex items-center gap-2.5">
          <span className="h-3.5 w-3.5 rounded-full bg-[#4F46E5]" />
          <span className="text-base font-semibold tracking-tight text-[#18181B]">OnCue</span>
          <span className="ml-auto text-xs text-[#71717A]">单人 / 团队统一排期工作台</span>
        </div>

        {!initialized && (
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-[#C7D2FE] bg-[#EEF2FF]/60 p-3 text-xs text-[#312E81]">
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[#4F46E5]" />
            <div>
              <div className="font-semibold">首次使用，创建你的首个系统管理员账号</div>
              <p className="mt-0.5 text-[11px] leading-relaxed text-[#4338CA]">
                首位注册成员自动拥有系统后台权限；个人可直接独立排期，随时可通过 @handle 搜索或邀请链接拉入协作者。
              </p>
            </div>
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
                <div className="font-semibold">等待完成邮箱验证</div>
                <p className="mt-1 text-[11px] leading-relaxed">{pendingVerify.message}</p>
                <div className="mt-2.5 flex items-center gap-1.5">
                  <input
                    type="text"
                    value={manualVerifyToken}
                    onChange={(e) => setManualVerifyToken(e.target.value)}
                    placeholder="输入验证令牌（oc_evf_...）"
                    className="min-w-0 flex-1 rounded-md border border-[#FCD34D] bg-white px-2.5 py-1.5 font-mono-num text-[11px] text-[#18181B]"
                  />
                  <button
                    type="button"
                    disabled={verifyingToken || !manualVerifyToken.trim()}
                    onClick={() => void verifyManualToken()}
                    className="rounded-md bg-[#18181B] px-2.5 py-1.5 text-[11px] font-medium text-white disabled:opacity-40"
                  >
                    {verifyingToken ? "验证中…" : "验证"}
                  </button>
                </div>
                <div className="mt-2 flex items-center justify-between text-[11px]">
                  <button
                    type="button"
                    disabled={resendingVerif}
                    onClick={async () => {
                      setResendingVerif(true);
                      try {
                        const res = await api.resendVerification(pendingVerify.ident);
                        setPendingVerify((cur) => (cur ? { ...cur, message: res.message } : null));
                      } catch (err) {
                        setError(err instanceof ApiProblemError ? err.detail : "重发失败");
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
                    收起
                  </button>
                </div>
              </div>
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
                    将认领席位「{invitePreview.shadow_display_name}」及其 {invitePreview.shadow_task_count} 项待办任务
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

        <div className="mb-4 flex rounded-xl bg-[#F4F4F5] p-1 text-xs font-medium">
          <button
            type="button"
            onClick={() => {
              setUserEditedMode(true);
              setMode("login");
              setError(null);
            }}
            className={`flex-1 rounded-lg py-1.5 transition-colors ${
              mode === "login" ? "bg-white text-[#18181B] shadow-2xs" : "text-[#71717A]"
            }`}
          >
            登录账号
          </button>
          <button
            type="button"
            onClick={() => {
              setUserEditedMode(true);
              setMode("register");
              setError(null);
            }}
            className={`flex-1 rounded-lg py-1.5 transition-colors ${
              mode === "register" ? "bg-white text-[#18181B] shadow-2xs" : "text-[#71717A]"
            }`}
          >
            注册新成员
          </button>
        </div>

        {initialized && mode === "register" && regMode === "closed" && (
          <div className="mb-3 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]">
            当前实例已关闭公开注册，请联系系统管理员创建或开启注册。
          </div>
        )}

        {initialized && mode === "register" && regMode === "invite_only" && !inviteCode.trim() && (
          <div className="mb-3 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]">
            当前实例为「仅限邀请注册」，请在下方填写团队邀请码后创建账号。
          </div>
        )}

        {initialized && mode === "register" && emailVerifOn && regMode !== "closed" && (
          <div className="mb-3 rounded-xl border border-[#C7D2FE] bg-[#EEF2FF]/60 px-3 py-2 text-[11px] text-[#312E81]">
            当前实例已开启<strong>邮箱验证</strong>：注册后需通过邮件链接或管理员验证令牌激活登录。
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex flex-col gap-3 text-xs">
          {mode === "login" ? (
            <label className="text-[#52525B]">
              <span>账号 ID 或绑定邮箱</span>
              <input
                required
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="linxi 或 you@company.com"
                className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2 text-sm text-[#18181B] outline-none focus:border-[#4F46E5]"
              />
            </label>
          ) : (
            <>
              <label className="text-[#52525B]">
                <div className="flex items-center justify-between">
                  <span>绑定邮箱</span>
                  <span className="text-[11px] text-[#A1A1AA]">唯一凭证，用于登录与精准搜索</span>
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
                  className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2 text-sm text-[#18181B] outline-none focus:border-[#4F46E5]"
                />
              </label>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="text-[#52525B]">
                  <div className="flex items-center justify-between">
                    <span>账号 ID（可自定）</span>
                  </div>
                  <div className="relative mt-1">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-mono-num text-xs text-[#A1A1AA]">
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
                      className="w-full rounded-lg border border-[#EAEAEF] py-2 pl-7 pr-3 font-mono-num text-sm text-[#18181B] outline-none focus:border-[#4F46E5]"
                    />
                  </div>
                </label>

                <label className="text-[#52525B]">
                  <span>账号昵称</span>
                  <input
                    required
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="例如 林希"
                    className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2 text-sm text-[#18181B] outline-none focus:border-[#4F46E5]"
                  />
                </label>
              </div>
            </>
          )}

          <label className="text-[#52525B]">
            <div className="flex items-center justify-between">
              <span>密码</span>
              {mode === "register" && strength.label && (
                <span className="text-[11px] text-[#71717A]">强度：{strength.label}</span>
              )}
            </div>
            <div className="relative mt-1">
              <input
                required
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="至少 6 位"
                className="w-full rounded-lg border border-[#EAEAEF] py-2 pl-3 pr-9 text-sm text-[#18181B] outline-none focus:border-[#4F46E5]"
              />
              <button
                type="button"
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#A1A1AA] hover:text-[#18181B]"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {mode === "register" && password.length > 0 && (
              <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[#F4F4F5]">
                <div
                  className={`h-full transition-all ${strength.color}`}
                  style={{ width: `${strength.pct}%` }}
                />
              </div>
            )}
          </label>

          {mode === "register" && (
            <label className="text-[#52525B]">
              确认密码
              <div className="relative mt-1">
                <input
                  required
                  type={showConfirm ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="再次输入密码"
                  className={`w-full rounded-lg border py-2 pl-3 pr-9 text-sm text-[#18181B] outline-none ${
                    passwordMismatch
                      ? "border-[#DC2626] focus:border-[#DC2626]"
                      : "border-[#EAEAEF] focus:border-[#4F46E5]"
                  }`}
                />
                <button
                  type="button"
                  aria-label={showConfirm ? "隐藏确认密码" : "显示确认密码"}
                  onClick={() => setShowConfirm((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#A1A1AA] hover:text-[#18181B]"
                >
                  {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {passwordMismatch && (
                <div className="mt-1 text-[11px] text-[#DC2626]">两次输入的密码不一致</div>
              )}
            </label>
          )}

          <label className="text-[#52525B]">
            团队邀请码{regMode === "invite_only" && mode === "register" && initialized ? "（必填）" : "（选填）"}
            <input
              type="text"
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value)}
              placeholder="如收到邀请或认领链接请填写"
              className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2 text-xs text-[#18181B] outline-none focus:border-[#4F46E5]"
            />
          </label>

          {error && (
            <div role="alert" className="rounded-lg bg-[#FEF2F2] px-3 py-2 text-xs text-[#DC2626]">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || passwordMismatch || regBlocked}
            className="mt-1 rounded-lg bg-[#18181B] py-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            {submitting
              ? "处理中…"
              : mode === "login"
                ? invitePreview
                  ? `登录并加入「${invitePreview.scope_name}」`
                  : "登录进入工作台"
                : invitePreview
                  ? `注册并加入「${invitePreview.scope_name}」`
                  : "创建账号并进入"}
          </button>
        </form>
      </div>
    </div>
  );
}
