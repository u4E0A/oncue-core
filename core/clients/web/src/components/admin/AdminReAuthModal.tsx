import type { FormEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useT } from "../../i18n";

interface AdminReAuthModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reAuthPassword: string;
  setReAuthPassword: (v: string) => void;
  reAuthError: string | null;
  reAuthSubmitting: boolean;
  onSubmit: (e: FormEvent) => Promise<void>;
}

export function AdminReAuthModal({
  open,
  onOpenChange,
  reAuthPassword,
  setReAuthPassword,
  reAuthError,
  reAuthSubmitting,
  onSubmit,
}: AdminReAuthModalProps) {
  const { t } = useT();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[#0F172A]/35 backdrop-blur-[1.5px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[92vw] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border border-[#E5E7EB] bg-white p-5 shadow-2xl outline-none">
          <Dialog.Title className="text-sm font-semibold text-[#111827]">
            {t("admin.reauth.title")}
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-xs leading-relaxed text-[#6B7280]">
            {t("admin.reauth.desc")}
          </Dialog.Description>
          <form onSubmit={(e) => void onSubmit(e)} className="mt-4 flex flex-col gap-3 text-xs">
            <input
              required
              autoFocus
              type="password"
              value={reAuthPassword}
              onChange={(e) => setReAuthPassword(e.target.value)}
              placeholder={t("admin.reauth.passwordPlaceholder")}
              className="w-full rounded-md border border-[#D1D5DB] px-3 py-2 text-sm text-[#111827] outline-none focus:border-[#111827]"
            />
            {reAuthError && (
              <div role="alert" className="rounded-md bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]">
                {reAuthError}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => onOpenChange(false)}
                className="rounded-md border border-[#D1D5DB] px-3 py-1.5 text-xs text-[#4B5563]"
              >
                {t("common.action.cancel")}
              </button>
              <button
                type="submit"
                disabled={reAuthSubmitting || !reAuthPassword}
                className="rounded-md bg-[#111827] px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-45"
              >
                {reAuthSubmitting ? t("admin.stepup.verifying") : t("admin.reauth.submit")}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
