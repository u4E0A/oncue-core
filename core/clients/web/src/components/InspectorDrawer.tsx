import { useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  ArrowRightLeft,
  Ban,
  Calendar,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Clock,
  Download,
  FileText,
  Loader2,
  Paperclip,
  Upload,
  Lock,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import { api, ApiProblemError, formatFriendlyError, formatLimitBytes, resolvePublicBaseUrl } from "../lib/api";
import { formatBytes } from "../lib/format";
import type { Capabilities, TaskAttachmentItem } from "../lib/types";
import {
  canAcceptTask,
  formatShortDateTime,
  fromDatetimeLocalValue,
  getQuickTimePresetDates,
  STATE_META,
  toDatetimeLocalValue,
} from "../lib/dateUtils";
import { SPRING_DRAWER } from "../lib/motion";
import { MAX_TITLE_VISUAL_UNITS, visualWidth } from "../lib/textWidth";
import {
  QUICK_DECLINE_REASONS,
  type RadarSnapshot,
  type RippleImpact,
  type Scope,
  type ScopeMember,
  type TaskAction,
  type TaskCard,
  type TaskNegotiationItem,
  type TaskNegotiationLeaderDecision,
} from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { CueSegmented } from "./ui/CueSegmented";
import { CueSelect } from "./ui/CueSelect";

interface InspectorDrawerProps {
  task: TaskCard | null;
  scope: Scope | undefined;
  members: ScopeMember[];
  currentUserId: string;
  capabilities?: Capabilities;
  publicBaseUrl?: string;
  onPatchTask: (taskId: string, payload: Record<string, unknown>, version: number) => Promise<void>;
  onAction: (task: TaskCard, action: TaskAction, payload?: Record<string, unknown>) => Promise<void>;
  onAckFact: (taskId: string, factId: string) => Promise<void>;
  onOpenNegotiate?: (task: TaskCard) => void;
  onResolveNegotiation?: (
    taskId: string,
    negotiationId: string,
    payload: {
      decision: TaskNegotiationLeaderDecision;
      reply?: string;
      assignee_id?: string;
    }
  ) => Promise<void>;
}

const DIFF_FIELD_LABELS: Record<string, string> = {
  title: "任务标题",
  checklist: "执行步骤",
  deliverable: "交付物",
  due_at: "开始时间",
  duration_minutes: "预计时长",
  time_mode: "时间模式",
  depends_on: "前置依赖",
  rigidity: "时间锁定",
};

const AUDIT_ACTION_LABELS: Record<string, string> = {
  create: "创建任务",
  patch: "编辑详情",
  accept: "接受安排",
  decline: "直接拒绝",
  request_reschedule: "申请改期",
  complete: "标记完成",
  undo_complete: "撤销完成",
  handoff: "转派他人",
  complete_and_relay: "完成并交接",
  toggle_rigidity: "切换时间锁定",
  cancel: "取消任务",
  ack_cancel: "确认取消通知",
  fill_slot: "补充待定信息",
  request_slot_fill: "请发起人补充",
  negotiation_submitted: "发起协商",
  negotiation_accept: "采纳协商建议",
  negotiation_counter: "提出替代方案",
  negotiation_reject: "维持原安排",
  negotiation_reassign: "协商转派他人",
  negotiation_release_unassigned: "转为待指派",
  negotiation_cancel_task: "同意取消任务",
  attachment_added: "上传附件",
  attachment_removed: "删除附件",
};

const DURATION_OPTIONS = [
  { value: "30", label: "30 分钟" },
  { value: "60", label: "1 小时" },
  { value: "90", label: "1.5 小时" },
  { value: "120", label: "2 小时" },
  { value: "180", label: "3 小时" },
];

export function InspectorDrawer({
  task,
  scope,
  members,
  currentUserId,
  capabilities,
  publicBaseUrl,
  onPatchTask,
  onAction,
  onAckFact,
  onOpenNegotiate,
  onResolveNegotiation,
}: InspectorDrawerProps) {
  const { inspectedTaskId, closeInspector, openSettings, pushToast } = useUIStore();

  const [title, setTitle] = useState("");
  const [checklist, setChecklist] = useState<string[]>([]);
  const [draftStep, setDraftStep] = useState("");
  const [deliverable, setDeliverable] = useState("");
  const [timeMode, setTimeMode] = useState<"EXACT" | "FLEXIBLE" | "TBD">("TBD");
  const [dueLocal, setDueLocal] = useState("");
  const [durationMin, setDurationMin] = useState(60);
  const [ripple, setRipple] = useState<RippleImpact | null>(null);

  // Sub-panels inside inspector (opened via header overflow menu)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [relayOpen, setRelayOpen] = useState(false);
  const [relayAssignee, setRelayAssignee] = useState("");
  const [relayTitle, setRelayTitle] = useState("");
  const [handoffTarget, setHandoffTarget] = useState("");
  const [handoffRadar, setHandoffRadar] = useState<RadarSnapshot | null>(null);
  const [rescheduleReason, setRescheduleReason] = useState("");
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [declineReason, setDeclineReason] = useState("");
  const [negotiations, setNegotiations] = useState<TaskNegotiationItem[]>([]);
  const [drawerNegReply, setDrawerNegReply] = useState<Record<string, string>>({});
  const [drawerNegBusyId, setDrawerNegBusyId] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [attachments, setAttachments] = useState<TaskAttachmentItem[]>([]);
  const [attachmentsLoading, setAttachmentsLoading] = useState(false);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [deletingAttachmentId, setDeletingAttachmentId] = useState<string | null>(null);
  const [attachmentDragOver, setAttachmentDragOver] = useState(false);
  const [audits, setAudits] = useState<
    Array<{ audit_id: string; action: string; created_at: string }>
  >([]);

  const ghostInputRef = useRef<HTMLInputElement | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);

  const resetFormFromTask = (src: TaskCard) => {
    setTitle(src.title);
    setChecklist(src.checklist);
    setDraftStep("");
    setDeliverable(src.deliverable || "");
    setTimeMode(src.time_mode);
    setDueLocal(toDatetimeLocalValue(src.due_at));
    setDurationMin(src.duration_minutes);
    setHandoffTarget(src.assignee_id);
  };

  useEffect(() => {
    if (!task) return;
    resetFormFromTask(task);
    setMoreMenuOpen(false);
    setRelayOpen(false);
    setRescheduleOpen(false);
    setCancelConfirmOpen(false);
    setDeclineOpen(false);
    setDeclineReason("");
    setRipple(null);
    void api
      .taskHistory(task.task_id)
      .then((res) => setAudits(res.items))
      .catch(() => setAudits([]));
    void api
      .listTaskNegotiations(task.task_id)
      .then((res) => setNegotiations(res.items))
      .catch(() => setNegotiations([]));
    setAttachments([]);
    setUploadingAttachment(false);
    setDeletingAttachmentId(null);
    setAttachmentDragOver(false);
    if (typeof api.listTaskAttachments === "function") {
      setAttachmentsLoading(true);
      void api
        .listTaskAttachments(task.task_id)
        .then((res) => setAttachments(res.items || []))
        .catch(() => setAttachments([]))
        .finally(() => setAttachmentsLoading(false));
    } else {
      setAttachmentsLoading(false);
    }
  }, [task]);

  // Live ripple preview when user adjusts dueLocal or duration
  useEffect(() => {
    if (!task || timeMode !== "EXACT" || !dueLocal) {
      setRipple(null);
      return;
    }
    const iso = fromDatetimeLocalValue(dueLocal);
    if (!iso) return;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.ripplePreview(task.task_id, iso, durationMin);
        setRipple(res);
      } catch {
        setRipple(null);
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [task, timeMode, dueLocal, durationMin]);

  // Pre-check target member radar on handoff selection
  useEffect(() => {
    if (
      !task ||
      !handoffTarget ||
      handoffTarget === task.assignee_id ||
      task.scope_id.startsWith("personal/")
    ) {
      setHandoffRadar(null);
      return;
    }
    api
      .radar(task.scope_id, handoffTarget)
      .then(setHandoffRadar)
      .catch(() => setHandoffRadar(null));
  }, [task, handoffTarget]);

  const isOpen = !!inspectedTaskId && !!task;
  const isPersonal = task ? task.scope_id.startsWith("personal/") : false;
  const isAssignee = task ? task.assignee_id === currentUserId : false;
  const membersRecord = Object.fromEntries(members.map((m) => [m.user_id, m]));
  const canAccept = task ? canAcceptTask(task, currentUserId, membersRecord) : false;
  const meta = (task && STATE_META[task.state]) || STATE_META.READY;
  const accent = scope?.accent_color || "#0E7490";

  const effectiveChecklist = useMemo(() => {
    const merged = [...checklist, ...(draftStep.trim() ? [draftStep.trim()] : [])];
    return merged.map((c) => c.trim()).filter(Boolean).slice(0, 3);
  }, [checklist, draftStep]);

  const isDirty =
    !!task &&
    (title.trim() !== task.title ||
      (deliverable.trim() || "") !== (task.deliverable || "") ||
      timeMode !== task.time_mode ||
      durationMin !== task.duration_minutes ||
      (timeMode === "EXACT" && dueLocal !== toDatetimeLocalValue(task.due_at)) ||
      JSON.stringify(effectiveChecklist) !== JSON.stringify(task.checklist));

  const uploadFiles = async (files: File[]) => {
    if (!files.length || !task || typeof api.uploadTaskAttachment !== "function") {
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
    setUploadingAttachment(true);
    try {
      for (const f of files) {
        const res = await api.uploadTaskAttachment(task.task_id, f);
        setAttachments((prev) => [...prev, res.attachment]);
      }
      void api
        .taskHistory(task.task_id)
        .then((h) => setAudits(h.items))
        .catch(() => undefined);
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
          undoLabel: "查看套餐",
          onUndo: () => openSettings("billing"),
        });
      } else {
        pushToast({
          message: formatFriendlyError(err, "上传附件失败"),
          tone: "warn",
        });
      }
    } finally {
      setUploadingAttachment(false);
    }
  };

  const saveEdits = async () => {
    if (!task) return;
    const cleanTitle = title.trim();
    const maxTitleUnits = capabilities?.limits?.max_task_title_chars ?? MAX_TITLE_VISUAL_UNITS;
    const maxChecklistItems = capabilities?.limits?.max_checklist_items ?? 3;
    const maxChecklistItemChars = capabilities?.limits?.max_checklist_item_chars ?? 25;
    if (!cleanTitle) {
      pushToast({ message: "请输入任务标题", tone: "warn" });
      return;
    }
    if (visualWidth(cleanTitle) > maxTitleUnits) {
      pushToast({ message: `标题视觉长度不可超过 ${maxTitleUnits} 单位`, tone: "warn" });
      return;
    }
    if (effectiveChecklist.length > maxChecklistItems) {
      pushToast({ message: `执行步骤最多 ${maxChecklistItems} 项`, tone: "warn" });
      return;
    }
    if (effectiveChecklist.some((step) => step.length > maxChecklistItemChars)) {
      pushToast({
        message: `每项执行步骤不能超过 ${maxChecklistItemChars} 个字`,
        tone: "warn",
      });
      return;
    }
    const cleanDeliverable = deliverable.trim();
    if (cleanDeliverable.length > 500) {
      pushToast({ message: "交付物说明不可超过 500 字", tone: "warn" });
      return;
    }
    const cleanDue = timeMode === "EXACT" ? fromDatetimeLocalValue(dueLocal) : null;
    await onPatchTask(
      task.task_id,
      {
        title: cleanTitle,
        checklist: effectiveChecklist,
        deliverable: cleanDeliverable || null,
        clear_deliverable: !cleanDeliverable,
        time_mode: timeMode,
        due_at: cleanDue,
        clear_due_at: timeMode !== "EXACT",
        duration_minutes: durationMin,
      },
      task.version
    );
    setDraftStep("");
  };

  const commitDraftStep = () => {
    const clean = draftStep.trim();
    if (!clean || checklist.length >= 3) return;
    setChecklist((prev) => [...prev, clean.slice(0, 50)]);
    setDraftStep("");
  };

  const hasSecondaryActions =
    !!task &&
    ((task.state === "READY" && !isPersonal) ||
      (["PENDING_CONFIRM", "READY", "WAITING"].includes(task.state) && !isPersonal) ||
      (task.state !== "DONE" && task.state !== "CANCELLED_NOTICE"));

  const memberOptions = useMemo(
    () =>
      members.map((m) => ({
        value: m.user_id,
        label: m.display_name,
        avatarText: m.display_name.slice(0, 1),
        badge: m.status === "SHADOW" ? "未加入" : undefined,
      })),
    [members]
  );

  const selectedHandoffMember = members.find((m) => m.user_id === handoffTarget);

  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => !open && closeInspector()}>
      <AnimatePresence>
        {isOpen && task && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
                className="fixed inset-0 z-40 bg-[#0F172A]/25 backdrop-blur-[1.5px]"
              />
            </Dialog.Overlay>
            <Dialog.Content asChild>
              <motion.aside
                initial={{ x: "100%" }}
                animate={{ x: 0 }}
                exit={{ x: "100%" }}
                transition={SPRING_DRAWER}
                onKeyDown={(e) => {
                  if (
                    (e.metaKey || e.ctrlKey) &&
                    e.key.toLowerCase() === "s" &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    if (isDirty) void saveEdits();
                  }
                }}
                className="fixed bottom-0 right-0 top-0 z-50 flex w-full max-w-[436px] flex-col border-l border-[#E2E8F0] bg-[#F8FAFC] shadow-[-8px_0_30px_rgba(15,23,42,0.12)] outline-none"
              >
                {/* Header with Secondary Overflow Menu */}
                <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-white px-5 py-3">
                  <div className="flex items-center gap-2 text-xs text-[#64748B]">
                    <SlidersHorizontal className="h-3.5 w-3.5 text-[#0E7490]" />
                    <Dialog.Title className="m-0 text-xs font-medium text-[#475569]">
                      任务详情
                    </Dialog.Title>
                  </div>

                  <div className="flex items-center gap-1">
                    {hasSecondaryActions && (
                      <Popover.Root open={moreMenuOpen} onOpenChange={setMoreMenuOpen}>
                        <Popover.Trigger asChild>
                          <button
                            type="button"
                            aria-label="更多任务操作"
                            className="rounded-md p-1.5 text-[#64748B] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                          >
                            <MoreHorizontal className="h-4 w-4" />
                          </button>
                        </Popover.Trigger>
                        <Popover.Portal>
                          <Popover.Content
                            align="end"
                            sideOffset={6}
                            onOpenAutoFocus={(e) => e.preventDefault()}
                            className="pointer-events-auto z-[90] flex w-44 flex-col gap-0.5 rounded-xl border border-[#CBD5E1] bg-white p-1.5 text-xs shadow-[0_12px_32px_rgba(15,23,42,0.14)] outline-none"
                          >
                            {task.state === "READY" && !isPersonal && (
                              <button
                                type="button"
                                onClick={() => {
                                  setMoreMenuOpen(false);
                                  setRelayAssignee(members[0]?.user_id || "");
                                  setRelayOpen(true);
                                  setRescheduleOpen(false);
                                  setCancelConfirmOpen(false);
                                }}
                                className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#0F172A] hover:bg-[#F1F5F9]"
                              >
                                <ArrowRightLeft className="h-3.5 w-3.5 text-[#0E7490]" />
                                <span>完成并交接…</span>
                              </button>
                            )}
                            {["PENDING_CONFIRM", "READY", "WAITING"].includes(task.state) &&
                              !isPersonal && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMoreMenuOpen(false);
                                    setRescheduleOpen(true);
                                    setRelayOpen(false);
                                    setCancelConfirmOpen(false);
                                  }}
                                  className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#0F172A] hover:bg-[#F1F5F9]"
                                >
                                  <CalendarClock className="h-3.5 w-3.5 text-[#64748B]" />
                                  <span>申请改期…</span>
                                </button>
                              )}
                            {task.state !== "DONE" && task.state !== "CANCELLED_NOTICE" && (
                              <button
                                type="button"
                                disabled={task.permissions?.can_cancel === false}
                                title={task.permissions?.cancel_block_reason || undefined}
                                onClick={() => {
                                  setMoreMenuOpen(false);
                                  setCancelConfirmOpen(true);
                                  setRelayOpen(false);
                                  setRescheduleOpen(false);
                                }}
                                className="flex items-center gap-2 rounded-lg border-t border-[#F1F5F9] px-2.5 pt-2 pb-1.5 text-left text-[#DC2626] hover:bg-[#FEF2F2] disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                <span>
                                  {task.permissions?.can_cancel === false
                                    ? "不可取消"
                                    : "取消此任务"}
                                </span>
                              </button>
                            )}
                          </Popover.Content>
                        </Popover.Portal>
                      </Popover.Root>
                    )}

                    <button
                      type="button"
                      aria-label="关闭详情"
                      onClick={closeInspector}
                      className="rounded-md p-1.5 text-[#64748B] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Scrollable Body */}
                <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
                  {/* Space + State + Unmistakably Editable Title Card */}
                  <div className="rounded-xl border border-[#E2E8F0] bg-white p-3.5 shadow-2xs">
                    <div className="mb-1.5 flex items-center gap-2 text-xs">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: accent }} />
                      <span className="font-medium" style={{ color: accent }}>
                        {isPersonal ? "私事" : scope?.name || task.scope_id}
                      </span>
                      <span className="text-[#94A3B8]">·</span>
                      <span className={`font-medium ${meta.textClass}`}>{meta.label}</span>
                    </div>

                    <div className="cue-inline-title group flex items-center gap-2 rounded-lg px-2 py-1">
                      <input
                        type="text"
                        aria-label="任务标题"
                        maxLength={30}
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        className="min-w-0 flex-1 bg-transparent text-lg font-semibold text-[#0F172A] outline-none"
                      />
                      <Pencil className="h-3.5 w-3.5 shrink-0 text-[#94A3B8] transition-all group-hover:text-[#0E7490] group-focus-within:hidden" />
                      <span
                        className={`font-mono-num shrink-0 text-[10px] transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 ${
                          visualWidth(title) > MAX_TITLE_VISUAL_UNITS
                            ? "font-semibold text-[#E11D48] opacity-100"
                            : "text-[#64748B] opacity-70"
                        }`}
                      >
                        {visualWidth(title)}/{MAX_TITLE_VISUAL_UNITS}
                      </span>
                    </div>

                    {members.length > 0 && !isPersonal && (
                      (() => {
                        if (task.assignee_id === "UNASSIGNED") {
                          return (
                            <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-[#FFF1F2]/75 px-2.5 py-1.5 text-xs">
                              <span className="font-medium text-[#BE123C]">未指派负责人</span>
                              {task.permissions?.can_assign_others !== false &&
                                task.state !== "DONE" &&
                                task.state !== "CANCELLED_NOTICE" && (
                                  <CueSelect
                                    ariaLabel="重新指派负责人"
                                    size="sm"
                                    value=""
                                    placeholder="选择成员指派…"
                                    onValueChange={(nextUid) => {
                                      if (!nextUid) return;
                                      void onPatchTask(
                                        task.task_id,
                                        { assignee_id: nextUid },
                                        task.version
                                      );
                                    }}
                                    options={memberOptions}
                                  />
                                )}
                            </div>
                          );
                        }
                        const m = members.find((x) => x.user_id === task.assignee_id);
                        if (!m) return null;
                        return (
                          <div className="mt-2 flex flex-wrap items-center gap-2 px-1 text-xs text-[#475569]">
                            <span>负责人：{m.display_name}</span>
                            {m.status === "SHADOW" && (
                              <>
                                <span className="rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] text-[#92400E]">
                                  未加入
                                </span>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      const inv = await api.createInvite(task.scope_id, m.user_id);
                                      const base = resolvePublicBaseUrl(publicBaseUrl);
                                      const url = `${base}/?invite=${inv.invite_code}`;
                                      await navigator.clipboard?.writeText(url).catch(() => {});
                                      pushToast({
                                        message: `已复制「${m.display_name}」的邀请链接：${url}`,
                                        tone: "success",
                                      });
                                    } catch (err) {
                                      pushToast({
                                        message: formatFriendlyError(err, "生成邀请失败"),
                                        tone: "warn",
                                      });
                                    }
                                  }}
                                  className="text-[11px] font-medium text-[#0E7490] hover:underline"
                                >
                                  生成邀请链接
                                </button>
                              </>
                            )}
                          </div>
                        );
                      })()
                    )}

                    {task.locked_fields.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 px-1 text-[10px] text-[#64748B]">
                        <span>
                          已人工锁定：
                          {task.locked_fields.map((f) => DIFF_FIELD_LABELS[f] || f).join("、")}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            void onPatchTask(
                              task.task_id,
                              { unlock_fields: task.locked_fields },
                              task.version
                            )
                          }
                          className="underline hover:text-[#0F172A]"
                        >
                          解除锁定
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Calm 2-Element Primary CTA + Lock Switch */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {task.state === "READY" && (
                        <button
                          type="button"
                          onClick={async () => {
                            await onAction(task, "complete");
                            closeInspector();
                          }}
                          className="rounded-lg bg-[#157347] px-4 py-1.5 text-xs font-medium text-white shadow-2xs transition-colors hover:bg-[#115E3A]"
                        >
                          标记完成
                        </button>
                      )}

                      {task.state === "PENDING_CONFIRM" &&
                        (canAccept ? (
                          <button
                            type="button"
                            onClick={() => void onAction(task, "accept")}
                            className="rounded-lg bg-[#0F172A] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#1E293B]"
                          >
                            {task.pending_handoff_to === currentUserId
                              ? "接受转派"
                              : task.pending_diff.length > 0
                                ? "确认变更"
                                : "接受"}
                          </button>
                        ) : (
                          <span className="inline-block rounded-lg border border-[#E2E8F0] bg-[#F1F5F9] px-3 py-1.5 text-xs font-medium text-[#64748B]">
                            等待对方确认
                          </span>
                        ))}

                      {(task.state === "PENDING_CONFIRM" || task.state === "CONFLICT") &&
                        ((task.permissions?.can_direct_decline ??
                          (isAssignee || task.pending_handoff_to === currentUserId)) ? (
                          <button
                            type="button"
                            onClick={() => {
                              setDeclineOpen((v) => !v);
                              setRelayOpen(false);
                              setRescheduleOpen(false);
                              setCancelConfirmOpen(false);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#FECACA] bg-white px-3 py-1.5 text-xs font-medium text-[#BE123C] hover:bg-[#FFF1F2]"
                          >
                            <Ban className="h-3.5 w-3.5" />
                            拒绝
                          </button>
                        ) : (
                          task.permissions?.decline_block_reason && (
                            <button
                              type="button"
                              disabled
                              title={task.permissions.decline_block_reason}
                              className="inline-flex cursor-not-allowed items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs text-[#94A3B8]"
                            >
                              <Ban className="h-3.5 w-3.5" />
                              不可拒绝
                            </button>
                          )
                        ))}

                      {onOpenNegotiate &&
                        (task.permissions?.can_negotiate ??
                          ((isAssignee || task.pending_handoff_to === currentUserId) &&
                            task.creator_id !== currentUserId &&
                            task.state !== "DONE" &&
                            task.state !== "CANCELLED_NOTICE")) && (
                          <button
                            type="button"
                            onClick={() => onOpenNegotiate(task)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#A5F3FC] bg-[#ECFEFF] px-3 py-1.5 text-xs font-medium text-[#0E7490] hover:bg-[#CFFAFE]"
                          >
                            <MessageSquare className="h-3.5 w-3.5" />
                            协商
                          </button>
                        )}

                      {task.state === "CANCELLED_NOTICE" && (
                        <button
                          type="button"
                          onClick={async () => {
                            await onAction(task, "ack_cancel");
                            closeInspector();
                          }}
                          className="rounded-lg bg-[#B45309] px-4 py-1.5 text-xs font-medium text-white"
                        >
                          知晓并移出
                        </button>
                      )}
                    </div>

                    {(isAssignee || isPersonal) &&
                      task.state !== "DONE" &&
                      task.state !== "CANCELLED_NOTICE" && (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={task.rigidity === "HARD_LOCK"}
                          aria-label="切换时间锁定状态"
                          onClick={() => void onAction(task, "toggle_rigidity")}
                          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                            task.rigidity === "HARD_LOCK"
                              ? "bg-[#0F172A] text-white hover:bg-[#1E293B]"
                              : "border border-[#E2E8F0] bg-white text-[#475569] hover:border-[#CBD5E1] hover:text-[#0F172A]"
                          }`}
                        >
                          {task.rigidity === "HARD_LOCK" ? (
                            <>
                              <Lock className="h-3 w-3" />
                              <span>已锁定</span>
                            </>
                          ) : (
                            <>
                              <Unlock className="h-3 w-3" />
                              <span>可协商</span>
                            </>
                          )}
                        </button>
                      )}
                  </div>

                  {/* Secondary Contextual Sub-Forms triggered from Header `···` */}
                  {declineOpen && (
                    <div className="flex flex-col gap-2.5 rounded-xl border border-[#FECACA] bg-[#FFF1F2]/75 p-3.5 text-xs">
                      <div className="font-semibold text-[#9F1239]">确认拒绝此任务</div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-medium text-[#9F1239]">快捷原因：</span>
                        {QUICK_DECLINE_REASONS.map((preset) => {
                          const selected = declineReason === preset;
                          return (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setDeclineReason(preset)}
                              className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                                selected
                                  ? "border-[#BE123C] bg-[#FFE4E6] font-medium text-[#9F1239]"
                                  : "border-[#FECACA] bg-white text-[#9F1239]/85 hover:bg-[#FFE4E6]/60"
                              }`}
                            >
                              {preset}
                            </button>
                          );
                        })}
                      </div>
                      <input
                        type="text"
                        value={declineReason}
                        onChange={(e) => setDeclineReason(e.target.value)}
                        placeholder="拒绝原因（选填）"
                        className="cue-field rounded-lg px-2.5 py-1.5 text-xs"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setDeclineOpen(false)}
                          className="rounded-md px-2.5 py-1 text-[#64748B] hover:bg-white"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await onAction(task, "decline", { reason: declineReason });
                            setDeclineOpen(false);
                          }}
                          className="rounded-lg bg-[#BE123C] px-3 py-1 font-medium text-white hover:bg-[#9F1239]"
                        >
                          确认拒绝
                        </button>
                      </div>
                    </div>
                  )}

                  {relayOpen && (
                    <div className="flex flex-col gap-2.5 rounded-xl border border-[#CBD5E1] bg-white p-3.5 text-xs shadow-2xs">
                      <div className="font-semibold text-[#0F172A]">完成并交接下一步</div>
                      <CueSelect
                        ariaLabel="交接给成员"
                        value={relayAssignee}
                        onValueChange={setRelayAssignee}
                        options={memberOptions}
                        placeholder="选择接收人…"
                      />
                      <input
                        type="text"
                        maxLength={30}
                        value={relayTitle}
                        onChange={(e) => setRelayTitle(e.target.value)}
                        placeholder="输入后续任务标题（最多 30 字符）"
                        className="cue-field rounded-lg px-2.5 py-1.5 text-xs"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setRelayOpen(false)}
                          className="rounded-md px-2.5 py-1 text-[#64748B] hover:bg-[#F1F5F9]"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={!relayTitle.trim() || !relayAssignee}
                          onClick={async () => {
                            await onAction(task, "complete_and_relay", {
                              next_assignee_id: relayAssignee,
                              next_title: relayTitle.trim(),
                            });
                            closeInspector();
                          }}
                          className="rounded-lg bg-[#0E7490] px-3 py-1 font-medium text-white hover:bg-[#155E75] disabled:opacity-45"
                        >
                          确认交接
                        </button>
                      </div>
                    </div>
                  )}

                  {rescheduleOpen && (
                    <div className="flex flex-col gap-2.5 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-3.5 text-xs">
                      <div className="font-semibold text-[#78350F]">提交改期申请</div>
                      <input
                        type="text"
                        value={rescheduleReason}
                        onChange={(e) => setRescheduleReason(e.target.value)}
                        placeholder="说明冲突或延后原因…"
                        className="cue-field rounded-lg px-2.5 py-1.5 text-xs"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setRescheduleOpen(false)}
                          className="rounded-md px-2.5 py-1 text-[#78350F] hover:bg-[#FEF3C7]"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await onAction(task, "request_reschedule", {
                              reason: rescheduleReason.trim() || "申请调整排期",
                            });
                            setRescheduleOpen(false);
                          }}
                          className="rounded-lg bg-[#B45309] px-3 py-1 font-medium text-white"
                        >
                          提交申请
                        </button>
                      </div>
                    </div>
                  )}

                  {cancelConfirmOpen && task.state !== "DONE" && task.state !== "CANCELLED_NOTICE" && (
                    <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-3.5 text-xs">
                      <div className="flex items-center gap-1.5 font-semibold text-[#991B1B]">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        <span>
                          {task.state === "READY"
                            ? "取消后将通知当前负责人，请确认是否继续"
                            : "确认取消此任务？"}
                        </span>
                      </div>
                      <div className="mt-2.5 flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setCancelConfirmOpen(false)}
                          className="rounded-md px-2.5 py-1 text-[#475569] hover:bg-white/70"
                        >
                          暂不取消
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await onAction(task, "cancel");
                              closeInspector();
                            } catch (err) {
                              pushToast({
                                message: formatFriendlyError(err, "取消任务失败"),
                                tone: "warn",
                              });
                            }
                          }}
                          className="rounded-lg bg-[#DC2626] px-3 py-1 font-medium text-white hover:bg-[#B91C1C]"
                        >
                          确认取消
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Substantive Diff Alert */}
                  {task.pending_diff.length > 0 && (
                    <div className="rounded-xl border border-[#C7D2FE] bg-[#EEF2FF]/70 p-3 text-xs">
                      <div className="mb-1.5 font-semibold text-[#3B5BDB]">
                        任务内容有变更，请核对后确认
                      </div>
                      <div className="flex flex-col gap-1">
                        {task.pending_diff.map((d) => (
                          <div key={d.field_name} className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] font-medium text-[#475569]">
                              {DIFF_FIELD_LABELS[d.field_name] || d.field_name}:
                            </span>
                            <span className="text-[#B91C1C] line-through">{String(d.before)}</span>
                            <span>→</span>
                            <span className="font-medium text-[#157347]">{String(d.after)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Figurative Checklist Card (Zero "+ 加一条" Button) & Deliverable */}
                  <div className="flex flex-col gap-3 border-t border-[#E2E8F0] pt-3.5 text-xs">
                    <div className="flex items-center justify-between text-[#475569]">
                      <span className="font-medium">执行步骤</span>
                      <span className="font-mono-num text-[11px] text-[#94A3B8]">
                        {effectiveChecklist.length}/3
                      </span>
                    </div>

                    <div className="overflow-hidden rounded-xl border border-[#CBD5E1] bg-white shadow-[inset_0_1px_2px_rgba(15,23,42,0.03)] divide-y divide-[#F1F5F9]">
                      {checklist.map((item, idx) => (
                        <div
                          key={idx}
                          className="group/step flex items-center gap-2.5 px-3 py-2 transition-colors focus-within:bg-[#F8FAFC]/80 hover:bg-[#F8FAFC]/60"
                        >
                          <span className="font-mono-num flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full bg-[#F1F5F9] text-[10px] font-semibold text-[#475569]">
                            {idx + 1}
                          </span>
                          <input
                            type="text"
                            aria-label={`执行步骤 ${idx + 1}`}
                            maxLength={25}
                            value={item}
                            placeholder="输入执行步骤…"
                            onChange={(e) => {
                              const val = e.target.value;
                              setChecklist((prev) => prev.map((x, i) => (i === idx ? val : x)));
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                ghostInputRef.current?.focus();
                              } else if (
                                e.key === "Backspace" &&
                                item === "" &&
                                checklist.length > 0
                              ) {
                                e.preventDefault();
                                setChecklist((prev) => prev.filter((_, i) => i !== idx));
                              }
                            }}
                            className="min-w-0 flex-1 bg-transparent text-xs text-[#0F172A] placeholder:text-[#94A3B8] outline-none"
                          />
                          <button
                            type="button"
                            aria-label={`删除步骤 ${idx + 1}`}
                            onClick={() =>
                              setChecklist((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="rounded p-0.5 text-[#94A3B8] opacity-60 transition-opacity hover:bg-[#F1F5F9] hover:text-[#DC2626] group-hover/step:opacity-100 sm:opacity-0 sm:focus:opacity-100"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}

                      {checklist.length < 3 && (
                        <div className="flex items-center gap-2.5 bg-[#F8FAFC]/60 px-3 py-2 focus-within:bg-white">
                          <span
                            aria-hidden="true"
                            className="flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border border-dashed border-[#94A3B8] text-[#64748B]"
                          >
                            <Plus className="h-2.5 w-2.5" />
                          </span>
                          <input
                            ref={ghostInputRef}
                            type="text"
                            aria-label="添加执行步骤"
                            maxLength={25}
                            value={draftStep}
                            onChange={(e) => setDraftStep(e.target.value)}
                            onBlur={commitDraftStep}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                commitDraftStep();
                              }
                            }}
                            placeholder="输入新步骤，按 Enter 添加…"
                            className="min-w-0 flex-1 bg-transparent text-xs text-[#0F172A] placeholder:text-[#94A3B8] outline-none"
                          />
                        </div>
                      )}
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <label htmlFor="inspector-deliverable" className="font-medium text-[#475569]">
                        交付物
                      </label>
                      <div className="cue-field flex items-center gap-2 rounded-xl px-3 py-2">
                        <FileText className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
                        <input
                          id="inspector-deliverable"
                          type="text"
                          value={deliverable}
                          onChange={(e) => setDeliverable(e.target.value)}
                          placeholder="填写交付物名称或文档链接…"
                          className="min-w-0 flex-1 bg-transparent text-xs text-[#0F172A] placeholder:text-[#94A3B8] outline-none"
                        />
                        {deliverable.trim().length > 0 && (
                          <button
                            type="button"
                            aria-label="清空交付物"
                            onClick={() => setDeliverable("")}
                            className="rounded p-0.5 text-[#94A3B8] hover:text-[#0F172A]"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>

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
                            disabled={uploadingAttachment}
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
                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    aria-label={`下载附件 ${att.filename}`}
                                    title="下载附件"
                                    onClick={async () => {
                                      if (typeof api.downloadTaskAttachment !== "function") return;
                                      try {
                                        await api.downloadTaskAttachment(att);
                                      } catch (err) {
                                        pushToast({
                                          message: formatFriendlyError(err, "下载附件失败"),
                                          tone: "warn",
                                        });
                                      }
                                    }}
                                    className="rounded-md p-1 text-[#475569] transition-colors hover:bg-[#F1F5F9] hover:text-[#0E7490]"
                                  >
                                    <Download className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`删除附件 ${att.filename}`}
                                    title="删除附件"
                                    disabled={deletingAttachmentId === att.attachment_id}
                                    onClick={async () => {
                                      if (typeof api.deleteTaskAttachment !== "function") return;
                                      setDeletingAttachmentId(att.attachment_id);
                                      try {
                                        await api.deleteTaskAttachment(att.attachment_id);
                                        setAttachments((prev) =>
                                          prev.filter((x) => x.attachment_id !== att.attachment_id)
                                        );
                                        void api
                                          .taskHistory(task.task_id)
                                          .then((h) => setAudits(h.items))
                                          .catch(() => undefined);
                                        pushToast({ message: `已删除「${att.filename}」`, tone: "info" });
                                      } catch (err) {
                                        pushToast({
                                          message: formatFriendlyError(err, "删除附件失败"),
                                          tone: "warn",
                                        });
                                      } finally {
                                        setDeletingAttachmentId(null);
                                      }
                                    }}
                                    className="rounded-md p-1 text-[#94A3B8] transition-colors hover:bg-[#FEF2F2] hover:text-[#DC2626] disabled:opacity-40"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Time & Live Ripple Preview */}
                  <div className="flex flex-col gap-2.5 border-t border-[#E2E8F0] pt-3.5 text-xs">
                    <span className="font-medium text-[#475569]">时间与排期</span>

                    <CueSegmented
                      ariaLabel="时间模式"
                      value={timeMode}
                      onValueChange={setTimeMode}
                      options={[
                        { value: "EXACT", label: "指定时间" },
                        { value: "FLEXIBLE", label: "本周弹性" },
                        { value: "TBD", label: "待定" },
                      ]}
                    />

                    {timeMode === "EXACT" && (
                      <>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_118px]">
                          <div className="cue-field flex items-center gap-2 rounded-lg px-2.5 py-1.5">
                            <Calendar className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
                            <input
                              type="datetime-local"
                              aria-label="开始时间"
                              value={dueLocal}
                              onChange={(e) => setDueLocal(e.target.value)}
                              className="font-mono-num min-w-0 flex-1 bg-transparent text-xs text-[#0F172A] outline-none"
                            />
                          </div>
                          <CueSelect
                            ariaLabel="预计时长"
                            leadingIcon={<Clock className="h-3.5 w-3.5" />}
                            value={String(durationMin)}
                            onValueChange={(v) => setDurationMin(Number(v))}
                            options={DURATION_OPTIONS}
                            align="end"
                          />
                        </div>

                        {(() => {
                          const presets = getQuickTimePresetDates(
                            fromDatetimeLocalValue(dueLocal) || task.due_at
                          );
                          return (
                            <div className="flex items-center gap-2 px-0.5 text-[11px] text-[#64748B]">
                              <span>快捷调整：</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setDueLocal(
                                    toDatetimeLocalValue(presets.plusOneHour.toISOString())
                                  )
                                }
                                className="text-[#0E7490] hover:underline"
                              >
                                推迟 1 小时
                              </button>
                              <span className="text-[#CBD5E1]">·</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setDueLocal(
                                    toDatetimeLocalValue(presets.tomorrowMorning.toISOString())
                                  )
                                }
                                className="text-[#0E7490] hover:underline"
                              >
                                明天 10:00
                              </button>
                            </div>
                          );
                        })()}
                      </>
                    )}

                    {ripple && (
                      <div
                        className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                          ripple.has_hard_conflict || ripple.causes_cascade
                            ? "border-[#FCD34D] bg-[#FFFBEB] text-[#78350F]"
                            : "border-[#A7F3D0] bg-[#ECFDF5]/70 text-[#065F46]"
                        }`}
                      >
                        {ripple.has_hard_conflict || ripple.causes_cascade ? (
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#D97706]" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#059669]" />
                        )}
                        <span>
                          {ripple.has_hard_conflict
                            ? "目标时段与已锁定日程冲突，无法保存"
                            : ripple.downstream_impacts.length === 0
                              ? "无后续关联任务"
                              : ripple.causes_cascade
                                ? `将带动 ${
                                    ripple.downstream_impacts.filter((d) => d.requires_shift).length
                                  } 项后续任务顺延`
                                : `余量充足，${ripple.downstream_impacts.length} 项后续任务无需顺延`}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Streamlined Assignee Selector (Handoff Confirm appears only on change) */}
                  {!isPersonal && !task.contract_bridge_id && members.length > 0 && (
                    <div className="flex flex-col gap-2 border-t border-[#E2E8F0] pt-3.5 text-xs">
                      <span className="font-medium text-[#475569]">负责人与转派</span>
                      <CueSelect
                        ariaLabel="负责人与转派"
                        value={handoffTarget}
                        onValueChange={setHandoffTarget}
                        options={memberOptions}
                        placeholder="选择成员…"
                      />
                      {handoffTarget && handoffTarget !== task.assignee_id && (
                        <div className="rounded-xl border border-[#A5F3FC] bg-[#ECFEFF]/75 p-2.5 text-xs">
                          <div className="text-[#164E63]">
                            {handoffRadar
                              ? `${selectedHandoffMember?.display_name || "对方"}当前进行中 ${handoffRadar.active_task_count} 项${
                                  handoffRadar.suggested_slots[0]
                                    ? ` · 最近空档 ${formatShortDateTime(handoffRadar.suggested_slots[0].start_at)}`
                                    : ""
                                }`
                              : `准备转派给「${selectedHandoffMember?.display_name || handoffTarget}」`}
                          </div>
                          <div className="mt-2 flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setHandoffTarget(task.assignee_id)}
                              className="rounded-md px-2.5 py-1 text-[#475569] hover:bg-white"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void onAction(task, "handoff", { to_user_id: handoffTarget })
                              }
                              className="rounded-lg bg-[#0E7490] px-3 py-1 font-medium text-white hover:bg-[#155E75]"
                            >
                              确认转派给 {selectedHandoffMember?.display_name || "对方"}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Linked Facts */}
                  {task.linked_facts.length > 0 && (
                    <div className="flex flex-col gap-2 border-t border-[#E2E8F0] pt-3.5 text-xs">
                      <div className="font-medium text-[#475569]">关联项目资料</div>
                      {task.linked_facts.map((f) => (
                        <div
                          key={f.fact_id}
                          className="rounded-lg border border-[#E2E8F0] bg-[#F4F7FA] p-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-[#0F172A]">
                              {f.label}{" "}
                              <span className="font-mono-num text-[10px] text-[#94A3B8]">
                                v{f.version}
                              </span>
                            </span>
                            {f.semantic_change_pending && (
                              <button
                                type="button"
                                onClick={() => void onAckFact(task.task_id, f.fact_id)}
                                className="rounded bg-[#D97706] px-2 py-0.5 text-[10px] font-medium text-white"
                              >
                                确认已核对
                              </button>
                            )}
                          </div>
                          <div className="font-mono-num mt-1 break-all text-[11px] text-[#475569]">
                            {f.value}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {negotiations.length > 0 && (
                    <div className="flex flex-col gap-2 border-t border-[#E2E8F0] pt-3.5 text-xs">
                      <div className="flex items-center gap-1.5 font-semibold text-[#0F172A]">
                        <MessageSquare className="h-3.5 w-3.5 text-[#0E7490]" />
                        <span>协商与拒绝记录（{negotiations.length}）</span>
                      </div>
                      {negotiations.map((neg) => {
                        const myMember = members.find((m) => m.user_id === currentUserId);
                        const canDecide =
                          neg.status === "OPEN" &&
                          !!onResolveNegotiation &&
                          (neg.recipient_id === currentUserId ||
                            myMember?.role === "OWNER" ||
                            myMember?.role === "ADMIN");
                        return (
                          <div
                            key={neg.negotiation_id}
                            className="flex flex-col gap-1.5 rounded-xl border border-[#E2E8F0] bg-white p-3"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-[#0F172A]">
                                {neg.initiator_name || neg.initiator_id} ·{" "}
                                {neg.kind === "direct_decline" ? "直接拒绝" : "协商调整"}
                              </span>
                              <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] text-[#475569]">
                                {neg.status === "OPEN"
                                  ? "待处理"
                                  : neg.status === "ACCEPTED"
                                  ? "已采纳"
                                  : neg.status === "COUNTERED"
                                  ? "已提出替代方案"
                                  : neg.status === "REJECTED"
                                  ? "已驳回"
                                  : "已撤回"}
                              </span>
                            </div>
                            <div className="text-[#334155]">{neg.summary_for_recipient}</div>
                            {neg.leader_reply && (
                              <div className="rounded bg-[#F8FAFC] px-2 py-1 text-[11px] text-[#475569]">
                                发起人回复：{neg.leader_reply}
                              </div>
                            )}
                            {canDecide && onResolveNegotiation && (
                              <div className="mt-1 flex flex-col gap-1.5 border-t border-[#F1F5F9] pt-2">
                                <input
                                  type="text"
                                  value={drawerNegReply[neg.negotiation_id] || ""}
                                  onChange={(e) =>
                                    setDrawerNegReply((p) => ({
                                      ...p,
                                      [neg.negotiation_id]: e.target.value,
                                    }))
                                  }
                                  placeholder="补充说明（选填）"
                                  className="cue-field rounded-lg px-2 py-1 text-[11px]"
                                />
                                <div className="flex flex-wrap gap-1.5">
                                  {neg.kind !== "direct_decline" && (
                                    <button
                                      type="button"
                                      disabled={drawerNegBusyId === neg.negotiation_id}
                                      onClick={async () => {
                                        setDrawerNegBusyId(neg.negotiation_id);
                                        try {
                                          await onResolveNegotiation(
                                            neg.task_id,
                                            neg.negotiation_id,
                                            {
                                              decision: "accept",
                                              reply: drawerNegReply[neg.negotiation_id] || undefined,
                                            }
                                          );
                                          const refreshed = await api.listTaskNegotiations(
                                            task.task_id
                                          );
                                          setNegotiations(refreshed.items);
                                        } finally {
                                          setDrawerNegBusyId(null);
                                        }
                                      }}
                                      className="rounded-md bg-[#0F172A] px-2.5 py-1 text-[11px] font-medium text-white"
                                    >
                                      采纳建议
                                    </button>
                                  )}
                                  {neg.kind !== "direct_decline" && (
                                    <button
                                      type="button"
                                      disabled={drawerNegBusyId === neg.negotiation_id}
                                      onClick={async () => {
                                        setDrawerNegBusyId(neg.negotiation_id);
                                        try {
                                          await onResolveNegotiation(
                                            neg.task_id,
                                            neg.negotiation_id,
                                            {
                                              decision: "reject",
                                              reply: drawerNegReply[neg.negotiation_id] || undefined,
                                            }
                                          );
                                          const refreshed = await api.listTaskNegotiations(
                                            task.task_id
                                          );
                                          setNegotiations(refreshed.items);
                                        } finally {
                                          setDrawerNegBusyId(null);
                                        }
                                      }}
                                      className="rounded-md border border-[#E2E8F0] px-2 py-1 text-[11px] text-[#475569]"
                                    >
                                      维持原安排
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={drawerNegBusyId === neg.negotiation_id}
                                    onClick={async () => {
                                      setDrawerNegBusyId(neg.negotiation_id);
                                      try {
                                        await onResolveNegotiation(
                                          neg.task_id,
                                          neg.negotiation_id,
                                          {
                                            decision: "cancel_task",
                                            reply: drawerNegReply[neg.negotiation_id] || undefined,
                                          }
                                        );
                                        const refreshed = await api.listTaskNegotiations(
                                          task.task_id
                                        );
                                        setNegotiations(refreshed.items);
                                      } finally {
                                        setDrawerNegBusyId(null);
                                      }
                                    }}
                                    className="rounded-md border border-[#FECACA] px-2 py-1 text-[11px] text-[#DC2626]"
                                  >
                                    取消任务
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Collapsible Source & Audit Trail */}
                  <div className="border-t border-[#E2E8F0] pt-3.5 pb-2 text-xs">
                    <button
                      type="button"
                      onClick={() => setShowSource((v) => !v)}
                      className="flex w-full items-center justify-between text-[#64748B] hover:text-[#0F172A]"
                    >
                      <span className="font-medium">原始记录与操作日志</span>
                      <ChevronDown
                        className={`h-3.5 w-3.5 transition-transform ${showSource ? "rotate-180" : ""}`}
                      />
                    </button>
                    {showSource && (
                      <div className="mt-2.5 flex flex-col gap-2">
                        <blockquote className="m-0 rounded-lg border-l-2 border-[#0E7490] bg-[#F1F5F9] px-3 py-2 text-xs text-[#475569]">
                          {task.source_text || "手动创建"}
                        </blockquote>
                        <div className="flex flex-col gap-1 text-[11px] text-[#64748B]">
                          {audits.slice(0, 6).map((a) => (
                            <div key={a.audit_id} className="flex justify-between">
                              <span>{AUDIT_ACTION_LABELS[a.action] || a.action}</span>
                              <span className="font-mono-num">{formatShortDateTime(a.created_at)}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Sticky Contextual Save Footer (Appears only when dirty) */}
                <AnimatePresence initial={false}>
                  {isDirty && (
                    <motion.div
                      initial={{ opacity: 0, y: 12 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 12 }}
                      transition={{ duration: 0.14 }}
                      className="flex items-center justify-between gap-2 border-t border-[#CBD5E1] bg-white px-5 py-3 shadow-[0_-4px_16px_rgba(15,23,42,0.06)]"
                    >
                      <span className="text-[11px] font-medium text-[#0E7490]">有未保存修改</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => resetFormFromTask(task)}
                          className="rounded-lg px-3 py-1.5 text-xs font-medium text-[#475569] hover:bg-[#F1F5F9]"
                        >
                          放弃
                        </button>
                        <button
                          type="button"
                          disabled={visualWidth(title.trim()) > MAX_TITLE_VISUAL_UNITS || !title.trim()}
                          onClick={() => void saveEdits()}
                          className="rounded-lg bg-[#0E7490] px-4 py-1.5 text-xs font-medium text-white shadow-2xs hover:bg-[#155E75] disabled:opacity-45"
                        >
                          保存更改（⌘S）
                        </button>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.aside>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
