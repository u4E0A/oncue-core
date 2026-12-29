import { useState } from "react";
import { useEndTimeDraft } from "../hooks/useEndTimeDraft";
import { useT } from "../i18n";
import {
  buildDurationOptions,
  formatMinutesHHMM,
  fromDatetimeLocalValue,
  taskCrossesLocalMidnight,
  toDatetimeLocalValue,
} from "../lib/dateUtils";
import type {
  ScopeMember,
  TaskCard,
  TaskNegotiationItem,
  TaskNegotiationLeaderDecision,
} from "../lib/types";
import { CueSelect } from "./ui/CueSelect";
import { InlineConfirm } from "./ui/InlineConfirm";

export interface CounterOfferTerms {
  due_at?: string;
  duration_minutes?: number;
  time_mode?: "EXACT" | "FLEXIBLE" | "TBD";
  deliverable?: string;
  checklist?: string[];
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
  const [counterDueLocal, setCounterDueLocal] = useState(() =>
    toDatetimeLocalValue(
      negotiation.proposed_changes?.due_at || task?.due_at || negotiation.task_due_at || null
    )
  );
  const [counterDuration, setCounterDuration] = useState<number>(() => {
    const raw =
      typeof negotiation.proposed_changes?.duration_minutes === "number"
        ? negotiation.proposed_changes.duration_minutes
        : task?.duration_minutes ?? 60;
    return raw > 0 ? raw : 60;
  });
  const [counterDeliverable, setCounterDeliverable] = useState(
    negotiation.proposed_changes?.deliverable ?? task?.deliverable ?? ""
  );
  const counterEndDraft = useEndTimeDraft({
    dueLocal: counterDueLocal,
    durationMin: counterDuration,
    active: counterOpen && Boolean(counterDueLocal),
    onDurationChange: setCounterDuration,
    rangeErrorText: t("workspace.composer.endTimeRangeErr"),
    resetKey: `${negotiation.negotiation_id}:${counterOpen ? "open" : "closed"}`,
  });
  const counterDueIso = fromDatetimeLocalValue(counterDueLocal);
  const counterOvernight =
    Boolean(counterDueIso) && taskCrossesLocalMidnight(counterDueIso, counterDuration);
  const counterEndObj = counterEndDraft.derived ? new Date(counterEndDraft.derived) : null;
  const counterEndClock =
    counterEndObj && !Number.isNaN(counterEndObj.getTime())
      ? formatMinutesHHMM(counterEndObj.getHours() * 60 + counterEndObj.getMinutes())
      : "";

  const submitCounter = () => {
    if (counterEndDraft.error) return;
    const terms: CounterOfferTerms = {};
    if (counterDueLocal && counterDueIso) {
      terms.due_at = counterDueIso;
      terms.time_mode = "EXACT";
    }
    if (counterDuration > 0) {
      terms.duration_minutes = counterDuration;
    }
    const deliv = counterDeliverable.trim();
    if (deliv) {
      terms.deliverable = deliv;
    }
    void onDecide("counter", undefined, terms);
    setCounterOpen(false);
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
          <input
            type="text"
            maxLength={500}
            value={counterDeliverable}
            onChange={(e) => setCounterDeliverable(e.target.value)}
            placeholder={t("inspector.dialog.deliverablePlaceholder")}
            className="cue-field rounded-lg px-2 py-1 text-[11px]"
          />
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
              disabled={busy || Boolean(counterEndDraft.error)}
              onClick={submitCounter}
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
