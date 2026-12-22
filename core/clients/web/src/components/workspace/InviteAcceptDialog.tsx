import * as Dialog from "@radix-ui/react-dialog";
import { useT } from "../../i18n";
import type { InvitePreview } from "../../lib/types";

interface InviteAcceptDialogProps {
  pendingInvite: { code: string; preview: InvitePreview } | null;
  acceptingInvite: boolean;
  onDismiss: () => void;
  onAccept: (code: string) => Promise<void>;
}

export function InviteAcceptDialog({
  pendingInvite,
  acceptingInvite,
  onDismiss,
  onAccept,
}: InviteAcceptDialogProps) {
  const { t, tPlural } = useT();
  if (!pendingInvite) return null;

  return (
    <Dialog.Root
      open={Boolean(pendingInvite)}
      onOpenChange={(open) => {
        if (!open && !acceptingInvite) onDismiss();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[92vw] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-2xl">
          <Dialog.Title className="text-sm font-semibold text-[#0F172A]">
            {t("auth.inviteAcceptTitle")}
          </Dialog.Title>
          <Dialog.Description className="mt-1.5 text-xs text-[#475569]">
            {t("auth.inviteAcceptDesc", {
              inviter: pendingInvite.preview.inviter_name,
              scope: pendingInvite.preview.scope_name,
            })}
          </Dialog.Description>
          {pendingInvite.preview.shadow_display_name && (
            <div className="mt-3 rounded-xl border border-[#A5F3FC] bg-[#ECFEFF]/70 px-3 py-2.5 text-xs text-[#155E75]">
              {tPlural("auth.inviteAcceptShadow", pendingInvite.preview.shadow_task_count, {
                name: pendingInvite.preview.shadow_display_name,
              })}
            </div>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              disabled={acceptingInvite}
              onClick={onDismiss}
              className="rounded-lg border border-[#E2E8F0] px-3 py-1.5 text-xs font-medium text-[#475569] hover:bg-[#F8FAFC] disabled:opacity-60"
            >
              {t("auth.inviteDecline")}
            </button>
            <button
              type="button"
              disabled={acceptingInvite}
              onClick={() => void onAccept(pendingInvite.code)}
              className="rounded-lg bg-[#0E7490] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0C5F76] disabled:opacity-60"
            >
              {acceptingInvite ? t("auth.inviteAcceptJoining") : t("auth.inviteAcceptConfirm")}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
