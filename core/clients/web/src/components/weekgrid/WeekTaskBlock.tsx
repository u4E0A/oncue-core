import { motion } from "motion/react";
import { Lock } from "lucide-react";
import { useT } from "../../i18n";
import { formatTimeRange, STATE_META } from "../../lib/dateUtils";
import type { RippleImpact, Scope, ScopeMember, TaskCard } from "../../lib/types";

export const PX_PER_HOUR = 56;

interface WeekTaskBlockProps {
  task: TaskCard;
  scope: Scope | undefined;
  membersMap: Record<string, ScopeMember>;
  currentUserId: string;
  showAssignee: boolean;
  dayIdx: number;
  startHour: number;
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
  task,
  scope,
  membersMap,
  currentUserId,
  showAssignee,
  dayIdx,
  startHour,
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
  const dt = new Date(task.due_at!);
  const startMin = dt.getHours() * 60 + dt.getMinutes();
  const top = Math.max(0, ((startMin - startHour * 60) / 60) * PX_PER_HOUR + 2);
  const height = Math.max(46, (task.duration_minutes / 60) * PX_PER_HOUR - 4);
  const leftPct = (lane / laneCount) * 100;
  const widthPct = 100 / laneCount;
  const accent = scope?.accent_color || "#0E7490";
  const canDrag =
    task.state !== "DONE" &&
    task.state !== "CANCELLED_NOTICE" &&
    (task.assignee_id === currentUserId || task.scope_id.startsWith("personal/"));
  const isShadowTask = membersMap[task.assignee_id]?.status === "SHADOW";

  return (
    <div>
      <motion.div
        animate={isShaking ? { x: [0, -5, 5, -3, 0] } : undefined}
        transition={{ duration: 0.32 }}
        onPointerDown={
          canDrag
            ? (e) => onStartDrag(e, task, "move", dayIdx, startMin)
            : (e) => onProbeBlockedDrag(e, task)
        }
        onClick={
          !canDrag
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
        className={`group absolute z-10 flex select-none flex-col justify-between overflow-hidden rounded-lg border border-[#E2E8F0] px-2 py-1 text-left leading-tight shadow-2xs transition-shadow hover:shadow-md ${
          canDrag ? "cursor-grab touch-none active:cursor-grabbing" : "cursor-pointer"
        } ${
          isBeingDragged
            ? "border-dashed border-[#94A3B8] bg-[#F1F5F9]/70 opacity-45"
            : task.state === "WAITING"
              ? "bg-[#F1F5F9]/85 opacity-80"
              : canDrag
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
              {scope?.effective_tier === "PERSONAL"
                ? t("workspace.toolbar.personalShort")
                : scope?.name || ""}
              {(showAssignee || (task.assignee_id !== currentUserId && isShadowTask))
                ? ` · ${membersMap[task.assignee_id]?.display_name || task.assignee_id}`
                : ""}
            </span>
            {task.rigidity === "HARD_LOCK" && <Lock className="h-2.5 w-2.5 shrink-0" />}
          </div>
          <div className="mt-0.5 truncate text-[11px] font-semibold leading-snug text-[#0F172A]">
            {task.title}
          </div>
        </div>

        <div className="font-mono-num flex items-center justify-between text-[10px] leading-none text-[#64748B]">
          <span>{formatTimeRange(task.due_at, task.duration_minutes, task.time_mode)}</span>
          <span className={STATE_META[task.state]?.textClass}>
            {STATE_META[task.state]?.label}
          </span>
        </div>

        {canDrag && (
          <div
            onPointerDown={(e) => onStartDrag(e, task, "resize", dayIdx, startMin)}
            title={t("workspace.week.resizeTitle")}
            aria-label={t("workspace.week.resizeAria")}
            className="group/resize absolute bottom-0 left-0 right-0 flex h-3 touch-none cursor-ns-resize items-end justify-center pb-0.5 opacity-60 transition-opacity group-hover:opacity-100"
          >
            <span className="mx-auto mb-0.5 h-1 w-6 rounded-full bg-[#CBD5E1] transition-colors group-hover/resize:bg-[#0E7490]" />
          </div>
        )}
      </motion.div>

      {rippleImpact?.projected_due_at && (
        <div
          style={{
            top: Math.max(
              0,
              ((new Date(rippleImpact.projected_due_at).getHours() * 60 +
                new Date(rippleImpact.projected_due_at).getMinutes() -
                startHour * 60) /
                60) *
                PX_PER_HOUR +
                2
            ),
            height,
          }}
          className="pointer-events-none absolute left-1 right-1 z-20 flex flex-col justify-between rounded-lg border border-dashed border-[#D97706] bg-[#FFFBEB]/92 px-2 py-1 text-[10px] text-[#92400E]"
        >
          <span className="truncate font-semibold">{t("workspace.week.shiftPreview", { title: task.title })}</span>
          <span className="font-mono-num">
            → {String(new Date(rippleImpact.projected_due_at).getHours()).padStart(2, "0")}:
            {String(new Date(rippleImpact.projected_due_at).getMinutes()).padStart(2, "0")}
          </span>
        </div>
      )}
    </div>
  );
}

interface WeekDragGhostProps {
  title: string;
  startMin: number;
  durationMin: number;
  startHour: number;
  ripple: RippleImpact | null;
}

export function WeekDragGhost({
  title,
  startMin,
  durationMin,
  startHour,
  ripple,
}: WeekDragGhostProps) {
  const { t, tPlural } = useT();
  return (
    <div
      style={{
        top: Math.max(0, ((startMin - startHour * 60) / 60) * PX_PER_HOUR + 2),
        height: Math.max(46, (durationMin / 60) * PX_PER_HOUR - 4),
      }}
      className={`pointer-events-none absolute left-1 right-1 z-30 flex flex-col justify-between rounded-lg border-2 px-2 py-1.5 text-left shadow-lg ${
        ripple?.has_hard_conflict
          ? "border-[#D97706] bg-[#FFFBEB] text-[#92400E]"
          : "border-[#0E7490] bg-[#ECFEFF] text-[#164E63]"
      }`}
    >
      <div className="flex items-center justify-between gap-1">
        <span className="truncate text-[11px] font-semibold">{title}</span>
        <span className="font-mono-num shrink-0 text-[10px] opacity-80">
          {t("common.unit.minutes", { count: durationMin })}
        </span>
      </div>
      <div className="font-mono-num flex items-center justify-between text-[10px]">
        <span>
          {String(Math.floor(startMin / 60)).padStart(2, "0")}:
          {String(startMin % 60).padStart(2, "0")}–
          {String(Math.floor((startMin + durationMin) / 60)).padStart(2, "0")}:
          {String((startMin + durationMin) % 60).padStart(2, "0")}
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
