import { useState } from "react";
import { Check } from "lucide-react";
import { useT } from "../i18n";
import type {
  RebalanceItem,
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
  const { t } = useT();
  const [taskDeclineOpenId, setTaskDeclineOpenId] = useState<string | null>(null);
  const [taskDeclineReasons, setTaskDeclineReasons] = useState<Record<string, string>>({});

  const totalCount =
    cancelledNotices.length +
    conflicts.length +
    pendingConfirm.length +
    slotRequests.length +
    myRebalances.length +
    teamAApprovals.length +
    taskNegotiations.length;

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
