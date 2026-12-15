import { useRef, useState } from "react";
import { Download, Loader2, Paperclip, Trash2, Upload } from "lucide-react";
import { api, ApiProblemError, formatFriendlyError, formatLimitBytes } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import type { Capabilities, TaskAttachmentItem, TaskCard } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { useTaskItems } from "./useTaskItems";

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
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);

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

  const uploadFiles = async (files: File[]) => {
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
  };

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
          <div className="px-3 py-2.5 text-[11px] text-[#94A3B8]">
            暂无附件，可拖拽文件到此处或点击添加
          </div>
        ) : (
          <ul className="divide-y divide-[#F1F5F9]">
            {attachments.map((att) => (
              <li
                key={att.attachment_id}
                className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-[#F8FAFC]/80"
              >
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
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
