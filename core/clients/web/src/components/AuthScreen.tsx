import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, Link2, Sparkles, UserCheck } from "lucide-react";
import { useT } from "../i18n";
import { api, ApiProblemError, formatFriendlyError, setStoredToken } from "../lib/api";
import type { Capabilities, InvitePreview } from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { CueMark } from "./CueMark";
import { AuthForgotForm } from "./auth/AuthForgotForm";
import { AuthResetForm } from "./auth/AuthResetForm";
import {
  EMAIL_RE,
  USERNAME_RE,
  getPasswordStrength,
  suggestHandleFromEmail,
} from "./auth/authHelpers";
import { PendingVerifyBanner, type PendingVerifyState } from "./auth/PendingVerifyBanner";
import { LanguageSwitcher } from "./ui/LanguageSwitcher";
import { PasswordInput } from "./ui/PasswordInput";

interface AuthScreenProps {
  initialized: boolean;
  capabilities?: Capabilities;
  initialVerifyToken?: string;
  initialResetToken?: string;
  onVerifyHandled?: () => void;
  onResetHandled?: () => void;
  onAuthenticated: () => void;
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
  const { t, tPlural } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const initialUrlInvite =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("invite") || ""
      : "";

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
  const [inviteCode, setInviteCode] = useState(initialUrlInvite);
  const [invitePreview, setInvitePreview] = useState<InvitePreview | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);

  const [pendingVerify, setPendingVerify] = useState<PendingVerifyState | null>(null);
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
        setVerifyBanner(t("auth.verifiedBanner", { username: res.username }));
        pushToast({ message: t("auth.verifiedToast"), tone: "success" });
        onVerifyHandled?.();
      })
      .catch((err) => {
        if (cancelled) return;
        setError(formatFriendlyError(err, t("auth.verifyInvalid")));
      })
      .finally(() => {
        if (!cancelled) setVerifyingUrlToken(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialVerifyToken, onVerifyHandled, pushToast, t]);

  useEffect(() => {
    const code = inviteCode.trim();
    if (!code || code.length < 6) {
      setInvitePreview(null);
      setInviteError(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const info = await api.previewInvite(code);
        if (cancelled) return;
        setInvitePreview(info);
        setInviteError(null);
        if (info.shadow_display_name) {
          setDisplayName((prev) => (prev.trim() ? prev : info.shadow_display_name || ""));
        }
      } catch (err) {
        if (cancelled) return;
        setInvitePreview(null);
        setInviteError(formatFriendlyError(err, t("auth.inviteInvalid")));
      }
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [inviteCode, t]);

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
      setError(t("auth.verifyTokenRequired"));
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
      setVerifyBanner(t("auth.verifiedBanner", { username: res.username }));
      pushToast({ message: t("auth.verifiedToast"), tone: "success" });
      onVerifyHandled?.();
    } catch (err) {
      setError(formatFriendlyError(err, t("auth.verifyTokenInvalid")));
    } finally {
      setVerifyingManualToken(false);
    }
  };

  const handleResendVerification = async () => {
    if (!pendingVerify) return;
    setResendingVerif(true);
    try {
      const res = await api.resendVerification(pendingVerify.ident);
      setPendingVerify((cur) => (cur ? { ...cur, message: res.message } : null));
    } catch (err) {
      setError(formatFriendlyError(err, t("auth.verifyResendFailed")));
    } finally {
      setResendingVerif(false);
    }
  };

  const handleForgotSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setForgotResult(null);
    const ident = forgotIdent.trim();
    if (!ident) {
      setError(t("auth.forgotIdentRequired"));
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.forgotPassword(ident);
      setForgotResult(res.message);
    } catch (err) {
      setError(formatFriendlyError(err, t("auth.forgotSendFailed")));
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const tok = resetTokenInput.trim();
    if (!tok) {
      setError(t("auth.resetTokenRequired"));
      return;
    }
    if (resetNewPassword.length < 6) {
      setError(t("auth.resetPasswordMin"));
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setError(t("auth.resetPasswordMismatch"));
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
      setVerifyBanner(t("auth.resetBanner", { username: res.username }));
      pushToast({ message: t("auth.resetToast"), tone: "success" });
      onResetHandled?.();
    } catch (err) {
      setError(formatFriendlyError(err, t("auth.resetFailed")));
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
        setError(t("auth.errEmailInvalid"));
        return;
      }
      if (username.trim() && !USERNAME_RE.test(username.trim())) {
        setError(t("auth.errUsernameInvalid"));
        return;
      }
      if (password.length < 6) {
        setError(t("auth.errPasswordMin"));
        return;
      }
      if (password !== confirmPassword) {
        setError(t("auth.passwordMismatch"));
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
            message: tPlural("auth.inviteClaimed", res.invite_claimed.reclaimed_tasks),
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
            message: tPlural("auth.inviteClaimed", res.invite_claimed.reclaimed_tasks),
            tone: "success",
          });
        }
        if (res.verification_required || !res.session_token) {
          setPendingVerify({
            ident: res.user.username,
            email: res.user.email || email.trim(),
            message: res.message || t("auth.accountCreatedVerify"),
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
        setError(formatFriendlyError(err, t("auth.submitError")));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const siteName = capabilities?.site?.site_name?.trim() || "OnCue";
  const rawSubtitle = capabilities?.site?.site_subtitle?.trim() || "";
  const BUILTIN_SUBTITLES = new Set([
    "团队协作与日程协调系统",
    "单人 / 团队统一排期工作台",
    "Team scheduling and coordination",
    "Team collaboration and schedule coordination",
  ]);
  const siteSubtitle =
    !rawSubtitle || BUILTIN_SUBTITLES.has(rawSubtitle) ? t("auth.defaultSubtitle") : rawSubtitle;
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
          <div className="min-w-0 flex-1">
            <div className="truncate text-base font-semibold tracking-tight text-[#0F172A]">
              {siteName}
            </div>
            <div className="truncate text-[11px] text-[#64748B]">{siteSubtitle}</div>
          </div>
          <LanguageSwitcher variant="compact" className="shrink-0" />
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
              <div className="font-semibold">{t("auth.initTitle")}</div>
              <p className="mt-0.5 text-[11px] leading-relaxed text-[#155E75]">
                {t("auth.initDesc")}
              </p>
            </div>
          </div>
        )}

        {verifyingUrlToken && (
          <div className="mb-4 rounded-xl border border-[#E2E8F0] bg-[#F4F7FA] p-3 text-xs text-[#475569]">
            {t("auth.verifyingEmail")}
          </div>
        )}

        {verifyBanner && (
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] p-3 text-xs text-[#065F46]">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#059669]" />
            <span>{verifyBanner}</span>
          </div>
        )}

        <PendingVerifyBanner
          pendingVerify={pendingVerify}
          verifyingUrlToken={verifyingUrlToken}
          verifyBanner={verifyBanner}
          manualVerifyToken={manualVerifyToken}
          setManualVerifyToken={setManualVerifyToken}
          verifyingManualToken={verifyingManualToken}
          resendingVerif={resendingVerif}
          onSubmitManualToken={submitManualVerifyToken}
          onResendVerification={handleResendVerification}
          onDismissPending={() => setPendingVerify(null)}
        />

        {invitePreview && (
          <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5]/80 p-3 text-xs text-[#065F46]">
            <Link2 className="mt-0.5 h-4 w-4 shrink-0 text-[#059669]" />
            <div>
              <div className="font-semibold">
                {t("auth.inviteBanner", {
                  inviter: invitePreview.inviter_name,
                  scope: invitePreview.scope_name,
                })}
              </div>
              {invitePreview.shadow_display_name && (
                <div className="mt-0.5 flex items-center gap-1 text-[11px]">
                  <UserCheck className="h-3.5 w-3.5" />
                  <span>
                    {tPlural("auth.inviteShadow", invitePreview.shadow_task_count, {
                      name: invitePreview.shadow_display_name,
                    })}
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
          <AuthForgotForm
            smtpConfigured={capabilities?.smtp_configured}
            forgotIdent={forgotIdent}
            setForgotIdent={setForgotIdent}
            forgotResult={forgotResult}
            error={error}
            submitting={submitting}
            onSubmit={handleForgotSubmit}
            onBackLogin={() => {
              setAuthView("auth");
              setError(null);
              setForgotResult(null);
            }}
            onGoReset={() => {
              setAuthView("reset");
              setError(null);
            }}
          />
        ) : authView === "reset" ? (
          <AuthResetForm
            resetTokenInput={resetTokenInput}
            setResetTokenInput={setResetTokenInput}
            resetNewPassword={resetNewPassword}
            setResetNewPassword={setResetNewPassword}
            resetConfirmPassword={resetConfirmPassword}
            setResetConfirmPassword={setResetConfirmPassword}
            error={error}
            submitting={submitting}
            onSubmit={handleResetSubmit}
            onBackLogin={() => {
              setAuthView("auth");
              setError(null);
              onResetHandled?.();
            }}
          />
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
                {t("auth.tabLogin")}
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
                {t("auth.tabRegister")}
              </button>
            </div>

            {initialized && mode === "register" && regMode === "closed" && (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]">
                <span>{t("auth.regClosed")}</span>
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
                    {t("auth.regClosedSwitchLogin")}
                  </button>
                )}
              </div>
            )}

            {initialized && mode === "register" && regMode === "invite_only" && !inviteCode.trim() && (
              <div className="mb-3 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]">
                {t("auth.regInviteOnly")}
              </div>
            )}

            {initialized && mode === "register" && emailVerifOn && regMode !== "closed" && (
              <div className="mb-3 rounded-xl border border-[#A5F3FC] bg-[#ECFEFF]/75 px-3 py-2 text-[11px] text-[#164E63]">
                {t("auth.regEmailVerifyNote")}
              </div>
            )}

            <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3 text-xs">
              {mode === "login" ? (
                <label className="text-[#475569]">
                  <span>{t("auth.usernameOrEmail")}</span>
                  <input
                    required
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder={t("auth.usernameOrEmailPlaceholder")}
                    className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-3 py-2 text-sm text-[#0F172A] outline-none focus:border-[#0E7490]"
                  />
                </label>
              ) : (
                <>
                  <label className="text-[#475569]">
                    <div className="flex items-center justify-between gap-2">
                      <span>{t("auth.email")}</span>
                      <span className="text-[11px] text-[#94A3B8]">{t("auth.emailHint")}</span>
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
                      placeholder={t("auth.emailPlaceholder")}
                      className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-3 py-2 text-sm text-[#0F172A] outline-none focus:border-[#0E7490]"
                    />
                  </label>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="text-[#475569]">
                      <div className="flex items-center justify-between">
                        <span>{t("auth.usernameOptional")}</span>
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
                          placeholder={t("auth.usernamePlaceholder")}
                          className="w-full rounded-lg border border-[#E2E8F0] py-2 pl-7 pr-3 font-mono-num text-sm text-[#0F172A] outline-none focus:border-[#0E7490]"
                        />
                      </div>
                    </label>

                    <label className="text-[#475569]">
                      <span>{t("auth.displayName")}</span>
                      <input
                        required
                        type="text"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder={t("auth.displayNamePlaceholder")}
                        className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-3 py-2 text-sm text-[#0F172A] outline-none focus:border-[#0E7490]"
                      />
                    </label>
                  </div>
                </>
              )}

              <div className="flex flex-col text-[#475569]">
                <div className="flex items-center justify-between">
                  <label htmlFor="auth-password-input">{t("auth.password")}</label>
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
                      {t("auth.forgotLink")}
                    </button>
                  )}
                  {mode === "register" && strength.label && (
                    <span className="text-[11px] text-[#64748B]">
                      {t("auth.strengthLabel", { level: strength.label })}
                    </span>
                  )}
                </div>
                <PasswordInput
                  id="auth-password-input"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t("auth.passwordPlaceholder")}
                />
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
                  {t("auth.confirmPassword")}
                  <PasswordInput
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder={t("auth.confirmPasswordPlaceholder")}
                    showLabel={t("auth.showConfirmPassword")}
                    hideLabel={t("auth.hideConfirmPassword")}
                    error={passwordMismatch}
                  />
                  {passwordMismatch && (
                    <div className="mt-1 text-[11px] text-[#DC2626]">{t("auth.passwordMismatch")}</div>
                  )}
                </label>
              )}

              {initialized && (
                <label className="text-[#475569]">
                  {regMode === "invite_only" && mode === "register"
                    ? t("auth.inviteCodeRequired")
                    : t("auth.inviteCodeOptional")}
                  <input
                    type="text"
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                    placeholder={t("auth.inviteCodePlaceholder")}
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
                  ? t("common.action.processing")
                  : mode === "login"
                    ? invitePreview
                      ? t("auth.submitLoginJoin", { scope: invitePreview.scope_name })
                      : t("auth.submitLogin")
                    : invitePreview
                      ? t("auth.submitRegisterJoin", { scope: invitePreview.scope_name })
                      : t("auth.submitRegister")}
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
