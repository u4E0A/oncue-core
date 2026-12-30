import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion, MotionConfig } from "motion/react";
import { useShallow } from "zustand/react/shallow";
import { resetClientSessionState } from "./lib/sessionReset";
import { api, ApiProblemError, formatFriendlyError, setStoredToken } from "./lib/api";
import { projectTaskToDaySegments } from "./lib/dateUtils";
import { FADE_QUICK } from "./lib/motion";
import { useRealtimeEvents, type SseStatus } from "./lib/sse";
import { initTheme } from "./lib/theme";
import { isServerVersionUnsupported } from "./lib/versionGate";
import type { Capabilities, DraftProposal, InvitePreview, LiveStageInfo, TaskCard, User } from "./lib/types";
import { useInitialUrlEffects } from "./hooks/useInitialUrlEffects";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { useTodayDateKey } from "./hooks/useMinuteClock";
import { useWorkspaceActions } from "./hooks/useWorkspaceActions";
import { useWorkspaceQueries } from "./hooks/useWorkspaceQueries";
import { useWorkspaceUrlSync } from "./hooks/useWorkspaceUrlSync";
import { useUIStore } from "./store/uiStore";
import { AppShell } from "./components/AppShell";
import { AuthScreen } from "./components/AuthScreen";
import { Composer } from "./components/Composer";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { FlexibleBacklogDock } from "./components/FlexibleBacklogDock";
import { ReviewPanel } from "./components/ReviewPanel";
import { TimelineView } from "./components/TimelineView";
import { ToastStack } from "./components/ToastStack";
import { InviteAcceptDialog } from "./components/workspace/InviteAcceptDialog";
import { WorkspaceToolbar } from "./components/workspace/WorkspaceToolbar";

import { ensureOptionalNamespace, syncLocaleFromUserPreference, useT } from "./i18n";

const LazyAdminConsole = lazy(() =>
  Promise.all([
    ensureOptionalNamespace("admin"),
    import("./components/AdminConsole"),
  ]).then(([, m]) => ({ default: m.AdminConsole }))
);
const LazyCommandPalette = lazy(() =>
  import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette }))
);
const LazyFactsView = lazy(() =>
  import("./components/FactsView").then((m) => ({ default: m.FactsView }))
);
const LazyOrganizationsView = lazy(() =>
  import("./components/OrganizationsView").then((m) => ({ default: m.OrganizationsView }))
);
const LazyInboxView = lazy(() =>
  import("./components/InboxView").then((m) => ({ default: m.InboxView }))
);
const LazyInspectorDrawer = lazy(() =>
  import("./components/InspectorDrawer").then((m) => ({ default: m.InspectorDrawer }))
);
const LazySettingsDialog = lazy(() =>
  import("./components/SettingsDialog").then((m) => ({ default: m.SettingsDialog }))
);
const LazyShortcutsModal = lazy(() =>
  import("./components/ShortcutsModal").then((m) => ({ default: m.ShortcutsModal }))
);
const LazyStagingModal = lazy(() =>
  import("./components/StagingModal").then((m) => ({ default: m.StagingModal }))
);
const LazyTaskNegotiateDialog = lazy(() =>
  import("./components/TaskNegotiateDialog").then((m) => ({
    default: m.TaskNegotiateDialog,
  }))
);
const LazyRebalanceInitiateDialog = lazy(() =>
  import("./components/RebalanceInitiateDialog").then((m) => ({
    default: m.RebalanceInitiateDialog,
  }))
);
const LazyStatusBoardView = lazy(() =>
  import("./components/StatusBoardView").then((m) => ({ default: m.StatusBoardView }))
);
const LazyWeekGridView = lazy(() =>
  import("./components/WeekGridView").then((m) => ({ default: m.WeekGridView }))
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: (count, err) => {
        if (
          err instanceof ApiProblemError &&
          (err.status === 401 || err.status === 403 || err.status === 404)
        ) {
          return false;
        }
        return count < 1;
      },
    },
  },
});

interface RealtimeStateProp {
  reconnecting: boolean;
  sseStatus: SseStatus;
  sseNotice: string | null;
  liveStage: LiveStageInfo | null;
  reconnectNow: () => void;
}

interface AuthenticatedWorkspaceProps {
  user: User;
  capabilities: Capabilities | undefined;
  pathname: string;
  onNavigate: (nextPath: string) => void;
  pendingInvite: { code: string; preview: InvitePreview } | null;
  acceptingInvite: boolean;
  onClearPendingInvite: () => void;
  onSetAcceptingInvite: (val: boolean) => void;
  realtime: RealtimeStateProp;
}

function AuthenticatedWorkspace({
  user,
  capabilities,
  pathname,
  onNavigate,
  pendingInvite,
  acceptingInvite,
  onClearPendingInvite,
  onSetAcceptingInvite,
  realtime,
}: AuthenticatedWorkspaceProps) {
  const { t, tPlural } = useT();
  const qc = useQueryClient();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [negotiateTask, setNegotiateTask] = useState<TaskCard | null>(null);
  const [rebalanceOpen, setRebalanceOpen] = useState(false);
  const todayKey = useTodayDateKey();

  const {
    activeNav,
    setActiveNav,
    calMode,
    setCalMode,
    scopeFilter,
    setScopeFilter,
    hideWaiting,
    toggleHideWaiting,
    showCompletedBoard,
    toggleShowCompletedBoard,
    teamMemberFilter,
    setTeamMemberFilter,
    inspectedTaskId,
    openInspector,
    closeInspector,
    activeRun,
    setActiveRun,
    commandOpen,
    setCommandOpen,
    shortcutsOpen,
    setShortcutsOpen,
    settingsOpen,
    openSettings,
    closeSettings,
    setComposerDraft,
    setHighlightedFactId,
    pushToast,
  } = useUIStore(
    useShallow((s) => ({
      activeNav: s.activeNav,
      setActiveNav: s.setActiveNav,
      calMode: s.calMode,
      setCalMode: s.setCalMode,
      scopeFilter: s.scopeFilter,
      setScopeFilter: s.setScopeFilter,
      hideWaiting: s.hideWaiting,
      toggleHideWaiting: s.toggleHideWaiting,
      showCompletedBoard: s.showCompletedBoard,
      toggleShowCompletedBoard: s.toggleShowCompletedBoard,
      teamMemberFilter: s.teamMemberFilter,
      setTeamMemberFilter: s.setTeamMemberFilter,
      inspectedTaskId: s.inspectedTaskId,
      openInspector: s.openInspector,
      closeInspector: s.closeInspector,
      activeRun: s.activeRun,
      setActiveRun: s.setActiveRun,
      commandOpen: s.commandOpen,
      setCommandOpen: s.setCommandOpen,
      shortcutsOpen: s.shortcutsOpen,
      setShortcutsOpen: s.setShortcutsOpen,
      settingsOpen: s.settingsOpen,
      openSettings: s.openSettings,
      closeSettings: s.closeSettings,
      setComposerDraft: s.setComposerDraft,
      setHighlightedFactId: s.setHighlightedFactId,
      pushToast: s.pushToast,
    }))
  );

  const { reconnecting, sseStatus, sseNotice, liveStage, reconnectNow } = realtime;

  const {
    scopes,
    scopesById,
    membersByScope,
    membersMap,
    scheduledTasks,
    inboxData,
    inboxCount,
    facts,
    allTasksById,
    rawViewTasks,
    visibleViewTasks,
    visibleFlexTasks,
    boardTasks,
    orderedTaskIds,
    activeTeamScopeId,
    activeTeamMembers,
    scopeScheduleItems,
    activeViewQuery,
    isMainLoading,
    isMainError,
  } = useWorkspaceQueries({
    authenticated: true,
    activeNav,
    calMode,
    scopeFilter,
    hideWaiting,
    teamMemberFilter,
  });

  useEffect(() => {
    const personalId =
      scopes.find((s) => s.effective_tier === "PERSONAL")?.scope_id ?? null;
    useUIStore.getState().setPersonalScopeId(personalId);
  }, [scopes]);

  const myInvitesQuery = useQuery({
    queryKey: ["my-invites"],
    queryFn: api.getMyInvites,
  });
  const pendingRunsQuery = useQuery({
    queryKey: ["pending-runs"],
    queryFn: () => api.listRuns("WAITING_HUMAN"),
  });
  const incomingInvites = myInvitesQuery.data;
  const pendingRuns = pendingRunsQuery.data?.items ?? [];
  const extraInboxCount =
    (incomingInvites?.scope_invites.filter((i) => i.status === "pending").length ?? 0) +
    (incomingInvites?.org_invites.filter((i) => i.status === "pending").length ?? 0) +
    pendingRuns.length;
  const totalInboxCount = inboxCount + extraInboxCount;

  const {
    invalidateAll,
    handleApiError,
    handleTaskAction,
    handleResolveNegotiation,
    handlePatchTask,
    handleReschedule,
    handleMoveToFlexible,
    handleBatchMigrateOverdue,
  } = useWorkspaceActions({ qc, capabilities, rawViewTasks });

  useKeyboardShortcuts({
    onFocusComposer: () => textareaRef.current?.focus(),
    onToggleLock: (tid) => {
      const t = allTasksById[tid];
      if (
        t &&
        (t.assignee_id === user.user_id || t.scope_id.startsWith("personal/")) &&
        (t.state === "PENDING_CONFIRM" || t.state === "WAITING" || t.state === "READY")
      ) {
        void handleTaskAction(t, "toggle_rigidity");
      }
    },
    orderedTaskIds,
    enabled: Boolean(
      pathname !== "/admin" &&
        pathname !== "/verify-email" &&
        !negotiateTask &&
        !activeRun
    ),
  });

  const inspectedTaskQuery = useQuery({
    queryKey: ["task", inspectedTaskId],
    queryFn: () => api.getTask(inspectedTaskId!),
    enabled: Boolean(inspectedTaskId) && !allTasksById[inspectedTaskId!],
    retry: false,
  });

  useEffect(() => {
    if (!inspectedTaskId || !inspectedTaskQuery.isError) return;
    pushToast({
      message: formatFriendlyError(
        inspectedTaskQuery.error,
        t("workspace.taskLoadFailed")
      ),
      tone: "warn",
    });
    closeInspector();
  }, [
    inspectedTaskId,
    inspectedTaskQuery.isError,
    inspectedTaskQuery.error,
    pushToast,
    closeInspector,
  ]);

  const inspectedTask = inspectedTaskId
    ? allTasksById[inspectedTaskId] || inspectedTaskQuery.data?.task || null
    : null;
  const inspectedScope = inspectedTask ? scopesById[inspectedTask.scope_id] : undefined;
  const inspectedScopeMembersQuery = useQuery({
    queryKey: ["scope-members", inspectedTask?.scope_id],
    queryFn: () => api.listMembers(inspectedTask!.scope_id),
    enabled: Boolean(inspectedTask?.scope_id) && !membersByScope[inspectedTask!.scope_id],
  });
  const inspectedMembers = inspectedTask
    ? membersByScope[inspectedTask.scope_id] || inspectedScopeMembersQuery.data?.items || []
    : [];
  const inspectedScopeTasks = inspectedTask
    ? Object.values(allTasksById).filter((t) => t.scope_id === inspectedTask.scope_id)
    : [];

  const showCalendarToolbar = activeNav === "me" || !!activeTeamScopeId;
  const todayCount = visibleViewTasks.filter(
    (t) =>
      t.due_at &&
      t.time_mode === "EXACT" &&
      projectTaskToDaySegments(t).some((s) => s.dayKey === todayKey)
  ).length;
  const readyCount = visibleViewTasks.filter((t) => t.state === "READY").length;
  const headerSummary =
    activeNav === "me"
      ? t("workspace.summary.me", { today: todayCount, ready: readyCount })
      : activeNav === "inbox"
        ? totalInboxCount > 0
          ? t("workspace.summary.inboxCount", { count: totalInboxCount })
          : t("workspace.summary.inboxEmpty")
        : activeNav === "facts"
          ? tPlural("workspace.summary.facts", facts.length)
          : activeNav === "orgs"
            ? t("workspace.nav.orgs")
            : t("workspace.summary.team", {
              members: activeTeamMembers.length,
              tasks: visibleViewTasks.length,
            });

  const adminAction =
    user.is_instance_admin && capabilities?.admin_enabled !== false
      ? () => onNavigate("/admin")
      : undefined;

  return (
    <>
      <AppShell
        user={user}
        scopes={scopes}
        myScheduledCount={scheduledTasks.filter((t) => t.state !== "DONE").length}
        inboxCount={totalInboxCount}
        factsCount={facts.length}
        reconnecting={reconnecting}
        sseStatus={sseStatus}
        sseNotice={sseNotice}
        onReconnect={reconnectNow}
        siteName={capabilities?.site?.site_name}
        announcementBanner={capabilities?.site?.announcement_banner}
        headerSummary={headerSummary}
        billingEnabled={Boolean(capabilities?.commercial?.billing_enabled)}
        onLogout={async () => {
          await api.logout().catch(() => {});
          setStoredToken(null);
          resetClientSessionState(qc);
          if (typeof window !== "undefined" && window.location.pathname === "/") {
            window.history.replaceState({}, "", "/");
          }
          void qc.invalidateQueries({ queryKey: ["me"] });
        }}
        onOpenAdmin={adminAction}
        onCreateScope={async (name) => {
          try {
            const res = await api.createScope({ name });
            invalidateAll();
            setActiveNav(`team:${res.scope.scope_id}`);
            pushToast({ message: t("workspace.scopeCreated", { name: res.scope.name }), tone: "success" });
          } catch (err) {
            handleApiError(err);
          }
        }}
      >
        <div className="flex flex-col gap-5">
          {activeNav !== "facts" && activeNav !== "orgs" && (
            <Composer
              scopes={scopes}
              membersByScope={membersByScope}
              capabilities={capabilities}
              currentUserId={user.user_id}
              isInstanceAdmin={Boolean(user.is_instance_admin)}
              onOpenAdmin={adminAction}
              liveStage={liveStage}
              textareaRef={textareaRef}
              onCreatedTask={invalidateAll}
              onRunStarted={(run) => {
                setActiveRun(run);
                if (run.status === "COMPLETED") {
                  invalidateAll();
                  setActiveRun(null);
                }
              }}
            />
          )}

          {activeRun &&
            activeRun.status === "WAITING_HUMAN" &&
            activeRun.interrupt_payload?.kind !== "staging_inbox" && (
              <ReviewPanel
                run={activeRun}
                capabilities={capabilities}
                members={
                  (activeRun.scope_id && membersByScope[activeRun.scope_id]) ||
                  Object.values(membersMap)
                }
                onConfirm={async (drafts: DraftProposal[], approvedFacts) => {
                  try {
                    await api.resumeRun(
                      activeRun.run_id,
                      {
                        approved_tasks: drafts,
                        ...(approvedFacts && approvedFacts.length > 0
                          ? { approved_facts: approvedFacts }
                          : {}),
                      },
                      activeRun.draft_hash
                    );
                    setActiveRun(null);
                    setComposerDraft("");
                    invalidateAll();
                    pushToast({
                      message:
                        approvedFacts && approvedFacts.length > 0
                          ? t("workspace.tasksAndFactsCreated", {
                              tasks: drafts.length,
                              facts: approvedFacts.length,
                            })
                          : t("workspace.tasksCreated", { count: drafts.length }),
                      tone: "success",
                    });
                  } catch (err) {
                    handleApiError(err);
                  }
                }}
                onCancel={async () => {
                  await api.cancelRun(activeRun.run_id).catch(() => {});
                  setActiveRun(null);
                }}
              />
            )}

          {showCalendarToolbar && (
            <WorkspaceToolbar
              activeNav={activeNav}
              activeTeamScopeId={activeTeamScopeId}
              calMode={calMode}
              onSelectCalMode={setCalMode}
              scopes={scopes}
              scopeFilter={scopeFilter}
              onSelectScopeFilter={setScopeFilter}
              activeTeamMembers={activeTeamMembers}
              scopeScheduleItems={scopeScheduleItems}
              currentUserId={user.user_id}
              teamMemberFilter={teamMemberFilter}
              onSelectTeamMember={setTeamMemberFilter}
              onOpenInviteSettings={() => openSettings("scopes")}
              onOpenRebalance={() => setRebalanceOpen(true)}
              showCompletedBoard={showCompletedBoard}
              onToggleShowCompletedBoard={toggleShowCompletedBoard}
              hideWaiting={hideWaiting}
              onToggleHideWaiting={toggleHideWaiting}
            />
          )}

          {isMainLoading ? (
            <div className="flex flex-col gap-3" aria-busy="true">
              {[0, 1, 2].map((idx) => (
                <div
                  key={idx}
                  className="flex items-center gap-4 rounded-xl border border-[#E2E8F0] bg-white p-4"
                >
                  <div className="hidden h-8 w-20 animate-pulse rounded-md bg-[#F1F5F9] sm:block" />
                  <div className="flex flex-1 flex-col gap-2">
                    <div className="h-3 w-24 animate-pulse rounded bg-[#F1F5F9]" />
                    <div className="h-4 w-56 animate-pulse rounded bg-[#E2E8F0]" />
                  </div>
                  <div className="h-7 w-14 animate-pulse rounded-lg bg-[#F1F5F9]" />
                </div>
              ))}
            </div>
          ) : isMainError ? (
            <div
              role="alert"
              className="flex flex-col items-center gap-3 rounded-2xl border border-[#FECACA] bg-[#FEF2F2]/60 p-6 text-center"
            >
              <div className="text-sm font-semibold text-[#991B1B]">{t("workspace.loadFailedTitle")}</div>
              <p className="text-xs text-[#B91C1C]">
                {formatFriendlyError(activeViewQuery.error, t("workspace.loadFailedDesc"))}
              </p>
              <button
                type="button"
                onClick={() => void activeViewQuery.refetch()}
                className="rounded-lg bg-[#0F172A] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#1E293B]"
              >
                {t("workspace.loadFailedRetry")}
              </button>
            </div>
          ) : (
            <ErrorBoundary key={`eb:${activeNav}:${showCalendarToolbar ? calMode : ""}`}>
              <motion.div
                key={`${activeNav}:${showCalendarToolbar ? calMode : ""}`}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={FADE_QUICK}
              >
                {activeNav === "inbox" ? (
                  inboxData ? (
                    <Suspense
                      fallback={
                        <div className="py-10 text-center text-xs text-[#64748B]">{t("workspace.loadingModule")}</div>
                      }
                    >
                      <LazyInboxView
                        cancelledNotices={inboxData.cancelled_notices}
                        conflicts={inboxData.conflicts}
                        pendingConfirm={inboxData.pending_confirm}
                        slotRequests={inboxData.slot_requests}
                        myRebalances={inboxData.my_rebalances}
                        teamAApprovals={inboxData.team_a_approvals}
                        taskNegotiations={inboxData.task_negotiations || []}
                        incomingInvites={incomingInvites}
                        pendingRuns={pendingRuns}
                        scopesById={scopesById}
                        membersMap={membersMap}
                        membersByScope={membersByScope}
                        currentUserId={user.user_id}
                        onAcceptScopeInvite={async (inviteId) => {
                          try {
                            await api.acceptTargetedInvite(inviteId);
                            void qc.invalidateQueries({ queryKey: ["my-invites"] });
                            invalidateAll();
                            pushToast({ message: t("workspace.inbox.inviteAccepted"), tone: "success" });
                          } catch (err) {
                            handleApiError(err);
                          }
                        }}
                        onDeclineScopeInvite={async (inviteId) => {
                          try {
                            await api.declineTargetedInvite(inviteId);
                            void qc.invalidateQueries({ queryKey: ["my-invites"] });
                            pushToast({ message: t("workspace.inbox.inviteDeclined"), tone: "info" });
                          } catch (err) {
                            handleApiError(err);
                          }
                        }}
                        onAcceptOrgInvite={async (inviteId) => {
                          try {
                            await api.acceptOrgInvite(inviteId);
                            void qc.invalidateQueries({ queryKey: ["my-invites"] });
                            void qc.invalidateQueries({ queryKey: ["organizations"] });
                            invalidateAll();
                            pushToast({ message: t("workspace.inbox.inviteAccepted"), tone: "success" });
                          } catch (err) {
                            handleApiError(err);
                          }
                        }}
                        onDeclineOrgInvite={async (inviteId) => {
                          try {
                            await api.declineOrgInvite(inviteId);
                            void qc.invalidateQueries({ queryKey: ["my-invites"] });
                            pushToast({ message: t("workspace.inbox.inviteDeclined"), tone: "info" });
                          } catch (err) {
                            handleApiError(err);
                          }
                        }}
                        onResumePendingRun={(run) => {
                          setActiveRun(run);
                        }}
                        onCancelPendingRun={async (runId) => {
                          try {
                            await api.cancelRun(runId);
                            void qc.invalidateQueries({ queryKey: ["pending-runs"] });
                            pushToast({ message: t("workspace.inbox.runCancelled"), tone: "info" });
                          } catch (err) {
                            handleApiError(err);
                          }
                        }}
                        onTaskAction={handleTaskAction}
                        onOpenNegotiate={(t) => setNegotiateTask(t)}
                        onResolveNegotiation={handleResolveNegotiation}
                        onRebalanceDecide={async (id, payload) => {
                          try {
                            await api.rebalanceDecide(id, payload);
                            invalidateAll();
                            pushToast({ message: t("workspace.rebalanceSubmitted"), tone: "success" });
                          } catch (err) {
                            handleApiError(err);
                          }
                        }}
                        onRebalanceTeamARespond={async (id, decision) => {
                          try {
                            await api.rebalanceTeamARespond(id, decision);
                            invalidateAll();
                            pushToast({
                              message:
                                decision === "approve"
                                  ? t("workspace.rebalanceApproved")
                                  : t("workspace.rebalanceRejected"),
                              tone: "info",
                            });
                          } catch (err) {
                            handleApiError(err);
                          }
                        }}
                        onRebalanceWithdraw={async (id) => {
                          try {
                            await api.rebalanceWithdraw(id);
                            invalidateAll();
                            pushToast({ message: t("workspace.rebalanceWithdrawn"), tone: "info" });
                          } catch (err) {
                            handleApiError(err);
                          }
                        }}
                      />
                    </Suspense>
                  ) : null
                ) : activeNav === "orgs" ? (
                  <Suspense
                    fallback={
                      <div className="py-10 text-center text-xs text-[#64748B]">{t("workspace.loadingModule")}</div>
                    }
                  >
                    <LazyOrganizationsView
                      currentUserId={user.user_id}
                      scopes={scopes}
                      membersByScope={membersByScope}
                      onRefreshWorkspace={invalidateAll}
                      onOpenScope={(sid) => setActiveNav(`team:${sid}`)}
                    />
                  </Suspense>
                ) : activeNav === "facts" ? (
                  <Suspense
                    fallback={
                      <div className="py-10 text-center text-xs text-[#64748B]">{t("workspace.loadingModule")}</div>
                    }
                  >
                    <LazyFactsView
                      facts={facts}
                      scopes={scopes}
                      onCreateFact={async (scopeId, payload) => {
                        try {
                          await api.createFact(scopeId, payload);
                          invalidateAll();
                          pushToast({ message: t("workspace.factCreated"), tone: "success" });
                          return true;
                        } catch (err) {
                          handleApiError(err);
                          return false;
                        }
                      }}
                      onUpdateFact={async (factId, payload, expectedVersion) => {
                        try {
                          const res = await api.updateFact(factId, payload, expectedVersion);
                          invalidateAll();
                          pushToast({
                            message:
                              payload.update_mode === "semantic_definition"
                                ? tPlural("workspace.factSemanticUpdated", res.affected_task_ids.length)
                                : t("workspace.factValueSynced"),
                            tone: "success",
                          });
                          return true;
                        } catch (err) {
                          handleApiError(err);
                          return false;
                        }
                      }}
                    />
                  </Suspense>
                ) : calMode === "timeline" ? (
                  <TimelineView
                    tasks={visibleViewTasks}
                    flexTasks={visibleFlexTasks}
                    allTasksById={allTasksById}
                    scopesById={scopesById}
                    membersMap={membersMap}
                    currentUserId={user.user_id}
                    showAssignee={!!activeTeamScopeId}
                    onAction={handleTaskAction}
                    onQuickReschedule={handleReschedule}
                    onMoveToFlexible={handleMoveToFlexible}
                    onBatchMigrateOverdue={handleBatchMigrateOverdue}
                  />
                ) : calMode === "week" ? (
                  <div className="flex flex-col gap-5">
                    <FlexibleBacklogDock
                      tasks={visibleFlexTasks}
                      occupiedTasks={visibleViewTasks}
                      scopesById={scopesById}
                      membersMap={membersMap}
                      currentUserId={user.user_id}
                      showAssignee={!!activeTeamScopeId}
                      onAction={handleTaskAction}
                      onQuickReschedule={handleReschedule}
                      onOpenInspector={openInspector}
                    />
                    <Suspense
                      fallback={
                        <div className="py-10 text-center text-xs text-[#64748B]">{t("workspace.loadingModule")}</div>
                      }
                    >
                      <LazyWeekGridView
                        tasks={visibleViewTasks}
                        scopesById={scopesById}
                        membersMap={membersMap}
                        currentUserId={user.user_id}
                        showAssignee={!!activeTeamScopeId}
                        llmConfigured={!!capabilities?.llm_configured}
                        onReschedule={handleReschedule}
                      />
                    </Suspense>
                  </div>
                ) : (
                  <Suspense
                    fallback={
                      <div className="py-10 text-center text-xs text-[#64748B]">{t("workspace.loadingModule")}</div>
                    }
                  >
                    <LazyStatusBoardView
                      tasks={boardTasks}
                      scopesById={scopesById}
                      membersMap={membersMap}
                      currentUserId={user.user_id}
                      showAssignee={!!activeTeamScopeId}
                      onAction={handleTaskAction}
                    />
                  </Suspense>
                )}
              </motion.div>
            </ErrorBoundary>
          )}
        </div>
      </AppShell>

      {activeRun &&
        activeRun.status === "WAITING_HUMAN" &&
        activeRun.interrupt_payload?.kind === "staging_inbox" && (
          <Suspense fallback={null}>
            <LazyStagingModal
              run={activeRun}
              membersMap={Object.fromEntries(
                ((activeRun.scope_id ? membersByScope[activeRun.scope_id] : undefined) ?? []).map(
                  (m) => [m.user_id, m]
                )
              )}
              onCommit={async (payload) => {
                try {
                  await api.resumeRun(activeRun.run_id, payload, activeRun.draft_hash);
                  setActiveRun(null);
                  setComposerDraft("");
                  invalidateAll();
                  pushToast({
                    message: t("workspace.tasksAndFactsImported", {
                      tasks: payload.approved_tasks.length,
                      facts: payload.approved_facts.length,
                    }),
                    tone: "success",
                  });
                } catch (err) {
                  handleApiError(err);
                }
              }}
              onCancel={async () => {
                await api.cancelRun(activeRun.run_id).catch(() => {});
                setActiveRun(null);
              }}
            />
          </Suspense>
        )}

      {(inspectedTask || (inspectedTaskId && inspectedTaskQuery.isLoading)) && (
        <Suspense fallback={null}>
          <LazyInspectorDrawer
            task={inspectedTask}
            loading={Boolean(inspectedTaskId && !inspectedTask && inspectedTaskQuery.isLoading)}
            scope={inspectedScope}
            members={inspectedMembers}
            scopeTasks={inspectedScopeTasks}
            currentUserId={user.user_id}
            capabilities={capabilities}
            publicBaseUrl={capabilities?.site?.public_base_url}
            onPatchTask={handlePatchTask}
            onAction={handleTaskAction}
            onOpenNegotiate={(t) => setNegotiateTask(t)}
            onResolveNegotiation={handleResolveNegotiation}
            onAckFact={async (taskId, factId) => {
              try {
                await api.ackFactSemantic(taskId, factId);
                invalidateAll();
                pushToast({ message: t("workspace.factAcked"), tone: "success" });
              } catch (err) {
                handleApiError(err);
              }
            }}
          />
        </Suspense>
      )}

      {negotiateTask && (
        <Suspense fallback={null}>
          <LazyTaskNegotiateDialog
            open={!!negotiateTask}
            onOpenChange={(v) => {
              if (!v) setNegotiateTask(null);
            }}
            task={negotiateTask}
            members={membersByScope[negotiateTask.scope_id] || []}
            llmConfigured={!!capabilities?.llm_configured}
            onSubmitted={() => {
              invalidateAll();
            }}
          />
        </Suspense>
      )}

      {rebalanceOpen && activeTeamScopeId && (
        <Suspense fallback={null}>
          <LazyRebalanceInitiateDialog
            open={rebalanceOpen}
            onOpenChange={setRebalanceOpen}
            scopeId={activeTeamScopeId}
            scopeName={scopesById[activeTeamScopeId]?.name || activeTeamScopeId}
            members={activeTeamMembers}
            currentUserId={user.user_id}
            onCreated={invalidateAll}
          />
        </Suspense>
      )}

      {commandOpen && (
        <Suspense fallback={null}>
          <LazyCommandPalette
            open={commandOpen}
            onOpenChange={setCommandOpen}
            scopes={scopes}
            onSelectNav={setActiveNav}
            onSelectPersonalScope={(sid) => useUIStore.getState().selectPersonalScope(sid)}
            onSelectCalMode={setCalMode}
            onFocusComposer={() => textareaRef.current?.focus()}
            onOpenInspector={openInspector}
            onOpenSettings={openSettings}
            onSelectMember={(scopeId, userId) => {
              setActiveNav(`team:${scopeId}`);
              setTeamMemberFilter(userId);
            }}
            onSelectFact={(factId) => {
              setHighlightedFactId(factId);
              setActiveNav("facts");
            }}
          />
        </Suspense>
      )}

      {shortcutsOpen && (
        <Suspense fallback={null}>
          <LazyShortcutsModal open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
        </Suspense>
      )}

      {settingsOpen && (
        <Suspense fallback={null}>
          <LazySettingsDialog
            open={settingsOpen}
            onOpenChange={(v) => {
              if (!v) closeSettings();
            }}
            user={user}
            scopes={scopes}
            membersByScope={membersByScope}
            capabilities={capabilities}
            onChanged={invalidateAll}
            onOpenAdmin={adminAction}
          />
        </Suspense>
      )}

      <InviteAcceptDialog
        pendingInvite={pendingInvite}
        acceptingInvite={acceptingInvite}
        onDismiss={onClearPendingInvite}
        onAccept={async (code) => {
          onSetAcceptingInvite(true);
          try {
            const res = await api.acceptInvite(code);
            pushToast({
              message: tPlural("workspace.inviteJoined", res.reclaimed_tasks),
              tone: "success",
            });
            onClearPendingInvite();
            invalidateAll();
            setActiveNav(`team:${res.scope_id}`);
          } catch (err) {
            handleApiError(err);
          } finally {
            onSetAcceptingInvite(false);
          }
        }}
      />
    </>
  );
}

function AppGate() {
  const { t } = useT();
  const qc = useQueryClient();
  const pushToast = useUIStore((s) => s.pushToast);

  useEffect(() => initTheme(), []);

  const capQuery = useQuery({
    queryKey: ["capabilities"],
    queryFn: api.capabilities,
  });

  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: api.me,
  });

  const authenticated = meQuery.isSuccess;
  const user = meQuery.data?.user;
  const capabilities = capQuery.data;
  const realtime = useRealtimeEvents(user?.user_id);

  useEffect(() => {
    if (user?.preferences?.locale) {
      void syncLocaleFromUserPreference(user.preferences.locale);
    }
  }, [user?.preferences?.locale]);

  const personalScopeId = useUIStore((s) => s.personalScopeId);
  const { pathname, setPathname, navigateTo } = useWorkspaceUrlSync({
    authenticated,
    siteName: capabilities?.site?.site_name,
    personalScopeId,
  });

  const {
    initialVerifyToken,
    setInitialVerifyToken,
    initialResetToken,
    setInitialResetToken,
    pendingInvite,
    setPendingInvite,
    acceptingInvite,
    setAcceptingInvite,
  } = useInitialUrlEffects({
    qc,
    authenticated,
    pathname,
    setPathname,
    billingEnabled: Boolean(capabilities?.commercial?.billing_enabled),
    pushToast,
  });

  useEffect(() => {
    if (meQuery.error instanceof ApiProblemError && meQuery.error.status === 401) {
      setStoredToken(null);
    }
  }, [meQuery.error]);

  let content: ReactNode;
  if (pathname === "/admin") {
    content = (
      <Suspense
        fallback={
          <div className="flex min-h-screen items-center justify-center bg-[#F8FAFC] text-xs text-[#64748B]">
            {t("workspace.loadingAdmin")}
          </div>
        }
      >
        <LazyAdminConsole
          user={user ?? null}
          userLoading={capQuery.isLoading || (meQuery.isLoading && !meQuery.error)}
          adminEnabled={capabilities?.admin_enabled !== false}
          onSettingsUpdated={() => {
            void qc.invalidateQueries({ queryKey: ["capabilities"] });
            useUIStore.getState().bumpBillingSync();
          }}
          onBackWorkspace={() => navigateTo("/")}
          onGoLogin={() => navigateTo("/")}
        />
      </Suspense>
    );
  } else if (capQuery.isLoading || (meQuery.isLoading && !meQuery.error)) {
    content = (
      <div className="flex min-h-screen items-center justify-center bg-[#F8FAFC] text-xs text-[#64748B]">
        {t("workspace.loading")}
      </div>
    );
  } else if (isServerVersionUnsupported(capabilities?.server_version)) {
    content = (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F8FAFC] px-6 text-center text-xs text-[#475569]">
        <div className="text-base font-semibold text-[#0F172A]">
          {t("workspace.upgradeRequired.title")}
        </div>
        <p className="max-w-md leading-relaxed">
          {t("workspace.upgradeRequired.desc", {
            version: capabilities?.server_version || "unknown",
          })}
        </p>
        <button
          type="button"
          onClick={() => void qc.invalidateQueries({ queryKey: ["capabilities"] })}
          className="rounded-lg bg-[#0F172A] px-3.5 py-1.5 font-medium text-white hover:bg-[#1E293B]"
        >
          {t("workspace.offlineRetry")}
        </button>
      </div>
    );
  } else if (
    pathname === "/reset-password" ||
    (pathname === "/verify-email" && (!authenticated || !initialVerifyToken.trim())) ||
    (meQuery.error instanceof ApiProblemError && meQuery.error.status === 401)
  ) {
    content = (
      <AuthScreen
        initialized={capabilities?.initialized ?? true}
        capabilities={capabilities}
        initialVerifyToken={initialVerifyToken}
        initialResetToken={initialResetToken}
        onVerifyHandled={() => {
          setInitialVerifyToken("");
          if (authenticated) void qc.invalidateQueries({ queryKey: ["me"] });
          if (typeof window !== "undefined" && window.location.pathname === "/verify-email") {
            window.history.replaceState({}, "", "/");
            setPathname("/");
          }
        }}
        onResetHandled={() => {
          setInitialResetToken("");
          setStoredToken(null);
          void qc.invalidateQueries({ queryKey: ["me"] });
          if (typeof window !== "undefined" && window.location.pathname === "/reset-password") {
            window.history.replaceState({}, "", "/");
            setPathname("/");
          }
        }}
        onAuthenticated={() => {
          resetClientSessionState(qc);
          navigateTo("/");
          void qc.invalidateQueries();
        }}
      />
    );
  } else if (!user) {
    content = (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F8FAFC] text-xs text-[#64748B]">
        <p>{t("workspace.offlineTitle")}</p>
        <button
          type="button"
          onClick={() => void qc.invalidateQueries()}
          className="rounded-lg bg-[#0F172A] px-3 py-1.5 text-white hover:bg-[#1E293B]"
        >
          {t("workspace.offlineRetry")}
        </button>
      </div>
    );
  } else {
    content = (
      <AuthenticatedWorkspace
        user={user}
        capabilities={capabilities}
        pathname={pathname}
        onNavigate={navigateTo}
        pendingInvite={pendingInvite}
        acceptingInvite={acceptingInvite}
        onClearPendingInvite={() => setPendingInvite(null)}
        onSetAcceptingInvite={setAcceptingInvite}
        realtime={realtime}
      />
    );
  }

  return (
    <>
      {content}
      <ToastStack />
    </>
  );
}

export function App() {
  const { t } = useT();
  return (
    <MotionConfig reducedMotion="user">
      <ErrorBoundary fallbackTitle={t("workspace.boundaryTitle")}>
        <QueryClientProvider client={queryClient}>
          <AppGate />
        </QueryClientProvider>
      </ErrorBoundary>
    </MotionConfig>
  );
}

export default App;
