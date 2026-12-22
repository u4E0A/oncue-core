import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { useT } from "../../i18n";
import { api } from "../../lib/api";
import { formatShortDateTime } from "../../lib/dateUtils";
import type { TaskCard } from "../../lib/types";
import { useTaskItems } from "./useTaskItems";

const AUDIT_ACTION_KEYS = new Set([
  "create",
  "patch",
  "accept",
  "decline",
  "request_reschedule",
  "complete",
  "undo_complete",
  "handoff",
  "complete_and_relay",
  "toggle_rigidity",
  "cancel",
  "ack_cancel",
  "fill_slot",
  "request_slot_fill",
  "negotiation_submitted",
  "negotiation_accept",
  "negotiation_counter",
  "negotiation_reject",
  "negotiation_reassign",
  "negotiation_release_unassigned",
  "negotiation_cancel_task",
  "attachment_added",
  "attachment_removed",
]);

export function TaskHistory({ task, revision }: { task: TaskCard; revision: number }) {
  const { t } = useT();
  const { items: audits } = useTaskItems(task, api.taskHistory, revision);
  const [showSource, setShowSource] = useState(false);

  return (
    <div className="border-t border-[#E2E8F0] pt-3.5 pb-2 text-xs">
      <button
        type="button"
        onClick={() => setShowSource((v) => !v)}
        className="flex w-full items-center justify-between text-[#64748B] hover:text-[#0F172A]"
      >
        <span className="font-medium">{t("inspector.history.heading")}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 transition-transform ${showSource ? "rotate-180" : ""}`}
        />
      </button>
      {showSource && (
        <div className="mt-2.5 flex flex-col gap-2">
          <blockquote className="m-0 rounded-lg border-l-2 border-[#0E7490] bg-[#F1F5F9] px-3 py-2 text-xs text-[#475569]">
            {task.source_text || t("inspector.history.manual")}
          </blockquote>
          <div className="flex flex-col gap-1 text-[11px] text-[#64748B]">
            {audits.slice(0, 6).map((a) => (
              <div key={a.audit_id} className="flex justify-between">
                <span>
                  {AUDIT_ACTION_KEYS.has(a.action) ? t(`inspector.history.act.${a.action}`) : a.action}
                </span>
                <span className="font-mono-num">{formatShortDateTime(a.created_at)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
