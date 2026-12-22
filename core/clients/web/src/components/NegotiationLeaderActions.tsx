import type {
  ScopeMember,
  TaskNegotiationItem,
  TaskNegotiationLeaderDecision,
} from "../lib/types";
import { CueSelect } from "./ui/CueSelect";
import { InlineConfirm } from "./ui/InlineConfirm";

interface NegotiationLeaderActionsProps {
  negotiation: TaskNegotiationItem;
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
    assigneeId?: string
  ) => Promise<boolean | void> | void;
  showReassign?: boolean;
  selectAriaLabel?: string;
  compact?: boolean;
}

export function NegotiationLeaderActions({
  negotiation,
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
  selectAriaLabel = "选择改派成员",
  compact = false,
}: NegotiationLeaderActionsProps) {
  const isDecline = negotiation.kind === "direct_decline";
  const btnPad = compact ? "px-2.5 py-1 text-[11px]" : "px-3 py-1.5 text-xs";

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
        placeholder="补充说明（选填）"
        className={
          compact
            ? "cue-field rounded-lg px-2 py-1 text-[11px]"
            : "cue-field w-full rounded-lg px-2.5 py-1.5 text-xs"
        }
      />

      <div className="flex flex-wrap items-center gap-1.5">
        {!isDecline && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onDecide("accept")}
              className={`rounded-lg bg-[#0F172A] font-medium text-white hover:bg-[#1E293B] disabled:opacity-45 ${btnPad}`}
            >
              采纳建议
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onDecide("reject")}
              className={`rounded-lg border border-[#E2E8F0] bg-white text-[#475569] hover:border-[#BE123C] hover:text-[#BE123C] disabled:opacity-45 ${
                compact ? "px-2 py-1 text-[11px]" : "px-2.5 py-1.5 text-xs"
              }`}
            >
              维持原安排
            </button>
          </>
        )}

        {showReassign && candidateMembers.length > 0 && (
          <div className="flex items-center gap-1.5">
            <CueSelect
              ariaLabel={selectAriaLabel}
              size="sm"
              value={selectedAssignee}
              onValueChange={onSelectedAssigneeChange}
              options={candidateMembers.map((m) => ({
                value: m.user_id,
                label: m.display_name,
                badge: m.status === "SHADOW" ? "待认领" : undefined,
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
              确认改派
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
            转为待指派
          </button>
        )}

        <InlineConfirm
          confirming={confirmCancel}
          onConfirmingChange={onConfirmCancelChange}
          onConfirm={() => onDecide("cancel_task")}
          busy={busy}
          triggerLabel="取消任务"
          confirmLabel="确认取消"
          cancelLabel="暂不"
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
