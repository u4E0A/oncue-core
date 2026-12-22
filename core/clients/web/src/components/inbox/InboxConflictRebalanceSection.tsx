import { useState } from "react";
import { motion } from "motion/react";
import { AlertTriangle, Ban, MessageSquare, ShieldCheck, Undo2, XCircle } from "lucide-react";
import { useT } from "../../i18n";
import { formatShortDateTime } from "../../lib/dateUtils";
import { SPRING_SNAPPY } from "../../lib/motion";
import type { RebalanceItem, Scope, ScopeMember, TaskAction, TaskCard } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { QuickDeclineForm } from "../QuickDeclineForm";
import { CueSelect } from "../ui/CueSelect";

interface InboxConflictRebalanceSectionProps {
  cancelledNotices: TaskCard[];
  conflicts: TaskCard[];
  myRebalances: RebalanceItem[];
  scopesById: Record<string, Scope>;
  membersByScope: Record<string, ScopeMember[]>;
  currentUserId: string;
  taskDeclineOpenId: string | null;
  setTaskDeclineOpenId: (id: string | null | ((prev: string | null) => string | null)) => void;
  taskDeclineReasons: Record<string, string>;
  setTaskDeclineReasons: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  onTaskAction: (
    task: TaskCard,
    action: TaskAction,
    payload?: Record<string, unknown>
  ) => Promise<boolean | void> | void;
  onOpenNegotiate?: (task: TaskCard) => void;
  onRebalanceDecide: (
    rebalanceId: string,
    payload: { decision: "defer" | "handoff" | "decline"; handoff_to_user_id?: string; reason?: string }
  ) => Promise<void>;
  onRebalanceWithdraw: (rebalanceId: string) => Promise<void>;
}

export function InboxConflictRebalanceSection({
  cancelledNotices,
  conflicts,
  myRebalances,
  scopesById,
  membersByScope,
  currentUserId,
  taskDeclineOpenId,
  setTaskDeclineOpenId,
  taskDeclineReasons,
  setTaskDeclineReasons,
  onTaskAction,
  onOpenNegotiate,
  onRebalanceDecide,
  onRebalanceWithdraw,
}: InboxConflictRebalanceSectionProps) {
  const { t } = useT();
  const openInspector = useUIStore((s) => s.openInspector);
  const [handoffTargets, setHandoffTargets] = useState<Record<string, string>>({});
  const [declineReasons, setDeclineReasons] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  return (
    <>
      {cancelledNotices.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#B91C1C]">
            <XCircle className="h-4 w-4" />
            <span>{t("workspace.inbox.cancelledHeading", { count: cancelledNotices.length })}</span>
          </div>
          {cancelledNotices.map((task) => (
            <motion.div
              key={task.task_id}
              layout
              transition={SPRING_SNAPPY}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FECACA] bg-[#FEF2F2]/70 px-4 py-3"
            >
              <div>
                <div className="text-sm font-medium text-[#0F172A]">{task.title}</div>
                <div className="mt-0.5 text-xs text-[#991B1B]">
                  {task.upstream_cancelled
                    ? t("workspace.inbox.upstreamCancelled")
                    : t("workspace.inbox.taskCancelled")}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => openInspector(task.task_id)}
                  className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs text-[#475569]"
                >
                  {t("workspace.inbox.viewDetails")}
                </button>
                <button
                  type="button"
                  onClick={() => void onTaskAction(task, "ack_cancel")}
                  className="rounded-lg bg-[#DC2626] px-3 py-1 text-xs font-medium text-white hover:bg-red-700"
                >
                  {t("workspace.task.ackCancel")}
                </button>
              </div>
            </motion.div>
          ))}
        </section>
      )}

      {(myRebalances.length > 0 || conflicts.length > 0) && (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#B45309]">
            <AlertTriangle className="h-4 w-4" />
            <span>
              {t("workspace.inbox.conflictsHeading", {
                count: myRebalances.length + conflicts.length,
              })}
            </span>
          </div>

          {myRebalances.map((rb) => {
            const aMembers = (rb.team_a_scope_id && membersByScope[rb.team_a_scope_id]) || [];
            const candidates = aMembers.filter((m) => m.user_id !== currentUserId);
            const selectedHandoff = handoffTargets[rb.rebalance_id] || candidates[0]?.user_id || "";
            const awaitingTeamA = rb.status === "AWAITING_TEAM_A";

            return (
              <div
                key={rb.rebalance_id}
                className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB]/65 p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-[#FEF3C7] px-2 py-0.5 text-[11px] font-medium text-[#92400E]">
                        {t("workspace.inbox.rebalanceBadge")}
                      </span>
                      <span className="font-mono-num text-[11px] text-[#64748B]">
                        {t("workspace.inbox.rebalanceRound", { count: rb.attempt_count })}
                      </span>
                    </div>
                    <h4 className="mt-1.5 text-sm font-semibold text-[#0F172A]">
                      {rb.team_b_title || t("workspace.inbox.rebalanceFallbackTitle")}
                    </h4>
                    <p className="mt-1 text-xs text-[#475569]">
                      {t("workspace.inbox.rebalanceDesc", {
                        task: rb.team_a_task_title || "",
                        time: formatShortDateTime(rb.proposed_new_start_at),
                        summary: rb.slack_summary,
                      })}
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#E2E8F0] bg-white px-2.5 py-0.5 text-[11px] text-[#475569]">
                    <ShieldCheck className="h-3.5 w-3.5 text-[#10B981]" />
                    {t("workspace.inbox.rebalancePrivacy")}
                  </span>
                </div>

                {rb.last_rejection_reason && (
                  <div className="mt-2 rounded-lg bg-white/80 px-3 py-1.5 text-xs text-[#B45309]">
                    {t("workspace.inbox.rebalanceFeedback", { reason: rb.last_rejection_reason })}
                  </div>
                )}

                {awaitingTeamA ? (
                  <div className="mt-3 flex items-center justify-between border-t border-[#FDE68A]/70 pt-2.5">
                    <span className="text-xs text-[#64748B]">
                      {t("workspace.inbox.rebalanceAwaiting")}
                    </span>
                    <button
                      type="button"
                      disabled={busyId === rb.rebalance_id}
                      onClick={async () => {
                        setBusyId(rb.rebalance_id);
                        try {
                          await onRebalanceWithdraw(rb.rebalance_id);
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs text-[#475569] hover:border-[#0F172A]"
                    >
                      <Undo2 className="h-3 w-3" />
                      {t("workspace.inbox.rebalanceWithdraw")}
                    </button>
                  </div>
                ) : (
                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#FDE68A]/70 pt-3">
                    <button
                      type="button"
                      disabled={busyId === rb.rebalance_id}
                      onClick={async () => {
                        setBusyId(rb.rebalance_id);
                        try {
                          await onRebalanceDecide(rb.rebalance_id, { decision: "defer" });
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="rounded-lg bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1E293B]"
                    >
                      {t("workspace.inbox.rebalanceDefer")}
                    </button>

                    {candidates.length > 0 && (
                      <div className="flex items-center gap-1.5">
                        <CueSelect
                          ariaLabel={t("workspace.inbox.rebalanceHandoffAria")}
                          size="sm"
                          value={selectedHandoff}
                          onValueChange={(val) =>
                            setHandoffTargets((p) => ({ ...p, [rb.rebalance_id]: val }))
                          }
                          options={candidates.map((c) => ({
                            value: c.user_id,
                            label: c.display_name,
                            avatarText: c.display_name.slice(0, 1),
                          }))}
                        />
                        <button
                          type="button"
                          disabled={!selectedHandoff || busyId === rb.rebalance_id}
                          onClick={async () => {
                            setBusyId(rb.rebalance_id);
                            try {
                              await onRebalanceDecide(rb.rebalance_id, {
                                decision: "handoff",
                                handoff_to_user_id: selectedHandoff,
                              });
                            } finally {
                              setBusyId(null);
                            }
                          }}
                          className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:border-[#0E7490] hover:text-[#0E7490]"
                        >
                          {t("workspace.inbox.rebalanceHandoff")}
                        </button>
                      </div>
                    )}

                    <div className="ml-auto flex items-center gap-1.5">
                      <input
                        type="text"
                        value={declineReasons[rb.rebalance_id] || ""}
                        onChange={(e) =>
                          setDeclineReasons((p) => ({ ...p, [rb.rebalance_id]: e.target.value }))
                        }
                        placeholder={t("workspace.inbox.rebalanceReasonPlaceholder")}
                        className="cue-field w-32 rounded-lg px-2 py-1 text-xs"
                      />
                      <button
                        type="button"
                        disabled={busyId === rb.rebalance_id}
                        onClick={async () => {
                          setBusyId(rb.rebalance_id);
                          try {
                            await onRebalanceDecide(rb.rebalance_id, {
                              decision: "decline",
                              reason: declineReasons[rb.rebalance_id] || undefined,
                            });
                          } finally {
                            setBusyId(null);
                          }
                        }}
                        className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs text-[#64748B] hover:text-[#BE123C]"
                      >
                        {t("workspace.inbox.rebalanceDecline")}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          {conflicts.map((task) => {
            const scope = scopesById[task.scope_id];
            const canDecline = task.permissions?.can_direct_decline ?? true;
            const declineBlockedReason = task.permissions?.decline_block_reason;
            const canNegotiate = task.permissions?.can_negotiate ?? task.creator_id !== currentUserId;
            return (
              <div
                key={task.task_id}
                className="flex flex-col gap-2.5 rounded-xl border border-[#FDE68A] bg-white px-4 py-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-[#FFFBEB] px-1.5 py-0.5 text-[11px] font-medium text-[#B45309]">
                        {t("workspace.inbox.conflictBadge")}
                      </span>
                      <span className="text-[11px] text-[#64748B]">{scope?.name}</span>
                    </div>
                    <div className="mt-1 text-sm font-medium text-[#0F172A]">{task.title}</div>
                    <div className="mt-0.5 font-mono-num text-xs text-[#64748B]">
                      {formatShortDateTime(task.due_at)} ·{" "}
                      {t("common.unit.minutes", { count: task.duration_minutes })}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {canNegotiate && onOpenNegotiate && (
                      <button
                        type="button"
                        onClick={() => onOpenNegotiate(task)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#A5F3FC] bg-[#ECFEFF] px-2.5 py-1.5 text-xs font-medium text-[#0E7490] hover:bg-[#CFFAFE]"
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                        {t("workspace.inbox.negotiate")}
                      </button>
                    )}
                    {canDecline ? (
                      <button
                        type="button"
                        onClick={() =>
                          setTaskDeclineOpenId((cur) => (cur === task.task_id ? null : task.task_id))
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-[#FECACA] bg-white px-2.5 py-1.5 text-xs font-medium text-[#BE123C] hover:bg-[#FFF1F2]"
                      >
                        <Ban className="h-3.5 w-3.5" />
                        {t("workspace.inbox.decline")}
                      </button>
                    ) : (
                      declineBlockedReason && (
                        <button
                          type="button"
                          disabled
                          title={declineBlockedReason}
                          className="inline-flex cursor-not-allowed items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-xs text-[#94A3B8]"
                        >
                          <Ban className="h-3.5 w-3.5" />
                          {t("workspace.inbox.declineBlocked")}
                        </button>
                      )
                    )}
                    <button
                      type="button"
                      onClick={() => openInspector(task.task_id)}
                      className="rounded-lg bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1E293B]"
                    >
                      {t("workspace.inbox.reviewAndReschedule")}
                    </button>
                  </div>
                </div>
                {taskDeclineOpenId === task.task_id && canDecline && (
                  <QuickDeclineForm
                    reason={taskDeclineReasons[task.task_id] || ""}
                    onReasonChange={(val) =>
                      setTaskDeclineReasons((p) => ({ ...p, [task.task_id]: val }))
                    }
                    onSubmit={async () => {
                      await onTaskAction(task, "decline", {
                        reason: taskDeclineReasons[task.task_id] || "",
                      });
                      setTaskDeclineOpenId(null);
                    }}
                    className="flex flex-col gap-2 rounded-lg bg-[#FFF1F2]/70 px-3 py-2 text-xs"
                  />
                )}
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}
