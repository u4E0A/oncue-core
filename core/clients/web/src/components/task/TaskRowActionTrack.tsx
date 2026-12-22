import { useState } from "react";
import { motion } from "motion/react";
import * as Popover from "@radix-ui/react-popover";
import { Check, Clock, PanelRightOpen } from "lucide-react";
import { useT } from "../../i18n";
import { getQuickTimePresetDates } from "../../lib/dateUtils";
import type { TaskAction, TaskCard } from "../../lib/types";

interface TaskRowActionTrackProps {
  task: TaskCard;
  timingHint: { kind: "in_progress" | "due_soon" | "overdue"; text: string; cls: string } | null;
  canQuickReschedule: boolean;
  canAccept: boolean;
  afterNowSlotIso: string | null;
  effectiveNowMs: number;
  pendingAction: TaskAction | null;
  onRunAction: (action: TaskAction, payload?: Record<string, unknown>) => Promise<boolean | void>;
  onQuickReschedule?: (task: TaskCard, newDueIso: string, newDurationMin: number) => Promise<void>;
  onMoveToFlexible?: (task: TaskCard) => Promise<void>;
  onOpenInspector: (taskId: string) => void;
}

export function TaskRowActionTrack({
  task,
  timingHint,
  canQuickReschedule,
  canAccept,
  afterNowSlotIso,
  effectiveNowMs,
  pendingAction,
  onRunAction,
  onQuickReschedule,
  onMoveToFlexible,
  onOpenInspector,
}: TaskRowActionTrackProps) {
  const { t } = useT();
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const isInProgress = timingHint?.kind === "in_progress";
  const isUrgent = timingHint?.kind === "overdue" || timingHint?.kind === "due_soon";

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {timingHint && (
        <span
          className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10px] font-medium ${timingHint.cls}`}
        >
          {isInProgress && (
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#157347]" />
          )}
          {timingHint.text}
        </span>
      )}

      {canQuickReschedule && onQuickReschedule && (
        <Popover.Root open={rescheduleOpen} onOpenChange={setRescheduleOpen}>
          <Popover.Trigger asChild>
            <button
              type="button"
              aria-label={t("workspace.task.quickReschedule")}
              title={
                isUrgent
                  ? t("workspace.task.quickRescheduleUrgent")
                  : t("workspace.task.quickReschedule")
              }
              className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-all hover:bg-[#F1F5F9] hover:text-[#0E7490] focus:opacity-100 ${
                timingHint?.kind === "overdue"
                  ? "text-[#B45309] opacity-85 sm:opacity-75 sm:group-hover/row:opacity-100"
                  : "text-[#94A3B8] opacity-75 sm:opacity-0 sm:group-hover/row:opacity-100"
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              align="end"
              sideOffset={6}
              className="z-50 flex w-56 flex-col gap-1 rounded-xl border border-[#E2E8F0] bg-white p-1.5 text-xs shadow-lg"
            >
              <div className="px-2 py-1 text-[10px] font-medium text-[#64748B]">
                {timingHint?.kind === "overdue"
                  ? t("workspace.task.adjustOverdueTitle")
                  : t("workspace.task.quickReschedule")}
              </div>
              {afterNowSlotIso && (
                <button
                  type="button"
                  onClick={async () => {
                    setRescheduleOpen(false);
                    await onQuickReschedule(task, afterNowSlotIso, task.duration_minutes);
                  }}
                  className="flex items-center justify-between gap-2 rounded-lg bg-[#ECFEFF]/80 px-2 py-1.5 text-left font-medium text-[#0E7490] transition-colors hover:bg-[#ECFEFF]"
                >
                  <span className="min-w-0 truncate">{t("workspace.task.pushAfterNow")}</span>
                  <span className="font-mono-num shrink-0 text-[10px]">
                    {String(new Date(afterNowSlotIso).getHours()).padStart(2, "0")}:
                    {String(new Date(afterNowSlotIso).getMinutes()).padStart(2, "0")}
                  </span>
                </button>
              )}
              {(() => {
                const presets = getQuickTimePresetDates(task.due_at);
                const opts = [
                  { label: t("workspace.task.plusOneHour"), date: presets.plusOneHour },
                  ...(presets.todayEvening.getTime() > effectiveNowMs
                    ? [{ label: t("workspace.task.today18"), date: presets.todayEvening }]
                    : []),
                  { label: t("workspace.task.tomorrow10"), date: presets.tomorrowMorning },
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
                    className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[#0F172A] transition-colors hover:bg-[#ECFEFF] hover:text-[#0E7490]"
                  >
                    <span className="min-w-0 truncate">{opt.label}</span>
                    <span className="font-mono-num shrink-0 text-[10px] text-[#64748B]">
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
                  className="mt-0.5 border-t border-[#E2E8F0] px-2 pb-1 pt-1.5 text-left text-[11px] text-[#475569] transition-colors hover:text-[#0F172A]"
                >
                  {t("workspace.task.moveFlexible")}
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
            disabled={pendingAction !== null}
            onClick={() => void onRunAction("accept")}
            className="inline-flex min-w-[68px] items-center justify-center rounded-lg bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-50"
          >
            {pendingAction === "accept" ? t("common.action.processing") : t("workspace.task.accept")}
          </motion.button>
        ) : (
          <span className="inline-flex min-w-[68px] items-center justify-center rounded-md bg-[#F1F5F9] px-2 py-1 text-[11px] font-medium text-[#64748B]">
            {t("workspace.task.awaitingPeer")}
          </span>
        ))}
      {task.state === "READY" && (
        <motion.button
          whileTap={{ scale: 0.96 }}
          type="button"
          disabled={pendingAction !== null}
          onClick={() => void onRunAction("complete")}
          className="inline-flex min-w-[68px] items-center justify-center gap-1 rounded-lg bg-[#F1F5F9] px-2.5 py-1.5 text-xs font-medium text-[#0F172A] transition-colors hover:bg-[#ECFDF5] hover:text-[#157347] disabled:opacity-50"
        >
          <Check className="h-3.5 w-3.5" />
          {pendingAction === "complete" ? t("common.action.processing") : t("workspace.task.complete")}
        </motion.button>
      )}
      {task.state === "CANCELLED_NOTICE" && (
        <button
          type="button"
          disabled={pendingAction !== null}
          onClick={() => void onRunAction("ack_cancel")}
          className="inline-flex min-w-[68px] items-center justify-center rounded-lg bg-[#BE123C] px-2.5 py-1.5 text-xs font-medium text-white hover:bg-[#9F1239] disabled:opacity-50"
        >
          {pendingAction === "ack_cancel"
            ? t("common.action.processing")
            : t("workspace.task.ackCancel")}
        </button>
      )}

      <button
        type="button"
        aria-label={t("workspace.task.openDetailsAria")}
        onClick={() => onOpenInspector(task.task_id)}
        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#94A3B8] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
      >
        <PanelRightOpen className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
