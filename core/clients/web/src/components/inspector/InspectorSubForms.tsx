import type { RefObject } from "react";
import { AlertTriangle } from "lucide-react";
import type { TaskAction, TaskCard } from "../../lib/types";
import { QuickDeclineForm } from "../QuickDeclineForm";
import { CueSelect, type CueSelectOption } from "../ui/CueSelect";

interface InspectorSubFormsProps {
  task: TaskCard;
  subFormsRef: RefObject<HTMLDivElement | null>;
  busyAction: string | null;
  memberOptions: CueSelectOption[];
  declineOpen: boolean;
  declineReason: string;
  onDeclineReasonChange: (v: string) => void;
  onCloseDecline: () => void;
  onClearDeclineReason: () => void;
  relayOpen: boolean;
  relayAssignee: string;
  onRelayAssigneeChange: (v: string) => void;
  relayTitle: string;
  onRelayTitleChange: (v: string) => void;
  onCloseRelay: () => void;
  rescheduleOpen: boolean;
  rescheduleReason: string;
  onRescheduleReasonChange: (v: string) => void;
  onCloseReschedule: () => void;
  onClearRescheduleReason: () => void;
  cancelConfirmOpen: boolean;
  onCloseCancelConfirm: () => void;
  onRunTaskAction: (
    action: TaskAction,
    payload?: Record<string, unknown>,
    key?: string
  ) => Promise<boolean>;
  onCloseInspector: () => void;
}

export function InspectorSubForms({
  task,
  subFormsRef,
  busyAction,
  memberOptions,
  declineOpen,
  declineReason,
  onDeclineReasonChange,
  onCloseDecline,
  onClearDeclineReason,
  relayOpen,
  relayAssignee,
  onRelayAssigneeChange,
  relayTitle,
  onRelayTitleChange,
  onCloseRelay,
  rescheduleOpen,
  rescheduleReason,
  onRescheduleReasonChange,
  onCloseReschedule,
  onClearRescheduleReason,
  cancelConfirmOpen,
  onCloseCancelConfirm,
  onRunTaskAction,
  onCloseInspector,
}: InspectorSubFormsProps) {
  return (
    <div ref={subFormsRef} className="flex flex-col gap-3">
      {declineOpen && (
        <QuickDeclineForm
          title="确认拒绝此任务"
          reason={declineReason}
          onReasonChange={onDeclineReasonChange}
          busy={busyAction !== null}
          onCancel={onCloseDecline}
          onSubmit={async () => {
            const ok = await onRunTaskAction("decline", { reason: declineReason });
            if (ok) {
              onCloseDecline();
              onClearDeclineReason();
            }
          }}
          className="flex flex-col gap-2.5 rounded-xl border border-[#FECACA] bg-[#FFF1F2]/75 p-3.5 text-xs"
        />
      )}

      {relayOpen && (
        <div className="flex flex-col gap-2.5 rounded-xl border border-[#CBD5E1] bg-white p-3.5 text-xs shadow-2xs">
          <div className="font-semibold text-[#0F172A]">完成并交接下一步</div>
          <CueSelect
            ariaLabel="交接给成员"
            value={relayAssignee}
            onValueChange={onRelayAssigneeChange}
            options={memberOptions}
            placeholder="选择接收人…"
          />
          <input
            type="text"
            maxLength={30}
            value={relayTitle}
            onChange={(e) => onRelayTitleChange(e.target.value)}
            placeholder="输入后续任务标题（最多 30 字符）"
            className="cue-field rounded-lg px-2.5 py-1.5 text-xs"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onCloseRelay}
              className="rounded-md px-2.5 py-1 text-[#64748B] hover:bg-[#F1F5F9]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={busyAction !== null || !relayTitle.trim() || !relayAssignee}
              onClick={async () => {
                const ok = await onRunTaskAction("complete_and_relay", {
                  next_assignee_id: relayAssignee,
                  next_title: relayTitle.trim(),
                });
                if (ok) onCloseInspector();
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
            onChange={(e) => onRescheduleReasonChange(e.target.value)}
            placeholder="说明冲突或延后原因…"
            className="cue-field rounded-lg px-2.5 py-1.5 text-xs"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onCloseReschedule}
              className="rounded-md px-2.5 py-1 text-[#78350F] hover:bg-[#FEF3C7]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={async () => {
                const ok = await onRunTaskAction("request_reschedule", {
                  reason: rescheduleReason.trim() || "申请调整排期",
                });
                if (ok) {
                  onCloseReschedule();
                  onClearRescheduleReason();
                }
              }}
              className="rounded-lg bg-[#B45309] px-3 py-1 font-medium text-white disabled:opacity-45"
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
              onClick={onCloseCancelConfirm}
              className="rounded-md px-2.5 py-1 text-[#475569] hover:bg-white/70"
            >
              暂不取消
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={async () => {
                const ok = await onRunTaskAction("cancel");
                if (ok) onCloseInspector();
              }}
              className="rounded-lg bg-[#DC2626] px-3 py-1 font-medium text-white hover:bg-[#B91C1C] disabled:opacity-45"
            >
              确认取消
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
