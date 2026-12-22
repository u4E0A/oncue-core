import * as Dialog from "@radix-ui/react-dialog";
import { Download, X } from "lucide-react";
import { useT } from "../../i18n";
import { formatBytes } from "../../lib/format";
import type { TaskAttachmentItem } from "../../lib/types";

interface AttachmentLightboxProps {
  attachment: TaskAttachmentItem | null;
  previewUrl?: string;
  onClose: () => void;
  onDownload: (att: TaskAttachmentItem) => void;
}

export function AttachmentLightbox({
  attachment,
  previewUrl,
  onClose,
  onDownload,
}: AttachmentLightboxProps) {
  const { t } = useT();
  if (!attachment || !previewUrl) return null;

  return (
    <Dialog.Root
      open={Boolean(attachment)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-slate-950/75 backdrop-blur-xs" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[101] flex max-h-[90vh] w-[92vw] max-w-3xl -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-2xl border border-[#E2E8F0] bg-white p-4 shadow-2xl outline-none">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <Dialog.Title className="truncate text-sm font-semibold text-[#0F172A]">
                {attachment.filename}
              </Dialog.Title>
              <Dialog.Description className="font-mono-num text-[11px] text-[#64748B]">
                {formatBytes(attachment.size_bytes)}
              </Dialog.Description>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => onDownload(attachment)}
                className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC]"
              >
                <Download className="h-3.5 w-3.5" />
                {t("common.action.download")}
              </button>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label={t("inspector.attach.lightboxCloseAria")}
                  className="rounded-lg p-1.5 text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                >
                  <X className="h-4 w-4" />
                </button>
              </Dialog.Close>
            </div>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-xl bg-[#F8FAFC] p-2">
            <img
              src={previewUrl}
              alt={attachment.filename}
              className="max-h-[70vh] max-w-full rounded-lg object-contain"
            />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
