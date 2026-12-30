import { useEffect, useState } from "react";
import { useEndTimeDraft } from "../hooks/useEndTimeDraft";
import { useT } from "../i18n";
import {
  buildDurationOptions,
  formatMinutesHHMM,
  fromDatetimeLocalValue,
  taskCrossesLocalMidnight,
  toDatetimeLocalValue,
} from "../lib/dateUtils";
import { normalizeChecklistLines, validateTaskFields } from "../lib/taskValidation";
import type {
  ScopeMember,
  TaskCard,
  TaskNegotiationItem,
  TaskNegotiationLeaderDecision,
  TimeMode,
} from "../lib/types";
import { CueSelect } from "./ui/CueSelect";
import { InlineConfirm } from "./ui/InlineConfirm";

export interface CounterOfferTerms {
  due_at?: string;
  clear_due_at?: boolean;
  duration_minutes?: number;
  time_mode?: TimeMode;
  flex_window_end?: string;
  clear_flex_window_end?: boolean;
  deliverable?: string;
  checklist?: string[];
}

function seedCounterValues(negotiation: TaskNegotiationItem, task?: TaskCard) {
  const pc = negotiation.proposed_changes ?? {};
  const timeMode: TimeMode =
    pc.time_mode ?? (pc.due_at ? "EXACT" : task?.time_mode ?? negotiation.task_time_mode ?? "TBD");
  const dueLocal = toDatetimeLocalValue(pc.due_at ?? task?.due_at ?? negotiation.task_due_at ?? null);
  const rawDur =
    typeof pc.duration_minutes === "number"
      ? pc.duration_minutes
      : task?.duration_minutes ?? negotiation.task_duration_minutes ?? 60;
  const duration = rawDur > 0 ? rawDur : 60;
  const flexEndLocal = toDatetimeLocalValue(
    task?.flex_window_end ?? negotiation.task_flex_window_end ?? null
  );
  const deliverable = pc.deliverable ?? task?.deliverable ?? negotiation.task_deliverable ?? "";
  const checklistText = (pc.checklist ?? task?.checklist ?? negotiation.task_checklist ?? []).join("\n");
  return { timeMode, dueLocal, duration, flexEndLocal, deliverable, checklistText };
}

interface NegotiationLeaderActionsProps {
  negotiation: TaskNegotiationItem;
  task?: TaskCard;
  candidateMembers: ScopeMember[];
  reply: string;
  onReplyChange: (val: string) => void;
  selectedAssignee: string;
  onSelectedAssigneeChange: (val: string) => void;
  busy?: boolean;
  confirmCancel: boolean;
  onConfirmCancelChange: (next: boolean) => void;
  onDecide: (
    decision: TaskNegotiationLeaderDecision,
    assigneeId?: string,
    counterTerms?: CounterOfferTerms
  ) => Promise<boolean | void> | void;
  showReassign?: boolean;
  selectAriaLabel?: string;
  compact?: boolean;
}

export function NegotiationLeaderActions({
  negotiation,
  task,
  candidateMembers,
  reply,
  onReplyChange,
  selectedAssignee,
  onSelectedAssigneeChange,
  busy = false,
  confirmCancel,
  onConfirmCancelChange,
  onDecide,
  showReassign = true,
  selectAriaLabel,
  compact = false,
}: NegotiationLeaderActionsProps) {
  const { t } = useT();
  const isDecline = negotiation.kind === "direct_decline";
  const btnPad = compact ? "px-2.5 py-1 text-[11px]" : "px-3 py-1.5 text-xs";

  const [counterOpen, setCounterOpen] = useState(false);
  const initialSeed = seedCounterValues(negotiation, task);
  const [counterTimeMode, setCounterTimeMode] = useState<TimeMode>(initialSeed.timeMode);
  const [counterDueLocal, setCounterDueLocal] = useState(initialSeed.dueLocal);
  const [counterDuration, setCounterDuration] = useState<number>(initialSeed.duration);
  const [counterFlexEndLocal, setCounterFlexEndLocal] = useState(initialSeed.flexEndLocal);
  const [counterDeliverable, setCounterDeliverable] = useState(initialSeed.deliverable);
  const [counterChecklistText, setCounterChecklistText] = useState(initialSeed.checklistText);

  useEffect(() => {
    const next = seedCounterValues(negotiation, task);
    setCounterOpen(false);
    setCounterTimeMode(next.timeMode);
    setCounterDueLocal(next.dueLocal);
    setCounterDuration(next.duration);
    setCounterFlexEndLocal(next.flexEndLocal);
    setCounterDeliverable(next.deliverable);
    setCounterChecklistText(next.checklistText);
  }, [negotiation.negotiation_id]);

  const counterEndDraft = useEndTimeDraft({
    dueLocal: counterDueLocal,
    durationMin: counterDuration,
    active: counterOpen && counterTimeMode === "EXACT" && Boolean(counterDueLocal),
    onDurationChange: setCounterDuration,
    rangeErrorText: t("workspace.composer.endTimeRangeErr"),
    resetKey: `${negotiation.negotiation_id}:${counterOpen ? "open" : "closed"}:${counterTimeMode}`,
  });
  const counterDueIso = fromDatetimeLocalValue(counterDueLocal);
  const counterOvernight =
    counterTimeMode === "EXACT" &&
    Boolean(counterDueIso) &&
    taskCrossesLocalMidnight(counterDueIso, counterDuration);
  const counterEndObj = counterEndDraft.derived ? new Date(counterEndDraft.derived) : null;
  const counterEndClock =
    counterEndObj && !Number.isNaN(counterEndObj.getTime())
      ? formatMinutesHHMM(counterEndObj.getHours() * 60 + counterEndObj.getMinutes())
      : "";

  const nextChecklistPreview = normalizeChecklistLines(counterChecklistText);
  const checklistError = validateTaskFields({
    title: "ok",
    checklist: nextChecklistPreview,
  });
  const counterDueMissing = counterTimeMode === "EXACT" && !counterDueLocal;

  const submitCounter = async () => {
    if (counterDueMissing || checklistError) return;
    if (counterTimeMode === "EXACT" && counterEndDraft.error) return;
    const baseTimeMode: TimeMode =
      task?.time_mode ?? negotiation.task_time_mode ?? "TBD";
    const baseDueLocal = toDatetimeLocalValue(task?.due_at ?? negotiation.task_due_at ?? null);
    const baseDuration = task?.duration_minutes ?? negotiation.task_duration_minutes ?? null;
    const baseFlexEndLocal = toDatetimeLocalValue(
      task?.flex_window_end ?? negotiation.task_flex_window_end ?? null
    );
    const baseDeliverable = (task?.deliverable ?? negotiation.task_deliverable ?? "").trim();
    const baseChecklist = task?.checklist ?? negotiation.task_checklist ?? null;
    const pc = negotiation.proposed_changes ?? {};

    const terms: CounterOfferTerms = {};
    if (counterTimeMode !== baseTimeMode || pc.time_mode !== undefined) {
      terms.time_mode = counterTimeMode;
    }
    if (counterTimeMode === "EXACT") {
      if (
        counterDueLocal &&
        counterDueIso &&
        (counterDueLocal !== baseDueLocal ||
          counterTimeMode !== baseTimeMode ||
          pc.due_at !== undefined)
      ) {
        terms.due_at = counterDueIso;
        terms.time_mode = "EXACT";
      }
      if (baseFlexEndLocal) {
        terms.clear_flex_window_end = true;
      }
    } else {
      if (baseDueLocal) {
        terms.clear_due_at = true;
      }
      if (counterTimeMode === "FLEXIBLE") {
        if (counterFlexEndLocal !== baseFlexEndLocal) {
          if (counterFlexEndLocal) {
            const flexIso = fromDatetimeLocalValue(counterFlexEndLocal);
            if (flexIso) terms.flex_window_end = flexIso;
          } else if (baseFlexEndLocal) {
            terms.clear_flex_window_end = true;
          }
        }
      } else if (baseFlexEndLocal) {
        terms.clear_flex_window_end = true;
      }
    }
    if (
      counterDuration > 0 &&
      (counterDuration !== baseDuration || pc.duration_minutes !== undefined)
    ) {
      terms.duration_minutes = counterDuration;
    }
    const deliv = counterDeliverable.trim();
    if (deliv !== baseDeliverable || (pc.deliverable !== undefined && deliv)) {
      terms.deliverable = deliv;
    }
    const nextChecklist = normalizeChecklistLines(counterChecklistText);
    if (
      (baseChecklist !== null && JSON.stringify(nextChecklist) !== JSON.stringify(baseChecklist)) ||
      (baseChecklist === null && nextChecklist.length > 0) ||
      pc.checklist !== undefined
    ) {
      terms.checklist = nextChecklist;
    }

    const result = await onDecide("counter", undefined, terms);
    if (result !== false) {
      setCounterOpen(false);
    }
  };

  return (
    <div
      className={
        compact
          ? "mt-1 flex flex-col gap-1.5 border-t border-[#F1F5F9] pt-2"
          : "mt-3 flex flex-col gap-2 border-t border-[#E2E8F0] pt-3 text-xs"
      }
    >
      <input
        type="text"
        maxLength={400}
        value={reply}
        onChange={(e) => onReplyChange(e.target.value)}
        placeholder={t("inspector.neg.replyPlaceholder")}
        className={
          compact
            ? "cue-field rounded-lg px-2 py-1 text-[11px]"
            : "cue-field w-full rounded-lg px-2.5 py-1.5 text-xs"
        }
      />

      {counterOpen && (
        <div className="flex flex-col gap-2 rounded-lg border border-[#A5F3FC] bg-[#ECFEFF]/50 p-2.5 text-[11px]">
          <div className="flex flex-wrap gap-1.5">
            <CueSelect
              ariaLabel={t("inspector.schedule.timeModeAria")}
              size="sm"
              value={counterTimeMode}
              onValueChange={(mode) => {
                counterEndDraft.reset();
                setCounterTimeMode(mode as TimeMode);
              }}
              options={[
                { value: "EXACT", label: t("common.timeMode.EXACT") },
                { value: "FLEXIBLE", label: t("common.timeMode.FLEXIBLE") },
                { value: "TBD", label: t("common.timeMode.TBD") },
              ]}
            />
            <CueSelect
              ariaLabel={t("inspector.dialog.durationLabel")}
              size="sm"
              value={String(counterDuration)}
              onValueChange={(v) => {
                counterEndDraft.reset();
                setCounterDuration(Number(v));
              }}
              options={buildDurationOptions(counterDuration)}
            />
          </div>
          {counterTimeMode === "EXACT" && (
            <>
              <input
                type="datetime-local"
                aria-label={t("inspector.dialog.timeLabel")}
                value={counterDueLocal}
                onChange={(e) => {
                  counterEndDraft.reset();
                  setCounterDueLocal(e.target.value);
                }}
                className="cue-field font-mono-num min-w-[160px] flex-1 rounded-lg px-2 py-1 text-[11px]"
              />
              {counterDueLocal && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="cue-field flex min-w-[160px] flex-1 items-center gap-1.5 rounded-lg px-2 py-1">
                    <span className="shrink-0 text-[10px] text-[#64748B]">
                      {t("workspace.composer.endTimeLabel")}
                    </span>
                    <input
                      type="datetime-local"
                      aria-label={t("workspace.composer.endTimeAria")}
                      value={counterEndDraft.value}
                      onChange={(e) => counterEndDraft.onChange(e.target.value)}
                      className="font-mono-num min-w-0 flex-1 bg-transparent text-[11px] text-[#0F172A] outline-none"
                    />
                  </div>
                  {counterOvernight && counterEndClock && (
                    <span className="rounded-md border border-[#A5F3FC] bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#0E7490]">
                      {t("workspace.composer.overnightBadge", { time: counterEndClock })}
                    </span>
                  )}
                </div>
              )}
              {counterEndDraft.error && (
                <p className="text-[10px] text-[#BE123C]">{counterEndDraft.error}</p>
              )}
            </>
          )}
          {counterTimeMode === "FLEXIBLE" && (
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="datetime-local"
                aria-label={t("inspector.schedule.endTimeAria")}
                value={counterFlexEndLocal}
                onChange={(e) => setCounterFlexEndLocal(e.target.value)}
                className="cue-field font-mono-num min-w-[160px] flex-1 rounded-lg px-2 py-1 text-[11px]"
              />
              {counterFlexEndLocal && (
                <button
                  type="button"
                  onClick={() => setCounterFlexEndLocal("")}
                  className="rounded px-2 py-1 text-[10px] text-[#64748B] hover:bg-white"
                >
                  {t("common.action.clear")}
                </button>
              )}
            </div>
          )}
          <input
            type="text"
            maxLength={500}
            value={counterDeliverable}
            onChange={(e) => setCounterDeliverable(e.target.value)}
            placeholder={t("inspector.dialog.deliverablePlaceholder")}
            className="cue-field rounded-lg px-2 py-1 text-[11px]"
          />
          <textarea
            rows={2}
            value={counterChecklistText}
            onChange={(e) => setCounterChecklistText(e.target.value)}
            placeholder={t("workspace.review.stepsPlaceholder")}
            className="cue-field resize-none rounded-lg px-2 py-1 text-[11px]"
          />
          {checklistError && (
            <p className="text-[10px] text-[#BE123C]">{checklistError}</p>
          )}
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setCounterOpen(false)}
              className="rounded-md px-2 py-1 text-[#64748B] hover:bg-white"
            >
              {t("common.action.cancel")}
            </button>
            <button
              type="button"
              disabled={
                busy ||
                counterDueMissing ||
                Boolean(checklistError) ||
                (counterTimeMode === "EXACT" && Boolean(counterEndDraft.error))
              }
              onClick={() => void submitCounter()}
              className="rounded-md bg-[#0E7490] px-2.5 py-1 font-medium text-white hover:bg-[#155E75] disabled:opacity-45"
            >
              {t("inspector.neg.counterSend")}
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        {!isDecline && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onDecide("accept")}
              className={`rounded-lg bg-[#0F172A] font-medium text-white hover:bg-[#1E293B] disabled:opacity-45 ${btnPad}`}
            >
              {t("inspector.neg.accept")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setCounterOpen((v) => !v)}
              className={`rounded-lg border border-[#A5F3FC] bg-[#ECFEFF] font-medium text-[#0E7490] hover:bg-[#CFFAFE] disabled:opacity-45 ${
                compact ? "px-2 py-1 text-[11px]" : "px-2.5 py-1.5 text-xs"
              }`}
            >
              {t("inspector.neg.counter")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onDecide("reject")}
              className={`rounded-lg border border-[#E2E8F0] bg-white text-[#475569] hover:border-[#BE123C] hover:text-[#BE123C] disabled:opacity-45 ${
                compact ? "px-2 py-1 text-[11px]" : "px-2.5 py-1.5 text-xs"
              }`}
            >
              {t("inspector.neg.reject")}
            </button>
          </>
        )}

        {showReassign && candidateMembers.length > 0 && (
          <div className="flex items-center gap-1.5">
            <CueSelect
              ariaLabel={selectAriaLabel || t("inspector.neg.reassignAria")}
              size="sm"
              value={selectedAssignee}
              onValueChange={onSelectedAssigneeChange}
              options={candidateMembers.map((m) => ({
                value: m.user_id,
                label: m.display_name,
                badge: m.status === "SHADOW" ? t("workspace.task.unclaimed") : undefined,
                avatarText: compact ? undefined : m.display_name.slice(0, 1),
              }))}
            />
            <button
              type="button"
              disabled={!selectedAssignee || busy}
              onClick={() => void onDecide("reassign", selectedAssignee)}
              className={`rounded-lg bg-[#0E7490] font-medium text-white hover:bg-[#155E75] disabled:opacity-45 ${
                compact ? "px-2.5 py-1 text-[11px]" : "px-2.5 py-1.5 text-xs"
              }`}
            >
              {t("inspector.neg.confirmReassign")}
            </button>
          </div>
        )}

        {isDecline && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void onDecide("release_unassigned")}
            className={`rounded-lg border border-[#E2E8F0] bg-white text-[#475569] hover:border-[#0F172A] disabled:opacity-45 ${
              compact ? "px-2 py-1 text-[11px]" : "px-2.5 py-1.5 text-xs"
            }`}
          >
            {t("inspector.neg.toUnassigned")}
          </button>
        )}

        <InlineConfirm
          confirming={confirmCancel}
          onConfirmingChange={onConfirmCancelChange}
          onConfirm={() => onDecide("cancel_task")}
          busy={busy}
          triggerLabel={t("inspector.neg.cancelTask")}
          confirmLabel={t("inspector.neg.cancelConfirm")}
          cancelLabel={t("inspector.neg.cancelKeep")}
          wrapperClassName="ml-auto"
          confirmWrapperClassName="ml-auto flex items-center gap-1.5"
          triggerClassName={`rounded-lg border border-[#FECACA] bg-white text-[#DC2626] hover:bg-[#FEF2F2] disabled:opacity-45 ${
            compact ? "px-2 py-1 text-[11px]" : "px-2.5 py-1.5 text-xs"
          }`}
          confirmClassName={`rounded-lg bg-[#DC2626] font-medium text-white hover:bg-[#B91C1C] disabled:opacity-45 ${
            compact ? "px-2.5 py-1 text-[11px]" : "px-2.5 py-1.5 text-xs"
          }`}
          cancelClassName={`rounded-lg text-[#64748B] hover:bg-[#F1F5F9] disabled:opacity-45 ${
            compact ? "px-1.5 py-1 text-[11px]" : "px-2 py-1.5 text-xs"
          }`}
        />
      </div>
    </div>
  );
}
