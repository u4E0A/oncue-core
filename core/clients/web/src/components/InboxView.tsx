import { useState } from "react";
import { motion } from "motion/react";
import {
  AlertTriangle,
  Ban,
  Check,
  Clock,
  MessageSquare,
  ShieldCheck,
  Undo2,
  UserCheck,
  XCircle,
} from "lucide-react";
import { formatShortDateTime } from "../lib/dateUtils";
import { formatDiffValue } from "../lib/format";
import { SPRING_SNAPPY } from "../lib/motion";
import {
  QUICK_DECLINE_REASONS,
  type RebalanceItem,
  type Scope,
  type ScopeMember,
  type TaskAction,
  type TaskCard,
  type TaskNegotiationItem,
  type TaskNegotiationLeaderDecision,
} from "../lib/types";
import { CueSelect } from "./ui/CueSelect";
import { useUIStore } from "../store/uiStore";

interface InboxViewProps {
  cancelledNotices: TaskCard[];
  conflicts: TaskCard[];
  pendingConfirm: TaskCard[];
  slotRequests: TaskCard[];
  myRebalances: RebalanceItem[];
  teamAApprovals: RebalanceItem[];
  taskNegotiations?: TaskNegotiationItem[];
  scopesById: Record<string, Scope>;
  membersMap: Record<string, ScopeMember>;
  membersByScope: Record<string, ScopeMember[]>;
  currentUserId: string;
  onTaskAction: (
    task: TaskCard,
    action: TaskAction,
    payload?: Record<string, unknown>
  ) => Promise<boolean | void> | void;
  onOpenNegotiate?: (task: TaskCard) => void;
  onResolveNegotiation?: (
    taskId: string,
    negotiationId: string,
    payload: {
      decision: TaskNegotiationLeaderDecision;
      reply?: string;
      assignee_id?: string;
    }
  ) => Promise<boolean | void> | void;
  onRebalanceDecide: (
    rebalanceId: string,
    payload: { decision: "defer" | "handoff" | "decline"; handoff_to_user_id?: string; reason?: string }
  ) => Promise<void>;
  onRebalanceTeamARespond: (rebalanceId: string, decision: "approve" | "reject") => Promise<void>;
  onRebalanceWithdraw: (rebalanceId: string) => Promise<void>;
}

const FIELD_LABEL: Record<string, string> = {
  title: "任务名称",
  due_at: "交付时间",
  duration_minutes: "预计耗时",
  deliverable: "交付物",
  checklist: "执行步骤",
  assignee_id: "负责人",
};

export function InboxView({
  cancelledNotices,
  conflicts,
  pendingConfirm,
  slotRequests,
  myRebalances,
  teamAApprovals,
  taskNegotiations = [],
  scopesById,
  membersMap,
  membersByScope,
  currentUserId,
  onTaskAction,
  onOpenNegotiate,
  onResolveNegotiation,
  onRebalanceDecide,
  onRebalanceTeamARespond,
  onRebalanceWithdraw,
}: InboxViewProps) {
  const { openInspector } = useUIStore();
  const [slotDrafts, setSlotDrafts] = useState<Record<string, Record<string, string>>>({});
  const [handoffTargets, setHandoffTargets] = useState<Record<string, string>>({});
  const [declineReasons, setDeclineReasons] = useState<Record<string, string>>({});
  const [taskDeclineOpenId, setTaskDeclineOpenId] = useState<string | null>(null);
  const [taskDeclineReasons, setTaskDeclineReasons] = useState<Record<string, string>>({});
  const [negReplies, setNegReplies] = useState<Record<string, string>>({});
  const [negReassignTargets, setNegReassignTargets] = useState<Record<string, string>>({});
  const [expandedNegRaw, setExpandedNegRaw] = useState<Record<string, boolean>>({});
  const [confirmCancelNegId, setConfirmCancelNegId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const totalCount =
    cancelledNotices.length +
    conflicts.length +
    pendingConfirm.length +
    slotRequests.length +
    myRebalances.length +
    teamAApprovals.length +
    taskNegotiations.length;

  const getMemberName = (uid: string) =>
    uid === currentUserId ? "我" : membersMap[uid]?.display_name || uid;

  if (totalCount === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#E2E8F0] bg-white px-6 py-16 text-center">
        <div className="mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-[#ECFDF5] text-[#047857]">
          <Check className="h-5 w-5" />
        </div>
        <h3 className="text-sm font-semibold text-[#0F172A]">暂无待处理事项</h3>
        <p className="mt-1 text-xs text-[#64748B]">所有待确认与协作请求均已处理</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {/* 0. 下级拒绝与自然语言协商待决策卡片 */}
      {taskNegotiations.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#0E7490]">
            <MessageSquare className="h-4 w-4" />
            <span>协商与拒绝（{taskNegotiations.length}）</span>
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
            const ch = neg.proposed_changes;
            const hasImpactWarning =
              neg.impact_summary?.has_hard_conflict || neg.impact_summary?.causes_cascade;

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
                        {isDecline ? "已拒绝 · 待重新指派" : "协商调整"}
                      </span>
                      <span className="text-[11px] text-[#64748B]">
                        {scope?.name || "工作区"} · 来自 {neg.initiator_name || neg.initiator_id}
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
                    查看任务
                  </button>
                </div>

                {(ch.due_at ||
                  ch.duration_minutes ||
                  ch.deliverable ||
                  ch.suggested_assignee_id ||
                  (ch.checklist && ch.checklist.length > 0)) && (
                  <div className="mt-2.5 flex flex-wrap gap-1.5 text-[11px]">
                    {ch.due_at && (
                      <span className="font-mono-num rounded bg-[#F1F5F9] px-2 py-0.5 text-[#0F172A]">
                        建议时间：{formatShortDateTime(ch.due_at)}
                      </span>
                    )}
                    {ch.duration_minutes && (
                      <span className="font-mono-num rounded bg-[#F1F5F9] px-2 py-0.5 text-[#0F172A]">
                        时长：{ch.duration_minutes} 分钟
                      </span>
                    )}
                    {ch.deliverable && (
                      <span className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[#0F172A]">
                        交付物：{ch.deliverable}
                      </span>
                    )}
                    {ch.suggested_assignee_id && (
                      <span className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[#0F172A]">
                        建议转派：
                        {ch.suggested_assignee_id === "UNASSIGNED"
                          ? "转为待指派"
                          : neg.suggested_assignee_name || "协作者"}
                      </span>
                    )}
                    {ch.checklist?.map((step, stepIdx) => (
                      <span key={stepIdx} className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[#334155]">
                        步骤 {stepIdx + 1}：{step}
                      </span>
                    ))}
                  </div>
                )}

                {hasImpactWarning && (
                  <div className="mt-2 rounded-lg bg-[#FEF2F2] px-3 py-1.5 text-[11px] text-[#991B1B]">
                    {neg.impact_summary.has_hard_conflict && "目标时段与已锁定日程冲突。"}
                    {neg.impact_summary.causes_cascade &&
                      `可能影响后续任务（${(neg.impact_summary.downstream_titles || []).join("、") || "将顺延排期"}）。`}
                  </div>
                )}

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
                      {expandedNegRaw[neg.negotiation_id] ? "收起对方原话" : "展开对方原话"}
                    </button>
                    {expandedNegRaw[neg.negotiation_id] && (
                      <blockquote className="mt-1 rounded-lg border-l-2 border-[#0E7490] bg-[#F8FAFC] px-3 py-1.5 text-[11px] text-[#475569]">
                        {neg.raw_message}
                      </blockquote>
                    )}
                  </div>
                )}

                {onResolveNegotiation && (
                  <div className="mt-3 flex flex-col gap-2 border-t border-[#E2E8F0] pt-3 text-xs">
                    <input
                      type="text"
                      value={negReplies[neg.negotiation_id] || ""}
                      onChange={(e) =>
                        setNegReplies((p) => ({ ...p, [neg.negotiation_id]: e.target.value }))
                      }
                      placeholder="补充说明（选填）"
                      className="cue-field w-full rounded-lg px-2.5 py-1.5 text-xs"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      {!isDecline && (
                        <>
                          <button
                            type="button"
                            disabled={busyId === neg.negotiation_id}
                            onClick={async () => {
                              setBusyId(neg.negotiation_id);
                              try {
                                await onResolveNegotiation(neg.task_id, neg.negotiation_id, {
                                  decision: "accept",
                                  reply: negReplies[neg.negotiation_id] || undefined,
                                });
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white hover:bg-[#1E293B] disabled:opacity-45"
                          >
                            采纳建议
                          </button>
                          <button
                            type="button"
                            disabled={busyId === neg.negotiation_id}
                            onClick={async () => {
                              setBusyId(neg.negotiation_id);
                              try {
                                await onResolveNegotiation(neg.task_id, neg.negotiation_id, {
                                  decision: "reject",
                                  reply: negReplies[neg.negotiation_id] || undefined,
                                });
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[#475569] hover:border-[#BE123C] hover:text-[#BE123C]"
                          >
                            维持原安排
                          </button>
                        </>
                      )}

                      {scopeMembers.length > 0 && (
                        <div className="flex items-center gap-1.5">
                          <CueSelect
                            ariaLabel="选择改派成员"
                            size="sm"
                            value={selectedReassign}
                            onValueChange={(v) =>
                              setNegReassignTargets((p) => ({ ...p, [neg.negotiation_id]: v }))
                            }
                            options={scopeMembers.map((m) => ({
                              value: m.user_id,
                              label: m.display_name,
                              avatarText: m.display_name.slice(0, 1),
                            }))}
                          />
                          <button
                            type="button"
                            disabled={!selectedReassign || busyId === neg.negotiation_id}
                            onClick={async () => {
                              setBusyId(neg.negotiation_id);
                              try {
                                await onResolveNegotiation(neg.task_id, neg.negotiation_id, {
                                  decision: "reassign",
                                  assignee_id: selectedReassign,
                                  reply: negReplies[neg.negotiation_id] || undefined,
                                });
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="rounded-lg bg-[#0E7490] px-2.5 py-1.5 font-medium text-white hover:bg-[#155E75] disabled:opacity-45"
                          >
                            确认改派
                          </button>
                        </div>
                      )}

                      {isDecline && (
                        <button
                          type="button"
                          disabled={busyId === neg.negotiation_id}
                          onClick={async () => {
                            setBusyId(neg.negotiation_id);
                            try {
                              await onResolveNegotiation(neg.task_id, neg.negotiation_id, {
                                decision: "release_unassigned",
                                reply: negReplies[neg.negotiation_id] || undefined,
                              });
                            } finally {
                              setBusyId(null);
                            }
                          }}
                          className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[#475569] hover:border-[#0F172A]"
                        >
                          转为待指派
                        </button>
                      )}

                      {confirmCancelNegId === neg.negotiation_id ? (
                        <div className="ml-auto flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busyId === neg.negotiation_id}
                            onClick={async () => {
                              setBusyId(neg.negotiation_id);
                              try {
                                const res = await onResolveNegotiation(
                                  neg.task_id,
                                  neg.negotiation_id,
                                  {
                                    decision: "cancel_task",
                                    reply: negReplies[neg.negotiation_id] || undefined,
                                  }
                                );
                                if (res !== false) setConfirmCancelNegId(null);
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="rounded-lg bg-[#DC2626] px-2.5 py-1.5 font-medium text-white hover:bg-[#B91C1C] disabled:opacity-45"
                          >
                            确认取消
                          </button>
                          <button
                            type="button"
                            disabled={busyId === neg.negotiation_id}
                            onClick={() => setConfirmCancelNegId(null)}
                            className="rounded-lg px-2 py-1.5 text-[#64748B] hover:bg-[#F1F5F9]"
                          >
                            暂不
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={busyId === neg.negotiation_id}
                          onClick={() => setConfirmCancelNegId(neg.negotiation_id)}
                          className="ml-auto rounded-lg border border-[#FECACA] bg-white px-2.5 py-1.5 text-[#DC2626] hover:bg-[#FEF2F2] disabled:opacity-45"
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
        </section>
      )}

      {/* 1. 重要取消通知 */}
      {cancelledNotices.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#B91C1C]">
            <XCircle className="h-4 w-4" />
            <span>任务取消通知（{cancelledNotices.length}）</span>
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
                    ? "前置任务已取消，请知晓后移出或查看详情"
                    : "该任务已取消，请知晓后移出"}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => openInspector(task.task_id)}
                  className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs text-[#475569]"
                >
                  查看详情
                </button>
                <button
                  type="button"
                  onClick={() => void onTaskAction(task, "ack_cancel")}
                  className="rounded-lg bg-[#DC2626] px-3 py-1 text-xs font-medium text-white hover:bg-red-700"
                >
                  知晓并移出
                </button>
              </div>
            </motion.div>
          ))}
        </section>
      )}

      {/* 2. 跨团队顺延协调 & 排期冲突 */}
      {(myRebalances.length > 0 || conflicts.length > 0) && (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#B45309]">
            <AlertTriangle className="h-4 w-4" />
            <span>冲突与协调（{myRebalances.length + conflicts.length}）</span>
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
                        排期调整协调
                      </span>
                      <span className="font-mono-num text-[11px] text-[#64748B]">
                        第 {rb.attempt_count} 轮
                      </span>
                    </div>
                    <h4 className="mt-1.5 text-sm font-semibold text-[#0F172A]">
                      {rb.team_b_title || "跨组临时协作事项"}
                    </h4>
                    <p className="mt-1 text-xs text-[#475569]">
                      建议受影响原任务 <span className="font-medium">{rb.team_a_task_title}</span>{" "}
                      顺延至{" "}
                      <span className="font-mono-num font-medium text-[#0F172A]">
                        {formatShortDateTime(rb.proposed_new_start_at)}
                      </span>
                      （{rb.slack_summary}）
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#E2E8F0] bg-white px-2.5 py-0.5 text-[11px] text-[#475569]">
                    <ShieldCheck className="h-3.5 w-3.5 text-[#10B981]" />
                    仅交换空闲时段，对方不可见你的原任务详情
                  </span>
                </div>

                {rb.last_rejection_reason && (
                  <div className="mt-2 rounded-lg bg-white/80 px-3 py-1.5 text-xs text-[#B45309]">
                    发起方反馈：{rb.last_rejection_reason}
                  </div>
                )}

                {awaitingTeamA ? (
                  <div className="mt-3 flex items-center justify-between border-t border-[#FDE68A]/70 pt-2.5">
                    <span className="text-xs text-[#64748B]">
                      已提出顺延建议，等待发起团队确认…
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
                      撤回决定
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
                      顺延并待确认
                    </button>

                    {candidates.length > 0 && (
                      <div className="flex items-center gap-1.5">
                        <CueSelect
                          ariaLabel="选择转交同事"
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
                          转交同事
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
                      placeholder="说明原因（选填）"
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
                      无法调整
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
                        排期冲突
                      </span>
                      <span className="text-[11px] text-[#64748B]">{scope?.name}</span>
                    </div>
                    <div className="mt-1 text-sm font-medium text-[#0F172A]">{task.title}</div>
                    <div className="mt-0.5 font-mono-num text-xs text-[#64748B]">
                      {formatShortDateTime(task.due_at)} · {task.duration_minutes} 分钟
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
                        协商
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
                        拒绝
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
                          不可拒绝
                        </button>
                      )
                    )}
                    <button
                      type="button"
                      onClick={() => openInspector(task.task_id)}
                      className="rounded-lg bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1E293B]"
                    >
                      查看并改期
                    </button>
                  </div>
                </div>
                {taskDeclineOpenId === task.task_id && canDecline && (
                  <div className="flex flex-col gap-2 rounded-lg bg-[#FFF1F2]/70 px-3 py-2 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-medium text-[#9F1239]">快捷原因：</span>
                      {QUICK_DECLINE_REASONS.map((preset) => {
                        const selected = (taskDeclineReasons[task.task_id] || "") === preset;
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() =>
                              setTaskDeclineReasons((p) => ({
                                ...p,
                                [task.task_id]: preset,
                              }))
                            }
                            className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                              selected
                                ? "border-[#BE123C] bg-[#FFE4E6] font-medium text-[#9F1239]"
                                : "border-[#FECACA] bg-white text-[#9F1239]/85 hover:bg-[#FFE4E6]/60"
                            }`}
                          >
                            {preset}
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={taskDeclineReasons[task.task_id] || ""}
                        onChange={(e) =>
                          setTaskDeclineReasons((p) => ({ ...p, [task.task_id]: e.target.value }))
                        }
                        placeholder="拒绝原因（选填）"
                        className="cue-field min-w-[160px] flex-1 rounded-lg px-2.5 py-1 text-xs"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          await onTaskAction(task, "decline", {
                            reason: taskDeclineReasons[task.task_id] || "",
                          });
                          setTaskDeclineOpenId(null);
                        }}
                        className="rounded-lg bg-[#BE123C] px-3 py-1 font-medium text-white hover:bg-[#9F1239]"
                      >
                        确认拒绝
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {/* 3. 待确认任务 & Team A 审批 */}
      {(teamAApprovals.length > 0 || pendingConfirm.length > 0) && (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#3B5BDB]">
            <UserCheck className="h-4 w-4" />
            <span>待确认事项（{teamAApprovals.length + pendingConfirm.length}）</span>
          </div>

          {teamAApprovals.map((rb) => (
            <div
              key={rb.rebalance_id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#C7D2FE] bg-[#EEF2FF]/50 px-4 py-3"
            >
              <div>
                <span className="rounded bg-[#EEF2FF] px-1.5 py-0.5 text-[11px] font-medium text-[#3B5BDB]">
                  顺延申请
                </span>
                <div className="mt-1 text-sm font-medium text-[#0F172A]">
                  {rb.team_a_task_title || "关联任务"} → 申请改为{" "}
                  <span className="font-mono-num">
                    {formatShortDateTime(rb.proposed_new_start_at)}
                  </span>
                </div>
                <div className="mt-0.5 text-xs text-[#475569]">
                  {rb.sanitized_reason || "协调成员存在高优先级日程冲突"}（{rb.slack_summary}）
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void onRebalanceTeamARespond(rb.rebalance_id, "reject")}
                  className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs text-[#475569] hover:text-[#BE123C]"
                >
                  拒绝顺延
                </button>
                <button
                  type="button"
                  onClick={() => void onRebalanceTeamARespond(rb.rebalance_id, "approve")}
                  className="rounded-lg bg-[#3B5BDB] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#364FC7]"
                >
                  同意新时间
                </button>
              </div>
            </div>
          ))}

          {pendingConfirm.map((task) => {
            const scope = scopesById[task.scope_id];
            const isIncomingHandoff = task.pending_handoff_to === currentUserId;
            const hasPendingDiff = Boolean(task.pending_diff && task.pending_diff.length > 0);
            const acceptLabel = isIncomingHandoff
              ? "接受转派"
              : hasPendingDiff
                ? "确认变更"
                : "接受";
            return (
              <div
                key={task.task_id}
                className="flex flex-col gap-2 rounded-xl border border-[#E2E8F0] bg-white px-4 py-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-medium text-[#3B5BDB]">
                        {scope?.name || "工作区"}
                      </span>
                      <span className="text-[11px] text-[#64748B]">
                        {isIncomingHandoff
                          ? `转派自 ${getMemberName(task.assignee_id)}`
                          : `负责人：${getMemberName(task.assignee_id)}`}
                      </span>
                      {!isIncomingHandoff && task.creator_id && task.creator_id !== currentUserId && (
                        <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] text-[#475569]">
                          由 {getMemberName(task.creator_id)} 指派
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
                      {formatShortDateTime(task.due_at)} · {task.duration_minutes} 分钟
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openInspector(task.task_id)}
                      className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs text-[#475569] hover:bg-[#F1F5F9]"
                    >
                      查看详情
                    </button>
                    {(task.permissions?.can_negotiate ?? task.creator_id !== currentUserId) &&
                      onOpenNegotiate && (
                        <button
                          type="button"
                          onClick={() => onOpenNegotiate(task)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#A5F3FC] bg-[#ECFEFF] px-2.5 py-1 text-xs font-medium text-[#0E7490] hover:bg-[#CFFAFE]"
                        >
                          <MessageSquare className="h-3 w-3" />
                          协商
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
                        拒绝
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
                          不可拒绝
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
                    <div className="flex flex-col gap-2 rounded-lg bg-[#FFF1F2]/75 px-3 py-2 text-xs">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-medium text-[#9F1239]">快捷原因：</span>
                        {QUICK_DECLINE_REASONS.map((preset) => {
                          const selected = (taskDeclineReasons[task.task_id] || "") === preset;
                          return (
                            <button
                              key={preset}
                              type="button"
                              onClick={() =>
                                setTaskDeclineReasons((p) => ({
                                  ...p,
                                  [task.task_id]: preset,
                                }))
                              }
                              className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                                selected
                                  ? "border-[#BE123C] bg-[#FFE4E6] font-medium text-[#9F1239]"
                                  : "border-[#FECACA] bg-white text-[#9F1239]/85 hover:bg-[#FFE4E6]/60"
                              }`}
                            >
                              {preset}
                            </button>
                          );
                        })}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={taskDeclineReasons[task.task_id] || ""}
                          onChange={(e) =>
                            setTaskDeclineReasons((p) => ({
                              ...p,
                              [task.task_id]: e.target.value,
                            }))
                          }
                          placeholder="拒绝原因（选填）"
                          className="cue-field min-w-[180px] flex-1 rounded-lg px-2.5 py-1 text-xs"
                        />
                        <button
                          type="button"
                          onClick={async () => {
                            await onTaskAction(task, "decline", {
                              reason: taskDeclineReasons[task.task_id] || "",
                            });
                            setTaskDeclineOpenId(null);
                          }}
                          className="rounded-lg bg-[#BE123C] px-3 py-1 font-medium text-white hover:bg-[#9F1239]"
                        >
                          确认拒绝
                        </button>
                      </div>
                    </div>
                  )}

                {task.pending_diff.length > 0 && (
                  <div className="flex flex-wrap gap-2 rounded-lg bg-[#F4F7FA] px-3 py-2 text-[11px]">
                    <span className="font-medium text-[#475569]">本次变更对比：</span>
                    {task.pending_diff.map((d, idx) => (
                      <span key={idx} className="text-[#64748B]">
                        <strong className="text-[#0F172A]">
                          {FIELD_LABEL[d.field_name] || d.field_name}
                        </strong>
                        ：{formatDiffValue(d.field_name, d.before, { membersMap })} →{" "}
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

      {/* 4. 待补全字段请求 */}
      {slotRequests.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#475569]">
            <Clock className="h-4 w-4" />
            <span>待补充信息（{slotRequests.length}）</span>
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
                    查看详情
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
                        placeholder={`请输入${slot.label}`}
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
                        提交
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
}
