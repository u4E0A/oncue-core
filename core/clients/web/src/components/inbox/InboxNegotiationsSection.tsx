import { useState } from "react";
import { MessageSquare } from "lucide-react";
import { useT } from "../../i18n";
import type {
  Scope,
  ScopeMember,
  TaskNegotiationItem,
  TaskNegotiationLeaderDecision,
} from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { NegotiationChangesSummary } from "../NegotiationChangesSummary";
import { NegotiationLeaderActions } from "../NegotiationLeaderActions";

interface InboxNegotiationsSectionProps {
  taskNegotiations: TaskNegotiationItem[];
  scopesById: Record<string, Scope>;
  membersByScope: Record<string, ScopeMember[]>;
  onResolveNegotiation?: (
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
}

export function InboxNegotiationsSection({
  taskNegotiations,
  scopesById,
  membersByScope,
  onResolveNegotiation,
}: InboxNegotiationsSectionProps) {
  const { t } = useT();
  const openInspector = useUIStore((s) => s.openInspector);
  const [negReplies, setNegReplies] = useState<Record<string, string>>({});
  const [negReassignTargets, setNegReassignTargets] = useState<Record<string, string>>({});
  const [expandedNegRaw, setExpandedNegRaw] = useState<Record<string, boolean>>({});
  const [confirmCancelNegId, setConfirmCancelNegId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  if (taskNegotiations.length === 0) return null;

  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex items-center gap-2 text-xs font-semibold text-[#0E7490]">
        <MessageSquare className="h-4 w-4" />
        <span>
          {t("workspace.inbox.negotiationsHeading", { count: taskNegotiations.length })}
        </span>
      </div>
      {taskNegotiations.map((neg) => {
        const scope = scopesById[neg.scope_id];
        const scopeMembers = (membersByScope[neg.scope_id] || []).filter(
          (m) => m.user_id !== neg.initiator_id
        );
        const selectedReassign =
          negReassignTargets[neg.negotiation_id] ||
          (neg.proposed_changes.suggested_assignee_id &&
          neg.proposed_changes.suggested_assignee_id !== "UNASSIGNED"
            ? neg.proposed_changes.suggested_assignee_id
            : scopeMembers[0]?.user_id || "");
        const isDecline = neg.kind === "direct_decline";

        return (
          <div
            key={neg.negotiation_id}
            className={`rounded-xl border bg-white p-4 ${
              isDecline ? "border-[#FECACA]" : "border-[#A5F3FC]"
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                      isDecline
                        ? "bg-[#FFF1F2] text-[#BE123C]"
                        : "bg-[#ECFEFF] text-[#0E7490]"
                    }`}
                  >
                    {isDecline
                      ? t("workspace.inbox.declinedBadge")
                      : t("workspace.inbox.proposalBadge")}
                  </span>
                  <span className="text-[11px] text-[#64748B]">
                    {scope?.name || t("common.workspace")} ·{" "}
                    {t("workspace.inbox.fromActor", {
                      name: neg.initiator_name || neg.initiator_id,
                    })}
                  </span>
                </div>
                <h4
                  onClick={() => openInspector(neg.task_id)}
                  className="mt-1.5 cursor-pointer text-sm font-semibold text-[#0F172A] hover:text-[#0E7490]"
                >
                  {neg.task_title || neg.task_id}
                </h4>
                <p className="mt-1 text-xs text-[#334155]">{neg.summary_for_recipient}</p>
              </div>
              <button
                type="button"
                onClick={() => openInspector(neg.task_id)}
                className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs text-[#475569] hover:border-[#0E7490]"
              >
                {t("workspace.inbox.openTask")}
              </button>
            </div>

            <NegotiationChangesSummary
              proposedChanges={neg.proposed_changes}
              impactSummary={neg.impact_summary}
              suggestedAssigneeName={neg.suggested_assignee_name}
            />

            {neg.raw_message && (
              <div className="mt-2">
                <button
                  type="button"
                  onClick={() =>
                    setExpandedNegRaw((p) => ({
                      ...p,
                      [neg.negotiation_id]: !p[neg.negotiation_id],
                    }))
                  }
                  className="text-[11px] text-[#64748B] underline hover:text-[#0F172A]"
                >
                  {expandedNegRaw[neg.negotiation_id]
                    ? t("workspace.inbox.hideRaw")
                    : t("workspace.inbox.showRaw")}
                </button>
                {expandedNegRaw[neg.negotiation_id] && (
                  <blockquote className="mt-1 rounded-lg border-l-2 border-[#0E7490] bg-[#F8FAFC] px-3 py-1.5 text-[11px] text-[#475569]">
                    {neg.raw_message}
                  </blockquote>
                )}
              </div>
            )}

            {onResolveNegotiation && (
              <NegotiationLeaderActions
                negotiation={neg}
                candidateMembers={scopeMembers}
                reply={negReplies[neg.negotiation_id] || ""}
                onReplyChange={(val) =>
                  setNegReplies((p) => ({ ...p, [neg.negotiation_id]: val }))
                }
                selectedAssignee={selectedReassign}
                onSelectedAssigneeChange={(val) =>
                  setNegReassignTargets((p) => ({ ...p, [neg.negotiation_id]: val }))
                }
                busy={busyId === neg.negotiation_id}
                confirmCancel={confirmCancelNegId === neg.negotiation_id}
                onConfirmCancelChange={(next) =>
                  setConfirmCancelNegId(next ? neg.negotiation_id : null)
                }
                onDecide={async (decision, assigneeId, counterTerms) => {
                  setBusyId(neg.negotiation_id);
                  try {
                    return await onResolveNegotiation(neg.task_id, neg.negotiation_id, {
                      decision,
                      reply: negReplies[neg.negotiation_id] || undefined,
                      assignee_id: assigneeId,
                      ...(counterTerms ?? {}),
                    });
                  } finally {
                    setBusyId(null);
                  }
                }}
                showReassign={scopeMembers.length > 0}
                selectAriaLabel={t("inspector.neg.reassignAria")}
              />
            )}
          </div>
        );
      })}
    </section>
  );
}
