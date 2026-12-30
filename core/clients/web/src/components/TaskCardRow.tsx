import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { motion } from "motion/react";
import { Lock, Unlock } from "lucide-react";
import { useT } from "../i18n";
import {
  canAcceptTask,
  canQuickRescheduleTask,
  formatMinutesHHMM,
  formatTimeRange,
  getTaskTimingStatus,
  planSlotsAfterNow,
  STATE_META,
} from "../lib/dateUtils";
import { useGestureCoach } from "../lib/gestureCoach";
import { SPRING_SNAPPY } from "../lib/motion";
import type { Scope, ScopeMember, TaskAction, TaskCard } from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { GestureCoachPopover } from "./GestureCoach";
import { TaskRowActionTrack } from "./task/TaskRowActionTrack";
import { TaskRowMetaChips } from "./task/TaskRowMetaChips";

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
  continuedFromPrev?: boolean;
  onAction: (
    task: TaskCard,
    action: TaskAction,
    payload?: Record<string, unknown>
  ) => Promise<boolean | void> | void;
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
  continuedFromPrev = false,
  onAction,
  onQuickReschedule,
  onMoveToFlexible,
}: TaskCardRowProps) {
  const { t } = useT();
  const { openInspector, focusedTaskId } = useUIStore(
    useShallow((s) => ({
      openInspector: s.openInspector,
      focusedTaskId: s.focusedTaskId,
    }))
  );
  const [lockPulse, setLockPulse] = useState(0);
  const [pendingAction, setPendingAction] = useState<TaskAction | null>(null);
  const actionInFlightRef = useRef(false);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const lockCoach = useGestureCoach("task_lock_guard", { autoShow: false });

  const runAction = async (
    action: TaskAction,
    payload?: Record<string, unknown>
  ): Promise<boolean | void> => {
    if (actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    setPendingAction(action);
    try {
      return await onAction(task, action, payload);
    } finally {
      actionInFlightRef.current = false;
      setPendingAction(null);
    }
  };

  const effectiveNowMs = nowMs ?? Date.now();
  const meta = STATE_META[task.state] || STATE_META.READY;
  const accent = scope?.accent_color || "#0E7490";
  const isWaiting = task.state === "WAITING";
  const isFocused = !continuedFromPrev && focusedTaskId === task.task_id;
  const canToggleLock =
    (task.state === "PENDING_CONFIRM" || task.state === "WAITING" || task.state === "READY") &&
    (task.assignee_id === currentUserId || task.scope_id.startsWith("personal/"));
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
    .map((u) => membersMap[u.assignee_id]?.display_name || t("common.state.PENDING_CONFIRM"));

  const getUserLabel = (uid: string) => {
    if (uid === "UNASSIGNED") return t("common.role.unassigned");
    return membersMap[uid]?.display_name || (uid === currentUserId ? t("workspace.flex.me") : uid);
  };

  const timingHint = getTaskTimingStatus(task, effectiveNowMs);
  const isInProgress = timingHint?.kind === "in_progress";
  const isOverdue = timingHint?.kind === "overdue";
  const isDueSoon = timingHint?.kind === "due_soon";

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
      <div className="flex shrink-0 items-center justify-between pt-2 sm:w-[128px] sm:flex-col sm:items-end sm:justify-start sm:gap-0.5 sm:pt-4">
        <button
          type="button"
          onClick={() => openInspector(task.task_id)}
          className="font-mono-num whitespace-nowrap text-xs font-medium text-[#475569] hover:text-[#0E7490]"
        >
          {continuedFromPrev && task.due_at
            ? (() => {
                const end = new Date(
                  new Date(task.due_at).getTime() + Math.max(1, task.duration_minutes) * 60_000
                );
                return `00:00–${formatMinutesHHMM(end.getHours() * 60 + end.getMinutes())}`;
              })()
            : formatTimeRange(task.due_at, task.duration_minutes, task.time_mode)}
        </button>
        <span className={`whitespace-nowrap text-[11px] font-medium ${meta.textClass}`}>
          {meta.label}
          {isWaiting && task.depends_on.length > 0 ? ` ${doneDeps}/${task.depends_on.length}` : ""}
        </span>
      </div>

      <div className="relative hidden w-5 shrink-0 flex-col items-center self-stretch sm:flex" aria-hidden="true">
        <span
          className={`h-[20px] w-px shrink-0 ${
            isFirstInGroup ? "bg-transparent" : "bg-[#E2E8F0]"
          }`}
        />
        <span
          className={`h-2.5 w-2.5 shrink-0 rounded-full border-2 transition-transform group-hover/row:scale-110 ${
            isWaiting ? "border-[#94A3B8] bg-[#F8FAFC]" : "border-[#F8FAFC]"
          } ${
            isInProgress
              ? "ring-4 ring-[#157347]/20"
              : isDueSoon
                ? "ring-4 ring-[#E11D48]/15"
                : isOverdue
                  ? "ring-4 ring-[#D97706]/20"
                  : ""
          }`}
          style={{
            backgroundColor: isWaiting ? "#F8FAFC" : isInProgress ? "#157347" : meta.dot,
          }}
        />
        <span
          className={`w-px flex-1 ${
            isLastInGroup ? "bg-transparent" : "bg-[#E2E8F0]"
          }`}
        />
      </div>

      <article
        className={`my-1 flex min-w-0 flex-1 overflow-hidden rounded-xl border transition-all ${
          isFocused
            ? "border-[#0E7490] ring-2 ring-[#0E7490]/15"
            : isInProgress
              ? "border-[#A7F3D0] hover:border-[#6EE7B7] hover:shadow-[0_3px_12px_rgba(21,115,71,0.07)]"
              : "border-[#E2E8F0] hover:border-[#CBD5E1] hover:shadow-[0_3px_12px_rgba(15,23,42,0.05)]"
        } ${isWaiting ? "bg-[#F4F7FA]/85 opacity-85" : "bg-white"}`}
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
              <div className="mb-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[#64748B]">
                <span className="font-semibold" style={{ color: accent }}>
                  {continuedFromPrev ? `↳ ${t("workspace.week.continuedFromPrev")} · ` : ""}
                  {scope?.effective_tier === "PERSONAL"
                    ? t("workspace.toolbar.personalShort")
                    : scope?.name || task.scope_id}
                </span>
                {(showAssignee ||
                  (task.assignee_id !== currentUserId &&
                    membersMap[task.assignee_id]?.status === "SHADOW")) && (
                  <>
                    <span>·</span>
                    <strong className="text-[#0F172A]">{getUserLabel(task.assignee_id)}</strong>
                    {membersMap[task.assignee_id]?.status === "SHADOW" && (
                      <span className="rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] text-[#92400E]">
                        {t("workspace.task.unclaimed")}
                      </span>
                    )}
                  </>
                )}
                {task.pending_handoff_to && (
                  <span className="rounded bg-[#EEF2FF] px-1.5 py-0.5 text-[10px] text-[#3B5BDB]">
                    {t("workspace.task.pendingHandoff", { name: getUserLabel(task.pending_handoff_to) })}
                  </span>
                )}
                {canToggleLock ? (
                  <motion.button
                    type="button"
                    key={lockPulse}
                    disabled={pendingAction !== null}
                    animate={lockPulse > 0 ? { scale: [1, 1.18, 1] } : undefined}
                    transition={{ duration: 0.15 }}
                    title={
                      task.rigidity === "HARD_LOCK"
                        ? t("workspace.task.unlockTitle")
                        : t("workspace.task.lockTitle")
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      setLockPulse((n) => n + 1);
                      lockCoach.recordSuccess();
                      void runAction("toggle_rigidity");
                    }}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors disabled:opacity-50 ${
                      task.rigidity === "HARD_LOCK"
                        ? "bg-[#F1F5F9] font-medium text-[#0F172A]"
                        : "text-[#94A3B8] hover:bg-[#F4F7FA] hover:text-[#0F172A]"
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
                      aria-label={t("workspace.task.memberLockAria")}
                      onClick={(e) => {
                        e.stopPropagation();
                        lockCoach.recordFailure();
                      }}
                      className="inline-flex items-center rounded px-1 py-0.5 text-[11px] text-[#CBD5E1] transition-colors hover:text-[#64748B]"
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
              <h3 className="m-0 text-sm font-semibold text-[#0F172A] transition-colors hover:text-[#0E7490]">
                {task.title}
              </h3>
            </div>

            <TaskRowActionTrack
              task={task}
              timingHint={timingHint}
              canQuickReschedule={canQuickReschedule}
              canAccept={canAccept}
              afterNowSlotIso={afterNowSlotIso}
              effectiveNowMs={effectiveNowMs}
              pendingAction={pendingAction}
              onRunAction={runAction}
              onQuickReschedule={onQuickReschedule}
              onMoveToFlexible={onMoveToFlexible}
              onOpenInspector={openInspector}
            />
          </div>

          {task.checklist.length > 0 && (
            <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs text-[#475569]">
              {task.checklist.map((item, idx) => (
                <li key={idx} className="flex items-center gap-1.5">
                  <span className="h-1 w-1 rounded-full bg-[#CBD5E1]" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          )}

          <TaskRowMetaChips
            task={task}
            isWaiting={isWaiting}
            upstreamTasks={upstreamTasks}
            doneDeps={doneDeps}
            pendingNames={pendingNames}
            getUserLabel={getUserLabel}
            pendingAction={pendingAction}
            onRunAction={runAction}
          />
        </div>
      </article>
    </motion.div>
  );
}
