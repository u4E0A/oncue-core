import type { FormEvent } from "react";
import { ArrowLeft } from "lucide-react";
import { useT } from "../../i18n";
import type { User } from "../../lib/types";
import { LanguageSwitcher } from "../ui/LanguageSwitcher";

interface AdminStepUpScreenProps {
  user: User | null;
  userLoading: boolean;
  stepUpChecking: boolean;
  adminEnabled: boolean;
  stepUpPassword: string;
  setStepUpPassword: (v: string) => void;
  stepUpError: string | null;
  stepUpSubmitting: boolean;
  onStepUp: (e: FormEvent) => Promise<void>;
  onBackWorkspace: () => void;
  onGoLogin: () => void;
}

export function AdminStepUpScreen({
  user,
  userLoading,
  stepUpChecking,
  adminEnabled,
  stepUpPassword,
  setStepUpPassword,
  stepUpError,
  stepUpSubmitting,
  onStepUp,
  onBackWorkspace,
  onGoLogin,
}: AdminStepUpScreenProps) {
  const { t } = useT();
  if (userLoading || stepUpChecking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8F9FA] text-xs text-[#6B7280]">
        {t("common.action.loading")}
      </div>
    );
  }

  if (!adminEnabled) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F8F9FA] px-4 text-xs text-[#4B5563]">
        <p className="text-sm font-medium text-[#111827]">
          {t("admin.console.disabledEnv")}
        </p>
        <button
          type="button"
          onClick={onBackWorkspace}
          className="rounded-md bg-[#111827] px-3.5 py-1.5 font-medium text-white"
        >
          {t("admin.nav.backWorkspace")}
        </button>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F8F9FA] px-4 text-xs text-[#4B5563]">
        <p className="text-sm font-medium text-[#111827]">{t("admin.console.loginRequired")}</p>
        <button
          type="button"
          onClick={onGoLogin}
          className="rounded-md bg-[#111827] px-3.5 py-1.5 font-medium text-white"
        >
          {t("admin.console.goLogin")}
        </button>
      </div>
    );
  }

  if (!user.is_instance_admin) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F8F9FA] px-4 text-xs text-[#4B5563]">
        <p className="text-sm font-medium text-[#111827]">{t("admin.console.noPermission")}</p>
        <button
          type="button"
          onClick={onBackWorkspace}
          className="rounded-md bg-[#111827] px-3.5 py-1.5 font-medium text-white"
        >
          {t("admin.nav.backWorkspace")}
        </button>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F8F9FA] px-4">
      <div className="w-full max-w-[360px] rounded-xl border border-[#E5E7EB] bg-white p-6 shadow-xs">
        <div className="mb-5">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-[#6B7280]">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-[#111827]" />
              <span>OnCue Admin</span>
            </div>
            <LanguageSwitcher variant="compact" />
          </div>
          <h1 className="mt-2 text-base font-semibold tracking-tight text-[#111827]">
            {t("admin.stepup.title")}
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-[#6B7280]">
            {t("admin.stepup.desc", { username: user.username })}
          </p>
        </div>

        <form onSubmit={(e) => void onStepUp(e)} className="flex flex-col gap-3 text-xs">
          <label className="text-[#374151]">
            {t("admin.stepup.passwordLabel")}
            <input
              required
              autoFocus
              type="password"
              value={stepUpPassword}
              onChange={(e) => setStepUpPassword(e.target.value)}
              placeholder={t("admin.stepup.passwordPlaceholder")}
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
            {stepUpSubmitting ? t("admin.stepup.verifying") : t("admin.stepup.continue")}
          </button>
        </form>

        <button
          type="button"
          onClick={onBackWorkspace}
          className="mt-4 inline-flex items-center gap-1 text-xs text-[#6B7280] hover:text-[#111827]"
        >
          <ArrowLeft className="h-3 w-3" />
          {t("admin.nav.backWorkspace")}
        </button>
      </div>
    </div>
  );
}
