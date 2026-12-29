import { useState } from "react";
import { MessageSquare } from "lucide-react";
import { useT } from "../../i18n";
import { api } from "../../lib/api";
import type {
  ScopeMember,
  TaskCard,
  TaskNegotiationItem,
  TaskNegotiationLeaderDecision,
} from "../../lib/types";
import { NegotiationChangesSummary } from "../NegotiationChangesSummary";
import { NegotiationLeaderActions } from "../NegotiationLeaderActions";
import { useTaskItems } from "./useTaskItems";

export type ResolveNegotiation = (
  taskId: string,
  negotiationId: string,
  payload: {
    decision: TaskNegotiationLeaderDecision;
    reply?: string;
    assignee_id?: string;
    due_at?: string;
    clear_due_at?: boolean;
    duration_minutes?: number;
    time_mode?: "EXACT" | "FLEXIBLE" | "TBD";
    flex_window_end?: string;
    clear_flex_window_end?: boolean;
    deliverable?: string;
    checklist?: string[];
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
  const { t } = useT();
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
    assigneeId?: string,
    counterTerms?: {
      due_at?: string;
      clear_due_at?: boolean;
      duration_minutes?: number;
      time_mode?: "EXACT" | "FLEXIBLE" | "TBD";
      flex_window_end?: string;
      clear_flex_window_end?: boolean;
      deliverable?: string;
      checklist?: string[];
    }
  ): Promise<boolean | void> {
    if (!onResolveNegotiation || busy) return false;
    setBusy(true);
    try {
      const result = await onResolveNegotiation(neg.task_id, neg.negotiation_id, {
        decision,
        reply: replies[neg.negotiation_id] || undefined,
        assignee_id: assigneeId,
        ...(counterTerms ?? {}),
      });
      if (result !== false) {
        setConfirmCancelId(null);
        setRevision((value) => value + 1);
      }
      return result;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 border-t border-[#E2E8F0] pt-3.5 text-xs">
      <div className="flex items-center gap-1.5 font-semibold text-[#0F172A]">
        <MessageSquare className="h-3.5 w-3.5 text-[#0E7490]" />
        <span>{t("inspector.neg.heading", { count: negotiations.length })}</span>
      </div>
      {negotiations.map((neg) => {
        const canDecide =
          neg.status === "OPEN" &&
          !!onResolveNegotiation &&
          (neg.recipient_id === currentUserId ||
            myMember?.role === "OWNER" ||
            myMember?.role === "ADMIN");
        const candidateMembers = members.filter((m) => m.user_id !== neg.initiator_id);
        const selectedAssignee =
          reassignTargets[neg.negotiation_id] ?? candidateMembers[0]?.user_id ?? "";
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
                {neg.initiator_name || t("common.role.collaborator")} ·{" "}
                {neg.kind === "direct_decline"
                  ? t("inspector.neg.kindDecline")
                  : t("inspector.neg.kindProposal")}
              </span>
              <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] text-[#475569]">
                {t(`inspector.neg.status.${neg.status}`)}
              </span>
            </div>
            <div className="text-[#334155]">{neg.summary_for_recipient}</div>
            {showRaw && (
              <div className="rounded bg-[#F8FAFC] px-2 py-1 text-[11px] text-[#64748B]">
                {t("inspector.neg.rawLabel", { text: neg.raw_message })}
              </div>
            )}
            <NegotiationChangesSummary
              proposedChanges={neg.proposed_changes || {}}
              impactSummary={neg.impact_summary}
              suggestedAssigneeName={neg.suggested_assignee_name}
              compact
              chipsClassName="flex flex-wrap gap-1.5 pt-0.5 text-[11px]"
              impactClassName="rounded bg-[#FEF2F2] px-2 py-1 text-[11px] text-[#991B1B]"
            />
            {neg.leader_reply && (
              <div className="rounded bg-[#F8FAFC] px-2 py-1 text-[11px] text-[#475569]">
                {t("inspector.neg.replyLabel", { text: neg.leader_reply })}
              </div>
            )}
            {canDecide && (
              <NegotiationLeaderActions
                negotiation={neg}
                task={task}
                candidateMembers={candidateMembers}
                reply={replies[neg.negotiation_id] || ""}
                onReplyChange={(val) =>
                  setReplies((p) => ({ ...p, [neg.negotiation_id]: val }))
                }
                selectedAssignee={selectedAssignee}
                onSelectedAssigneeChange={(val) =>
                  setReassignTargets((p) => ({ ...p, [neg.negotiation_id]: val }))
                }
                busy={busy || loading}
                confirmCancel={confirmCancelId === neg.negotiation_id}
                onConfirmCancelChange={(next) =>
                  setConfirmCancelId(next ? neg.negotiation_id : null)
                }
                onDecide={(decision, assigneeId, counterTerms) =>
                  decide(neg, decision, assigneeId, counterTerms)
                }
                showReassign={candidateMembers.length > 0}
                selectAriaLabel={t("inspector.neg.reassignAria")}
                compact
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
