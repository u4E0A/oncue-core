import { useContext, useEffect, useState } from "react";
import { LogOut, ShieldCheck } from "lucide-react";
import { formatIntlDate, useT } from "../../i18n";
import { QueryClientContext } from "@tanstack/react-query";
import { api, formatFriendlyError, setStoredToken } from "../../lib/api";
import { resetClientSessionState } from "../../lib/sessionReset";
import type { AuthSessionInfo, Capabilities, User } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";

interface AccountTabProps {
  open?: boolean;
  user: User;
  capabilities: Capabilities | undefined;
  onChanged: () => void;
  onCloseDialog: () => void;
}

export function AccountTab({
  open = true,
  user,
  capabilities,
  onChanged,
  onCloseDialog,
}: AccountTabProps) {
  const { t, tPlural } = useT();
  const qc = useContext(QueryClientContext);
  const pushToast = useUIStore((s) => s.pushToast);

  const [sessions, setSessions] = useState<AuthSessionInfo[]>([]);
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

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api
      .listSessions()
      .then((r) => {
        if (!cancelled) setSessions(r.items);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  return (
    <div className="flex flex-col gap-5">
      <div className="rounded-xl border border-[#E2E8F0] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-[#0F172A]">
            {t("settings.account.profileHeading")}
          </span>
          {user.email && (
            <div className="flex items-center gap-2">
              <span
                className={`rounded px-2 py-0.5 text-[10px] font-medium ${
                  user.email_verified
                    ? "bg-[#ECFDF5] text-[#047857]"
                    : "bg-[#F1F5F9] text-[#64748B]"
                }`}
              >
                {user.email_verified
                  ? t("settings.account.emailVerified")
                  : t("settings.account.emailUnverified")}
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
                      pushToast({
                        message: formatFriendlyError(err, t("settings.account.sendFailed")),
                        tone: "warn",
                      });
                    } finally {
                      setResendingVerif(false);
                    }
                  }}
                  className="text-[11px] font-medium text-[#0E7490] hover:underline disabled:opacity-50"
                >
                  {resendingVerif
                    ? t("settings.account.sending")
                    : t("settings.account.resendVerif")}
                </button>
              )}
            </div>
          )}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="text-[#475569]">
            {t("settings.account.username")}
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
            {t("settings.account.displayName")}
            <input
              type="text"
              value={profileDisplayName}
              onChange={(e) => setProfileDisplayName(e.target.value)}
              className="cue-field mt-1 w-full rounded-lg px-2.5 py-2"
            />
          </label>
          <label className="text-[#475569]">
            {t("settings.account.email")}
            <input
              type="email"
              value={profileEmail}
              onChange={(e) => setProfileEmail(e.target.value)}
              placeholder={t("settings.account.emailPlaceholder")}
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
                pushToast({ message: t("settings.account.profileSaved"), tone: "success" });
                onChanged();
              } catch (err) {
                pushToast({
                  message: formatFriendlyError(err, t("settings.account.profileFailed")),
                  tone: "warn",
                });
              } finally {
                setSavingProfile(false);
              }
            }}
            className="rounded-lg bg-[#0F172A] px-4 py-1.5 font-medium text-white disabled:opacity-40"
          >
            {t("settings.account.saveProfile")}
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-[#E2E8F0] p-4">
        <div className="mb-3 flex items-center gap-1.5 font-semibold text-[#0F172A]">
          <ShieldCheck className="h-4 w-4 text-[#0E7490]" />
          <span>{t("settings.account.passwordHeading")}</span>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="text-[#475569]">
            {t("settings.account.currentPw")}
            <input
              type="password"
              value={currentPw}
              onChange={(e) => setCurrentPw(e.target.value)}
              className="cue-field mt-1 w-full rounded-lg px-2.5 py-2"
            />
          </label>
          <label className="text-[#475569]">
            {t("settings.account.newPw")}
            <input
              type="password"
              value={newPw}
              onChange={(e) => setNewPw(e.target.value)}
              className="cue-field mt-1 w-full rounded-lg px-2.5 py-2"
            />
          </label>
          <label className="text-[#475569]">
            {t("settings.account.confirmNewPw")}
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
            <span>{t("settings.account.revokeOthers")}</span>
          </label>
          <button
            type="button"
            disabled={changingPw || !currentPw || newPw.length < 6 || newPw !== confirmNewPw}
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
                      ? tPlural("settings.account.pwUpdatedRevoked", res.revoked_other_sessions)
                      : t("settings.account.pwUpdated"),
                  tone: "success",
                });
              } catch (err) {
                pushToast({
                  message: formatFriendlyError(err, t("settings.account.pwFailed")),
                  tone: "warn",
                });
              } finally {
                setChangingPw(false);
              }
            }}
            className="rounded-lg border border-[#E2E8F0] bg-white px-3.5 py-1.5 font-medium text-[#0F172A] hover:border-[#0E7490] disabled:opacity-40"
          >
            {t("settings.account.updatePw")}
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-[#E2E8F0] p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-[#0F172A]">
            {t("settings.account.sessionsHeading", { count: sessions.length })}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                try {
                  const res = await api.logoutAll(true);
                  const list = await api.listSessions();
                  setSessions(list.items);
                  pushToast({
                    message: tPlural("settings.account.loggedOutOthers", res.revoked_sessions),
                    tone: "info",
                  });
                } catch (err) {
                  pushToast({
                    message: formatFriendlyError(err, t("settings.account.logoutOthersFailed")),
                    tone: "warn",
                  });
                }
              }}
              className="rounded-lg border border-[#E2E8F0] px-2.5 py-1 text-[11px] text-[#475569] hover:border-[#0F172A]"
            >
              {t("settings.account.logoutOthers")}
            </button>
            <button
              type="button"
              onClick={async () => {
                await api.logoutAll(false).catch(() => {});
                setStoredToken(null);
                resetClientSessionState(qc);
                onCloseDialog();
                onChanged();
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1 text-[11px] font-medium text-[#DC2626]"
            >
              <LogOut className="h-3 w-3" />
              {t("settings.account.logoutAll")}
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
                  <span className="font-mono-num text-[11px] text-[#0F172A]">{s.session_id}</span>
                  {s.is_current && (
                    <span className="rounded bg-[#ECFDF5] px-1.5 py-0.5 text-[10px] font-medium text-[#047857]">
                      {t("settings.account.currentDevice")}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 text-[10px] text-[#64748B]">
                  {t("settings.account.sessionMeta", {
                    created: formatIntlDate(new Date(s.created_at), {
                      year: "numeric",
                      month: "2-digit",
                      day: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                      hour12: false,
                    }),
                    expires: formatIntlDate(new Date(s.expires_at), {
                      year: "numeric",
                      month: "2-digit",
                      day: "2-digit",
                    }),
                  })}
                </div>
              </div>
              {!s.is_current && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await api.revokeSession(s.session_id);
                      const list = await api.listSessions();
                      setSessions(list.items);
                      pushToast({ message: t("settings.account.revoked"), tone: "info" });
                    } catch (err) {
                      pushToast({
                        message: formatFriendlyError(err, t("settings.account.revokeFailed")),
                        tone: "warn",
                      });
                    }
                  }}
                  className="text-[11px] text-[#DC2626] hover:underline"
                >
                  {t("settings.account.revoke")}
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
