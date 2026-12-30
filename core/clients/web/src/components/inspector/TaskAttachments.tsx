import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRightLeft, Download, Loader2, Paperclip, Trash2, Upload } from "lucide-react";
import { useT } from "../../i18n";
import { api, formatLimitBytes } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import type { Capabilities, ScopeMember, TaskAttachmentItem, TaskCard } from "../../lib/types";
import { useAsyncRunner } from "../../hooks/useAsyncRunner";
import { useUIStore } from "../../store/uiStore";
import { InlineConfirm } from "../ui/InlineConfirm";
import { CueSelect } from "../ui/CueSelect";
import { AttachmentLightbox } from "./AttachmentLightbox";
import { isSafeImagePreview, useAttachmentPreviews } from "./useAttachmentPreviews";
import { useTaskItems } from "./useTaskItems";

interface TaskAttachmentsProps {
  task: TaskCard;
  capabilities?: Capabilities;
  scopeMembers?: ScopeMember[];
  organizationId?: string | null;
  currentUserId?: string;
  isScopeAdmin?: boolean;
  onChanged: () => void;
}

export function TaskAttachments({
  task,
  capabilities,
  scopeMembers = [],
  organizationId,
  currentUserId,
  isScopeAdmin = false,
  onChanged,
}: TaskAttachmentsProps) {
  const { t } = useT();
  const closed = task.state === "DONE" || task.state === "CANCELLED_NOTICE";
  const pushToast = useUIStore((s) => s.pushToast);
  const {
    items: attachments,
    loading: attachmentsLoading,
    updateItems: setAttachments,
  } = useTaskItems(task, api.listTaskAttachments);
  const { busyKey, run } = useAsyncRunner(t("inspector.attach.opFailed"));
  const uploadingAttachment = busyKey === "upload";
  const deleting = busyKey === "delete";
  const [attachmentDragOver, setAttachmentDragOver] = useState(false);
  const previewUrls = useAttachmentPreviews(attachments);
  const [lightboxAtt, setLightboxAtt] = useState<TaskAttachmentItem | null>(null);
  const [transferringAttId, setTransferringAttId] = useState<string | null>(null);
  const [transferTarget, setTransferTarget] = useState<string>("");
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);

  async function download(att: TaskAttachmentItem) {
    await run(() => api.downloadTaskAttachment(att), {
      key: "download",
      errorFallback: t("inspector.attach.downloadFailed"),
    });
  }

  async function remove(att: TaskAttachmentItem) {
    if (closed) return false;
    let ok = false;
    await run(
      async () => {
        await api.deleteTaskAttachment(att.attachment_id);
        setAttachments((prev) =>
          prev.filter((x) => x.attachment_id !== att.attachment_id)
        );
        onChanged();
        pushToast({ message: t("inspector.attach.deleted", { name: att.filename }), tone: "info" });
        ok = true;
      },
      { key: "delete", errorFallback: t("inspector.attach.deleteFailed") }
    );
    return ok;
  }

  const uploadFiles = useCallback(
    async (files: File[]) => {
      if (closed || !files.length || attachmentsLoading || uploadingAttachment) {
        return;
      }
      const maxCount = capabilities?.max_attachments_per_task ?? 20;
      const maxBytes = capabilities?.max_attachment_bytes ?? 20 * 1024 * 1024;
      if (attachments.length + files.length > maxCount) {
        pushToast({
          message: t("inspector.attach.maxCount", {
            max: maxCount,
            current: attachments.length,
          }),
          tone: "warn",
        });
        return;
      }
      for (const f of files) {
        if (f.size === 0) {
          pushToast({ message: t("inspector.attach.fileEmpty", { name: f.name }), tone: "warn" });
          return;
        }
        if (f.size > maxBytes) {
          pushToast({
            message: t("inspector.attach.fileTooLarge", {
              name: f.name,
              limit: formatLimitBytes(maxBytes),
            }),
            tone: "warn",
          });
          return;
        }
      }
      let changed = false;
      await run(
        async () => {
          try {
            for (const f of files) {
              const res = await api.uploadTaskAttachment(task.task_id, f);
              changed = true;
              setAttachments((prev) =>
                prev.some((item) => item.attachment_id === res.attachment.attachment_id)
                  ? prev
                  : [...prev, res.attachment]
              );
            }
            pushToast({
              message:
                files.length > 1
                  ? t("inspector.attach.uploadedMany", { count: files.length })
                  : t("inspector.attach.uploadedOne", { name: files[0].name }),
              tone: "info",
            });
          } finally {
            if (changed) onChanged();
          }
        },
        { key: "upload", errorFallback: t("inspector.attach.uploadFailed"), capabilities }
      );
    },
    [
      attachments.length,
      attachmentsLoading,
      uploadingAttachment,
      closed,
      capabilities,
      task.task_id,
      setAttachments,
      onChanged,
      pushToast,
      run,
      t,
    ]
  );

  const extractClipboardImages = useCallback((clipboardData: DataTransfer | null): File[] => {
    if (!clipboardData) return [];
    const files: File[] = [];
    if (clipboardData.items) {
      for (const item of Array.from(clipboardData.items)) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
    }
    if (files.length === 0 && clipboardData.files) {
      for (const f of Array.from(clipboardData.files)) {
        if (f.type.startsWith("image/")) files.push(f);
      }
    }
    return files;
  }, []);

  useEffect(() => {
    if (closed) return;
    const onWindowPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const images = extractClipboardImages(e.clipboardData);
      if (images.length > 0) {
        e.preventDefault();
        void uploadFiles(images);
      }
    };
    window.addEventListener("paste", onWindowPaste);
    return () => window.removeEventListener("paste", onWindowPaste);
  }, [closed, extractClipboardImages, uploadFiles]);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 font-medium text-[#475569]">
          <Paperclip className="h-3.5 w-3.5 text-[#64748B]" />
          <span>{t("inspector.attach.heading")}</span>
          {attachments.length > 0 && (
            <span className="font-mono-num rounded-full bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] font-semibold text-[#475569]">
              {attachments.length}
            </span>
          )}
        </span>
        <div>
          <input
            disabled={closed}
            ref={attachmentInputRef}
            type="file"
            multiple
            aria-label={t("inspector.attach.uploadAria")}
            className="hidden"
            onChange={async (e) => {
              const picked = e.target.files ? Array.from(e.target.files) : [];
              e.target.value = "";
              await uploadFiles(picked);
            }}
          />
          <button
            type="button"
            disabled={closed || attachmentsLoading || uploadingAttachment}
            onClick={() => attachmentInputRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1 text-[11px] font-medium text-[#0F172A] transition-colors hover:border-[#0E7490] hover:text-[#0E7490] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {uploadingAttachment ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Upload className="h-3 w-3" />
            )}
            <span>
              {uploadingAttachment
                ? t("inspector.attach.uploading")
                : t("inspector.attach.add")}
            </span>
          </button>
        </div>
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!closed) setAttachmentDragOver(true);
        }}
        onDragLeave={() => setAttachmentDragOver(false)}
        onDrop={async (e) => {
          e.preventDefault();
          setAttachmentDragOver(false);
          const dropped = e.dataTransfer?.files
            ? Array.from(e.dataTransfer.files)
            : [];
          await uploadFiles(dropped);
        }}
        onPaste={(e) => {
          if (closed) return;
          const images = extractClipboardImages(e.clipboardData);
          if (images.length > 0) {
            e.preventDefault();
            e.stopPropagation();
            void uploadFiles(images);
          }
        }}
        className={`rounded-xl border transition-colors ${
          attachmentDragOver
            ? "border-[#0E7490] bg-[#ECFEFF]/50"
            : "border-[#CBD5E1] bg-white"
        }`}
      >
        {attachmentsLoading ? (
          <div className="flex items-center gap-2 px-3 py-2.5 text-[11px] text-[#64748B]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>{t("inspector.attach.loading")}</span>
          </div>
        ) : attachments.length === 0 ? (
          <div className="px-3 py-2.5 text-[11px] text-[#64748B]">
            {t("inspector.attach.empty")}
          </div>
        ) : (
          <ul className="divide-y divide-[#F1F5F9]">
            {attachments.map((att) => {
              const thumbUrl = isSafeImagePreview(att)
                ? previewUrls[att.attachment_id]
                : undefined;
              return (
              <li
                key={att.attachment_id}
                className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-[#F8FAFC]/80"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  {thumbUrl && (
                    <button
                      type="button"
                      aria-label={t("inspector.attach.previewAria", { name: att.filename })}
                      onClick={() => setLightboxAtt(att)}
                      className="h-9 w-9 shrink-0 overflow-hidden rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] transition-opacity hover:opacity-90"
                    >
                      <img
                        src={thumbUrl}
                        alt={att.filename}
                        className="h-full w-full object-cover"
                      />
                    </button>
                  )}
                  <div className="min-w-0 flex-1">
                    <div
                      title={att.filename}
                      className="truncate text-xs font-medium text-[#0F172A]"
                    >
                      {att.filename}
                    </div>
                    <div className="font-mono-num mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[#64748B]">
                      <span>{formatBytes(att.size_bytes)}</span>
                      <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 font-sans text-[10px] text-[#475569]">
                        {att.resource_owner_type === "organization"
                          ? t("inspector.attach.ownerOrg")
                          : t("inspector.attach.ownerUser")}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {!closed &&
                    (isScopeAdmin ||
                      (Boolean(currentUserId) &&
                        att.resource_owner_type === "user" &&
                        att.resource_owner_id === currentUserId)) &&
                    (Boolean(organizationId) ||
                      scopeMembers.filter((m) => m.status === "ACTIVE").length > 1) && (() => {
                      const ownerChoices = [
                        ...(organizationId && att.resource_owner_type !== "organization"
                          ? [
                              {
                                value: `organization:${organizationId}`,
                                label: t("inspector.attach.ownerOrg"),
                              },
                            ]
                          : []),
                        ...scopeMembers
                          .filter(
                            (m) =>
                              m.status === "ACTIVE" &&
                              (isScopeAdmin || m.user_id === currentUserId) &&
                              !(att.resource_owner_type === "user" && m.user_id === att.resource_owner_id)
                          )
                          .map((m) => ({
                            value: `user:${m.user_id}`,
                            label: m.display_name,
                          })),
                      ];
                      if (ownerChoices.length === 0) return null;
                      const isPicking = transferringAttId === att.attachment_id;
                      const resolvedTarget = ownerChoices.some((o) => o.value === transferTarget)
                        ? transferTarget
                        : ownerChoices[0].value;
                      return isPicking ? (
                        <div className="flex items-center gap-1">
                          <CueSelect
                            ariaLabel={t("inspector.attach.transferTitle")}
                            size="sm"
                            value={resolvedTarget}
                            onValueChange={setTransferTarget}
                            options={ownerChoices}
                          />
                          <button
                            type="button"
                            disabled={busyKey === `xfer:${att.attachment_id}`}
                            onClick={() => {
                              const sep = resolvedTarget.indexOf(":");
                              const targetType = resolvedTarget.slice(0, sep) as "user" | "organization";
                              const targetId = resolvedTarget.slice(sep + 1);
                              void run(
                                async () => {
                                  const res = await api.transferTaskAttachment(att.attachment_id, {
                                    to_owner_type: targetType,
                                    to_owner_id: targetId,
                                    reason: "manual_transfer",
                                  });
                                  setAttachments((prev) =>
                                    prev.map((x) =>
                                      x.attachment_id === att.attachment_id ? res.attachment : x
                                    )
                                  );
                                  setTransferringAttId(null);
                                  onChanged();
                                  pushToast({
                                    message: t("inspector.attach.transferred"),
                                    tone: "success",
                                  });
                                },
                                { key: `xfer:${att.attachment_id}`, capabilities }
                              );
                            }}
                            className="rounded bg-[#0E7490] px-1.5 py-0.5 text-[10px] font-medium text-white disabled:opacity-50"
                          >
                            {t("common.action.confirm")}
                          </button>
                          <button
                            type="button"
                            onClick={() => setTransferringAttId(null)}
                            className="text-[10px] text-[#64748B]"
                          >
                            {t("common.action.cancel")}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          title={t("inspector.attach.transferTitle")}
                          onClick={() => {
                            setTransferTarget(ownerChoices[0].value);
                            setTransferringAttId(att.attachment_id);
                          }}
                          className="rounded-md p-1 text-[#475569] transition-colors hover:bg-[#F1F5F9] hover:text-[#0E7490]"
                        >
                          <ArrowRightLeft className="h-3.5 w-3.5" />
                        </button>
                      );
                    })()}
                  <button
                    type="button"
                    aria-label={t("inspector.attach.downloadAria", { name: att.filename })}
                    title={t("inspector.attach.downloadTitle")}
                    onClick={() => void download(att)}
                    className="rounded-md p-1 text-[#475569] transition-colors hover:bg-[#F1F5F9] hover:text-[#0E7490]"
                  >
                    <Download className="h-3.5 w-3.5" />
                  </button>
                  <InlineConfirm
                    variant="icon"
                    size="xs"
                    disabled={closed || deleting}
                    busy={deleting}
                    triggerAriaLabel={t("inspector.attach.deleteAria", { name: att.filename })}
                    triggerTitle={t("inspector.attach.deleteTitle")}
                    triggerLabel=""
                    triggerIcon={<Trash2 className="h-3.5 w-3.5" />}
                    confirmLabel={t("inspector.attach.confirmDelete")}
                    confirmWrapperClassName="flex items-center gap-1"
                    onConfirm={() => remove(att)}
                  />
                </div>
              </li>
              );
            })}
          </ul>
        )}
      </div>

      <AttachmentLightbox
        attachment={lightboxAtt}
        previewUrl={lightboxAtt ? previewUrls[lightboxAtt.attachment_id] : undefined}
        onClose={() => setLightboxAtt(null)}
        onDownload={(att) => void download(att)}
      />
    </div>
  );
}
