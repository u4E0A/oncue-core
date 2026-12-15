import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { InspectorDrawer } from "../src/components/InspectorDrawer";
import { NotificationBell } from "../src/components/NotificationBell";
import { ToastStack } from "../src/components/ToastStack";
import { useKeyboardShortcuts } from "../src/hooks/useKeyboardShortcuts";
import { api } from "../src/lib/api";
import type { Scope, ScopeMember, TaskCard, UserNotificationItem } from "../src/lib/types";
import { useUIStore } from "../src/store/uiStore";

const SCOPES: Scope[] = [
  {
    scope_id: "default",
    name: "核心研发组",
    parent_scope_id: null,
    liaison_user_id: "u_me",
    accent_color: "#0E7490",
    default_work_preset: "STANDARD_9_18",
    default_work_start_min: 540,
    default_work_end_min: 1080,
    effective_tier: "SHARED",
    version: 1,
  },
];

const MEMBERS: ScopeMember[] = [
  {
    scope_id: "default",
    user_id: "u_me",
    display_name: "林希",
    unique_aliases: ["linxi"],
    status: "ACTIVE",
    role: "OWNER",
  },
];

function makeTask(overrides: Partial<TaskCard> = {}): TaskCard {
  return {
    task_id: "t_1",
    scope_id: "default",
    creator_id: "u_me",
    assignee_id: "u_me",
    pending_handoff_to: null,
    state: "READY",
    title: "联调接口发布核对",
    checklist: [],
    deliverable: null,
    due_at: null,
    duration_minutes: 60,
    time_mode: "TBD",
    flex_window_end: null,
    rigidity: "NEGOTIABLE",
    depends_on: [],
    fact_refs: [],
    fact_ack_versions: {},
    linked_facts: [],
    missing_slots: [],
    locked_fields: [],
    pending_diff: [],
    source_spans: [],
    source_text: null,
    contract_bridge_id: null,
    upstream_cancelled: false,
    external_refs: {},
    version: 1,
    created_at: null,
    updated_at: null,
    ...overrides,
  };
}

function ShortcutHarness() {
  useKeyboardShortcuts({
    onFocusComposer: vi.fn(),
    onToggleLock: vi.fn(),
    orderedTaskIds: ["t_1", "t_2"],
  });
  return (
    <div>
      <button type="button">外层操作按钮</button>
      <ToastStack />
    </div>
  );
}

beforeEach(() => {
  useUIStore.setState({
    activeNav: "me",
    calMode: "timeline",
    weekOffset: 0,
    scopeFilter: "ALL",
    hideWaiting: false,
    showCompletedBoard: false,
    teamMemberFilter: "ALL",
    targetScope: "default",
    inspectedTaskId: null,
    focusedTaskId: null,
    activeRun: null,
    commandOpen: false,
    shortcutsOpen: false,
    settingsOpen: false,
    settingsTab: "prefs",
    mobileSidebarOpen: false,
    composerPrefill: "",
    toasts: [],
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Batch 1 UX hardening regressions", () => {
  it("preserves InspectorDrawer edits across refetches, guards dirty close, renders missing_slots & depends_on, and stays open on failed actions", async () => {
    vi.spyOn(api, "listTaskAttachments").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listTaskNegotiations").mockResolvedValue({ items: [] });
    vi.spyOn(api, "taskHistory").mockResolvedValue({ items: [] });

    const upstream = makeTask({ task_id: "t_up", title: "数据库迁移脚本" });
    const taskV1 = makeTask({
      task_id: "t_1",
      title: "发布服务检查",
      depends_on: ["t_up"],
      missing_slots: [{ slot_id: "slot_1", label: "发布窗口", requested: true, requested_at: null }],
    });
    const onAction = vi.fn().mockResolvedValue(false);

    useUIStore.setState({ inspectedTaskId: "t_1" });
    const { rerender } = render(
      <InspectorDrawer
        task={taskV1}
        scope={SCOPES[0]}
        members={MEMBERS}
        scopeTasks={[upstream, taskV1]}
        currentUserId="u_me"
        onPatchTask={vi.fn(async () => true)}
        onAction={onAction}
        onAckFact={vi.fn(async () => {})}
      />
    );

    expect(await screen.findByText("数据库迁移脚本")).toBeInTheDocument();
    expect(screen.getByText("待补充信息（1）")).toBeInTheDocument();
    expect(screen.getByText("发布窗口")).toBeInTheDocument();

    // Failed "标记完成" (returning false) keeps the drawer open
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "标记完成" }));
    });
    expect(onAction).toHaveBeenCalledWith(taskV1, "complete", undefined);
    expect(useUIStore.getState().inspectedTaskId).toBe("t_1");

    // Edit title -> background refetch creates new task object with same version -> edits stay intact
    const titleInput = screen.getByLabelText("任务标题") as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "修改后的未保存标题" } });

    rerender(
      <InspectorDrawer
        task={{ ...taskV1 }}
        scope={SCOPES[0]}
        members={MEMBERS}
        scopeTasks={[upstream, taskV1]}
        currentUserId="u_me"
        onPatchTask={vi.fn(async () => true)}
        onAction={onAction}
        onAckFact={vi.fn(async () => {})}
      />
    );
    expect((screen.getByLabelText("任务标题") as HTMLInputElement).value).toBe("修改后的未保存标题");

    // External version increment while dirty surfaces banner instead of silently wiping edits
    rerender(
      <InspectorDrawer
        task={{ ...taskV1, version: 2, title: "别人改过的标题" }}
        scope={SCOPES[0]}
        members={MEMBERS}
        scopeTasks={[upstream, taskV1]}
        currentUserId="u_me"
        onPatchTask={vi.fn(async () => true)}
        onAction={onAction}
        onAckFact={vi.fn(async () => {})}
      />
    );
    expect(await screen.findByText(/任务已有新版本（v2）/)).toBeInTheDocument();
    expect((screen.getByLabelText("任务标题") as HTMLInputElement).value).toBe("修改后的未保存标题");

    // Closing while dirty triggers confirmation instead of losing edits
    fireEvent.click(screen.getByRole("button", { name: "关闭详情" }));
    expect(await screen.findByText("有未保存修改，关闭将丢失当前编辑")).toBeInTheDocument();
    expect(useUIStore.getState().inspectedTaskId).toBe("t_1");
    fireEvent.click(screen.getByRole("button", { name: "放弃并关闭" }));
    expect(useUIStore.getState().inspectedTaskId).toBeNull();
  });

  it("keeps clicked unread notification visible in unread tab, sanitizes details, and scopes mark-all-read", async () => {
    const unreadNotif: UserNotificationItem = {
      notif_id: "unot_1",
      category: "schedule",
      kind: "task.assigned",
      title: "新任务：核对上线清单",
      body: "请确认今天下午上线时间窗口",
      action_type: "task",
      action_target_id: "t_99",
      detail: {
        source: "due_soon",
        scope_id: "default",
        pending_notif_id: "pnot_secret_id",
        extra_obj: { raw: true },
      },
      read: false,
      read_at: null,
      created_at: "2026-12-15T10:00:00+08:00",
    };

    const unreadNotif2: UserNotificationItem = {
      ...unreadNotif,
      notif_id: "unot_2",
      title: "第二条未读日程通知",
    };

    vi.spyOn(api, "listNotifications").mockResolvedValue({
      items: [unreadNotif, unreadNotif2],
      unread_count: 2,
      total: 2,
    });
    vi.spyOn(api, "markNotificationRead").mockResolvedValue({ read: true, unread_count: 1 });
    const markAllSpy = vi
      .spyOn(api, "markAllNotificationsRead")
      .mockResolvedValue({ marked_count: 1, unread_count: 0 });

    render(<NotificationBell scopes={SCOPES} />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "通知中心" }));
    });
    fireEvent.click(await screen.findByRole("button", { name: "未读" }));
    await act(async () => {
      fireEvent.click(await screen.findByText("新任务：核对上线清单"));
    });

    // Item remains visible and expanded on "未读" tab so details & CTA are accessible
    expect(await screen.findByText("任务指派")).toBeInTheDocument();
    expect(screen.getByText("定时提醒")).toBeInTheDocument();
    expect(screen.getByText("核心研发组")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看任务" })).toBeInTheDocument();
    // Internal keys/objects are stripped
    expect(screen.queryByText(/pnot_secret_id/)).not.toBeInTheDocument();
    expect(screen.queryByText(/pending_notif_id/)).not.toBeInTheDocument();
    expect(screen.queryByText(/extra_obj/)).not.toBeInTheDocument();

    // Scoped mark-all-read on "日程任务" tab passes category="schedule"
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "日程任务" }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "仅标本类已读" }));
    });
    await waitFor(() => expect(markAllSpy).toHaveBeenCalledWith("schedule"));
  });

  it("does not hijack Enter/Space on focused buttons or fire Ctrl+Z on non-undo action toasts", () => {
    const onAction = vi.fn();
    useUIStore.setState({ focusedTaskId: "t_1" });
    useUIStore.getState().pushToast({
      message: "今日 AI 配额已用尽",
      tone: "warn",
      actionLabel: "查看套餐",
      onAction,
    });

    render(<ShortcutHarness />);

    const btn = screen.getByRole("button", { name: "外层操作按钮" });
    btn.focus();
    fireEvent.keyDown(btn, { key: "Enter" });
    fireEvent.keyDown(btn, { key: " " });
    expect(useUIStore.getState().inspectedTaskId).toBeNull();

    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(onAction).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "查看套餐" }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});
