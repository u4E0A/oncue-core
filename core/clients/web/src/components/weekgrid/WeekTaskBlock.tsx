import { motion } from "motion/react";
import { Lock } from "lucide-react";
import { useT } from "../../i18n";
import {
  formatClockRangeFromMinutes,
  formatMinutesHHMM,
  formatTimeRange,
  STATE_META,
  type DayTimeSegment,
} from "../../lib/dateUtils";
import type { RippleImpact, Scope, ScopeMember, TaskCard } from "../../lib/types";

export const PX_PER_HOUR = 56;

interface WeekTaskBlockProps {
  segment: DayTimeSegment<TaskCard>;
  scope: Scope | undefined;
  membersMap: Record<string, ScopeMember>;
  currentUserId: string;
  showAssignee: boolean;
  dayIdx: number;
  startHour: number;
  totalHours: number;
  lane: number;
  laneCount: number;
  isBeingDragged: boolean;
  isShaking: boolean;
  rippleImpact?: RippleImpact["downstream_impacts"][number];
  suppressClickRef: React.MutableRefObject<string | null>;
  onStartDrag: (
    e: React.PointerEvent,
    task: TaskCard,
    mode: "move" | "resize",
    dayIdx: number,
    startMin: number
  ) => void;
  onProbeBlockedDrag: (e: React.PointerEvent, task: TaskCard) => void;
  onOpenInspector: (taskId: string) => void;
}

export function WeekTaskBlock({
  segment,
  scope,
  membersMap,
  currentUserId,
  showAssignee,
  dayIdx,
  startHour,
  totalHours,
  lane,
  laneCount,
  isBeingDragged,
  isShaking,
  rippleImpact,
  suppressClickRef,
  onStartDrag,
  onProbeBlockedDrag,
  onOpenInspector,
}: WeekTaskBlockProps) {
  const { t } = useT();
  const task = segment.item;
  const origDt = new Date(task.due_at!);
  const origStartMin = origDt.getHours() * 60 + origDt.getMinutes();
  const totalHeight = totalHours * PX_PER_HOUR;
  const top = Math.max(0, ((segment.startMin - startHour * 60) / 60) * PX_PER_HOUR + 2);
  const segMinutes = Math.max(15, segment.endMin - segment.startMin);
  const maxHeight = Math.max(24, totalHeight - top - 2);
  const height = Math.min(maxHeight, Math.max(segMinutes < 45 ? 24 : 46, (segMinutes / 60) * PX_PER_HOUR - 4));
  const leftPct = (lane / laneCount) * 100;
  const widthPct = 100 / laneCount;
  const accent = scope?.accent_color || "#0E7490";
  const canEdit =
    task.state !== "DONE" &&
    task.state !== "CANCELLED_NOTICE" &&
    (task.assignee_id === currentUserId || task.scope_id.startsWith("personal/"));
  const canMove = canEdit && !segment.continuesBefore;
  const canResize = canEdit && !segment.continuesAfter;
  const isShadowTask = membersMap[task.assignee_id]?.status === "SHADOW";
  const timeLabel = segment.continuesBefore
    ? `00:00–${formatMinutesHHMM(segment.endMin)}`
    : formatTimeRange(task.due_at, task.duration_minutes, task.time_mode);
  const scopeLabel =
    scope?.effective_tier === "PERSONAL"
      ? t("workspace.toolbar.personalShort")
      : scope?.name || "";
  const ownerSuffix =
    showAssignee || (task.assignee_id !== currentUserId && isShadowTask)
      ? ` · ${membersMap[task.assignee_id]?.display_name || task.assignee_id}`
      : "";
  const roundingCls =
    segment.continuesBefore && segment.continuesAfter
      ? "rounded-none border-t-dashed border-b-dashed"
      : segment.continuesBefore
        ? "rounded-b-lg rounded-t-none border-t-dashed"
        : segment.continuesAfter
          ? "rounded-t-lg rounded-b-none border-b-dashed"
          : "rounded-lg";

  return (
    <div>
      <motion.div
        animate={isShaking ? { x: [0, -5, 5, -3, 0] } : undefined}
        transition={{ duration: 0.32 }}
        data-segment-key={segment.segmentKey}
        onPointerDown={
          canMove
            ? (e) => onStartDrag(e, task, "move", dayIdx, origStartMin)
            : !canEdit
              ? (e) => onProbeBlockedDrag(e, task)
              : undefined
        }
        onClick={
          !canMove
            ? (e) => {
                e.stopPropagation();
                if (suppressClickRef.current === task.task_id) return;
                onOpenInspector(task.task_id);
              }
            : undefined
        }
        style={{
          top,
          height,
          left: `calc(${leftPct}% + 3px)`,
          width: `calc(${widthPct}% - 6px)`,
          borderLeftWidth: 3,
          borderLeftColor: accent,
        }}
        className={`group absolute z-10 flex select-none flex-col justify-between overflow-hidden border border-[#E2E8F0] px-2 py-1 text-left leading-tight shadow-2xs transition-shadow hover:shadow-md ${roundingCls} ${
          canMove ? "cursor-grab touch-none active:cursor-grabbing" : "cursor-pointer"
        } ${
          isBeingDragged
            ? "border-dashed border-[#94A3B8] bg-[#F1F5F9]/70 opacity-45"
            : task.state === "WAITING"
              ? "bg-[#F1F5F9]/85 opacity-80"
              : canEdit
                ? "bg-white"
                : "bg-[#F4F7FA]"
        } ${task.rigidity === "HARD_LOCK" ? "cue-hard-lock-stripe" : ""}`}
      >
        <div className="min-w-0">
          <div
            className="flex items-center justify-between text-[10px] font-medium leading-none"
            style={{ color: accent }}
          >
            <span className="truncate">
              {segment.continuesBefore ? `↳ ${t("workspace.week.continuedFromPrev")} · ` : ""}
              {scopeLabel}
              {ownerSuffix}
            </span>
            {task.rigidity === "HARD_LOCK" && <Lock className="h-2.5 w-2.5 shrink-0" />}
          </div>
          <div className="mt-0.5 truncate text-[11px] font-semibold leading-snug text-[#0F172A]">
            {task.title}
          </div>
        </div>

        <div className="font-mono-num flex items-center justify-between text-[10px] leading-none text-[#64748B]">
          <span>{timeLabel}</span>
          <span className={STATE_META[task.state]?.textClass}>
            {STATE_META[task.state]?.label}
          </span>
        </div>

        {canResize && (
          <div
            onPointerDown={(e) => onStartDrag(e, task, "resize", dayIdx, origStartMin)}
            onClick={(e) => e.stopPropagation()}
            title={t("workspace.week.resizeTitle")}
            aria-label={t("workspace.week.resizeAria")}
            className="group/resize absolute bottom-0 left-0 right-0 flex h-3 touch-none cursor-ns-resize items-end justify-center pb-0.5 opacity-60 transition-opacity group-hover:opacity-100"
          >
            <span className="mx-auto mb-0.5 h-1 w-6 rounded-full bg-[#CBD5E1] transition-colors group-hover/resize:bg-[#0E7490]" />
          </div>
        )}
      </motion.div>

      {!segment.continuesBefore && rippleImpact?.projected_due_at && (
        (() => {
          const proj = new Date(rippleImpact.projected_due_at);
          const projStartMin = proj.getHours() * 60 + proj.getMinutes();
          const projTop = Math.max(0, ((projStartMin - startHour * 60) / 60) * PX_PER_HOUR + 2);
          const projHeight = Math.min(
            Math.max(24, totalHeight - projTop - 2),
            Math.max(46, (task.duration_minutes / 60) * PX_PER_HOUR - 4)
          );
          return (
            <div
              style={{ top: projTop, height: projHeight }}
              className="pointer-events-none absolute left-1 right-1 z-20 flex flex-col justify-between rounded-lg border border-dashed border-[#D97706] bg-[#FFFBEB]/92 px-2 py-1 text-[10px] text-[#92400E]"
            >
              <span className="truncate font-semibold">{t("workspace.week.shiftPreview", { title: task.title })}</span>
              <span className="font-mono-num">
                → {String(proj.getHours()).padStart(2, "0")}:
                {String(proj.getMinutes()).padStart(2, "0")}
              </span>
            </div>
          );
        })()
      )}
    </div>
  );
}

interface WeekDragGhostProps {
  title: string;
  startMin: number;
  endMin: number;
  totalStartMin: number;
  durationMin: number;
  startHour: number;
  totalHours: number;
  continuesBefore?: boolean;
  continuesAfter?: boolean;
  ripple: RippleImpact | null;
}

export function WeekDragGhost({
  title,
  startMin,
  endMin,
  totalStartMin,
  durationMin,
  startHour,
  totalHours,
  continuesBefore = false,
  continuesAfter = false,
  ripple,
}: WeekDragGhostProps) {
  const { t, tPlural } = useT();
  const totalHeight = totalHours * PX_PER_HOUR;
  const top = Math.max(0, ((startMin - startHour * 60) / 60) * PX_PER_HOUR + 2);
  const segDur = Math.max(15, endMin - startMin);
  const maxHeight = Math.max(24, totalHeight - top - 2);
  const height = Math.min(maxHeight, Math.max(segDur < 45 ? 24 : 46, (segDur / 60) * PX_PER_HOUR - 4));
  const roundingCls =
    continuesBefore && continuesAfter
      ? "rounded-none border-t-dashed border-b-dashed"
      : continuesBefore
        ? "rounded-b-lg rounded-t-none border-t-dashed"
        : continuesAfter
          ? "rounded-t-lg rounded-b-none border-b-dashed"
          : "rounded-lg";
  return (
    <div
      style={{ top, height }}
      className={`pointer-events-none absolute left-1 right-1 z-30 flex flex-col justify-between border-2 px-2 py-1.5 text-left shadow-lg ${roundingCls} ${
        ripple?.has_hard_conflict
          ? "border-[#D97706] bg-[#FFFBEB] text-[#92400E]"
          : "border-[#0E7490] bg-[#ECFEFF] text-[#164E63]"
      }`}
    >
      <div className="flex items-center justify-between gap-1">
        <span className="truncate text-[11px] font-semibold">
          {continuesBefore ? `↳ ${t("workspace.week.continuedFromPrev")} · ${title}` : title}
        </span>
        <span className="font-mono-num shrink-0 text-[10px] opacity-80">
          {t("common.unit.minutes", { count: durationMin })}
        </span>
      </div>
      <div className="font-mono-num flex items-center justify-between text-[10px]">
        <span>
          {continuesBefore
            ? `00:00–${formatMinutesHHMM(endMin)}`
            : formatClockRangeFromMinutes(totalStartMin, durationMin)}
        </span>
        <span className="font-medium">
          {ripple?.has_hard_conflict
            ? t("workspace.week.lockedSlot")
            : ripple?.causes_cascade
              ? tPlural(
                  "workspace.week.cascadeCount",
                  ripple.downstream_impacts.filter((d) => d.requires_shift).length
                )
              : t("workspace.week.noConflict")}
        </span>
      </div>
    </div>
  );
}
