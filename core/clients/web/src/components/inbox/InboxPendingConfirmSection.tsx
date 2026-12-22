import { useState } from "react";
import { Ban, Clock, MessageSquare, UserCheck } from "lucide-react";
import { useT } from "../../i18n";
import { NEGOTIATION_FIELD_LABELS } from "../../lib/constants";
import { formatShortDateTime } from "../../lib/dateUtils";
import { formatDiffValue } from "../../lib/format";
import type { RebalanceItem, Scope, ScopeMember, TaskAction, TaskCard } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { QuickDeclineForm } from "../QuickDeclineForm";

interface InboxPendingConfirmSectionProps {
  pendingConfirm: TaskCard[];
  slotRequests: TaskCard[];
  teamAApprovals: RebalanceItem[];
  scopesById: Record<string, Scope>;
  membersMap: Record<string, ScopeMember>;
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
  onRebalanceTeamARespond: (rebalanceId: string, decision: "approve" | "reject") => Promise<void>;
}

export function InboxPendingConfirmSection({
  pendingConfirm,
  slotRequests,
  teamAApprovals,
  scopesById,
  membersMap,
  currentUserId,
  taskDeclineOpenId,
  setTaskDeclineOpenId,
  taskDeclineReasons,
  setTaskDeclineReasons,
  onTaskAction,
  onOpenNegotiate,
  onRebalanceTeamARespond,
}: InboxPendingConfirmSectionProps) {
  const { t } = useT();
  const openInspector = useUIStore((s) => s.openInspector);
  const [slotDrafts, setSlotDrafts] = useState<Record<string, Record<string, string>>>({});

  const getMemberName = (uid: string) =>
    uid === currentUserId ? t("workspace.flex.me") : membersMap[uid]?.display_name || uid;

  return (
    <>
      {(teamAApprovals.length > 0 || pendingConfirm.length > 0) && (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#3B5BDB]">
            <UserCheck className="h-4 w-4" />
            <span>
              {t("workspace.inbox.pendingHeading", {
                count: teamAApprovals.length + pendingConfirm.length,
              })}
            </span>
          </div>

          {teamAApprovals.map((rb) => (
            <div
              key={rb.rebalance_id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#C7D2FE] bg-[#EEF2FF]/50 px-4 py-3"
            >
              <div>
                <span className="rounded bg-[#EEF2FF] px-1.5 py-0.5 text-[11px] font-medium text-[#3B5BDB]">
                  {t("workspace.inbox.deferRequestBadge")}
                </span>
                <div className="mt-1 text-sm font-medium text-[#0F172A]">
                  {t("workspace.inbox.deferRequestTitle", {
                    task: rb.team_a_task_title || t("workspace.inbox.rebalanceFallbackTitle"),
                    time: formatShortDateTime(rb.proposed_new_start_at),
                  })}
                </div>
                <div className="mt-0.5 text-xs text-[#475569]">
                  {rb.sanitized_reason || t("workspace.inbox.deferRequestFallback")} ({rb.slack_summary})
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void onRebalanceTeamARespond(rb.rebalance_id, "reject")}
                  className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs text-[#475569] hover:text-[#BE123C]"
                >
                  {t("workspace.inbox.deferReject")}
                </button>
                <button
                  type="button"
                  onClick={() => void onRebalanceTeamARespond(rb.rebalance_id, "approve")}
                  className="rounded-lg bg-[#3B5BDB] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#364FC7]"
                >
                  {t("workspace.inbox.deferApprove")}
                </button>
              </div>
            </div>
          ))}

          {pendingConfirm.map((task) => {
            const scope = scopesById[task.scope_id];
            const isIncomingHandoff = task.pending_handoff_to === currentUserId;
            const hasPendingDiff = Boolean(task.pending_diff && task.pending_diff.length > 0);
            const acceptLabel = isIncomingHandoff
              ? t("workspace.inbox.acceptHandoff")
              : hasPendingDiff
                ? t("workspace.inbox.acceptChanges")
                : t("workspace.task.accept");
            return (
              <div
                key={task.task_id}
                className="flex flex-col gap-2 rounded-xl border border-[#E2E8F0] bg-white px-4 py-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-medium text-[#3B5BDB]">
                        {scope?.name || t("common.workspace")}
                      </span>
                      <span className="text-[11px] text-[#64748B]">
                        {isIncomingHandoff
                          ? t("workspace.inbox.handoffFrom", {
                              name: getMemberName(task.assignee_id),
                            })
                          : t("workspace.inbox.assigneePrefix", {
                              name: getMemberName(task.assignee_id),
                            })}
                      </span>
                      {!isIncomingHandoff && task.creator_id && task.creator_id !== currentUserId && (
                        <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] text-[#475569]">
                          {t("workspace.inbox.assignedBy", {
                            name: getMemberName(task.creator_id),
                          })}
                        </span>
                      )}
                    </div>
                    <h4
                      onClick={() => openInspector(task.task_id)}
                      className="mt-0.5 cursor-pointer text-sm font-medium text-[#0F172A] hover:text-[#0E7490]"
                    >
                      {task.title}
                    </h4>
                    <div className="mt-0.5 font-mono-num text-xs text-[#64748B]">
                      {formatShortDateTime(task.due_at)} ·{" "}
                      {t("common.unit.minutes", { count: task.duration_minutes })}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openInspector(task.task_id)}
                      className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs text-[#475569] hover:bg-[#F1F5F9]"
                    >
                      {t("workspace.inbox.viewDetails")}
                    </button>
                    {(task.permissions?.can_negotiate ?? task.creator_id !== currentUserId) &&
                      onOpenNegotiate && (
                        <button
                          type="button"
                          onClick={() => onOpenNegotiate(task)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#A5F3FC] bg-[#ECFEFF] px-2.5 py-1 text-xs font-medium text-[#0E7490] hover:bg-[#CFFAFE]"
                        >
                          <MessageSquare className="h-3 w-3" />
                          {t("workspace.inbox.negotiate")}
                        </button>
                      )}
                    {(task.permissions?.can_direct_decline ?? true) ? (
                      <button
                        type="button"
                        onClick={() =>
                          setTaskDeclineOpenId((cur) =>
                            cur === task.task_id ? null : task.task_id
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-[#FECACA] bg-white px-2.5 py-1 text-xs font-medium text-[#BE123C] hover:bg-[#FFF1F2]"
                      >
                        <Ban className="h-3 w-3" />
                        {t("workspace.inbox.decline")}
                      </button>
                    ) : (
                      task.permissions?.decline_block_reason && (
                        <button
                          type="button"
                          disabled
                          title={task.permissions.decline_block_reason}
                          className="inline-flex cursor-not-allowed items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-xs text-[#94A3B8]"
                        >
                          <Ban className="h-3 w-3" />
                          {t("workspace.inbox.declineBlocked")}
                        </button>
                      )
                    )}
                    <button
                      type="button"
                      onClick={() => void onTaskAction(task, "accept")}
                      className="rounded-lg bg-[#0F172A] px-3 py-1 text-xs font-medium text-white hover:bg-[#1E293B]"
                    >
                      {acceptLabel}
                    </button>
                  </div>
                </div>

                {task.permissions?.can_direct_decline === false &&
                  task.permissions.decline_block_reason && (
                    <div className="rounded-lg bg-[#F8FAFC] px-3 py-1.5 text-[11px] text-[#64748B]">
                      {task.permissions.decline_block_reason}
                    </div>
                  )}

                {taskDeclineOpenId === task.task_id &&
                  (task.permissions?.can_direct_decline ?? true) && (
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
                    />
                  )}

                {task.pending_diff.length > 0 && (
                  <div className="flex flex-wrap gap-2 rounded-lg bg-[#F4F7FA] px-3 py-2 text-[11px]">
                    <span className="font-medium text-[#475569]">
                      {t("workspace.inbox.pendingDiffLabel")}
                    </span>
                    {task.pending_diff.map((d, idx) => (
                      <span key={idx} className="text-[#64748B]">
                        <strong className="text-[#0F172A]">
                          {NEGOTIATION_FIELD_LABELS[d.field_name] || d.field_name}
                        </strong>
                        : {formatDiffValue(d.field_name, d.before, { membersMap })} →{" "}
                        <span className="font-medium text-[#3B5BDB]">
                          {formatDiffValue(d.field_name, d.after, { membersMap })}
                        </span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {slotRequests.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#475569]">
            <Clock className="h-4 w-4" />
            <span>{t("workspace.inbox.slotHeading", { count: slotRequests.length })}</span>
          </div>
          {slotRequests.map((task) => {
            const drafts = slotDrafts[task.task_id] || {};
            const requestedSlots = task.missing_slots.filter((s) => s.requested);
            return (
              <div
                key={task.task_id}
                className="flex flex-col gap-2.5 rounded-xl border border-[#E2E8F0] bg-white px-4 py-3"
              >
                <div className="flex items-center justify-between">
                  <div className="text-sm font-medium text-[#0F172A]">{task.title}</div>
                  <button
                    type="button"
                    onClick={() => openInspector(task.task_id)}
                    className="text-xs text-[#0E7490] hover:underline"
                  >
                    {t("workspace.inbox.viewDetails")}
                  </button>
                </div>
                <div className="flex flex-col gap-2">
                  {requestedSlots.map((slot) => (
                    <div key={slot.slot_id} className="flex items-center gap-2">
                      <span className="min-w-[84px] text-xs text-[#64748B]">{slot.label}</span>
                      <input
                        type="text"
                        value={drafts[slot.slot_id] || ""}
                        onChange={(e) =>
                          setSlotDrafts((prev) => ({
                            ...prev,
                            [task.task_id]: {
                              ...(prev[task.task_id] || {}),
                              [slot.slot_id]: e.target.value,
                            },
                          }))
                        }
                        placeholder={t("workspace.inbox.slotPlaceholder", { label: slot.label })}
                        className="flex-1 rounded-lg border border-[#E2E8F0] bg-[#F4F7FA] px-2.5 py-1 text-xs text-[#0F172A] outline-none focus:border-[#0E7490] focus:bg-white"
                      />
                      <button
                        type="button"
                        disabled={!drafts[slot.slot_id]?.trim()}
                        onClick={async () => {
                          const val = drafts[slot.slot_id]?.trim();
                          if (!val) return;
                          await onTaskAction(task, "fill_slot", {
                            slot_id: slot.slot_id,
                            value: val,
                          });
                        }}
                        className="rounded-lg bg-[#0F172A] px-3 py-1 text-xs font-medium text-white disabled:opacity-40"
                      >
                        {t("workspace.inbox.submit")}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}
