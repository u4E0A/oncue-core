import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { CalMode, NavTarget, Scope, ScopeMember, TaskCard } from "../lib/types";

interface UseWorkspaceQueriesOptions {
  authenticated: boolean;
  activeNav: NavTarget;
  calMode: CalMode;
  scopeFilter: string;
  hideWaiting: boolean;
  teamMemberFilter: string;
}

export function useWorkspaceQueries({
  authenticated,
  activeNav,
  calMode,
  scopeFilter,
  hideWaiting,
  teamMemberFilter,
}: UseWorkspaceQueriesOptions) {
  const scopesQuery = useQuery({
    queryKey: ["scopes"],
    queryFn: api.listScopes,
    enabled: authenticated,
  });
  const scopes = scopesQuery.data?.items || [];

  const membersByScopeQuery = useQuery({
    queryKey: ["members-all", scopes.map((s) => s.scope_id).join(",")],
    enabled: authenticated && scopes.length > 0,
    queryFn: async () => {
      const entries = await Promise.all(
        scopes.map(async (s) => {
          try {
            const res = await api.listMembers(s.scope_id);
            return [s.scope_id, res.items] as const;
          } catch {
            return [s.scope_id, [] as ScopeMember[]] as const;
          }
        })
      );
      return Object.fromEntries(entries) as Record<string, ScopeMember[]>;
    },
  });
  const membersByScope = membersByScopeQuery.data || {};

  const myScheduleQuery = useQuery({
    queryKey: ["my-schedule"],
    queryFn: () => api.mySchedule(true),
    enabled: authenticated,
  });

  const myInboxQuery = useQuery({
    queryKey: ["my-inbox"],
    queryFn: api.myInbox,
    enabled: authenticated,
  });

  const myFactsQuery = useQuery({
    queryKey: ["my-facts"],
    queryFn: api.myFacts,
    enabled: authenticated,
  });

  const activeTeamScopeId = activeNav.startsWith("team:") ? activeNav.slice(5) : null;
  const scopeScheduleQuery = useQuery({
    queryKey: ["scope-schedule", activeTeamScopeId],
    queryFn: () => api.scopeSchedule(activeTeamScopeId!, true),
    enabled: authenticated && !!activeTeamScopeId,
  });

  const scopesById = useMemo(() => {
    const map: Record<string, Scope> = {};
    for (const s of scopes) map[s.scope_id] = s;
    return map;
  }, [scopes]);

  const membersMap = useMemo(() => {
    const map: Record<string, ScopeMember> = {};
    for (const list of Object.values(membersByScope)) {
      for (const m of list) {
        map[m.user_id] = m;
      }
    }
    return map;
  }, [membersByScope]);

  const scheduledTasks = myScheduleQuery.data?.scheduled_tasks || [];
  const flexTasks = myScheduleQuery.data?.flex_tasks || [];
  const inboxData = myInboxQuery.data;
  const inboxCount = inboxData
    ? inboxData.cancelled_notices.length +
      inboxData.conflicts.length +
      inboxData.pending_confirm.length +
      inboxData.slot_requests.length +
      inboxData.my_rebalances.filter((r) => r.status === "PENDING_USER").length +
      inboxData.team_a_approvals.length +
      (inboxData.task_negotiations?.length ?? 0)
    : 0;
  const facts = myFactsQuery.data?.items || [];

  const allTasksById = useMemo(() => {
    const m: Record<string, TaskCard> = {};
    const add = (list?: TaskCard[]) => {
      if (!list) return;
      for (const t of list) m[t.task_id] = t;
    };
    add(scheduledTasks);
    add(flexTasks);
    add(scopeScheduleQuery.data?.items);
    if (inboxData) {
      add(inboxData.cancelled_notices);
      add(inboxData.conflicts);
      add(inboxData.pending_confirm);
      add(inboxData.slot_requests);
    }
    return m;
  }, [scheduledTasks, flexTasks, scopeScheduleQuery.data?.items, inboxData]);

  const rawViewTasks = useMemo(() => {
    if (activeTeamScopeId) {
      return (scopeScheduleQuery.data?.items || []).filter((t) =>
        teamMemberFilter === "ALL" ? true : t.assignee_id === teamMemberFilter
      );
    }
    return scheduledTasks.filter((t) =>
      scopeFilter === "ALL" ? true : t.scope_id === scopeFilter
    );
  }, [activeTeamScopeId, scopeScheduleQuery.data?.items, teamMemberFilter, scheduledTasks, scopeFilter]);

  const visibleViewTasks = useMemo(() => {
    return rawViewTasks.filter((t) => {
      if (hideWaiting && t.state !== "READY") return false;
      if (calMode !== "board" && t.state === "DONE") return false;
      if (calMode !== "board" && activeTeamScopeId && t.time_mode === "FLEXIBLE") return false;
      if (t.state === "CANCELLED_NOTICE") return false;
      return true;
    });
  }, [rawViewTasks, hideWaiting, calMode, activeTeamScopeId]);

  const visibleFlexTasks = useMemo(() => {
    const base = activeTeamScopeId
      ? rawViewTasks.filter((t) => t.time_mode === "FLEXIBLE")
      : flexTasks.filter((t) => (scopeFilter !== "ALL" ? t.scope_id === scopeFilter : true));
    return base.filter((t) => {
      if (hideWaiting && t.state !== "READY") return false;
      return (calMode === "board" || t.state !== "DONE") && t.state !== "CANCELLED_NOTICE";
    });
  }, [activeTeamScopeId, rawViewTasks, flexTasks, scopeFilter, hideWaiting, calMode]);

  const boardTasks = useMemo(() => {
    if (activeTeamScopeId) return visibleViewTasks;
    const seen = new Set(visibleViewTasks.map((t) => t.task_id));
    const extraFlex = visibleFlexTasks.filter((t) => !seen.has(t.task_id));
    return [...visibleViewTasks, ...extraFlex];
  }, [activeTeamScopeId, visibleViewTasks, visibleFlexTasks]);

  const orderedTaskIds = useMemo(
    () => visibleViewTasks.map((t) => t.task_id),
    [visibleViewTasks]
  );

  const activeTeamMembers = activeTeamScopeId ? membersByScope[activeTeamScopeId] || [] : [];
  const activeViewQuery =
    activeNav === "me"
      ? myScheduleQuery
      : activeNav === "inbox"
        ? myInboxQuery
        : activeNav === "facts"
          ? myFactsQuery
          : scopeScheduleQuery;

  return {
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
    scopeScheduleItems: scopeScheduleQuery.data?.items || [],
    activeViewQuery,
    isMainLoading: activeViewQuery.isLoading,
    isMainError: activeViewQuery.isError,
  };
}
