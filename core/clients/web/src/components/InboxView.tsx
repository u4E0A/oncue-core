import { useState } from "react";
import { Check } from "lucide-react";
import { useT } from "../i18n";
import type {
  MyInvitesResponse,
  RebalanceItem,
  RunRecord,
  Scope,
  ScopeMember,
  TaskAction,
  TaskCard,
  TaskNegotiationItem,
  TaskNegotiationLeaderDecision,
} from "../lib/types";
import { InboxConflictRebalanceSection } from "./inbox/InboxConflictRebalanceSection";
import { InboxNegotiationsSection } from "./inbox/InboxNegotiationsSection";
import { InboxPendingConfirmSection } from "./inbox/InboxPendingConfirmSection";

interface InboxViewProps {
  cancelledNotices: TaskCard[];
  conflicts: TaskCard[];
  pendingConfirm: TaskCard[];
  slotRequests: TaskCard[];
  myRebalances: RebalanceItem[];
  teamAApprovals: RebalanceItem[];
  taskNegotiations?: TaskNegotiationItem[];
  incomingInvites?: MyInvitesResponse;
  pendingRuns?: RunRecord[];
  scopesById: Record<string, Scope>;
  membersMap: Record<string, ScopeMember>;
  membersByScope: Record<string, ScopeMember[]>;
  currentUserId: string;
  onAcceptScopeInvite?: (inviteId: string) => Promise<void>;
  onDeclineScopeInvite?: (inviteId: string) => Promise<void>;
  onAcceptOrgInvite?: (inviteId: string) => Promise<void>;
  onDeclineOrgInvite?: (inviteId: string) => Promise<void>;
  onResumePendingRun?: (run: RunRecord) => void;
  onCancelPendingRun?: (runId: string) => Promise<void>;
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
      due_at?: string;
      duration_minutes?: number;
      time_mode?: "EXACT" | "FLEXIBLE" | "TBD";
      deliverable?: string;
      checklist?: string[];
    }
  ) => Promise<boolean | void> | void;
  onRebalanceDecide: (
    rebalanceId: string,
    payload: { decision: "defer" | "handoff" | "decline"; handoff_to_user_id?: string; reason?: string }
  ) => Promise<void>;
  onRebalanceTeamARespond: (rebalanceId: string, decision: "approve" | "reject") => Promise<void>;
  onRebalanceWithdraw: (rebalanceId: string) => Promise<void>;
}

export function InboxView({
  cancelledNotices,
  conflicts,
  pendingConfirm,
  slotRequests,
  myRebalances,
  teamAApprovals,
  taskNegotiations = [],
  incomingInvites,
  pendingRuns = [],
  scopesById,
  membersMap,
  membersByScope,
  currentUserId,
  onAcceptScopeInvite,
  onDeclineScopeInvite,
  onAcceptOrgInvite,
  onDeclineOrgInvite,
  onResumePendingRun,
  onCancelPendingRun,
  onTaskAction,
  onOpenNegotiate,
  onResolveNegotiation,
  onRebalanceDecide,
  onRebalanceTeamARespond,
  onRebalanceWithdraw,
}: InboxViewProps) {
  const { t } = useT();
  const [taskDeclineOpenId, setTaskDeclineOpenId] = useState<string | null>(null);
  const [taskDeclineReasons, setTaskDeclineReasons] = useState<Record<string, string>>({});

  const pendingScopeInvites = (incomingInvites?.scope_invites ?? []).filter(
    (i) => i.status === "pending"
  );
  const pendingOrgInvites = (incomingInvites?.org_invites ?? []).filter(
    (i) => i.status === "pending"
  );

  const totalCount =
    cancelledNotices.length +
    conflicts.length +
    pendingConfirm.length +
    slotRequests.length +
    myRebalances.length +
    teamAApprovals.length +
    taskNegotiations.length +
    pendingScopeInvites.length +
    pendingOrgInvites.length +
    pendingRuns.length;

  if (totalCount === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#E2E8F0] bg-white px-6 py-16 text-center">
        <div className="mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-[#ECFDF5] text-[#047857]">
          <Check className="h-5 w-5" />
        </div>
        <h3 className="text-sm font-semibold text-[#0F172A]">{t("workspace.inbox.emptyTitle")}</h3>
        <p className="mt-1 text-xs text-[#64748B]">{t("workspace.inbox.emptyDesc")}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {(pendingScopeInvites.length > 0 || pendingOrgInvites.length > 0) && (
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold text-[#0F172A]">{t("workspace.inbox.invitesHeading")}</h3>
          {pendingScopeInvites.map((inv) => (
            <div
              key={inv.invite_id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#CBD5E1] bg-white px-4 py-3 text-xs"
            >
              <div>
                <div className="font-medium text-[#0F172A]">
                  {t("workspace.inbox.scopeInviteTitle", {
                    inviter: inv.inviter_name,
                    scope: inv.scope_name,
                  })}
                </div>
                {inv.shadow_display_name && (
                  <div className="text-[11px] text-[#64748B]">
                    {inv.shadow_task_count && inv.shadow_task_count > 0
                      ? t("workspace.inbox.shadowClaimHintWithTasks", {
                          name: inv.shadow_display_name,
                          count: inv.shadow_task_count,
                        })
                      : t("workspace.inbox.shadowClaimHint", { name: inv.shadow_display_name })}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void onAcceptScopeInvite?.(inv.invite_id)}
                  className="rounded-lg bg-[#0E7490] px-2.5 py-1 text-[11px] font-medium text-white"
                >
                  {t("common.action.accept")}
                </button>
                <button
                  type="button"
                  onClick={() => void onDeclineScopeInvite?.(inv.invite_id)}
                  className="rounded-lg border border-[#CBD5E1] px-2.5 py-1 text-[11px] text-[#475569]"
                >
                  {t("common.action.decline")}
                </button>
              </div>
            </div>
          ))}
          {pendingOrgInvites.map((inv) => (
            <div
              key={inv.invite_id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#CBD5E1] bg-white px-4 py-3 text-xs"
            >
              <div className="font-medium text-[#0F172A]">
                {t("workspace.inbox.orgInviteTitle", {
                  inviter: inv.inviter_name || "",
                  org: inv.org_name || inv.org_id,
                  role: inv.role,
                })}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void onAcceptOrgInvite?.(inv.invite_id)}
                  className="rounded-lg bg-[#0E7490] px-2.5 py-1 text-[11px] font-medium text-white"
                >
                  {t("common.action.accept")}
                </button>
                <button
                  type="button"
                  onClick={() => void onDeclineOrgInvite?.(inv.invite_id)}
                  className="rounded-lg border border-[#CBD5E1] px-2.5 py-1 text-[11px] text-[#475569]"
                >
                  {t("common.action.decline")}
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      {pendingRuns.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold text-[#0F172A]">{t("workspace.inbox.pendingRunsHeading")}</h3>
          {pendingRuns.map((run) => (
            <div
              key={run.run_id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#A5F3FC] bg-[#ECFEFF]/55 px-4 py-3 text-xs"
            >
              <div>
                <div className="font-medium text-[#0F172A]">
                  {run.graph_name} · {run.scope_id || ""}
                  {run.initiator_bot_kind && (
                    <span className="ml-2 rounded bg-[#0E7490]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#0E7490]">
                      Bot ({run.initiator_bot_kind})
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-[#475569]">{t("workspace.inbox.pendingRunHint")}</div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onResumePendingRun?.(run)}
                  className="rounded-lg bg-[#0E7490] px-2.5 py-1 text-[11px] font-medium text-white"
                >
                  {t("workspace.inbox.reviewDraftBtn")}
                </button>
                <button
                  type="button"
                  onClick={() => void onCancelPendingRun?.(run.run_id)}
                  className="rounded-lg border border-[#FECACA] px-2.5 py-1 text-[11px] text-[#DC2626]"
                >
                  {t("common.action.cancel")}
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      <InboxNegotiationsSection
        taskNegotiations={taskNegotiations}
        scopesById={scopesById}
        membersByScope={membersByScope}
        onResolveNegotiation={onResolveNegotiation}
      />

      <InboxConflictRebalanceSection
        cancelledNotices={cancelledNotices}
        conflicts={conflicts}
        myRebalances={myRebalances}
        scopesById={scopesById}
        membersByScope={membersByScope}
        currentUserId={currentUserId}
        taskDeclineOpenId={taskDeclineOpenId}
        setTaskDeclineOpenId={setTaskDeclineOpenId}
        taskDeclineReasons={taskDeclineReasons}
        setTaskDeclineReasons={setTaskDeclineReasons}
        onTaskAction={onTaskAction}
        onOpenNegotiate={onOpenNegotiate}
        onRebalanceDecide={onRebalanceDecide}
        onRebalanceWithdraw={onRebalanceWithdraw}
      />

      <InboxPendingConfirmSection
        pendingConfirm={pendingConfirm}
        slotRequests={slotRequests}
        teamAApprovals={teamAApprovals}
        scopesById={scopesById}
        membersMap={membersMap}
        currentUserId={currentUserId}
        taskDeclineOpenId={taskDeclineOpenId}
        setTaskDeclineOpenId={setTaskDeclineOpenId}
        taskDeclineReasons={taskDeclineReasons}
        setTaskDeclineReasons={setTaskDeclineReasons}
        onTaskAction={onTaskAction}
        onOpenNegotiate={onOpenNegotiate}
        onRebalanceTeamARespond={onRebalanceTeamARespond}
      />
    </div>
  );
}
