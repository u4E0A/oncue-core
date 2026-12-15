import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { api } from "../../lib/api";
import { formatShortDateTime } from "../../lib/dateUtils";
import type { TaskCard } from "../../lib/types";
import { useTaskItems } from "./useTaskItems";

const AUDIT_ACTION_LABELS: Record<string, string> = {
  create: "创建任务",
  patch: "编辑详情",
  accept: "接受安排",
  decline: "直接拒绝",
  request_reschedule: "申请改期",
  complete: "标记完成",
  undo_complete: "撤销完成",
  handoff: "转派他人",
  complete_and_relay: "完成并交接",
  toggle_rigidity: "切换时间锁定",
  cancel: "取消任务",
  ack_cancel: "确认取消通知",
  fill_slot: "补充待定信息",
  request_slot_fill: "请发起人补充",
  negotiation_submitted: "发起协商",
  negotiation_accept: "采纳协商建议",
  negotiation_counter: "提出替代方案",
  negotiation_reject: "维持原安排",
  negotiation_reassign: "协商转派他人",
  negotiation_release_unassigned: "转为待指派",
  negotiation_cancel_task: "同意取消任务",
  attachment_added: "上传附件",
  attachment_removed: "删除附件",
};

export function TaskHistory({ task, revision }: { task: TaskCard; revision: number }) {
  const { items: audits } = useTaskItems(task, api.taskHistory, revision);
  const [showSource, setShowSource] = useState(false);

  return (
    <div className="border-t border-[#E2E8F0] pt-3.5 pb-2 text-xs">
      <button
        type="button"
        onClick={() => setShowSource((v) => !v)}
        className="flex w-full items-center justify-between text-[#64748B] hover:text-[#0F172A]"
      >
        <span className="font-medium">原始记录与操作日志</span>
        <ChevronDown
          className={`h-3.5 w-3.5 transition-transform ${showSource ? "rotate-180" : ""}`}
        />
      </button>
      {showSource && (
        <div className="mt-2.5 flex flex-col gap-2">
          <blockquote className="m-0 rounded-lg border-l-2 border-[#0E7490] bg-[#F1F5F9] px-3 py-2 text-xs text-[#475569]">
            {task.source_text || "手动创建"}
          </blockquote>
          <div className="flex flex-col gap-1 text-[11px] text-[#64748B]">
            {audits.slice(0, 6).map((a) => (
              <div key={a.audit_id} className="flex justify-between">
                <span>{AUDIT_ACTION_LABELS[a.action] || a.action}</span>
                <span className="font-mono-num">{formatShortDateTime(a.created_at)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
