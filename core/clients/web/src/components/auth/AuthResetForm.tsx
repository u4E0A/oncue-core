import type { FormEvent } from "react";
import { useT } from "../../i18n";

interface AuthResetFormProps {
  resetTokenInput: string;
  setResetTokenInput: (v: string) => void;
  resetNewPassword: string;
  setResetNewPassword: (v: string) => void;
  resetConfirmPassword: string;
  setResetConfirmPassword: (v: string) => void;
  error: string | null;
  submitting: boolean;
  onSubmit: (e: FormEvent) => Promise<void>;
  onBackLogin: () => void;
}

export function AuthResetForm({
  resetTokenInput,
  setResetTokenInput,
  resetNewPassword,
  setResetNewPassword,
  resetConfirmPassword,
  setResetConfirmPassword,
  error,
  submitting,
  onSubmit,
  onBackLogin,
}: AuthResetFormProps) {
  const { t } = useT();
  return (
    <form onSubmit={(e) => void onSubmit(e)} className="flex flex-col gap-3 text-xs">
      <div className="flex items-center justify-between">
        <h2 className="m-0 text-sm font-semibold text-[#0F172A]">{t("auth.resetTitle")}</h2>
        <button
          type="button"
          onClick={onBackLogin}
          className="text-xs text-[#64748B] hover:text-[#0F172A]"
        >
          {t("auth.backToLogin")}
        </button>
      </div>
      <label className="text-[#475569]">
        <span>{t("auth.resetTokenLabel")}</span>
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
        <span>{t("auth.resetNewPassword")}</span>
        <input
          required
          type="password"
          value={resetNewPassword}
          onChange={(e) => setResetNewPassword(e.target.value)}
          placeholder={t("auth.passwordPlaceholder")}
          className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-3 py-2 text-sm text-[#0F172A] outline-none focus:border-[#0E7490]"
        />
      </label>
      <label className="text-[#475569]">
        <span>{t("auth.resetConfirmPassword")}</span>
        <input
          required
          type="password"
          value={resetConfirmPassword}
          onChange={(e) => setResetConfirmPassword(e.target.value)}
          placeholder={t("auth.resetConfirmPasswordPlaceholder")}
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
        {submitting ? t("auth.resetSubmitting") : t("auth.resetSubmit")}
      </button>
    </form>
  );
}
