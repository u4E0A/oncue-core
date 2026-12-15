import { useState } from "react";
import { MessageSquare } from "lucide-react";
import { api } from "../../lib/api";
import { formatShortDateTime } from "../../lib/dateUtils";
import type {
  ScopeMember,
  TaskCard,
  TaskNegotiationItem,
  TaskNegotiationLeaderDecision,
} from "../../lib/types";
import { CueSelect } from "../ui/CueSelect";
import { useTaskItems } from "./useTaskItems";

export type ResolveNegotiation = (
  taskId: string,
  negotiationId: string,
  payload: {
    decision: TaskNegotiationLeaderDecision;
    reply?: string;
    assignee_id?: string;
  }
) => Promise<boolean | void> | void;

interface TaskNegotiationsProps {
  task: TaskCard;
  members: ScopeMember[];
  currentUserId: string;
  onResolveNegotiation?: ResolveNegotiation;
}

export function TaskNegotiations({
  task,
  members,
  currentUserId,
  onResolveNegotiation,
}: TaskNegotiationsProps) {
  const [revision, setRevision] = useState(0);
  const { items: negotiations, loading } = useTaskItems(task, api.listTaskNegotiations, revision);
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [reassignTargets, setReassignTargets] = useState<Record<string, string>>({});
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!negotiations.length) return null;
  const myMember = members.find((member) => member.user_id === currentUserId);

  async function decide(
    neg: TaskNegotiationItem,
    decision: TaskNegotiationLeaderDecision,
    assigneeId?: string
  ) {
    if (!onResolveNegotiation || busy) return;
    setBusy(true);
    try {
      const result = await onResolveNegotiation(neg.task_id, neg.negotiation_id, {
        decision,
        reply: replies[neg.negotiation_id] || undefined,
        assignee_id: assigneeId,
      });
      if (result !== false) {
        setConfirmCancelId(null);
        setRevision((value) => value + 1);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 border-t border-[#E2E8F0] pt-3.5 text-xs">
      <div className="flex items-center gap-1.5 font-semibold text-[#0F172A]">
        <MessageSquare className="h-3.5 w-3.5 text-[#0E7490]" />
        <span>协商与拒绝记录（{negotiations.length}）</span>
      </div>
      {negotiations.map((neg) => {
        const canDecide =
          neg.status === "OPEN" &&
          !!onResolveNegotiation &&
          (neg.recipient_id === currentUserId ||
            myMember?.role === "OWNER" ||
            myMember?.role === "ADMIN");
        const ch = neg.proposed_changes || {};
        const suggestedAssigneeLabel = ch.suggested_assignee_id
          ? ch.suggested_assignee_id === "UNASSIGNED"
            ? "转为待指派"
            : neg.suggested_assignee_name || "建议成员"
          : null;
        const candidateMembers = members.filter((m) => m.user_id !== neg.initiator_id);
        const selectedAssignee =
          reassignTargets[neg.negotiation_id] ?? candidateMembers[0]?.user_id ?? "";
        const hasChanges = Boolean(
          ch.due_at ||
            ch.duration_minutes ||
            ch.deliverable ||
            suggestedAssigneeLabel ||
            (ch.checklist && ch.checklist.length > 0)
        );
        const hasImpact = Boolean(
          neg.impact_summary?.has_hard_conflict || neg.impact_summary?.causes_cascade
        );
        const showRaw =
          Boolean(neg.raw_message?.trim()) &&
          neg.raw_message.trim() !== neg.summary_for_recipient.trim();

        return (
          <div
            key={neg.negotiation_id}
            className="flex flex-col gap-1.5 rounded-xl border border-[#E2E8F0] bg-white p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-[#0F172A]">
                {neg.initiator_name || "协作者"} ·{" "}
                {neg.kind === "direct_decline" ? "直接拒绝" : "协商调整"}
              </span>
              <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] text-[#475569]">
                {neg.status === "OPEN"
                  ? "待处理"
                  : neg.status === "ACCEPTED"
                  ? "已采纳"
                  : neg.status === "COUNTERED"
                  ? "已提出替代方案"
                  : neg.status === "REJECTED"
                  ? "已驳回"
                  : "已撤回"}
              </span>
            </div>
            <div className="text-[#334155]">{neg.summary_for_recipient}</div>
            {showRaw && (
              <div className="rounded bg-[#F8FAFC] px-2 py-1 text-[11px] text-[#64748B]">
                原始说明：{neg.raw_message}
              </div>
            )}
            {hasChanges && (
              <div className="flex flex-wrap gap-1.5 pt-0.5 text-[11px]">
                {ch.due_at && (
                  <span className="font-mono-num rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[#0F172A]">
                    建议时间：{formatShortDateTime(ch.due_at)}
                  </span>
                )}
                {ch.duration_minutes && (
                  <span className="font-mono-num rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[#0F172A]">
                    预计时长：{ch.duration_minutes} 分钟
                  </span>
                )}
                {ch.deliverable && (
                  <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[#0F172A]">
                    交付物：{ch.deliverable}
                  </span>
                )}
                {suggestedAssigneeLabel && (
                  <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[#0F172A]">
                    建议负责人：{suggestedAssigneeLabel}
                  </span>
                )}
                {ch.checklist?.map((step, i) => (
                  <span
                    key={i}
                    className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[#334155]"
                  >
                    步骤 {i + 1}：{step}
                  </span>
                ))}
              </div>
            )}
            {hasImpact && (
              <div className="rounded bg-[#FEF2F2] px-2 py-1 text-[11px] text-[#991B1B]">
                {neg.impact_summary.has_hard_conflict && "目标时段与已锁定日程冲突。"}
                {neg.impact_summary.causes_cascade &&
                  `将顺延后续任务（${
                    (neg.impact_summary.downstream_titles || []).join("、") || "请核对影响"
                  }）。`}
              </div>
            )}
            {neg.leader_reply && (
              <div className="rounded bg-[#F8FAFC] px-2 py-1 text-[11px] text-[#475569]">
                发起人回复：{neg.leader_reply}
              </div>
            )}
            {canDecide && (
              <div className="mt-1 flex flex-col gap-1.5 border-t border-[#F1F5F9] pt-2">
                <input
                  type="text"
                  value={replies[neg.negotiation_id] || ""}
                  onChange={(e) =>
                    setReplies((p) => ({
                      ...p,
                      [neg.negotiation_id]: e.target.value,
                    }))
                  }
                  placeholder="补充说明（选填）"
                  className="cue-field rounded-lg px-2 py-1 text-[11px]"
                />
                {neg.kind === "direct_decline" && candidateMembers.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <CueSelect
                      ariaLabel="改派成员"
                      size="sm"
                      value={selectedAssignee}
                      onValueChange={(v) =>
                        setReassignTargets((p) => ({ ...p, [neg.negotiation_id]: v }))
                      }
                      options={candidateMembers.map((m) => ({
                        value: m.user_id,
                        label: m.display_name,
                        badge: m.status === "SHADOW" ? "待认领" : undefined,
                      }))}
                    />
                    <button
                      type="button"
                      disabled={busy || loading || !selectedAssignee}
                      onClick={() => void decide(neg, "reassign", selectedAssignee)}
                      className="rounded-md bg-[#0E7490] px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-45"
                    >
                      确认改派
                    </button>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-1.5">
                  {neg.kind !== "direct_decline" ? (
                    <>
                      <button
                        type="button"
                        disabled={busy || loading}
                        onClick={() => void decide(neg, "accept")}
                        className="rounded-md bg-[#0F172A] px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-45"
                      >
                        采纳建议
                      </button>
                      <button
                        type="button"
                        disabled={busy || loading}
                        onClick={() => void decide(neg, "reject")}
                        className="rounded-md border border-[#E2E8F0] px-2 py-1 text-[11px] text-[#475569] disabled:opacity-45"
                      >
                        维持原安排
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={busy || loading}
                      onClick={() => void decide(neg, "release_unassigned")}
                      className="rounded-md border border-[#E2E8F0] px-2 py-1 text-[11px] text-[#475569] disabled:opacity-45"
                    >
                      转为待指派
                    </button>
                  )}
                  {confirmCancelId === neg.negotiation_id ? (
                    <div className="ml-auto flex items-center gap-1">
                      <button
                        type="button"
                        disabled={busy || loading}
                        onClick={() => void decide(neg, "cancel_task")}
                        className="rounded-md bg-[#DC2626] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#B91C1C] disabled:opacity-45"
                      >
                        确认取消
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmCancelId(null)}
                        className="rounded-md px-2 py-1 text-[11px] text-[#64748B] hover:bg-[#F1F5F9]"
                      >
                        暂不
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={busy || loading}
                      onClick={() => setConfirmCancelId(neg.negotiation_id)}
                      className="ml-auto rounded-md border border-[#FECACA] px-2 py-1 text-[11px] text-[#DC2626] hover:bg-[#FEF2F2] disabled:opacity-45"
                    >
                      取消任务
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
