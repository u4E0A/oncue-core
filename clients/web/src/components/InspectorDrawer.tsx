import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  ArrowRightLeft,
  ChevronDown,
  Lock,
  SlidersHorizontal,
  Unlock,
  X,
} from "lucide-react";
import { api, ApiProblemError } from "../lib/api";
import {
  canAcceptTask,
  formatShortDateTime,
  fromDatetimeLocalValue,
  getQuickTimePresetDates,
  STATE_META,
  toDatetimeLocalValue,
} from "../lib/dateUtils";
import { SPRING_DRAWER } from "../lib/motion";
import type {
  RadarSnapshot,
  RippleImpact,
  Scope,
  ScopeMember,
  TaskAction,
  TaskCard,
} from "../lib/types";
import { useUIStore } from "../store/uiStore";

interface InspectorDrawerProps {
  task: TaskCard | null;
  scope: Scope | undefined;
  members: ScopeMember[];
  currentUserId: string;
  onPatchTask: (taskId: string, payload: Record<string, unknown>, version: number) => Promise<void>;
  onAction: (task: TaskCard, action: TaskAction, payload?: Record<string, unknown>) => Promise<void>;
  onAckFact: (taskId: string, factId: string) => Promise<void>;
}

const DIFF_FIELD_LABELS: Record<string, string> = {
  title: "任务标题",
  checklist: "执行清单",
  deliverable: "交付物",
  due_at: "排期时间",
  duration_minutes: "预估时长",
  time_mode: "时间模式",
  depends_on: "前置依赖",
  rigidity: "时间锁定",
};

const AUDIT_ACTION_LABELS: Record<string, string> = {
  create: "创建任务",
  patch: "编辑详情",
  accept: "接受安排",
  request_reschedule: "申请改期",
  complete: "标记完成",
  undo_complete: "撤销完成",
  handoff: "转派他人",
  complete_and_relay: "完结并接力",
  toggle_rigidity: "切换时间锁定",
  cancel: "取消任务",
  ack_cancel: "确认取消通知",
  fill_slot: "补全待定槽位",
  request_slot_fill: "请求发起人补充",
};

export function InspectorDrawer({
  task,
  scope,
  members,
  currentUserId,
  onPatchTask,
  onAction,
  onAckFact,
}: InspectorDrawerProps) {
  const { inspectedTaskId, closeInspector, pushToast } = useUIStore();

  const [title, setTitle] = useState("");
  const [checklist, setChecklist] = useState<string[]>([]);
  const [deliverable, setDeliverable] = useState("");
  const [timeMode, setTimeMode] = useState<"EXACT" | "FLEXIBLE" | "TBD">("TBD");
  const [dueLocal, setDueLocal] = useState("");
  const [durationMin, setDurationMin] = useState(60);
  const [ripple, setRipple] = useState<RippleImpact | null>(null);

  // Sub-panels inside inspector
  const [relayOpen, setRelayOpen] = useState(false);
  const [relayAssignee, setRelayAssignee] = useState("");
  const [relayTitle, setRelayTitle] = useState("");
  const [handoffTarget, setHandoffTarget] = useState("");
  const [handoffRadar, setHandoffRadar] = useState<RadarSnapshot | null>(null);
  const [rescheduleReason, setRescheduleReason] = useState("");
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [audits, setAudits] = useState<
    Array<{ audit_id: string; action: string; created_at: string }>
  >([]);

  useEffect(() => {
    if (!task) return;
    setTitle(task.title);
    setChecklist(task.checklist);
    setDeliverable(task.deliverable || "");
    setTimeMode(task.time_mode);
    setDueLocal(toDatetimeLocalValue(task.due_at));
    setDurationMin(task.duration_minutes);
    setHandoffTarget(task.assignee_id);
    setRelayOpen(false);
    setRescheduleOpen(false);
    setCancelConfirmOpen(false);
    setRipple(null);
    void api
      .taskHistory(task.task_id)
      .then((res) => setAudits(res.items))
      .catch(() => setAudits([]));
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
    if (!task || !handoffTarget || handoffTarget === task.assignee_id || task.scope_id.startsWith("personal/")) {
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
  const accent = scope?.accent_color || "#C84B31";

  const isDirty =
    !!task &&
    (title.trim() !== task.title ||
      (deliverable.trim() || "") !== (task.deliverable || "") ||
      timeMode !== task.time_mode ||
      durationMin !== task.duration_minutes ||
      (timeMode === "EXACT" && dueLocal !== toDatetimeLocalValue(task.due_at)) ||
      JSON.stringify(checklist.map((c) => c.trim()).filter(Boolean)) !==
        JSON.stringify(task.checklist));

  const saveEdits = async () => {
    if (!task) return;
    const cleanDue = timeMode === "EXACT" ? fromDatetimeLocalValue(dueLocal) : null;
    await onPatchTask(
      task.task_id,
      {
        title: title.trim(),
        checklist: checklist.map((c) => c.trim()).filter(Boolean).slice(0, 3),
        deliverable: deliverable.trim() || null,
        clear_deliverable: !deliverable.trim(),
        time_mode: timeMode,
        due_at: cleanDue,
        clear_due_at: timeMode !== "EXACT",
        duration_minutes: durationMin,
      },
      task.version
    );
  };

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
                className="fixed inset-0 z-40 bg-[#18181B]/25 backdrop-blur-[1.5px]"
              />
            </Dialog.Overlay>
            <Dialog.Content asChild>
              <motion.aside
                initial={{ x: "100%" }}
                animate={{ x: 0 }}
                exit={{ x: "100%" }}
                transition={SPRING_DRAWER}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    if (isDirty) void saveEdits();
                  }
                }}
                className="fixed bottom-0 right-0 top-0 z-50 flex w-full max-w-[430px] flex-col border-l border-[#E6E1D6] bg-[#FBF9F5] shadow-[-8px_0_30px_rgba(28,25,23,0.12)] outline-none"
              >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-[#E6E1D6] bg-white px-5 py-3.5">
              <div className="flex items-center gap-2 text-xs text-[#78716C]">
                <SlidersHorizontal className="h-3.5 w-3.5 text-[#C84B31]" />
                <Dialog.Title className="m-0 text-xs font-medium text-[#57534E]">
                  任务详情
                </Dialog.Title>
              </div>
              <button
                type="button"
                aria-label="关闭详情"
                onClick={closeInspector}
                className="rounded-md p-1 text-[#78716C] hover:bg-[#F4F1EA] hover:text-[#1C1917]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
              {/* Space + State + Title */}
              <div className="rounded-xl border border-[#E6E1D6] bg-white p-3.5 shadow-2xs">
                <div className="mb-1.5 flex items-center gap-2 text-xs">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: accent }} />
                  <span className="font-medium" style={{ color: accent }}>
                    {isPersonal ? "私事" : scope?.name || task.scope_id}
                  </span>
                  <span className="text-[#A8A29E]">·</span>
                  <span className={`font-medium ${meta.textClass}`}>{meta.label}</span>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    maxLength={15}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="w-full rounded-md border border-transparent bg-transparent px-1 py-0.5 text-lg font-semibold text-[#1C1917] outline-none hover:border-[#E6E1D6] focus:border-[#C84B31]"
                  />
                  <span className="font-mono-num shrink-0 text-[10px] text-[#78716C]">
                    {title.length}/15
                  </span>
                </div>
                {members.length > 0 && !isPersonal && (
                  (() => {
                    const m = members.find((x) => x.user_id === task.assignee_id);
                    if (!m) return null;
                    return (
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[#57534E]">
                        <span>负责人：{m.display_name}</span>
                        {m.status === "SHADOW" && (
                          <>
                            <span className="rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] text-[#92400E]">
                              未关联账号
                            </span>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  const inv = await api.createInvite(task.scope_id, m.user_id);
                                  const url = `${window.location.origin}/?invite=${inv.invite_code}`;
                                  await navigator.clipboard?.writeText(url).catch(() => {});
                                  pushToast({
                                    message: `已复制「${m.display_name}」专属认领链接：${url}`,
                                    tone: "success",
                                  });
                                } catch (err) {
                                  const msg = err instanceof ApiProblemError ? err.detail : "生成邀请失败";
                                  pushToast({ message: msg, tone: "warn" });
                                }
                              }}
                              className="text-[11px] font-medium text-[#C84B31] hover:underline"
                            >
                              生成认领邀请链接
                            </button>
                          </>
                        )}
                      </div>
                    );
                  })()
                )}

                {task.locked_fields.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[#78716C]">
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
                      className="underline hover:text-[#1C1917]"
                    >
                      解除锁定
                    </button>
                  </div>
                )}
              </div>

              {/* Substantive Diff Alert */}
              {task.pending_diff.length > 0 && (
                <div className="rounded-xl border border-[#C7D2FE] bg-[#EEF2FF]/70 p-3 text-xs">
                  <div className="mb-1.5 font-semibold text-[#3B5BDB]">
                    需求有实质变更，请核对后重新确认
                  </div>
                  <div className="flex flex-col gap-1">
                    {task.pending_diff.map((d) => (
                      <div key={d.field_name} className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-medium text-[#57534E]">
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

              {/* Context-Sensitive Actions Bar */}
              <div className="flex flex-wrap gap-2">
                {task.state === "READY" && (
                  <>
                    <button
                      type="button"
                      onClick={async () => {
                        await onAction(task, "complete");
                        closeInspector();
                      }}
                      className="rounded-lg bg-[#157347] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#115E3A]"
                    >
                      标记完成
                    </button>
                    {!isPersonal && (
                      <button
                        type="button"
                        onClick={() => {
                          setRelayAssignee(members[0]?.user_id || "");
                          setRelayOpen((v) => !v);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#E6E1D6] bg-white px-3 py-1.5 text-xs font-medium text-[#1C1917] hover:bg-[#F4F1EA]"
                      >
                        <ArrowRightLeft className="h-3.5 w-3.5" />
                        完结并接力
                      </button>
                    )}
                  </>
                )}

                {task.state === "PENDING_CONFIRM" &&
                  (canAccept ? (
                    <button
                      type="button"
                      onClick={() => void onAction(task, "accept")}
                      className="rounded-lg bg-[#1C1917] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#292524]"
                    >
                      接受安排
                    </button>
                  ) : (
                    <span className="rounded-lg border border-[#E6E1D6] bg-[#F4F1EA] px-3 py-1.5 text-xs font-medium text-[#78716C]">
                      等待对方确认
                    </span>
                  ))}

                {task.state === "CANCELLED_NOTICE" && (
                  <button
                    type="button"
                    onClick={async () => {
                      await onAction(task, "ack_cancel");
                      closeInspector();
                    }}
                    className="rounded-lg bg-[#B45309] px-3.5 py-1.5 text-xs font-medium text-white"
                  >
                    确认知晓取消
                  </button>
                )}

                {(isAssignee || isPersonal) &&
                  task.state !== "DONE" &&
                  task.state !== "CANCELLED_NOTICE" && (
                    <button
                      type="button"
                      onClick={() => void onAction(task, "toggle_rigidity")}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#EAEAEF] bg-white px-3 py-1.5 text-xs text-[#52525B] hover:bg-[#F7F7F8]"
                    >
                      {task.rigidity === "HARD_LOCK" ? (
                        <>
                          <Lock className="h-3.5 w-3.5 text-[#18181B]" />
                          <span>已锁定时间</span>
                        </>
                      ) : (
                        <>
                          <Unlock className="h-3.5 w-3.5" />
                          <span>锁定时间</span>
                        </>
                      )}
                    </button>
                  )}

                {["PENDING_CONFIRM", "READY", "WAITING"].includes(task.state) && !isPersonal && (
                  <button
                    type="button"
                    onClick={() => setRescheduleOpen((v) => !v)}
                    className="rounded-lg border border-[#EAEAEF] bg-white px-3 py-1.5 text-xs text-[#52525B] hover:bg-[#F7F7F8]"
                  >
                    申请改期
                  </button>
                )}
              </div>

              {/* Relay Sub-Form */}
              {relayOpen && (
                <div className="flex flex-col gap-2 rounded-xl border border-[#EAEAEF] bg-[#F7F7F8] p-3 text-xs">
                  <div className="font-semibold text-[#18181B]">完结当前任务并接力下一棒</div>
                  <select
                    value={relayAssignee}
                    onChange={(e) => setRelayAssignee(e.target.value)}
                    className="rounded-lg border border-[#EAEAEF] bg-white px-2.5 py-1.5 text-xs"
                  >
                    {members.map((m) => (
                      <option key={m.user_id} value={m.user_id}>
                        接力给 @{m.display_name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    maxLength={15}
                    value={relayTitle}
                    onChange={(e) => setRelayTitle(e.target.value)}
                    placeholder="下一棒任务标题（≤ 15 字）"
                    className="rounded-lg border border-[#EAEAEF] bg-white px-2.5 py-1.5 text-xs"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setRelayOpen(false)}
                      className="text-[#71717A]"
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
                      className="rounded-lg bg-[#18181B] px-3 py-1 font-medium text-white disabled:opacity-50"
                    >
                      确认完结并接力
                    </button>
                  </div>
                </div>
              )}

              {/* Reschedule Request Sub-Form */}
              {rescheduleOpen && (
                <div className="flex flex-col gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-3 text-xs">
                  <div className="font-semibold text-[#78350F]">提交改期申请</div>
                  <input
                    type="text"
                    value={rescheduleReason}
                    onChange={(e) => setRescheduleReason(e.target.value)}
                    placeholder="说明冲突或延后原因…"
                    className="rounded-lg border border-[#FCD34D] bg-white px-2.5 py-1.5 text-xs"
                  />
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setRescheduleOpen(false)}>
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

              {/* Checklist & Deliverable */}
              <div className="flex flex-col gap-2 border-t border-[#EAEAEF] pt-3.5 text-xs">
                <div className="flex items-center justify-between text-[#71717A]">
                  <span className="font-medium">执行清单（≤ 3 条）</span>
                  {checklist.length < 3 && (
                    <button
                      type="button"
                      onClick={() => setChecklist((c) => [...c, ""])}
                      className="text-[11px] text-[#4F46E5] hover:underline"
                    >
                      + 加一条
                    </button>
                  )}
                </div>
                {checklist.map((item, idx) => (
                  <div key={idx} className="flex items-center gap-1.5">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#D4D4D8]" />
                    <input
                      type="text"
                      maxLength={25}
                      value={item}
                      onChange={(e) => {
                        const val = e.target.value;
                        setChecklist((prev) => prev.map((x, i) => (i === idx ? val : x)));
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing && checklist.length < 3) {
                          e.preventDefault();
                          setChecklist((prev) => [...prev, ""]);
                        } else if (e.key === "Backspace" && item === "" && checklist.length > 0) {
                          e.preventDefault();
                          setChecklist((prev) => prev.filter((_, i) => i !== idx));
                        }
                      }}
                      className="flex-1 rounded border border-[#EAEAEF] px-2 py-1 text-xs outline-none focus:border-[#4F46E5]"
                    />
                  </div>
                ))}

                <label className="mt-1 font-medium text-[#71717A]">交付物</label>
                <input
                  type="text"
                  value={deliverable}
                  onChange={(e) => setDeliverable(e.target.value)}
                  placeholder="可填写文档链接或交付物要求…"
                  className="rounded-lg border border-[#EAEAEF] px-2.5 py-1.5 text-xs outline-none focus:border-[#4F46E5]"
                />
              </div>

              {/* Time & Live Ripple Preview */}
              <div className="flex flex-col gap-2 border-t border-[#E6E1D6] pt-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <label className="font-medium text-[#78716C]">时间与涟漪预览</label>
                  <div className="flex items-center gap-1">
                    {(() => {
                      const presets = getQuickTimePresetDates(
                        fromDatetimeLocalValue(dueLocal) || task.due_at
                      );
                      return (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setTimeMode("EXACT");
                              setDueLocal(toDatetimeLocalValue(presets.plusOneHour.toISOString()));
                            }}
                            className="rounded-md bg-[#F4F1EA] px-1.5 py-0.5 text-[10px] font-medium text-[#57534E] hover:bg-[#FDF1EE] hover:text-[#C84B31]"
                          >
                            +1小时
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setTimeMode("EXACT");
                              setDueLocal(toDatetimeLocalValue(presets.tomorrowMorning.toISOString()));
                            }}
                            className="rounded-md bg-[#F4F1EA] px-1.5 py-0.5 text-[10px] font-medium text-[#57534E] hover:bg-[#FDF1EE] hover:text-[#C84B31]"
                          >
                            明天 10:00
                          </button>
                          <button
                            type="button"
                            onClick={() => setTimeMode("FLEXIBLE")}
                            className="rounded-md bg-[#F4F1EA] px-1.5 py-0.5 text-[10px] font-medium text-[#57534E] hover:bg-[#FDF1EE] hover:text-[#C84B31]"
                          >
                            本周弹性
                          </button>
                        </>
                      );
                    })()}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={timeMode}
                    onChange={(e) =>
                      setTimeMode(e.target.value as "EXACT" | "FLEXIBLE" | "TBD")
                    }
                    className="rounded-lg border border-[#E6E1D6] bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="EXACT">精确时间</option>
                    <option value="FLEXIBLE">弹性待办</option>
                    <option value="TBD">待定时间</option>
                  </select>
                  <select
                    value={durationMin}
                    onChange={(e) => setDurationMin(Number(e.target.value))}
                    className="rounded-lg border border-[#E6E1D6] bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value={30}>30 分钟</option>
                    <option value={60}>1 小时</option>
                    <option value={90}>1.5 小时</option>
                    <option value={120}>2 小时</option>
                    <option value={180}>3 小时</option>
                  </select>
                </div>
                {timeMode === "EXACT" && (
                  <input
                    type="datetime-local"
                    value={dueLocal}
                    onChange={(e) => setDueLocal(e.target.value)}
                    className="rounded-lg border border-[#E6E1D6] bg-white px-2.5 py-1.5 text-xs focus:border-[#C84B31]"
                  />
                )}

                {ripple && (
                  <div
                    className={`rounded-lg border border-dashed px-3 py-2 text-xs ${
                      ripple.has_hard_conflict
                        ? "border-[#D97706] bg-[#FFFBEB] text-[#78350F]"
                        : ripple.causes_cascade
                          ? "border-[#FCD34D] bg-[#FFFBEB] text-[#78350F]"
                          : "border-[#A7F3D0] bg-[#ECFDF5]/60 text-[#065F46]"
                    }`}
                  >
                    {ripple.has_hard_conflict
                      ? "警告：目标时段撞上刚性锁定，保存将被拦截。"
                      : ripple.downstream_impacts.length === 0
                        ? "无关联下游任务，可放心调整。"
                        : ripple.causes_cascade
                          ? `提示：将影响 ${ripple.downstream_impacts.filter((d) => d.requires_shift).length} 项下游顺延。`
                          : `余量充足：下游 ${ripple.downstream_impacts.length} 项任务无需顺延。`}
                  </div>
                )}

                <div className="mt-1 flex items-center justify-end gap-2">
                  {isDirty && (
                    <span className="text-[11px] font-medium text-[#C84B31]">
                      有未保存修改 (⌘S)
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={!isDirty}
                    onClick={() => void saveEdits()}
                    className={`rounded-lg px-4 py-1.5 text-xs font-medium text-white transition-colors ${
                      isDirty
                        ? "bg-[#C84B31] hover:bg-[#AD3D26]"
                        : "cursor-default bg-[#1C1917] opacity-40"
                    }`}
                  >
                    保存修改
                  </button>
                </div>
              </div>

              {/* Handoff Section */}
              {!isPersonal && !task.contract_bridge_id && members.length > 0 && (
                <div className="flex flex-col gap-2 border-t border-[#EAEAEF] pt-3.5 text-xs">
                  <label className="font-medium text-[#71717A]">转派负责人</label>
                  <div className="flex gap-2">
                    <select
                      value={handoffTarget}
                      onChange={(e) => setHandoffTarget(e.target.value)}
                      className="flex-1 rounded-lg border border-[#EAEAEF] bg-white px-2.5 py-1.5 text-xs"
                    >
                      {members.map((m) => (
                        <option key={m.user_id} value={m.user_id}>
                          {m.display_name}
                          {m.status === "SHADOW" ? "（未入驻）" : ""}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!handoffTarget || handoffTarget === task.assignee_id}
                      onClick={() =>
                        void onAction(task, "handoff", { to_user_id: handoffTarget })
                      }
                      className="rounded-lg border border-[#EAEAEF] px-3 py-1.5 font-medium text-[#18181B] hover:bg-[#F7F7F8] disabled:opacity-45"
                    >
                      转派
                    </button>
                  </div>
                  {handoffRadar && (
                    <div className="rounded-lg bg-[#F7F7F8] px-2.5 py-1.5 text-[11px] text-[#52525B]">
                      对方当前进行中 {handoffRadar.active_task_count} 项
                      {handoffRadar.suggested_slots[0] &&
                        ` · 最近空档 ${formatShortDateTime(handoffRadar.suggested_slots[0].start_at)}`}
                    </div>
                  )}
                </div>
              )}

              {/* Linked Facts */}
              {task.linked_facts.length > 0 && (
                <div className="flex flex-col gap-2 border-t border-[#EAEAEF] pt-3.5 text-xs">
                  <div className="font-medium text-[#71717A]">关联项目资料</div>
                  {task.linked_facts.map((f) => (
                    <div
                      key={f.fact_id}
                      className="rounded-lg border border-[#EAEAEF] bg-[#F7F7F8] p-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[#18181B]">
                          {f.label}{" "}
                          <span className="font-mono-num text-[10px] text-[#A1A1AA]">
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
                      <div className="font-mono-num mt-1 break-all text-[11px] text-[#52525B]">
                        {f.value}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Cancel Danger Zone */}
              {task.state !== "DONE" && task.state !== "CANCELLED_NOTICE" && (
                <div className="border-t border-[#EAEAEF] pt-3.5 text-xs">
                  {!cancelConfirmOpen ? (
                    <button
                      type="button"
                      onClick={() => setCancelConfirmOpen(true)}
                      className="text-xs text-[#B91C1C] hover:underline"
                    >
                      取消此任务
                    </button>
                  ) : (
                    <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-3">
                      <div className="flex items-center gap-1.5 font-semibold text-[#991B1B]">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        <span>
                          {task.state === "READY"
                            ? "该任务已可执行，取消后将向执行者发送终止提醒！"
                            : "确认归档取消此任务？"}
                        </span>
                      </div>
                      <div className="mt-2 flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setCancelConfirmOpen(false)}
                          className="rounded px-2 py-1 text-[#52525B]"
                        >
                          再想想
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await onAction(task, "cancel");
                              closeInspector();
                            } catch (err) {
                              if (err instanceof ApiProblemError) {
                                pushToast({ message: err.detail, tone: "warn" });
                              }
                            }
                          }}
                          className="rounded-lg bg-[#DC2626] px-3 py-1 font-medium text-white"
                        >
                          确认取消
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Collapsible Source & Audit Trail */}
              <div className="border-t border-[#EAEAEF] pt-3.5 text-xs">
                <button
                  type="button"
                  onClick={() => setShowSource((v) => !v)}
                  className="flex w-full items-center justify-between text-[#71717A] hover:text-[#18181B]"
                >
                  <span className="font-medium">原始记录与操作日志</span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition-transform ${showSource ? "rotate-180" : ""}`}
                  />
                </button>
                {showSource && (
                  <div className="mt-2.5 flex flex-col gap-2">
                    <blockquote className="m-0 rounded-lg border-l-2 border-[#C84B31] bg-[#F4F1EA] px-3 py-2 text-xs text-[#57534E]">
                      {task.source_text || "通过结构化创建"}
                    </blockquote>
                    <div className="flex flex-col gap-1 text-[11px] text-[#78716C]">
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
          </motion.aside>
        </Dialog.Content>
      </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
