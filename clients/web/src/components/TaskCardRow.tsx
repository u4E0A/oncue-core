import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import * as Popover from "@radix-ui/react-popover";
import { Check, Clock, FileCheck2, Link2, Lock, PanelRightOpen, Unlock } from "lucide-react";
import {
  canAcceptTask,
  canQuickRescheduleTask,
  formatTimeRange,
  getQuickTimePresetDates,
  getTaskTimingStatus,
  planSlotsAfterNow,
  STATE_META,
} from "../lib/dateUtils";
import { useGestureCoach } from "../lib/gestureCoach";
import { SPRING_SNAPPY } from "../lib/motion";
import type { Scope, ScopeMember, TaskAction, TaskCard } from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { GestureCoachPopover } from "./GestureCoach";

interface TaskCardRowProps {
  task: TaskCard;
  scope: Scope | undefined;
  allTasksById: Record<string, TaskCard>;
  allDayTasks?: TaskCard[];
  membersMap: Record<string, ScopeMember>;
  currentUserId: string;
  showAssignee: boolean;
  nowMs?: number;
  isFirstInGroup?: boolean;
  isLastInGroup?: boolean;
  onAction: (task: TaskCard, action: TaskAction, payload?: Record<string, unknown>) => Promise<void>;
  onQuickReschedule?: (task: TaskCard, newDueIso: string, newDurationMin: number) => Promise<void>;
  onMoveToFlexible?: (task: TaskCard) => Promise<void>;
}

export function TaskCardRow({
  task,
  scope,
  allTasksById,
  allDayTasks,
  membersMap,
  currentUserId,
  showAssignee,
  nowMs,
  isFirstInGroup = true,
  isLastInGroup = true,
  onAction,
  onQuickReschedule,
  onMoveToFlexible,
}: TaskCardRowProps) {
  const { openInspector, focusedTaskId } = useUIStore();
  const [slotPopoverId, setSlotPopoverId] = useState<string | null>(null);
  const [slotValue, setSlotValue] = useState("");
  const [saveAsFact, setSaveAsFact] = useState(true);
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const [lockPulse, setLockPulse] = useState(0);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const lockCoach = useGestureCoach("task_lock_guard", { autoShow: false });

  const effectiveNowMs = nowMs ?? Date.now();
  const meta = STATE_META[task.state] || STATE_META.READY;
  const accent = scope?.accent_color || "#C84B31";
  const isWaiting = task.state === "WAITING";
  const isFocused = focusedTaskId === task.task_id;
  const canToggleLock =
    task.assignee_id === currentUserId || task.scope_id.startsWith("personal/");
  const canAccept = canAcceptTask(task, currentUserId, membersMap);
  const canQuickReschedule =
    Boolean(onQuickReschedule) && canQuickRescheduleTask(task, currentUserId, membersMap);

  useEffect(() => {
    if (isFocused) {
      rowRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    }
  }, [isFocused]);

  const upstreamTasks = task.depends_on.map((id) => allTasksById[id]).filter(Boolean);
  const doneDeps = upstreamTasks.filter((u) => u.state === "DONE").length;
  const pendingNames = upstreamTasks
    .filter((u) => u.state !== "DONE")
    .map((u) => membersMap[u.assignee_id]?.display_name || "待确认");

  const getUserLabel = (uid: string) => {
    if (uid === "UNASSIGNED") return "待指定";
    return membersMap[uid]?.display_name || (uid === currentUserId ? "我" : uid);
  };

  const timingHint = getTaskTimingStatus(task, effectiveNowMs);
  const isInProgress = timingHint?.kind === "in_progress";
  const isUrgent = timingHint?.kind === "overdue" || timingHint?.kind === "due_soon";

  const afterNowSlotIso = useMemo(() => {
    if (timingHint?.kind !== "overdue") return null;
    const plan = planSlotsAfterNow(
      [task],
      allDayTasks && allDayTasks.length > 0 ? allDayTasks : [task],
      effectiveNowMs,
      "after_now"
    );
    return plan[0]?.newDueIso ?? null;
  }, [timingHint?.kind, task, allDayTasks, effectiveNowMs]);

  return (
    <motion.div
      ref={rowRef}
      layout="position"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, height: 0, marginBottom: 0 }}
      transition={SPRING_SNAPPY}
      className="group/row flex flex-col items-stretch gap-1.5 sm:flex-row sm:gap-2"
    >
      {/* Left Time + State Column */}
      <div className="flex shrink-0 items-center justify-between pt-2 sm:w-[112px] sm:flex-col sm:items-end sm:justify-start sm:gap-0.5 sm:pt-4">
        <button
          type="button"
          onClick={() => openInspector(task.task_id)}
          className="font-mono-num whitespace-nowrap text-xs font-medium text-[#57534E] hover:text-[#C84B31]"
        >
          {formatTimeRange(task.due_at, task.duration_minutes, task.time_mode)}
        </button>
        <span className={`whitespace-nowrap text-[11px] font-medium ${meta.textClass}`}>
          {meta.label}
          {isWaiting && task.depends_on.length > 0 ? ` ${doneDeps}/${task.depends_on.length}` : ""}
        </span>
      </div>

      {/* Continuous Vertical Time-Cue Rail (Desktop / sm+) */}
      <div className="relative hidden w-5 shrink-0 flex-col items-center self-stretch sm:flex" aria-hidden="true">
        <span
          className={`h-[20px] w-px shrink-0 ${
            isFirstInGroup ? "bg-transparent" : "bg-[#E6E1D6]"
          }`}
        />
        <span
          className={`h-2.5 w-2.5 shrink-0 rounded-full border-2 transition-transform group-hover/row:scale-110 ${
            isWaiting
              ? "border-[#A8A29E] bg-[#FBF9F5]"
              : "border-[#FBF9F5]"
          } ${
            isInProgress
              ? "ring-4 ring-[#157347]/20"
              : isUrgent
                ? "ring-4 ring-[#C84B31]/15"
                : ""
          }`}
          style={{
            backgroundColor: isWaiting ? "#FBF9F5" : isInProgress ? "#157347" : meta.dot,
          }}
        />
        <span
          className={`w-px flex-1 ${
            isLastInGroup ? "bg-transparent" : "bg-[#E6E1D6]"
          }`}
        />
      </div>

      {/* Main 4-Element Micro Card */}
      <article
        className={`my-1 flex min-w-0 flex-1 overflow-hidden rounded-xl border transition-all ${
          isFocused
            ? "border-[#C84B31] ring-2 ring-[#C84B31]/15"
            : isInProgress
              ? "border-[#A7F3D0] hover:border-[#6EE7B7] hover:shadow-[0_3px_12px_rgba(21,115,71,0.07)]"
              : "border-[#E6E1D6] hover:border-[#CFC8B9] hover:shadow-[0_3px_12px_rgba(28,25,23,0.05)]"
        } ${isWaiting ? "bg-[#F7F4EE]/85 opacity-85" : "bg-white"}`}
      >
        <div className="w-1 shrink-0" style={{ backgroundColor: accent }} />
        <div className="flex min-w-0 flex-1 flex-col gap-2 px-4 py-3">
          <div className="flex items-start justify-between gap-3">
            <div
              role="button"
              tabIndex={0}
              onClick={() => openInspector(task.task_id)}
              onKeyDown={(e) => {
                if (e.key === "Enter") openInspector(task.task_id);
              }}
              className="min-w-0 flex-1 cursor-pointer"
            >
              <div className="mb-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[#78716C]">
                <span className="font-semibold" style={{ color: accent }}>
                  {scope?.effective_tier === "PERSONAL" ? "私事" : scope?.name || task.scope_id}
                </span>
                {(showAssignee ||
                  (task.assignee_id !== currentUserId &&
                    membersMap[task.assignee_id]?.status === "SHADOW")) && (
                  <>
                    <span>·</span>
                    <strong className="text-[#1C1917]">{getUserLabel(task.assignee_id)}</strong>
                    {membersMap[task.assignee_id]?.status === "SHADOW" && (
                      <span className="rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] text-[#92400E]">
                        未关联账号
                      </span>
                    )}
                  </>
                )}
                {task.pending_handoff_to && (
                  <span className="rounded bg-[#EEF2FF] px-1.5 py-0.5 text-[10px] text-[#3B5BDB]">
                    转派待 {getUserLabel(task.pending_handoff_to)} 确认
                  </span>
                )}
                {canToggleLock ? (
                  <motion.button
                    type="button"
                    key={lockPulse}
                    animate={lockPulse > 0 ? { scale: [1, 1.18, 1] } : undefined}
                    transition={{ duration: 0.15 }}
                    title={task.rigidity === "HARD_LOCK" ? "已锁定时间（点击解锁）" : "锁定时间"}
                    onClick={(e) => {
                      e.stopPropagation();
                      setLockPulse((n) => n + 1);
                      lockCoach.recordSuccess();
                      void onAction(task, "toggle_rigidity");
                    }}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors ${
                      task.rigidity === "HARD_LOCK"
                        ? "bg-[#F4F1EA] font-medium text-[#1C1917]"
                        : "text-[#A8A29E] hover:bg-[#F7F4EE] hover:text-[#1C1917]"
                    }`}
                  >
                    {task.rigidity === "HARD_LOCK" ? (
                      <Lock className="h-3 w-3" />
                    ) : (
                      <Unlock className="h-3 w-3" />
                    )}
                  </motion.button>
                ) : (
                  task.state !== "DONE" &&
                  task.state !== "CANCELLED_NOTICE" && (
                    <button
                      type="button"
                      aria-label="成员锁定说明"
                      onClick={(e) => {
                        e.stopPropagation();
                        lockCoach.recordFailure();
                      }}
                      className="inline-flex items-center rounded px-1 py-0.5 text-[11px] text-[#D5CEC0] transition-colors hover:text-[#78716C]"
                    >
                      {task.rigidity === "HARD_LOCK" ? (
                        <Lock className="h-3 w-3" />
                      ) : (
                        <Unlock className="h-3 w-3" />
                      )}
                    </button>
                  )
                )}
              </div>
              {lockCoach.open && (
                <div onClick={(e) => e.stopPropagation()} className="relative z-40 mt-1">
                  <GestureCoachPopover coach={lockCoach} />
                </div>
              )}
              <h3 className="m-0 text-sm font-semibold text-[#1C1917] transition-colors hover:text-[#C84B31]">
                {task.title}
              </h3>
            </div>

            {/* Aligned Right-Side Action Track: [timingHint] [Clock] [Primary] [Inspector] */}
            <div className="flex shrink-0 items-center gap-1.5">
              {timingHint && (
                <span
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10px] font-medium ${timingHint.cls}`}
                >
                  {isInProgress && (
                    <span className="h-1.5 w-1.5 rounded-full bg-[#157347] animate-pulse" />
                  )}
                  {timingHint.text}
                </span>
              )}

              {canQuickReschedule && onQuickReschedule && (
                <Popover.Root open={rescheduleOpen} onOpenChange={setRescheduleOpen}>
                  <Popover.Trigger asChild>
                    <button
                      type="button"
                      aria-label="快捷改期"
                      title={isUrgent ? "快捷顺延 / 改期" : "快捷改期"}
                      className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-all hover:bg-[#F4F1EA] hover:text-[#C84B31] focus:opacity-100 ${
                        timingHint?.kind === "overdue"
                          ? "text-[#B45309] opacity-85 sm:opacity-75 sm:group-hover/row:opacity-100"
                          : "text-[#A8A29E] opacity-75 sm:opacity-0 sm:group-hover/row:opacity-100"
                      }`}
                    >
                      <Clock className="h-3.5 w-3.5" />
                    </button>
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Content
                      align="end"
                      sideOffset={6}
                      className="z-50 flex w-48 flex-col gap-1 rounded-xl border border-[#E6E1D6] bg-white p-1.5 text-xs shadow-lg"
                    >
                      <div className="px-2 py-1 text-[10px] font-medium text-[#78716C]">
                        {timingHint?.kind === "overdue" ? "顺延过期任务" : "快捷改期"}
                      </div>
                      {afterNowSlotIso && (
                        <button
                          type="button"
                          onClick={async () => {
                            setRescheduleOpen(false);
                            await onQuickReschedule(task, afterNowSlotIso, task.duration_minutes);
                          }}
                          className="flex items-center justify-between rounded-lg bg-[#FDF1EE]/75 px-2 py-1.5 text-left font-medium text-[#C84B31] transition-colors hover:bg-[#FDF1EE]"
                        >
                          <span>移至此刻后</span>
                          <span className="font-mono-num text-[10px]">
                            {String(new Date(afterNowSlotIso).getHours()).padStart(2, "0")}:
                            {String(new Date(afterNowSlotIso).getMinutes()).padStart(2, "0")}
                          </span>
                        </button>
                      )}
                      {(() => {
                        const presets = getQuickTimePresetDates(task.due_at);
                        const opts = [
                          { label: "推迟 1 小时", date: presets.plusOneHour },
                          ...(presets.todayEvening.getTime() > effectiveNowMs
                            ? [{ label: "今天 18:00", date: presets.todayEvening }]
                            : []),
                          { label: "明天 10:00", date: presets.tomorrowMorning },
                        ];
                        return opts.map((opt) => (
                          <button
                            key={opt.label}
                            type="button"
                            onClick={async () => {
                              setRescheduleOpen(false);
                              await onQuickReschedule(
                                task,
                                opt.date.toISOString(),
                                task.duration_minutes
                              );
                            }}
                            className="flex items-center justify-between rounded-lg px-2 py-1.5 text-left text-[#1C1917] transition-colors hover:bg-[#FDF1EE] hover:text-[#C84B31]"
                          >
                            <span>{opt.label}</span>
                            <span className="font-mono-num text-[10px] text-[#78716C]">
                              {String(opt.date.getHours()).padStart(2, "0")}:
                              {String(opt.date.getMinutes()).padStart(2, "0")}
                            </span>
                          </button>
                        ));
                      })()}
                      {onMoveToFlexible && (
                        <button
                          type="button"
                          onClick={async () => {
                            setRescheduleOpen(false);
                            await onMoveToFlexible(task);
                          }}
                          className="mt-0.5 border-t border-[#E6E1D6] px-2 pt-1.5 pb-1 text-left text-[11px] text-[#57534E] transition-colors hover:text-[#1C1917]"
                        >
                          转入弹性待办
                        </button>
                      )}
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>
              )}

              {task.state === "PENDING_CONFIRM" &&
                (canAccept ? (
                  <motion.button
                    whileTap={{ scale: 0.96 }}
                    type="button"
                    onClick={() => void onAction(task, "accept")}
                    className="inline-flex min-w-[68px] items-center justify-center rounded-lg bg-[#1C1917] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#292524]"
                  >
                    接受
                  </motion.button>
                ) : (
                  <span className="inline-flex min-w-[68px] items-center justify-center rounded-md bg-[#F4F1EA] px-2 py-1 text-[11px] font-medium text-[#78716C]">
                    待对方确认
                  </span>
                ))}
              {task.state === "READY" && (
                <motion.button
                  whileTap={{ scale: 0.96 }}
                  type="button"
                  onClick={() => void onAction(task, "complete")}
                  className="inline-flex min-w-[68px] items-center justify-center gap-1 rounded-lg bg-[#F4F1EA] px-2.5 py-1.5 text-xs font-medium text-[#1C1917] transition-colors hover:bg-[#ECFDF5] hover:text-[#157347]"
                >
                  <Check className="h-3.5 w-3.5" />
                  完成
                </motion.button>
              )}
              {task.state === "CANCELLED_NOTICE" && (
                <button
                  type="button"
                  onClick={() => void onAction(task, "ack_cancel")}
                  className="inline-flex min-w-[68px] items-center justify-center rounded-lg bg-[#C84B31] px-2.5 py-1.5 text-xs font-medium text-white hover:bg-[#AD3D26]"
                >
                  确认知晓
                </button>
              )}

              <button
                type="button"
                aria-label="展开右侧详情抽屉"
                onClick={() => openInspector(task.task_id)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#A8A29E] hover:bg-[#F4F1EA] hover:text-[#1C1917]"
              >
                <PanelRightOpen className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {task.checklist.length > 0 && (
            <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs text-[#57534E]">
              {task.checklist.map((item, idx) => (
                <li key={idx} className="flex items-center gap-1.5">
                  <span className="h-1 w-1 rounded-full bg-[#D5CEC0]" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          )}

          {/* Element 3: Deliverable, Upstream Progress, Linked Facts, Ghost Slots */}
          {(task.deliverable || isWaiting || task.linked_facts.length > 0 || task.missing_slots.length > 0 || task.upstream_cancelled) && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {task.deliverable && (
                <span className="inline-flex max-w-[220px] items-center gap-1 truncate rounded-md bg-[#F7F4EE] px-2 py-0.5 text-[11px] text-[#57534E]">
                  <FileCheck2 className="h-3 w-3 shrink-0 text-[#78716C]" />
                  <span className="truncate">交付：{task.deliverable}</span>
                </span>
              )}
              {task.upstream_cancelled && (
                <span className="rounded bg-[#FDF1EE] px-2 py-0.5 text-[11px] font-medium text-[#C84B31]">
                  前置已取消
                </span>
              )}

              {isWaiting && task.depends_on.length > 0 && (
                <Popover.Root>
                  <Popover.Trigger asChild>
                    <button
                      type="button"
                      className="rounded bg-[#F4F1EA] px-2 py-0.5 text-[11px] text-[#78716C] hover:text-[#1C1917]"
                    >
                      等待 {pendingNames.join("、") || "前置"} ({doneDeps}/{task.depends_on.length})
                    </button>
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Content
                      sideOffset={6}
                      className="z-50 w-64 rounded-xl border border-[#E6E1D6] bg-white p-3 text-xs shadow-lg"
                    >
                      <div className="mb-1.5 font-semibold text-[#1C1917]">前置任务进度</div>
                      <div className="flex flex-col gap-1.5">
                        {upstreamTasks.map((u) => (
                          <div key={u.task_id} className="flex items-center justify-between gap-2">
                            <span className="truncate text-[#57534E]">{u.title}</span>
                            <span className="shrink-0 text-[11px] text-[#78716C]">
                              {u.state === "DONE" ? "已完成" : getUserLabel(u.assignee_id)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>
              )}

              {task.linked_facts.map((f) => (
                <Popover.Root key={f.fact_id}>
                  <Popover.Trigger asChild>
                    <button
                      type="button"
                      className="inline-flex items-center gap-1.5 rounded-md bg-[#F7F4EE] px-2 py-0.5 text-[11px] text-[#57534E] transition-colors hover:bg-[#FDF1EE] hover:text-[#C84B31]"
                    >
                      <Link2 className="h-3 w-3 text-[#A8A29E]" />
                      <span>{f.label}</span>
                      {f.recently_updated && (
                        <span className="font-semibold text-[#157347]">· 已更新</span>
                      )}
                      {f.semantic_change_pending && (
                        <span className="font-semibold text-[#B45309]">· 说明已变更</span>
                      )}
                    </button>
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Content
                      sideOffset={6}
                      className="z-50 w-72 rounded-xl border border-[#E6E1D6] bg-white p-3 text-xs shadow-lg"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#1C1917]">{f.label}</span>
                        <span className="font-mono-num rounded bg-[#F4F1EA] px-1.5 py-0.5 text-[10px] text-[#78716C]">
                          v{f.version}
                        </span>
                      </div>
                      <div className="font-mono-num mt-1.5 rounded-md bg-[#F7F4EE] px-2.5 py-1.5 text-[11px] font-medium text-[#1C1917]">
                        {f.value}
                      </div>
                      <p className="mt-1.5 text-[11px] text-[#78716C]">{f.definition}</p>
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>
              ))}

              {task.missing_slots.map((slot) => (
                <Popover.Root
                  key={slot.slot_id}
                  open={slotPopoverId === slot.slot_id}
                  onOpenChange={(open) => {
                    setSlotPopoverId(open ? slot.slot_id : null);
                    setSlotValue("");
                  }}
                >
                  <Popover.Trigger asChild>
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 rounded-md border border-dashed border-[#D5CEC0] bg-[#FBF9F5] px-2 py-0.5 text-[11px] text-[#57534E] transition-colors hover:border-[#C84B31] hover:bg-[#FDF1EE] hover:text-[#AD3D26]"
                    >
                      <span>+ 补{slot.label}</span>
                      {slot.requested && (
                        <span className="text-[10px] text-[#C84B31]">· 已请求</span>
                      )}
                    </button>
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Content
                      sideOffset={6}
                      className="z-50 w-72 rounded-xl border border-[#E6E1D6] bg-white p-3.5 text-xs shadow-lg"
                    >
                      <div className="mb-2 font-semibold text-[#1C1917]">
                        补充信息：{slot.label}
                      </div>
                      <input
                        type="text"
                        value={slotValue}
                        onChange={(e) => setSlotValue(e.target.value)}
                        placeholder={`填入${slot.label}…`}
                        className="w-full rounded-lg border border-[#E6E1D6] px-2.5 py-1.5 text-xs outline-none focus:border-[#C84B31]"
                      />
                      {!task.scope_id.startsWith("personal/") && (
                        <label className="mt-2 flex cursor-pointer items-center gap-1.5 text-[11px] text-[#57534E]">
                          <input
                            type="checkbox"
                            checked={saveAsFact}
                            onChange={(e) => setSaveAsFact(e.target.checked)}
                            className="accent-[#C84B31]"
                          />
                          同时沉淀到项目资料
                        </label>
                      )}
                      <div className="mt-3 flex justify-end gap-2">
                        {!task.scope_id.startsWith("personal/") && (
                          <button
                            type="button"
                            onClick={async () => {
                              await onAction(task, "request_slot_fill", { slot_id: slot.slot_id });
                              setSlotPopoverId(null);
                            }}
                            className="rounded-md border border-[#E6E1D6] px-2.5 py-1 text-[11px] text-[#57534E] hover:bg-[#F7F4EE]"
                          >
                            请求发起人补充
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!slotValue.trim()}
                          onClick={async () => {
                            await onAction(task, "fill_slot", {
                              slot_id: slot.slot_id,
                              value: slotValue.trim(),
                              save_as_fact: !task.scope_id.startsWith("personal/") && saveAsFact,
                            });
                            setSlotPopoverId(null);
                          }}
                          className="rounded-md bg-[#1C1917] px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50"
                        >
                          填入卡片
                        </button>
                      </div>
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>
              ))}
            </div>
          )}
        </div>
      </article>
    </motion.div>
  );
}
