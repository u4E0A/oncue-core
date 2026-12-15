import { useState } from "react";
import { MessageSquare } from "lucide-react";
import { api } from "../../lib/api";
import type {
  ScopeMember,
  TaskCard,
  TaskNegotiationItem,
  TaskNegotiationLeaderDecision,
} from "../../lib/types";
import { useTaskItems } from "./useTaskItems";

export type ResolveNegotiation = (
  taskId: string,
  negotiationId: string,
  payload: {
    decision: TaskNegotiationLeaderDecision;
    reply?: string;
    assignee_id?: string;
  }
) => Promise<void>;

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
  const [busy, setBusy] = useState(false);

  if (!negotiations.length) return null;
  const myMember = members.find((member) => member.user_id === currentUserId);

  async function decide(neg: TaskNegotiationItem, decision: TaskNegotiationLeaderDecision) {
    if (!onResolveNegotiation || busy) return;
    setBusy(true);
    try {
      await onResolveNegotiation(neg.task_id, neg.negotiation_id, {
        decision,
        reply: replies[neg.negotiation_id] || undefined,
      });
      setRevision((value) => value + 1);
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
        return (
          <div
            key={neg.negotiation_id}
            className="flex flex-col gap-1.5 rounded-xl border border-[#E2E8F0] bg-white p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-[#0F172A]">
                {neg.initiator_name || neg.initiator_id} ·{" "}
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
                <div className="flex flex-wrap gap-1.5">
                  {neg.kind !== "direct_decline" && (
                    <button
                      type="button"
                      disabled={busy || loading}
                      onClick={() => void decide(neg, "accept")}
                      className="rounded-md bg-[#0F172A] px-2.5 py-1 text-[11px] font-medium text-white"
                    >
                      采纳建议
                    </button>
                  )}
                  {neg.kind !== "direct_decline" && (
                    <button
                      type="button"
                      disabled={busy || loading}
                      onClick={() => void decide(neg, "reject")}
                      className="rounded-md border border-[#E2E8F0] px-2 py-1 text-[11px] text-[#475569]"
                    >
                      维持原安排
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy || loading}
                    onClick={() => void decide(neg, "cancel_task")}
                    className="rounded-md border border-[#FECACA] px-2 py-1 text-[11px] text-[#DC2626]"
                  >
                    取消任务
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
