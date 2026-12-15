import { useCallback, useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Download, Loader2, Paperclip, Trash2, Upload, X } from "lucide-react";
import { api, ApiProblemError, formatFriendlyError, formatLimitBytes } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import type { Capabilities, TaskAttachmentItem, TaskCard } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { useTaskItems } from "./useTaskItems";

const SAFE_IMAGE_PREVIEW_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

function isSafeImagePreview(att: TaskAttachmentItem): boolean {
  const mime = (att.content_type || "").split(";")[0].trim().toLowerCase();
  return SAFE_IMAGE_PREVIEW_TYPES.has(mime);
}

interface TaskAttachmentsProps {
  task: TaskCard;
  capabilities?: Capabilities;
  onChanged: () => void;
}

export function TaskAttachments({ task, capabilities, onChanged }: TaskAttachmentsProps) {
  const { pushToast, openSettings } = useUIStore();
  const {
    items: attachments,
    loading: attachmentsLoading,
    updateItems: setAttachments,
  } = useTaskItems(task, api.listTaskAttachments);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [attachmentDragOver, setAttachmentDragOver] = useState(false);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [lightboxAtt, setLightboxAtt] = useState<TaskAttachmentItem | null>(null);
  const previewUrlsRef = useRef<Record<string, string>>({});
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    previewUrlsRef.current = previewUrls;
  }, [previewUrls]);

  useEffect(() => {
    return () => {
      Object.values(previewUrlsRef.current).forEach((url) => {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(url);
        }
      });
    };
  }, []);

  useEffect(() => {
    const activeIds = new Set(attachments.map((a) => a.attachment_id));
    setPreviewUrls((prev) => {
      let removed = false;
      const next: Record<string, string> = {};
      for (const [id, url] of Object.entries(prev)) {
        if (activeIds.has(id)) {
          next[id] = url;
        } else {
          removed = true;
          if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
            URL.revokeObjectURL(url);
          }
        }
      }
      return removed ? next : prev;
    });

    if (typeof api.fetchAttachmentBlobUrl !== "function") return;
    const toFetch = attachments.filter(
      (att) => isSafeImagePreview(att) && !previewUrlsRef.current[att.attachment_id]
    );
    if (toFetch.length === 0) return;

    let cancelled = false;
    void (async () => {
      for (const att of toFetch) {
        try {
          const url = await api.fetchAttachmentBlobUrl(att);
          if (cancelled) {
            URL.revokeObjectURL?.(url);
            continue;
          }
          setPreviewUrls((prev) => {
            if (prev[att.attachment_id]) {
              URL.revokeObjectURL?.(url);
              return prev;
            }
            return { ...prev, [att.attachment_id]: url };
          });
        } catch {
          // Ignore thumbnail preview errors; download remains available.
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [attachments]);

  async function download(att: TaskAttachmentItem) {
    try {
      await api.downloadTaskAttachment(att);
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, "下载附件失败"),
        tone: "warn",
      });
    }
  }

  async function remove(att: TaskAttachmentItem) {
    setDeleting(true);
    try {
      await api.deleteTaskAttachment(att.attachment_id);
      setAttachments((prev) =>
        prev.filter((x) => x.attachment_id !== att.attachment_id)
      );
      onChanged();
      pushToast({ message: `已删除「${att.filename}」`, tone: "info" });
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, "删除附件失败"),
        tone: "warn",
      });
    } finally {
      setDeleting(false);
    }
  }

  const uploadFiles = useCallback(
    async (files: File[]) => {
      if (!files.length || attachmentsLoading || uploadingAttachment) {
        return;
      }
      const maxCount = capabilities?.max_attachments_per_task ?? 20;
      const maxBytes = capabilities?.max_attachment_bytes ?? 20 * 1024 * 1024;
      if (attachments.length + files.length > maxCount) {
        pushToast({
          message: `单个任务最多上传 ${maxCount} 个附件（当前已有 ${attachments.length} 个）。`,
          tone: "warn",
        });
        return;
      }
      for (const f of files) {
        if (f.size === 0) {
          pushToast({ message: `文件「${f.name}」为空，无法上传。`, tone: "warn" });
          return;
        }
        if (f.size > maxBytes) {
          pushToast({
            message: `附件「${f.name}」超出大小上限（最大 ${formatLimitBytes(maxBytes)}）。`,
            tone: "warn",
          });
          return;
        }
      }
      let changed = false;
      setUploadingAttachment(true);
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
            files.length > 1 ? `已上传 ${files.length} 个附件` : `已上传「${files[0].name}」`,
          tone: "info",
        });
      } catch (err) {
        if (
          err instanceof ApiProblemError &&
          err.isPlanLimitExceeded &&
          Boolean(capabilities?.commercial?.billing_enabled)
        ) {
          pushToast({
            message: err.userMessage,
            tone: "warn",
            actionLabel: "查看套餐",
            onAction: () => openSettings("billing"),
          });
        } else {
          pushToast({
            message: formatFriendlyError(err, "上传附件失败"),
            tone: "warn",
          });
        }
      } finally {
        if (changed) onChanged();
        setUploadingAttachment(false);
      }
    },
    [
      attachments.length,
      attachmentsLoading,
      uploadingAttachment,
      capabilities,
      task.task_id,
      setAttachments,
      onChanged,
      pushToast,
      openSettings,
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
  }, [extractClipboardImages, uploadFiles]);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 font-medium text-[#475569]">
          <Paperclip className="h-3.5 w-3.5 text-[#64748B]" />
          <span>附件</span>
          {attachments.length > 0 && (
            <span className="font-mono-num rounded-full bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] font-semibold text-[#475569]">
              {attachments.length}
            </span>
          )}
        </span>
        <div>
          <input
            ref={attachmentInputRef}
            type="file"
            multiple
            aria-label="上传任务附件"
            className="hidden"
            onChange={async (e) => {
              const picked = e.target.files ? Array.from(e.target.files) : [];
              e.target.value = "";
              await uploadFiles(picked);
            }}
          />
          <button
            type="button"
            disabled={attachmentsLoading || uploadingAttachment}
            onClick={() => attachmentInputRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1 text-[11px] font-medium text-[#0F172A] transition-colors hover:border-[#0E7490] hover:text-[#0E7490] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {uploadingAttachment ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Upload className="h-3 w-3" />
            )}
            <span>{uploadingAttachment ? "上传中…" : "添加附件"}</span>
          </button>
        </div>
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setAttachmentDragOver(true);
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
            <span>正在加载附件…</span>
          </div>
        ) : attachments.length === 0 ? (
          <div className="px-3 py-2.5 text-[11px] text-[#64748B]">
            暂无附件，可拖拽、粘贴截图或点击添加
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
                      aria-label={`预览图片 ${att.filename}`}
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
                    <div className="font-mono-num mt-0.5 flex items-center gap-1.5 text-[10px] text-[#64748B]">
                      <span>{formatBytes(att.size_bytes)}</span>
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    aria-label={`下载附件 ${att.filename}`}
                    title="下载附件"
                    onClick={() => void download(att)}
                    className="rounded-md p-1 text-[#475569] transition-colors hover:bg-[#F1F5F9] hover:text-[#0E7490]"
                  >
                    <Download className="h-3.5 w-3.5" />
                  </button>
                  {confirmDeleteId === att.attachment_id ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={async () => {
                          await remove(att);
                          setConfirmDeleteId(null);
                        }}
                        className="rounded-md bg-[#DC2626] px-2 py-0.5 text-[10px] font-medium text-white hover:bg-[#B91C1C] disabled:opacity-40"
                      >
                        确认删除
                      </button>
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded-md px-1.5 py-0.5 text-[10px] text-[#64748B] hover:bg-[#F1F5F9]"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      aria-label={`删除附件 ${att.filename}`}
                      title="删除附件"
                      disabled={deleting}
                      onClick={() => setConfirmDeleteId(att.attachment_id)}
                      className="rounded-md p-1 text-[#94A3B8] transition-colors hover:bg-[#FEF2F2] hover:text-[#DC2626] disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </li>
              );
            })}
          </ul>
        )}
      </div>

      {lightboxAtt && previewUrls[lightboxAtt.attachment_id] && (
        <Dialog.Root
          open={Boolean(lightboxAtt)}
          onOpenChange={(open) => {
            if (!open) setLightboxAtt(null);
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-[100] bg-slate-950/75 backdrop-blur-xs" />
            <Dialog.Content className="fixed left-1/2 top-1/2 z-[101] flex max-h-[90vh] w-[92vw] max-w-3xl -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-2xl border border-[#E2E8F0] bg-white p-4 shadow-2xl outline-none">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <Dialog.Title className="truncate text-sm font-semibold text-[#0F172A]">
                    {lightboxAtt.filename}
                  </Dialog.Title>
                  <Dialog.Description className="font-mono-num text-[11px] text-[#64748B]">
                    {formatBytes(lightboxAtt.size_bytes)}
                  </Dialog.Description>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void download(lightboxAtt)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    下载
                  </button>
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      aria-label="关闭图片预览"
                      className="rounded-lg p-1.5 text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </Dialog.Close>
                </div>
              </div>
              <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-xl bg-[#F8FAFC] p-2">
                <img
                  src={previewUrls[lightboxAtt.attachment_id]}
                  alt={lightboxAtt.filename}
                  className="max-h-[70vh] max-w-full rounded-lg object-contain"
                />
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </div>
  );
}
