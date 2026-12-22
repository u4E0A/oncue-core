import { MailCheck } from "lucide-react";
import { useT } from "../../i18n";

export interface PendingVerifyState {
  ident: string;
  email: string;
  message: string;
}

interface PendingVerifyBannerProps {
  pendingVerify: PendingVerifyState | null;
  verifyingUrlToken: boolean;
  verifyBanner: string | null;
  manualVerifyToken: string;
  setManualVerifyToken: (v: string) => void;
  verifyingManualToken: boolean;
  resendingVerif: boolean;
  onSubmitManualToken: () => Promise<void>;
  onResendVerification: () => Promise<void>;
  onDismissPending: () => void;
}

export function PendingVerifyBanner({
  pendingVerify,
  verifyingUrlToken,
  verifyBanner,
  manualVerifyToken,
  setManualVerifyToken,
  verifyingManualToken,
  resendingVerif,
  onSubmitManualToken,
  onResendVerification,
  onDismissPending,
}: PendingVerifyBannerProps) {
  const { t } = useT();
  if (pendingVerify) {
    return (
      <div className="mb-4 rounded-xl border border-[#FCD34D] bg-[#FFFBEB] p-3.5 text-xs text-[#92400E]">
        <div className="flex items-start gap-2">
          <MailCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706]" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold">{t("auth.pendingVerifyTitle")}</div>
            <p className="mt-1 text-[11px] leading-relaxed">{pendingVerify.message}</p>
            <div className="mt-2.5 flex gap-1.5">
              <input
                type="text"
                value={manualVerifyToken}
                onChange={(e) => setManualVerifyToken(e.target.value)}
                placeholder={t("auth.pendingVerifyPlaceholder")}
                aria-label={t("auth.pendingVerifyAria")}
                className="font-mono-num min-w-0 flex-1 rounded-md border border-[#FDE68A] bg-white px-2 py-1 text-[11px] text-[#0F172A] outline-none"
              />
              <button
                type="button"
                disabled={verifyingManualToken || !manualVerifyToken.trim()}
                onClick={() => void onSubmitManualToken()}
                className="shrink-0 rounded-md bg-[#92400E] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#78350F] disabled:opacity-45"
              >
                {verifyingManualToken ? t("auth.pendingVerifySubmitting") : t("auth.pendingVerifySubmit")}
              </button>
            </div>
            <div className="mt-2.5 flex items-center justify-between text-[11px]">
              <button
                type="button"
                disabled={resendingVerif}
                onClick={() => void onResendVerification()}
                className="font-medium text-[#92400E] underline hover:text-[#78350F] disabled:opacity-50"
              >
                {resendingVerif ? t("auth.pendingVerifyResending") : t("auth.pendingVerifyResend")}
              </button>
              <button
                type="button"
                onClick={onDismissPending}
                className="text-[#B45309] hover:text-[#78350F]"
              >
                {t("auth.backToLogin")}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (
    typeof window !== "undefined" &&
    window.location.pathname === "/verify-email" &&
    !verifyingUrlToken &&
    !verifyBanner
  ) {
    return (
      <div className="mb-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs">
        <div className="font-medium text-[#0F172A]">{t("auth.manualVerifyTitle")}</div>
        <div className="mt-2 flex gap-1.5">
          <input
            type="text"
            value={manualVerifyToken}
            onChange={(e) => setManualVerifyToken(e.target.value)}
            placeholder="oc_evf_..."
            aria-label={t("auth.pendingVerifyAria")}
            className="cue-field font-mono-num min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-xs"
          />
          <button
            type="button"
            disabled={verifyingManualToken || !manualVerifyToken.trim()}
            onClick={() => void onSubmitManualToken()}
            className="rounded-lg bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-45"
          >
            {verifyingManualToken ? t("auth.pendingVerifySubmitting") : t("auth.pendingVerifySubmit")}
          </button>
        </div>
      </div>
    );
  }

  return null;
}
