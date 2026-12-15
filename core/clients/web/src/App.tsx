import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion, MotionConfig } from "motion/react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown } from "lucide-react";
import { clearInMemoryAdminToken } from "./lib/adminApi";
import {
  api,
  ApiProblemError,
  formatFriendlyError,
  setStoredToken,
  setUnauthorizedHandler,
} from "./lib/api";
import { planSlotsAfterNow, toLocalDateKey } from "./lib/dateUtils";
import { FADE_QUICK, SPRING_SNAPPY } from "./lib/motion";
import { useRealtimeEvents } from "./lib/sse";
import { initTheme } from "./lib/theme";
import { buildWorkspaceSearch, parseWorkspaceUrl } from "./lib/urlState";
import type {
  DraftProposal,
  InvitePreview,
  NavTarget,
  Scope,
  ScopeMember,
  TaskAction,
  TaskCard,
  TaskNegotiationLeaderDecision,
} from "./lib/types";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { useUIStore } from "./store/uiStore";
import { AppShell } from "./components/AppShell";
import { AuthScreen } from "./components/AuthScreen";
import { Composer } from "./components/Composer";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { FlexibleBacklogDock } from "./components/FlexibleBacklogDock";
import { MemberFilterBar } from "./components/MemberFilterBar";
import { ReviewPanel } from "./components/ReviewPanel";
import { TimelineView } from "./components/TimelineView";
import { ToastStack } from "./components/ToastStack";

const LazyAdminConsole = lazy(() =>
  import("./components/AdminConsole").then((m) => ({ default: m.AdminConsole }))
);
const LazyCommandPalette = lazy(() =>
  import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette }))
);
const LazyFactsView = lazy(() =>
  import("./components/FactsView").then((m) => ({ default: m.FactsView }))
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
        if (err instanceof ApiProblemError && (err.status === 401 || err.status === 403 || err.status === 404)) {
          return false;
        }
        return count < 1;
      },
    },
  },
});

function Workspace() {
  const qc = useQueryClient();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [pathname, setPathname] = useState<string>(() =>
    typeof window !== "undefined" ? window.location.pathname : "/"
  );
  const [negotiateTask, setNegotiateTask] = useState<TaskCard | null>(null);
  const [initialVerifyToken, setInitialVerifyToken] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    const params = new URLSearchParams(window.location.search);
    return window.location.pathname === "/verify-email"
      ? params.get("token") || ""
      : params.get("verify_token") || "";
  });
  const [initialResetToken, setInitialResetToken] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    const params = new URLSearchParams(window.location.search);
    return window.location.pathname === "/reset-password"
      ? params.get("token") || ""
      : params.get("reset_token") || "";
  });
  const [pendingInvite, setPendingInvite] = useState<{
    code: string;
    preview: InvitePreview;
  } | null>(null);
  const [acceptingInvite, setAcceptingInvite] = useState(false);
  const handledInviteCodeRef = useRef<string | null>(null);
  const overflowScopesOpenState = useState(false);
  const overflowScopesOpen = overflowScopesOpenState[0];
  const setOverflowScopesOpen = overflowScopesOpenState[1];
  const lastUnauthorizedAtRef = useRef(0);
  const [todayKey, setTodayKey] = useState(() => toLocalDateKey(new Date()));
  const pendingInitialUrlRef = useRef(
    typeof window !== "undefined" && window.location.pathname === "/"
      ? parseWorkspaceUrl(window.location.search)
      : null
  );
  const applyingPopStateRef = useRef(false);

  const navigateTo = (nextPath: string) => {
    if (typeof window !== "undefined" && window.location.pathname !== nextPath) {
      window.history.pushState({}, "", nextPath);
    }
    setPathname(nextPath);
  };
  const {
    activeNav,
    setActiveNav,
    calMode,
    setCalMode,
    weekOffset,
    setWeekOffset,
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
  } = useUIStore();

  const prevNavForUrlRef = useRef<NavTarget>(activeNav);
  const prevTaskForUrlRef = useRef<string | null>(inspectedTaskId);

  useEffect(() => {
    const cleanupTheme = initTheme();
    const initialUrl = pendingInitialUrlRef.current;
    if (initialUrl) {
      if (initialUrl.nav) setActiveNav(initialUrl.nav);
      if (initialUrl.view) setCalMode(initialUrl.view);
      if (initialUrl.week !== undefined) setWeekOffset(initialUrl.week);
      if (initialUrl.task) openInspector(initialUrl.task);
      prevNavForUrlRef.current = initialUrl.nav || activeNav;
      prevTaskForUrlRef.current = initialUrl.task ?? inspectedTaskId;
      pendingInitialUrlRef.current = null;
    }
    const onPopState = () => {
      const nextPath = window.location.pathname;
      setPathname(nextPath);
      if (nextPath === "/") {
        applyingPopStateRef.current = true;
        const parsed = parseWorkspaceUrl(window.location.search);
        setActiveNav(parsed.nav || "me");
        setCalMode(parsed.view || "timeline");
        setWeekOffset(parsed.week ?? 0);
        if (parsed.task) openInspector(parsed.task);
        else closeInspector();
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => {
      cleanupTheme();
      window.removeEventListener("popstate", onPopState);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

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

  // Sync workspace view state to URL query parameters for shareable deep links & refresh persistence
  useEffect(() => {
    if (!authenticated || pathname !== "/" || typeof window === "undefined") return;
    if (pendingInitialUrlRef.current !== null) return;
    const nextSearch = buildWorkspaceSearch(
      { activeNav, calMode, weekOffset, inspectedTaskId },
      window.location.search
    );
    const nextUrl = `/${nextSearch}`;
    const curUrl = `${window.location.pathname}${window.location.search}`;
    if (nextUrl !== curUrl) {
      if (applyingPopStateRef.current) {
        applyingPopStateRef.current = false;
      } else if (
        prevNavForUrlRef.current !== activeNav ||
        prevTaskForUrlRef.current !== inspectedTaskId
      ) {
        window.history.pushState({}, "", nextUrl);
      } else {
        window.history.replaceState({}, "", nextUrl);
      }
    }
    prevNavForUrlRef.current = activeNav;
    prevTaskForUrlRef.current = inspectedTaskId;
  }, [authenticated, pathname, activeNav, calMode, weekOffset, inspectedTaskId]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const baseName = capabilities?.site?.site_name?.trim() || "OnCue";
    document.title = pathname === "/admin" ? `${baseName} · 管理后台` : baseName;
  }, [capabilities?.site?.site_name, pathname]);

  // Keep todayKey current across midnight rollover
  useEffect(() => {
    const timer = window.setInterval(() => {
      const nextKey = toLocalDateKey(new Date());
      setTodayKey((prev) => (prev === nextKey ? prev : nextKey));
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Global 401 session expiration handler
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setStoredToken(null);
      void qc.invalidateQueries({ queryKey: ["me"] });
      const now = Date.now();
      if (now - lastUnauthorizedAtRef.current > 3000) {
        lastUnauthorizedAtRef.current = now;
        pushToast({ message: "登录状态已失效，请重新登录", tone: "warn" });
      }
    });
    return () => setUnauthorizedHandler(null);
  }, [qc, pushToast]);

  // Verify email token seamlessly even when user is already authenticated
  useEffect(() => {
    const cleanTok = initialVerifyToken.trim();
    if (!authenticated || pathname !== "/verify-email" || !cleanTok) return;
    let cancelled = false;
    api
      .verifyEmail(cleanTok)
      .then(() => {
        if (cancelled) return;
        pushToast({ message: "绑定邮箱验证成功", tone: "success" });
        void qc.invalidateQueries({ queryKey: ["me"] });
      })
      .catch((err) => {
        if (cancelled) return;
        pushToast({
          message: formatFriendlyError(err, "邮箱验证链接无效或已过期"),
          tone: "warn",
        });
      })
      .finally(() => {
        if (cancelled) return;
        setInitialVerifyToken("");
        if (typeof window !== "undefined") {
          window.history.replaceState({}, "", "/");
        }
        setPathname("/");
      });
    return () => {
      cancelled = true;
    };
  }, [authenticated, pathname, initialVerifyToken, qc, pushToast]);

  // Clear invalid/expired stored session token cleanly in an effect (never during render)
  useEffect(() => {
    if (meQuery.error instanceof ApiProblemError && meQuery.error.status === 401) {
      setStoredToken(null);
    }
  }, [meQuery.error]);

  // Preview invite URL and ask confirmation before joining when user is already authenticated
  useEffect(() => {
    if (!authenticated) return;
    const params = new URLSearchParams(window.location.search);
    const code = (params.get("invite") || "").trim();
    if (!code || handledInviteCodeRef.current === code) return;
    handledInviteCodeRef.current = code;
    api
      .previewInvite(code)
      .then((preview) => {
        window.history.replaceState({}, "", window.location.pathname);
        setPendingInvite({ code, preview });
      })
      .catch((err) => {
        window.history.replaceState({}, "", window.location.pathname);
        pushToast({
          message: formatFriendlyError(err, "邀请链接无效或已过期"),
          tone: "warn",
        });
      });
  }, [authenticated, pushToast]);

  // Verify billing return callback when redirected back from hosted checkout
  useEffect(() => {
    if (!authenticated || !capabilities?.commercial?.billing_enabled) return;
    const params = new URLSearchParams(window.location.search);
    const orderId = params.get("billing_order");
    const resultFlag = params.get("billing_result");
    if (!orderId && !resultFlag) return;
    window.history.replaceState({}, "", window.location.pathname);
    if (orderId) {
      void import("./lib/billingApi").then(({ billingApi }) =>
        billingApi
          .getOrder(orderId)
          .then((res) => {
            if (res.order.status === "paid") {
              pushToast({ message: "支付成功，套餐已生效", tone: "success" });
            } else if (resultFlag === "cancel") {
              pushToast({ message: "已取消支付", tone: "info" });
            } else {
              pushToast({ message: "正在确认支付结果，请稍后在「套餐与账单」查看", tone: "info" });
            }
            void qc.invalidateQueries();
          })
          .catch(() => {})
      );
    } else if (resultFlag === "cancel") {
      pushToast({ message: "已取消支付", tone: "info" });
    }
  }, [authenticated, capabilities?.commercial?.billing_enabled, qc, pushToast]);

  const { reconnecting, sseStatus, sseNotice, liveStage, reconnectNow } = useRealtimeEvents(
    authenticated ? user?.user_id : undefined
  );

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

  // Visible tasks for the active calendar/team view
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
      if (hideWaiting && t.state === "WAITING") return false;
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
      if (hideWaiting && t.state === "WAITING") return false;
      return t.state !== "DONE" && t.state !== "CANCELLED_NOTICE";
    });
  }, [activeTeamScopeId, rawViewTasks, flexTasks, scopeFilter, hideWaiting]);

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

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ["capabilities"] });
    void qc.invalidateQueries({ queryKey: ["me"] });
    void qc.invalidateQueries({ queryKey: ["my-schedule"] });
    void qc.invalidateQueries({ queryKey: ["my-inbox"] });
    void qc.invalidateQueries({ queryKey: ["scope-schedule"] });
    void qc.invalidateQueries({ queryKey: ["my-facts"] });
    void qc.invalidateQueries({ queryKey: ["scopes"] });
    void qc.invalidateQueries({ queryKey: ["members-all"] });
    void qc.invalidateQueries({ queryKey: ["task"] });
  };

  const invalidateScheduleAndTask = (taskId?: string) => {
    void qc.invalidateQueries({ queryKey: ["my-schedule"] });
    void qc.invalidateQueries({ queryKey: ["my-inbox"] });
    void qc.invalidateQueries({ queryKey: ["scope-schedule"] });
    if (taskId) {
      void qc.invalidateQueries({ queryKey: ["task", taskId] });
    }
  };

  const handleApiError = (err: unknown) => {
    if (err instanceof ApiProblemError) {
      if (err.status === 409) {
        pushToast({ message: err.code === "HARD_LOCK_CONFLICT" ? err.userMessage : "日程已更新，已自动同步", tone: "warn" });
        invalidateAll();
        return;
      }
      let message = err.userMessage;
      if (err.isAiQuotaExceeded) {
        const used = err.meta?.used_today;
        const limit = err.meta?.daily_limit;
        const reqUnits = err.meta?.required_units;
        if (
          typeof used === "number" &&
          typeof limit === "number" &&
          !/\d+\s*\/\s*\d+/.test(message)
        ) {
          const base = `${message.replace(/[。．.]+$/, "")}（今日已用 ${used} / ${limit} 次`;
          message =
            typeof reqUnits === "number" && reqUnits > 1
              ? `${base} · 本次预计消耗 ${reqUnits} 次）`
              : `${base}）`;
        }
      }
      if (
        Boolean(capabilities?.commercial?.billing_enabled) &&
        err.isQuotaOrPlanError
      ) {
        pushToast({
          message,
          tone: "warn",
          actionLabel: "查看套餐",
          onAction: () => openSettings("billing"),
        });
        return;
      }
      pushToast({ message, tone: "warn" });
      return;
    }
    pushToast({ message: formatFriendlyError(err, "操作未完成，请重试"), tone: "warn" });
  };

  const handleTaskAction = async (
    task: TaskCard,
    action: TaskAction,
    payload: Record<string, unknown> = {}
  ): Promise<boolean> => {
    try {
      const res = await api.taskAction(task.task_id, action, payload, task.version);
      invalidateScheduleAndTask(task.task_id);

      if (action === "complete") {
        const updatedTask = res.task;
        pushToast({
          message: `已完成「${task.title}」`,
          tone: "success",
          undoLabel: "撤销",
          onUndo: async () => {
            await api.taskAction(updatedTask.task_id, "undo_complete", {}, updatedTask.version);
            invalidateScheduleAndTask(updatedTask.task_id);
          },
        });
      } else if (action === "toggle_rigidity") {
        pushToast({
          message:
            res.task.rigidity === "HARD_LOCK"
              ? `已锁定「${task.title}」`
              : `已取消锁定「${task.title}」`,
          tone: "info",
        });
      } else if (action === "accept") {
        pushToast({ message: `已接受「${task.title}」`, tone: "success" });
      } else if (action === "decline") {
        pushToast({ message: `已拒绝「${task.title}」，已通知发起人`, tone: "info" });
      }
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  const handleResolveNegotiation = async (
    taskId: string,
    negotiationId: string,
    payload: {
      decision: TaskNegotiationLeaderDecision;
      reply?: string;
      assignee_id?: string;
    }
  ): Promise<boolean> => {
    try {
      await api.resolveTaskNegotiation(taskId, negotiationId, payload);
      invalidateScheduleAndTask(taskId);
      const label =
        payload.decision === "accept"
          ? "已采纳协商方案并更新任务"
          : payload.decision === "reassign"
          ? "已改派任务负责人"
          : payload.decision === "cancel_task"
          ? "已取消该任务"
          : payload.decision === "release_unassigned"
          ? "已转为待指派"
          : "协商反馈已处理";
      pushToast({ message: label, tone: "success" });
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  const handlePatchTask = async (
    taskId: string,
    payload: Record<string, unknown>,
    version: number
  ): Promise<boolean> => {
    try {
      await api.patchTask(taskId, payload, version);
      invalidateScheduleAndTask(taskId);
      pushToast({ message: "日程详情已更新", tone: "success" });
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  const handleReschedule = async (
    task: TaskCard,
    newDueIso: string,
    newDurationMin: number
  ) => {
    const prevDue = task.due_at;
    const prevDuration = task.duration_minutes;
    const prevMode = task.time_mode;
    try {
      const res = await api.patchTask(
        task.task_id,
        {
          due_at: newDueIso,
          duration_minutes: newDurationMin,
          time_mode: "EXACT",
        },
        task.version
      );
      invalidateScheduleAndTask(task.task_id);
      pushToast({
        message: `已调整「${task.title}」时段`,
        tone: "success",
        undoLabel: "撤销",
        onUndo: async () => {
          await api.patchTask(
            res.task.task_id,
            {
              due_at: prevDue,
              clear_due_at: prevDue === null,
              duration_minutes: prevDuration,
              time_mode: prevMode,
            },
            res.task.version
          );
          invalidateScheduleAndTask(res.task.task_id);
        },
      });
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleMoveToFlexible = async (task: TaskCard) => {
    const prevDue = task.due_at;
    const prevDuration = task.duration_minutes;
    const prevMode = task.time_mode;
    try {
      const res = await api.patchTask(
        task.task_id,
        { time_mode: "FLEXIBLE", clear_due_at: true },
        task.version
      );
      invalidateScheduleAndTask(task.task_id);
      pushToast({
        message: `已将「${task.title}」转入弹性待办`,
        tone: "info",
        undoLabel: "撤销",
        onUndo: async () => {
          await api.patchTask(
            res.task.task_id,
            {
              due_at: prevDue,
              clear_due_at: prevDue === null,
              duration_minutes: prevDuration,
              time_mode: prevMode,
            },
            res.task.version
          );
          invalidateScheduleAndTask(res.task.task_id);
        },
      });
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleBatchMigrateOverdue = async (
    tasksToMove: TaskCard[],
    mode: "after_now" | "tomorrow" | "flexible"
  ) => {
    if (tasksToMove.length === 0) return;
    const snapshots: Array<{
      taskId: string;
      newVersion: number;
      prevDue: string | null;
      prevDuration: number;
      prevMode: TaskCard["time_mode"];
    }> = [];
    let blockedCount = 0;

    if (mode === "flexible") {
      for (const task of tasksToMove) {
        try {
          const res = await api.patchTask(
            task.task_id,
            { time_mode: "FLEXIBLE", clear_due_at: true },
            task.version
          );
          snapshots.push({
            taskId: res.task.task_id,
            newVersion: res.task.version,
            prevDue: task.due_at,
            prevDuration: task.duration_minutes,
            prevMode: task.time_mode,
          });
        } catch {
          blockedCount += 1;
        }
      }
    } else {
      const plan = planSlotsAfterNow(tasksToMove, rawViewTasks, Date.now(), mode);
      for (const { task, newDueIso } of plan) {
        try {
          const res = await api.patchTask(
            task.task_id,
            {
              due_at: newDueIso,
              duration_minutes: task.duration_minutes,
              time_mode: "EXACT",
            },
            task.version
          );
          snapshots.push({
            taskId: res.task.task_id,
            newVersion: res.task.version,
            prevDue: task.due_at,
            prevDuration: task.duration_minutes,
            prevMode: task.time_mode,
          });
        } catch {
          blockedCount += 1;
        }
      }
    }

    invalidateAll();
    if (snapshots.length === 0) {
      pushToast({ message: "无法调整：目标时段已被锁定", tone: "warn" });
      return;
    }

    const modeLabel =
      mode === "flexible"
        ? "已转为本周弹性"
        : mode === "tomorrow"
          ? "已顺延至明天"
          : "已顺延至此刻后";
    pushToast({
      message:
        blockedCount > 0
          ? `${snapshots.length} 项${modeLabel}（${blockedCount} 项因冲突保持原位）`
          : `${snapshots.length} 项逾期任务${modeLabel}`,
      tone: blockedCount > 0 ? "warn" : "success",
      undoLabel: "撤销",
      onUndo: async () => {
        for (const s of snapshots) {
          await api
            .patchTask(
              s.taskId,
              {
                due_at: s.prevDue,
                clear_due_at: s.prevDue === null,
                duration_minutes: s.prevDuration,
                time_mode: s.prevMode,
              },
              s.newVersion
            )
            .catch(() => {});
        }
        invalidateAll();
      },
    });
  };

  useKeyboardShortcuts({
    onFocusComposer: () => textareaRef.current?.focus(),
    onToggleLock: (tid) => {
      const t = allTasksById[tid];
      if (t) void handleTaskAction(t, "toggle_rigidity");
    },
    orderedTaskIds,
    enabled: Boolean(
      authenticated &&
        pathname !== "/admin" &&
        pathname !== "/verify-email" &&
        !negotiateTask &&
        !activeRun
    ),
  });

  const inspectedTaskQuery = useQuery({
    queryKey: ["task", inspectedTaskId],
    queryFn: () => api.getTask(inspectedTaskId!),
    enabled: authenticated && Boolean(inspectedTaskId) && !allTasksById[inspectedTaskId!],
    retry: false,
  });

  useEffect(() => {
    if (!inspectedTaskId || !inspectedTaskQuery.isError) return;
    pushToast({
      message: formatFriendlyError(
        inspectedTaskQuery.error,
        "无法加载该任务（可能已删除或无权访问）"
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
    enabled:
      authenticated &&
      Boolean(inspectedTask?.scope_id) &&
      !membersByScope[inspectedTask!.scope_id],
  });
  const inspectedMembers = inspectedTask
    ? membersByScope[inspectedTask.scope_id] || inspectedScopeMembersQuery.data?.items || []
    : [];
  const inspectedScopeTasks = useMemo(() => {
    if (!inspectedTask) return [];
    return Object.values(allTasksById).filter((t) => t.scope_id === inspectedTask.scope_id);
  }, [allTasksById, inspectedTask]);

  if (pathname === "/admin") {
    return (
      <>
        <Suspense
          fallback={
            <div className="flex min-h-screen items-center justify-center bg-[#F8FAFC] text-xs text-[#64748B]">
              正在加载管理后台…
            </div>
          }
        >
          <LazyAdminConsole
            user={user ?? null}
            userLoading={capQuery.isLoading || (meQuery.isLoading && !meQuery.error)}
            adminEnabled={capabilities?.admin_enabled !== false}
            onSettingsUpdated={() => void qc.invalidateQueries({ queryKey: ["capabilities"] })}
            onBackWorkspace={() => navigateTo("/")}
            onGoLogin={() => navigateTo("/")}
          />
        </Suspense>
        <ToastStack />
      </>
    );
  }

  if (capQuery.isLoading || (meQuery.isLoading && !meQuery.error)) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8FAFC] text-xs text-[#64748B]">
        正在加载工作台…
      </div>
    );
  }

  if (
    pathname === "/reset-password" ||
    (pathname === "/verify-email" && (!authenticated || !initialVerifyToken.trim())) ||
    (meQuery.error instanceof ApiProblemError && meQuery.error.status === 401)
  ) {
    return (
      <>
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
            navigateTo("/");
            void qc.invalidateQueries();
          }}
        />
        <ToastStack />
      </>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F8FAFC] text-xs text-[#64748B]">
        <p>无法连接服务器，请检查网络后重试</p>
        <button
          type="button"
          onClick={() => void qc.invalidateQueries()}
          className="rounded-lg bg-[#0F172A] px-3 py-1.5 text-white hover:bg-[#1E293B]"
        >
          重试连接
        </button>
      </div>
    );
  }

  const activeTeamMembers = activeTeamScopeId ? membersByScope[activeTeamScopeId] || [] : [];

  const showCalendarToolbar = activeNav === "me" || !!activeTeamScopeId;

  const todayCount = visibleViewTasks.filter(
    (t) => t.due_at && t.time_mode !== "TBD" && toLocalDateKey(new Date(t.due_at)) === todayKey
  ).length;
  const readyCount = visibleViewTasks.filter((t) => t.state === "READY").length;
  const headerSummary =
    activeNav === "me"
      ? `今日 ${todayCount} 项 · ${readyCount} 项可执行`
      : activeNav === "inbox"
        ? inboxCount > 0
          ? `${inboxCount} 项待处理`
          : "已清空"
        : activeNav === "facts"
          ? `共 ${facts.length} 条资料`
          : `${activeTeamMembers.length} 位成员 · ${visibleViewTasks.length} 项进行中`;

  const activeViewQuery =
    activeNav === "me"
      ? myScheduleQuery
      : activeNav === "inbox"
        ? myInboxQuery
        : activeNav === "facts"
          ? myFactsQuery
          : scopeScheduleQuery;

  const isMainLoading = activeViewQuery.isLoading;
  const isMainError = activeViewQuery.isError;

  return (
    <>
      <AppShell
        user={user}
        scopes={scopes}
        myScheduledCount={scheduledTasks.filter((t) => t.state !== "DONE").length}
        inboxCount={inboxCount}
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
          clearInMemoryAdminToken();
          setStoredToken(null);
          closeInspector();
          if (typeof window !== "undefined" && window.location.pathname === "/") {
            window.history.replaceState({}, "", "/");
          }
          void qc.resetQueries();
        }}
        onOpenAdmin={
          user.is_instance_admin && capabilities?.admin_enabled !== false
            ? () => navigateTo("/admin")
            : undefined
        }
        onCreateScope={async (name) => {
          try {
            const res = await api.createScope({ name });
            invalidateAll();
            setActiveNav(`team:${res.scope.scope_id}`);
            pushToast({ message: `已创建工作区「${res.scope.name}」`, tone: "success" });
          } catch (err) {
            handleApiError(err);
          }
        }}
      >
        <div className="flex flex-col gap-5">
          {/* Unified Composer */}
          {activeNav !== "facts" && (
            <Composer
              scopes={scopes}
              membersByScope={membersByScope}
              capabilities={capabilities}
              currentUserId={user.user_id}
              isInstanceAdmin={Boolean(user.is_instance_admin)}
              onOpenAdmin={
                user.is_instance_admin && capabilities?.admin_enabled !== false
                  ? () => navigateTo("/admin")
                  : undefined
              }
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

          {/* Human-in-the-loop Review Panel */}
          {activeRun &&
            activeRun.status === "WAITING_HUMAN" &&
            activeRun.interrupt_payload?.kind !== "staging_inbox" && (
              <ReviewPanel
                run={activeRun}
                members={
                  (activeRun.scope_id && membersByScope[activeRun.scope_id]) ||
                  Object.values(membersMap)
                }
                onConfirm={async (drafts: DraftProposal[], approvedFacts) => {
                  try {
                    await api.resumeRun(activeRun.run_id, {
                      approved_tasks: drafts,
                      ...(approvedFacts && approvedFacts.length > 0
                        ? { approved_facts: approvedFacts }
                        : {}),
                    });
                    setActiveRun(null);
                    setComposerDraft("");
                    invalidateAll();
                    pushToast({
                      message:
                        approvedFacts && approvedFacts.length > 0
                          ? `已创建 ${drafts.length} 项任务与 ${approvedFacts.length} 条资料`
                          : `已创建 ${drafts.length} 项任务`,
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

          {/* Calendar / Team Filter Bar */}
          {showCalendarToolbar && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Animated layoutId mode switcher */}
              <div className="inline-flex rounded-xl border border-[#E2E8F0] bg-[#F1F5F9] p-1">
                {(
                  [
                    { id: "timeline", label: "时间轴", key: "1" },
                    { id: "week", label: "周视图", key: "2" },
                    { id: "board", label: "看板", key: "3" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCalMode(tab.id)}
                    className="relative rounded-lg px-3 py-1 text-xs font-medium transition-colors"
                  >
                    {calMode === tab.id && (
                      <motion.span
                        layoutId="cal-mode-pill"
                        transition={SPRING_SNAPPY}
                        className="absolute inset-0 rounded-lg bg-[#0F172A] shadow-2xs"
                      />
                    )}
                    <span
                      className={`relative z-10 ${
                        calMode === tab.id ? "text-[#F8FAFC]" : "text-[#475569] hover:text-[#0F172A]"
                      }`}
                    >
                      {tab.label}
                    </span>
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                {/* Personal schedule scope filter pills (capped cleanly for scalability) */}
                {activeNav === "me" && scopes.length > 1 && (() => {
                  const inlineScopes =
                    scopes.length <= 6
                      ? scopes
                      : [
                          ...scopes.filter((s) => s.scope_id === scopeFilter),
                          ...scopes.filter((s) => s.scope_id !== scopeFilter),
                        ].slice(0, 5);
                  const overflowScopes =
                    scopes.length <= 6
                      ? []
                      : scopes.filter((s) => !inlineScopes.some((x) => x.scope_id === s.scope_id));

                  return (
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setScopeFilter("ALL")}
                        className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          scopeFilter === "ALL"
                            ? "border-[#0F172A] bg-[#0F172A] text-white"
                            : "border-[#E2E8F0] bg-white text-[#475569] hover:text-[#0F172A]"
                        }`}
                      >
                        全部工作区
                      </button>
                      {inlineScopes.map((s) => (
                        <button
                          key={s.scope_id}
                          type="button"
                          onClick={() => setScopeFilter(s.scope_id)}
                          className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                            scopeFilter === s.scope_id
                              ? "border-[#0F172A] bg-[#0F172A] text-white"
                              : "border-[#E2E8F0] bg-white text-[#475569] hover:text-[#0F172A]"
                          }`}
                        >
                          {s.effective_tier === "PERSONAL" ? "私事" : s.name}
                        </button>
                      ))}
                      {overflowScopes.length > 0 && (
                        <Popover.Root
                          open={overflowScopesOpen}
                          onOpenChange={setOverflowScopesOpen}
                        >
                          <Popover.Trigger asChild>
                            <button
                              type="button"
                              className="inline-flex items-center gap-1 rounded-full border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-medium text-[#475569] hover:border-[#CBD5E1] hover:text-[#0F172A]"
                            >
                              <span>更多（+{overflowScopes.length}）</span>
                              <ChevronDown className="h-3 w-3" />
                            </button>
                          </Popover.Trigger>
                          <Popover.Portal>
                            <Popover.Content
                              align="end"
                              sideOffset={6}
                              className="z-50 flex max-h-60 w-52 flex-col gap-0.5 overflow-y-auto rounded-xl border border-[#E2E8F0] bg-white p-1.5 text-xs shadow-xl"
                            >
                              {overflowScopes.map((s) => (
                                <button
                                  key={s.scope_id}
                                  type="button"
                                  onClick={() => {
                                    setScopeFilter(s.scope_id);
                                    setOverflowScopesOpen(false);
                                  }}
                                  className="rounded-lg px-2.5 py-1.5 text-left text-[#0F172A] hover:bg-[#F4F7FA]"
                                >
                                  {s.effective_tier === "PERSONAL" ? "私事" : s.name}
                                </button>
                              ))}
                            </Popover.Content>
                          </Popover.Portal>
                        </Popover.Root>
                      )}
                    </div>
                  );
                })()}

                {/* Team view scalable member filter + Shadow invite trigger */}
                {activeTeamScopeId && (
                  <MemberFilterBar
                    members={activeTeamMembers}
                    tasks={scopeScheduleQuery.data?.items || []}
                    currentUserId={user.user_id}
                    selectedMemberId={teamMemberFilter}
                    onSelect={setTeamMemberFilter}
                    onOpenInvite={() => openSettings("scopes")}
                  />
                )}

                {calMode === "board" && (
                  <button
                    type="button"
                    onClick={toggleShowCompletedBoard}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      showCompletedBoard
                        ? "border-[#A5F3FC] bg-[#ECFEFF] text-[#0E7490]"
                        : "border-[#E2E8F0] bg-white text-[#475569]"
                    }`}
                  >
                    显示已完成
                  </button>
                )}

                <button
                  type="button"
                  onClick={toggleHideWaiting}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    hideWaiting
                      ? "border-[#A5F3FC] bg-[#ECFEFF] text-[#0E7490]"
                      : "border-[#E2E8F0] bg-white text-[#475569]"
                  }`}
                >
                  仅看可执行
                  <kbd className="font-mono-num ml-1 rounded border border-[#CBD5E1]/80 bg-[#F8FAFC] px-1 text-[10px] text-[#64748B]">
                    E
                  </kbd>
                </button>
              </div>
            </div>
          )}

          {/* Main Active Content with Skeletons & Crisp Fade */}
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
              <div className="text-sm font-semibold text-[#991B1B]">数据加载失败</div>
              <p className="text-xs text-[#B91C1C]">
                {formatFriendlyError(activeViewQuery.error, "无法获取最新列表，请重试。")}
              </p>
              <button
                type="button"
                onClick={() => void activeViewQuery.refetch()}
                className="rounded-lg bg-[#0F172A] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#1E293B]"
              >
                重试加载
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
                    <div className="py-10 text-center text-xs text-[#64748B]">正在加载…</div>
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
                    scopesById={scopesById}
                    membersMap={membersMap}
                    membersByScope={membersByScope}
                    currentUserId={user.user_id}
                    onTaskAction={handleTaskAction}
                    onOpenNegotiate={(t) => setNegotiateTask(t)}
                    onResolveNegotiation={handleResolveNegotiation}
                    onRebalanceDecide={async (id, payload) => {
                      try {
                        await api.rebalanceDecide(id, payload);
                        invalidateAll();
                        pushToast({ message: "协调决定已提交", tone: "success" });
                      } catch (err) {
                        handleApiError(err);
                      }
                    }}
                    onRebalanceTeamARespond={async (id, decision) => {
                      try {
                        await api.rebalanceTeamARespond(id, decision);
                        invalidateAll();
                        pushToast({
                          message: decision === "approve" ? "已同意新时间" : "已退回重新协调",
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
                        pushToast({ message: "已撤回先前的决定", tone: "info" });
                      } catch (err) {
                        handleApiError(err);
                      }
                    }}
                  />
                </Suspense>
                  ) : null
                ) : activeNav === "facts" ? (
                <Suspense
                  fallback={
                    <div className="py-10 text-center text-xs text-[#64748B]">正在加载…</div>
                  }
                >
                  <LazyFactsView
                    facts={facts}
                    scopes={scopes}
                    onCreateFact={async (scopeId, payload) => {
                      try {
                        await api.createFact(scopeId, payload);
                        invalidateAll();
                        pushToast({ message: "项目资料已创建", tone: "success" });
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
                              ? `说明已更新，${res.affected_task_ids.length} 项关联任务需核对`
                              : "内容已同步到关联任务",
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
                      <div className="py-10 text-center text-xs text-[#64748B]">正在加载…</div>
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
                    <div className="py-10 text-center text-xs text-[#64748B]">正在加载…</div>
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

      {/* Modals & Drawers */}
      {activeRun &&
        activeRun.status === "WAITING_HUMAN" &&
        activeRun.interrupt_payload?.kind === "staging_inbox" && (
          <Suspense fallback={null}>
            <LazyStagingModal
              run={activeRun}
              membersMap={membersMap}
              onCommit={async (payload) => {
                try {
                  await api.resumeRun(activeRun.run_id, payload);
                  setActiveRun(null);
                  setComposerDraft("");
                  invalidateAll();
                  pushToast({
                    message: `已导入 ${payload.approved_tasks.length} 项任务与 ${payload.approved_facts.length} 条资料`,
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
                pushToast({ message: "已确认关联资料变更", tone: "success" });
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

      {commandOpen && (
        <Suspense fallback={null}>
          <LazyCommandPalette
            open={commandOpen}
            onOpenChange={setCommandOpen}
            scopes={scopes}
            onSelectNav={setActiveNav}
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
            onOpenAdmin={
              user.is_instance_admin && capabilities?.admin_enabled !== false
                ? () => navigateTo("/admin")
                : undefined
            }
          />
        </Suspense>
      )}

      {pendingInvite && (
        <Dialog.Root
          open={Boolean(pendingInvite)}
          onOpenChange={(open) => {
            if (!open && !acceptingInvite) setPendingInvite(null);
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-[1px]" />
            <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[92vw] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-2xl">
              <Dialog.Title className="text-sm font-semibold text-[#0F172A]">
                确认加入团队工作区
              </Dialog.Title>
              <Dialog.Description className="mt-1.5 text-xs text-[#475569]">
                「{pendingInvite.preview.inviter_name}」邀请你加入工作区
                <span className="font-semibold text-[#0F172A]">
                  「{pendingInvite.preview.scope_name}」
                </span>
                。
              </Dialog.Description>
              {pendingInvite.preview.shadow_display_name && (
                <div className="mt-3 rounded-xl border border-[#A5F3FC] bg-[#ECFEFF]/70 px-3 py-2.5 text-xs text-[#155E75]">
                  加入后将认领虚拟成员「{pendingInvite.preview.shadow_display_name}」
                  {pendingInvite.preview.shadow_task_count > 0
                    ? `名下的 ${pendingInvite.preview.shadow_task_count} 项待办任务`
                    : "的协作席位"}
                  。
                </div>
              )}
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  disabled={acceptingInvite}
                  onClick={() => setPendingInvite(null)}
                  className="rounded-lg border border-[#E2E8F0] px-3 py-1.5 text-xs font-medium text-[#475569] hover:bg-[#F8FAFC] disabled:opacity-60"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={acceptingInvite}
                  onClick={async () => {
                    if (!pendingInvite) return;
                    setAcceptingInvite(true);
                    try {
                      const res = await api.acceptInvite(pendingInvite.code);
                      pushToast({
                        message: `已加入工作区，认领 ${res.reclaimed_tasks} 项待办`,
                        tone: "success",
                      });
                      setPendingInvite(null);
                      invalidateAll();
                      setActiveNav(`team:${res.scope_id}`);
                    } catch (err) {
                      handleApiError(err);
                    } finally {
                      setAcceptingInvite(false);
                    }
                  }}
                  className="rounded-lg bg-[#0E7490] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0C5F76] disabled:opacity-60"
                >
                  {acceptingInvite ? "正在加入…" : "确认加入"}
                </button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}

      <ToastStack />
    </>
  );
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <ErrorBoundary fallbackTitle="工作台渲染出现异常">
        <QueryClientProvider client={queryClient}>
          <Workspace />
        </QueryClientProvider>
      </ErrorBoundary>
    </MotionConfig>
  );
}

export default App;
