import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AdminConsole } from "../src/components/AdminConsole";
import { AppShell } from "../src/components/AppShell";
import { AuthScreen } from "../src/components/AuthScreen";
import { Composer } from "../src/components/Composer";
import { InboxView } from "../src/components/InboxView";
import { TaskNegotiations } from "../src/components/inspector/TaskNegotiations";
import { TaskHistory } from "../src/components/inspector/TaskHistory";
import { InspectorDrawer } from "../src/components/InspectorDrawer";
import { MemberFilterBar } from "../src/components/MemberFilterBar";
import { OverviewTab } from "../src/components/admin/OverviewTab";
import { PromptsTab } from "../src/components/admin/PromptsTab";
import { SiteSettingsTab } from "../src/components/admin/SiteSettingsTab";
import { NotificationBell } from "../src/components/NotificationBell";
import { AiServiceTab } from "../src/components/settings/AiServiceTab";
import { SettingsDialog } from "../src/components/SettingsDialog";
import { ScopesTab } from "../src/components/settings/ScopesTab";
import { TaskCardRow } from "../src/components/TaskCardRow";
import { TaskNegotiateDialog } from "../src/components/TaskNegotiateDialog";
import { TimelineView } from "../src/components/TimelineView";
import { ToastStack } from "../src/components/ToastStack";
import { CueSelect } from "../src/components/ui/CueSelect";
import { useKeyboardShortcuts } from "../src/hooks/useKeyboardShortcuts";
import { adminApi, setAdminUnauthorizedHandler } from "../src/lib/adminApi";
import { getInMemoryAdminToken, setInMemoryAdminToken } from "../src/lib/adminToken";
import { api, ApiProblemError } from "../src/lib/api";
import {
  computeDayLanes,
  getTaskTimingStatus,
  planSlotsAfterNow,
} from "../src/lib/dateUtils";
import {
  getDesktopNotificationEnabled,
  setDesktopNotificationEnabled,
  showDesktopNotification,
} from "../src/lib/desktopNotifications";
import { useUIStore } from "../src/store/uiStore";
import type { Capabilities, Scope, ScopeMember, TaskCard, User } from "../src/lib/types";

const QUICK_DECLINE_REASONS: readonly string[] = [
  "本周已有高优先级排期冲突，暂无法承接",
  "需先确认前置依赖与输入条件后再推进",
  "当前并发任务较多，建议顺延排期或改派",
];

const SCOPES: Scope[] = [
  {
    scope_id: "default",
    name: "团队默认空间",
    parent_scope_id: null,
    liaison_user_id: "u_me",
    accent_color: "#4F46E5",
    default_work_preset: "STANDARD_9_18",
    default_work_start_min: 540,
    default_work_end_min: 1080,
    effective_tier: "SHARED",
    version: 1,
  },
];

const MEMBERS: Record<string, ScopeMember[]> = {
  default: [
    {
      scope_id: "default",
      user_id: "u_me",
      display_name: "林希",
      unique_aliases: ["linxi", "xiao-lin"],
      status: "ACTIVE",
      role: "OWNER",
    },
    {
      scope_id: "default",
      user_id: "u_zhou",
      display_name: "周越",
      unique_aliases: ["zhou"],
      status: "ACTIVE",
      role: "MEMBER",
    },
  ],
};

function ShortcutHarness({
  onFocusComposer,
  onToggleLock,
}: {
  onFocusComposer: () => void;
  onToggleLock: (id: string) => void;
}) {
  useKeyboardShortcuts({
    onFocusComposer,
    onToggleLock,
    orderedTaskIds: ["t1", "t2"],
  });
  return (
    <div>
      <input aria-label="test-input" />
      <textarea aria-label="test-textarea" />
    </div>
  );
}

beforeEach(() => {
  window.history.replaceState({}, "", "/");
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
    composerDraft: "",
    composerPrefill: "",
    toasts: [],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe("OnCue Web HCI behaviors", () => {
  it("protects CJK IME composition from premature autocomplete Enter submission", () => {
    const ref = createRef<HTMLTextAreaElement>();
    render(
      <Composer
        scopes={SCOPES}
        membersByScope={MEMBERS}
        capabilities={{
          api_version: "1",
          server_version: "0.1.0",
          initialized: true,
          registration_open: true,
          storage_backend: "sqlite",
          llm_configured: false,
          llm_roles: {},
        }}
        currentUserId="u_me"
        liveStage={null}
        textareaRef={ref}
        onCreatedTask={vi.fn()}
        onRunStarted={vi.fn()}
      />
    );

    const ta = screen.getByPlaceholderText(/输入安排，或直接粘贴/) as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "/a" } });
    expect(screen.getByText("/assign")).toBeInTheDocument();

    // Start IME composition: Enter must NOT apply "/assign "
    fireEvent.compositionStart(ta);
    fireEvent.keyDown(ta, { key: "Enter" });
    expect(ta.value).toBe("/a");

    // End IME composition: Enter NOW applies autocomplete "/assign "
    fireEvent.compositionEnd(ta);
    fireEvent.keyDown(ta, { key: "Enter" });
    expect(ta.value).toBe("/assign ");
  });

  it("filters @members by alias and inserts canonical display name on Enter", () => {
    const ref = createRef<HTMLTextAreaElement>();
    render(
      <Composer
        scopes={SCOPES}
        membersByScope={{
          default: [
            {
              scope_id: "default",
              user_id: "u_secret_pk_1",
              display_name: "林希",
              unique_aliases: [],
              role: "OWNER",
              status: "ACTIVE",
            },
            ...MEMBERS.default,
          ],
        }}
        capabilities={undefined}
        currentUserId="u_me"
        liveStage={null}
        textareaRef={ref}
        onCreatedTask={vi.fn()}
        onRunStarted={vi.fn()}
      />
    );

    const ta = screen.getByPlaceholderText(/输入安排，或直接粘贴/) as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "请 @zhou" } });
    expect(screen.getByText("@周越")).toBeInTheDocument();

    fireEvent.keyDown(ta, { key: "Enter" });
    expect(ta.value).toBe("请 @周越 ");
  });

  it("shows perspective capsule only for second-person text without speaker headers or @mentions", async () => {
    const ref = createRef<HTMLTextAreaElement>();
    render(
      <Composer
        scopes={SCOPES}
        membersByScope={{
          default: [
            {
              scope_id: "default",
              user_id: "u_secret_pk_1",
              display_name: "林希",
              unique_aliases: [],
              role: "OWNER",
              status: "ACTIVE",
            },
            ...MEMBERS.default,
          ],
        }}
        capabilities={undefined}
        currentUserId="u_me"
        liveStage={null}
        textareaRef={ref}
        onCreatedTask={vi.fn()}
        onRunStarted={vi.fn()}
      />
    );

    const ta = screen.getByPlaceholderText(/输入安排，或直接粘贴/) as HTMLTextAreaElement;

    fireEvent.change(ta, { target: { value: "你周五前把方案发我" } });
    expect(screen.getByText("这条消息是谁发给谁的？")).toBeInTheDocument();

    // Speaker header disables perspective capsule
    fireEvent.change(ta, { target: { value: "周越: 你周五前把方案发我" } });
    await waitFor(() => {
      expect(screen.queryByText("这条消息是谁发给谁的？")).not.toBeInTheDocument();
    });

    // @mention disables perspective capsule
    fireEvent.change(ta, { target: { value: "@周越 你周五前发我" } });
    await waitFor(() => {
      expect(screen.queryByText("这条消息是谁发给谁的？")).not.toBeInTheDocument();
    });
  });

  it("renders undo toast and invokes onUndo + dismisses on Ctrl+Z", async () => {
    const onUndo = vi.fn().mockResolvedValue(undefined);
    useUIStore.getState().pushToast({
      message: "已完成「发送周报」",
      tone: "success",
      undoLabel: "撤销",
      onUndo,
    });

    render(
      <>
        <ShortcutHarness onFocusComposer={vi.fn()} onToggleLock={vi.fn()} />
        <ToastStack />
      </>
    );

    expect(screen.getByText("已完成「发送周报」")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "撤销" })).toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(useUIStore.getState().toasts).toHaveLength(0);
  });

  it("handles global single-key shortcuts on body and suppresses them inside inputs", () => {
    const onFocusComposer = vi.fn();
    render(<ShortcutHarness onFocusComposer={onFocusComposer} onToggleLock={vi.fn()} />);

    const input = screen.getByLabelText("test-input");
    fireEvent.keyDown(input, { key: "2" });
    fireEvent.keyDown(input, { key: "c" });
    expect(useUIStore.getState().calMode).toBe("timeline");
    expect(onFocusComposer).not.toHaveBeenCalled();

    fireEvent.keyDown(document.body, { key: "2" });
    expect(useUIStore.getState().calMode).toBe("week");

    fireEvent.keyDown(document.body, { key: "e" });
    expect(useUIStore.getState().hideWaiting).toBe(true);

    fireEvent.keyDown(document.body, { key: "c" });
    expect(onFocusComposer).toHaveBeenCalledTimes(1);
  });
});

describe("Unified AuthScreen registration, validation & invite preview", () => {
  it("defaults to registration with first-run banner when instance is uninitialized and blocks password mismatch", () => {
    render(<AuthScreen initialized={false} onAuthenticated={vi.fn()} />);

    expect(screen.getByText("初始化管理员账号")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("再次输入密码")).toBeInTheDocument();

    const pwInput = screen.getByPlaceholderText("至少 6 位");
    const confirmInput = screen.getByPlaceholderText("再次输入密码");
    fireEvent.change(pwInput, { target: { value: "secret123" } });
    fireEvent.change(confirmInput, { target: { value: "different456" } });

    expect(screen.getByText("两次输入的密码不一致")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "创建账号" })).toBeDisabled();
  });

  it("switches cleanly between login and register when initialized=true", () => {
    render(<AuthScreen initialized={true} onAuthenticated={vi.fn()} />);

    expect(screen.queryByPlaceholderText("再次输入密码")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "立即登录" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "注册" }));
    expect(screen.getByPlaceholderText("再次输入密码")).toBeInTheDocument();
  });

  it("binds email first-class, auto-suggests @handle cleanly, and allows custom override", () => {
    render(<AuthScreen initialized={false} onAuthenticated={vi.fn()} />);

    const emailInput = screen.getByPlaceholderText("you@company.com") as HTMLInputElement;
    const handleInput = screen.getByPlaceholderText("例如 linxi") as HTMLInputElement;

    fireEvent.change(emailInput, { target: { value: "Zhou.Yue@oncue.dev" } });
    expect(handleInput.value).toBe("Zhou.Yue");

    // Once user customizes handle manually, changing email no longer overwrites it
    fireEvent.change(handleInput, { target: { value: "zhouyue_custom" } });
    fireEvent.change(emailInput, { target: { value: "other@oncue.dev" } });
    expect(handleInput.value).toBe("zhouyue_custom");
  });

  it("previews invite code from URL and pre-fills shadow display name", async () => {
    window.history.replaceState({}, "", "/?invite=oc_inv_demo123456");
    vi.spyOn(api, "previewInvite").mockResolvedValue({
      scope_id: "projx",
      scope_name: "Project-X",
      inviter_name: "老陈",
      shadow_user_id: "u_shd_1",
      shadow_display_name: "阿杰",
      shadow_task_count: 2,
      expires_at: "2026-12-10T00:00:00Z",
    });

    render(<AuthScreen initialized={true} onAuthenticated={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText(/老陈 邀请你加入「Project-X」/)).toBeInTheDocument();
    });
    expect(screen.getByText(/绑定占位席位「阿杰」（2 项待办），登录后需明确确认加入/)).toBeInTheDocument();
    const displayInput = screen.getByPlaceholderText("例如 林希") as HTMLInputElement;
    expect(displayInput.value).toBe("阿杰");
  });
});

function makeTask(partial: Partial<TaskCard> & { task_id: string; title: string }): TaskCard {
  return {
    scope_id: "default",
    creator_id: "u_me",
    assignee_id: "u_me",
    pending_handoff_to: null,
    state: "READY",
    checklist: [],
    deliverable: null,
    due_at: null,
    duration_minutes: 60,
    time_mode: "EXACT",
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
    ...partial,
  };
}

describe("Calendar overlap lanes & TaskCardRow 4-element presentation", () => {
  it("computes side-by-side lanes only for overlapping tasks within the same day", () => {
    const tSolo = makeTask({
      task_id: "t_solo",
      title: "Morning Solo",
      due_at: "2026-12-03T09:00:00",
      duration_minutes: 45,
    });
    const tOverlapA = makeTask({
      task_id: "t_ov_a",
      title: "Meeting A",
      due_at: "2026-12-03T14:00:00",
      duration_minutes: 60,
    });
    const tOverlapB = makeTask({
      task_id: "t_ov_b",
      title: "Meeting B",
      due_at: "2026-12-03T14:30:00",
      duration_minutes: 60,
    });

    const shortTasks = [
      { ...tOverlapA, duration_minutes: 15 },
      { ...tOverlapB, due_at: "2026-12-03T14:15:00", duration_minutes: 15 },
    ];
    const visualLanes = computeDayLanes(shortTasks, 48);
    expect(visualLanes.get("t_ov_a")?.lane).not.toBe(visualLanes.get("t_ov_b")?.lane);
    expect(computeDayLanes(shortTasks).get("t_ov_b")?.laneCount).toBe(1);
    const lanes = computeDayLanes([tSolo, tOverlapA, tOverlapB]);
    expect(lanes.get("t_solo")).toEqual({ lane: 0, laneCount: 1 });

    const infoA = lanes.get("t_ov_a");
    const infoB = lanes.get("t_ov_b");
    expect(infoA?.laneCount).toBe(2);
    expect(infoB?.laneCount).toBe(2);
    expect(infoA?.lane).not.toBe(infoB?.lane);
  });

  it("renders deliverable, unlinked SHADOW pill, and interactive linked-fact popover", async () => {
    const membersMap: Record<string, ScopeMember> = {
      u_shd_9: {
        scope_id: "default",
        user_id: "u_shd_9",
        display_name: "外部摄影",
        unique_aliases: [],
        status: "SHADOW",
        role: "MEMBER",
      },
    };
    const task = makeTask({
      task_id: "t_card_1",
      title: "拍摄场地照片",
      assignee_id: "u_shd_9",
      deliverable: "精选 10 张高清单片",
      fact_refs: ["f_loc"],
      linked_facts: [
        {
          fact_id: "f_loc",
          label: "主会场地址",
          definition: "路演大厅 3 楼（含舞台侧门入口）",
          value: "漕河泾 3F 路演厅",
          version: 2,
          semantic_version: 1,
          recently_updated: true,
          semantic_change_pending: false,
        },
      ],
    });

    render(
      <TaskCardRow
        task={task}
        scope={SCOPES[0]}
        allTasksById={{}}
        membersMap={membersMap}
        currentUserId="u_me"
        showAssignee={true}
        onAction={vi.fn()}
      />
    );

    expect(screen.getByText("交付：精选 10 张高清单片")).toBeInTheDocument();
    expect(screen.getByText("未加入")).toBeInTheDocument();

    const factBtn = screen.getByRole("button", { name: /主会场地址/ });
    fireEvent.click(factBtn);

    await waitFor(() => {
      expect(screen.getByText("漕河泾 3F 路演厅")).toBeInTheDocument();
      expect(screen.getByText("路演大厅 3 楼（含舞台侧门入口）")).toBeInTheDocument();
    });
  });

  it("hides user_id in SettingsDialog and adds team members via target_username", async () => {
    const searchSpy = vi.spyOn(api, "searchUsers").mockResolvedValue({
      items: [
        {
          username: "zhouyue",
          display_name: "周越",
          email_masked: "zh***@oncue.dev",
          already_in_scope: false,
        },
      ],
    });
    const addSpy = vi.spyOn(api, "addRegisteredMember").mockResolvedValue({
      outcome: "joined",
      member: {
        scope_id: "default",
        user_id: "u_2",
        username: "zhouyue",
        display_name: "周越",
        unique_aliases: [],
        status: "ACTIVE",
        role: "MEMBER",
      },
      invite: null,
      reclaimed_tasks: 0,
    });
    vi.spyOn(api, "listSessions").mockResolvedValue({ items: [] });

    useUIStore.setState({ settingsOpen: true, settingsTab: "account" });
    render(
      <SettingsDialog
        open={true}
        onOpenChange={vi.fn()}
        user={{
          user_id: "u_secret_pk_1",
          username: "linxi",
          email: "linxi@oncue.dev",
          email_verified: true,
          is_instance_admin: true,
          display_name: "林希",
          personal_scope_id: "personal/u_secret_pk_1",
          preferences: {
            work_preset: "STANDARD_9_18",
            work_start_min: 540,
            work_end_min: 1080,
            timezone: "Asia/Shanghai",
            quiet_start_min: 1320,
            quiet_end_min: 540,
            cooldown_minutes: 240,
            due_soon_minutes: 120,
    search_visibility: "exact_username" as const,
    direct_add_policy: "confirm_always" as const,
          },
        }}
        scopes={SCOPES}
        membersByScope={{
          default: [
            {
              scope_id: "default",
              user_id: "u_secret_pk_1",
              display_name: "林希",
              unique_aliases: [],
              role: "OWNER",
              status: "ACTIVE",
            },
            ...MEMBERS.default,
          ],
        }}
        capabilities={undefined}
        onChanged={vi.fn()}
      />
    );

    expect(screen.queryByText(/u_secret_pk_1/)).not.toBeInTheDocument();
    expect(screen.queryByText(/内部 UID/)).not.toBeInTheDocument();
    expect(screen.getByText("邮箱已验证")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "工作区与成员" }));
    fireEvent.change(screen.getByPlaceholderText("输入用户名、昵称或绑定邮箱搜索…"), {
      target: { value: "zhou" },
    });

    await waitFor(() => {
      expect(searchSpy).toHaveBeenCalledWith("zhou", "default");
      expect(screen.getByText("@zhouyue")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "拉入团队" }));
    await waitFor(() => {
      expect(addSpy).toHaveBeenCalledWith("default", {
        target_username: "zhouyue",
        claim_shadow_user_id: null,
      });
    });
  });

  it("unlocks AdminConsole via Step-up, gates email switch on SMTP, and manages users in slide-over drawer", async () => {
    const baseSettings = {
      registration_mode: "open" as const,
      email_verification_required: false,
      smtp_configured: false,
      smtp_host: "",
      smtp_port: 587,
      smtp_username: "",
      has_smtp_password: false,
      smtp_from: "",
      smtp_use_tls: true,
      public_base_url: "",
      updated_at: null,
    };
    const configuredSettings = {
      ...baseSettings,
      smtp_configured: true,
      smtp_host: "smtp.example.com",
      smtp_from: "noreply@oncue.dev",
    };
    const baseStats = {
      total_users: 2,
      active_users: 2,
      disabled_users: 0,
      admin_users: 1,
      verified_email_users: 1,
      active_sessions: 2,
      active_admin_sessions: 1,
      total_scopes: 3,
      total_tasks: 5,
      pending_notifications: 0,
      db_size_bytes: 65536,
    };
    const adminUserObj = {
      user_id: "u_admin_1",
      username: "linxi",
      display_name: "林希",
      email: "linxi@oncue.dev",
      is_instance_admin: true,
      is_disabled: false,
      email_verified: true,
      email_verified_at: null,
      created_at: null,
    };

    const overviewSpy = vi
      .spyOn(adminApi, "overview")
      .mockRejectedValueOnce(new ApiProblemError(401, "ADMIN_STEP_UP_REQUIRED", "请先验证密码"))
      .mockResolvedValueOnce({
        admin: adminUserObj,
        stats: baseStats,
        settings: baseSettings,
      })
      .mockResolvedValue({
        admin: adminUserObj,
        stats: baseStats,
        settings: configuredSettings,
      });
    const stepUpSpy = vi.spyOn(adminApi, "stepUp").mockResolvedValue({
      admin: adminUserObj,
      admin_token: "oc_adm_test",
      expires_at: "2026-12-01T00:00:00Z",
    });
    vi.spyOn(adminApi, "listUsers").mockResolvedValue({ items: [adminUserObj], total: 1 });
    vi.spyOn(adminApi, "auditLogs").mockResolvedValue({ items: [] });
    const patchSettingsSpy = vi.spyOn(adminApi, "patchSettings").mockResolvedValue({
      settings: { ...configuredSettings, email_verification_required: true },
    });

    render(
      <AdminConsole
        user={{
          user_id: "u_admin_1",
          username: "linxi",
          email: "linxi@oncue.dev",
          is_instance_admin: true,
          display_name: "林希",
          personal_scope_id: "personal/u_admin_1",
          preferences: {
            work_preset: "STANDARD_9_18",
            work_start_min: 540,
            work_end_min: 1080,
            timezone: "Asia/Shanghai",
            quiet_start_min: 1320,
            quiet_end_min: 540,
            cooldown_minutes: 240,
            due_soon_minutes: 120,
    search_visibility: "exact_username" as const,
    direct_add_policy: "confirm_always" as const,
          },
        }}
        userLoading={false}
        adminEnabled={true}
        onBackWorkspace={vi.fn()}
        onGoLogin={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText("确认管理员身份")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText("输入密码"), {
      target: { value: "password123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "继续" }));

    await waitFor(() => {
      expect(stepUpSpy).toHaveBeenCalledWith("password123");
      expect(overviewSpy).toHaveBeenCalledTimes(2);
      expect(screen.getByText("OnCue")).toBeInTheDocument();
    });

    // Without SMTP configured, email verification switch stays disabled with link to mail settings
    fireEvent.click(screen.getByRole("button", { name: "注册与认证" }));
    const disabledSwitch = screen.getByRole("switch", { name: "开启注册邮箱验证" });
    expect(disabledSwitch).toBeDisabled();
    expect(screen.getByText("需先配置 SMTP 发信服务后开启")).toBeInTheDocument();

    // Open Users view and slide-over drawer -> zero non-standard verification-link buttons
    fireEvent.click(screen.getByRole("button", { name: /用户/ }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "管理" })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "管理" }));
    await waitFor(() => {
      expect(screen.getByLabelText("用户管理抽屉：林希")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: /验证链接/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "关闭用户抽屉" }));

    // No manual refresh button exists; pure SSE broadcast syncs SMTP-configured state
    expect(screen.queryByRole("button", { name: "刷新" })).not.toBeInTheDocument();
    await act(async () => {
      useUIStore.getState().bumpAdminSync();
    });
    fireEvent.click(screen.getByRole("button", { name: "注册与认证" }));
    const enabledSwitch = await waitFor(() => {
      const sw = screen.getByRole("switch", { name: "开启注册邮箱验证" });
      expect(sw).not.toBeDisabled();
      return sw;
    });
    fireEvent.click(enabledSwitch);
    expect(enabledSwitch).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("button", { name: "保存更改" }));

    await waitFor(() => {
      expect(patchSettingsSpy).toHaveBeenCalledWith({
        registration_mode: "open",
        email_verification_required: true,
      });
    });
  });

  it("populates InboxView rebalance handoff dropdown from team_a_scope_id and guards TaskCardRow accept action", async () => {
    const membersByScope: Record<string, ScopeMember[]> = {
      team_a: [
        {
          scope_id: "team_a",
          user_id: "u_me",
          display_name: "林希",
          unique_aliases: [],
          status: "ACTIVE",
          role: "MEMBER",
        },
        {
          scope_id: "team_a",
          user_id: "u_a_colleague",
          display_name: "TeamA队友",
          unique_aliases: [],
          status: "ACTIVE",
          role: "MEMBER",
        },
      ],
      team_b: [
        {
          scope_id: "team_b",
          user_id: "u_b_colleague",
          display_name: "TeamB成员",
          unique_aliases: [],
          status: "ACTIVE",
          role: "MEMBER",
        },
      ],
    };

    render(
      <InboxView
        cancelledNotices={[]}
        conflicts={[]}
        pendingConfirm={[]}
        slotRequests={[]}
        myRebalances={[
          {
            rebalance_id: "rb_1",
            viewer_role: "mediator",
            user_id: "u_me",
            team_a_task_id: "t_a_1",
            team_a_task_title: "A组评审",
            team_a_scope_id: "team_a",
            team_b_scope_id: "team_b",
            team_b_title: "B组应急",
            proposed_new_start_at: "2026-12-03T16:00:00Z",
            proposed_new_end_at: "2026-12-03T17:00:00Z",
            slack_summary: "无雪崩",
            status: "PENDING_USER",
            attempt_count: 1,
            version: 1,
          },
        ]}
        teamAApprovals={[]}
        scopesById={{}}
        membersMap={{}}
        membersByScope={membersByScope}
        currentUserId="u_me"
        onTaskAction={vi.fn()}
        onRebalanceDecide={vi.fn()}
        onRebalanceTeamARespond={vi.fn()}
        onRebalanceWithdraw={vi.fn()}
      />
    );

    const handoffTrigger = screen.getByRole("combobox", { name: "选择转交同事" });
    fireEvent.click(handoffTrigger);
    const handoffList = await screen.findByRole("listbox", { name: "选择转交同事" });
    expect(within(handoffList).getByRole("option", { name: "TeamA队友" })).toBeInTheDocument();
    expect(within(handoffList).queryByRole("option", { name: "TeamB成员" })).not.toBeInTheDocument();

    cleanup();

    const handoffToOther = makeTask({
      task_id: "t_h_other",
      title: "转派给周越",
      state: "PENDING_CONFIRM",
      assignee_id: "u_me",
      pending_handoff_to: "u_zhou",
    });
    render(
      <TaskCardRow
        task={handoffToOther}
        scope={SCOPES[0]}
        allTasksById={{}}
        membersMap={{
          u_zhou: MEMBERS.default[1],
        }}
        currentUserId="u_me"
        showAssignee={true}
        onAction={vi.fn()}
      />
    );
    expect(screen.queryByRole("button", { name: "接受" })).not.toBeInTheDocument();
    expect(screen.getByText("待对方确认")).toBeInTheDocument();

    cleanup();

    render(
      <TaskCardRow
        task={handoffToOther}
        scope={SCOPES[0]}
        allTasksById={{}}
        membersMap={{
          u_zhou: MEMBERS.default[1],
        }}
        currentUserId="u_zhou"
        showAssignee={true}
        onAction={vi.fn()}
      />
    );
    expect(screen.getByRole("button", { name: "接受" })).toBeInTheDocument();
  });

  it("classifies timing status accurately and packs overdue tasks into non-overlapping slots", () => {
    const now = new Date(2026, 11, 1, 16, 12, 0).getTime(); // Dec 1, 16:12 local
    const tOverdue = makeTask({
      task_id: "t_ov",
      title: "上午逾期任务",
      due_at: new Date(2026, 11, 1, 10, 0, 0).toISOString(),
      duration_minutes: 60,
    });
    const tInProgress = makeTask({
      task_id: "t_prog",
      title: "正在进行中",
      due_at: new Date(2026, 11, 1, 16, 0, 0).toISOString(),
      duration_minutes: 60,
    });
    const tSoon = makeTask({
      task_id: "t_soon",
      title: "即将到来",
      due_at: new Date(2026, 11, 1, 17, 15, 0).toISOString(),
      duration_minutes: 60,
    });

    expect(getTaskTimingStatus(tOverdue, now)?.kind).toBe("overdue");
    expect(getTaskTimingStatus(tInProgress, now)?.kind).toBe("in_progress");
    expect(getTaskTimingStatus(tSoon, now)?.kind).toBe("due_soon");

    // 16:12 + 5m -> ceil(16:17) = 16:30 overlaps 16:00-17:00 & 17:15-18:15 -> jumps cleanly past 18:15!
    const planned = planSlotsAfterNow(
      [tOverdue],
      [tOverdue, tInProgress, tSoon],
      now,
      "after_now"
    );
    expect(planned).toHaveLength(1);
    const chosen = new Date(planned[0].newDueIso);
    expect(chosen.getHours()).toBe(18);
    expect(chosen.getMinutes()).toBe(15);
  });

  it("caps large team member filter pills cleanly and supports searchable popover filtering", async () => {
    const manyMembers: ScopeMember[] = Array.from({ length: 15 }, (_, idx) => ({
      scope_id: "default",
      user_id: idx === 0 ? "u_me" : `u_${idx}`,
      username: idx === 0 ? "linxi" : `dev_${idx}`,
      display_name: idx === 0 ? "林希" : idx === 12 ? "赵敏杰" : `成员${idx}`,
      unique_aliases: [],
      status: idx === 14 ? "SHADOW" : "ACTIVE",
      role: idx === 0 ? "OWNER" : "MEMBER",
    }));
    const onSelect = vi.fn();

    render(
      <MemberFilterBar
        members={manyMembers}
        tasks={[
          makeTask({ task_id: "t_1", title: "测试", assignee_id: "u_1" }),
        ]}
        currentUserId="u_me"
        selectedMemberId="ALL"
        onSelect={onSelect}
        onOpenInvite={vi.fn()}
      />
    );

    expect(screen.getByRole("button", { name: "全部成员（15）" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "只看我" })).toBeInTheDocument();
    const moreBtn = screen.getByRole("button", { name: "展开更多团队成员筛选" });
    expect(moreBtn).toHaveTextContent("更多成员（+10）");

    fireEvent.click(moreBtn);
    const searchInput = await screen.findByPlaceholderText("筛选成员姓名、@账号或别名…");
    fireEvent.change(searchInput, { target: { value: "@dev_12" } });

    const targetItem = await screen.findByRole("button", { name: /赵敏杰/ });
    fireEvent.click(targetItem);
    expect(onSelect).toHaveBeenCalledWith("u_12");
  });

  it("keeps TaskCardRow quick-reschedule before primary button and offers batch overdue migration on NowCue", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 11, 1, 16, 15, 0));
      const tPast1 = makeTask({
        task_id: "t_p1",
        title: "上午评审",
        due_at: new Date(2026, 11, 1, 10, 0, 0).toISOString(),
        duration_minutes: 60,
      });
      const tPast2 = makeTask({
        task_id: "t_p2",
        title: "接口对账",
        due_at: new Date(2026, 11, 1, 13, 0, 0).toISOString(),
        duration_minutes: 60,
      });
      const tFuture = makeTask({
        task_id: "t_f1",
        title: "晚间发布",
        due_at: new Date(2026, 11, 1, 19, 0, 0).toISOString(),
        duration_minutes: 60,
      });

      const onBatchMigrateOverdue = vi.fn().mockResolvedValue(undefined);
      const onQuickReschedule = vi.fn().mockResolvedValue(undefined);

      const { container } = render(
        <TimelineView
          tasks={[tPast1, tPast2, tFuture]}
          flexTasks={[]}
          allTasksById={{}}
          scopesById={{ default: SCOPES[0] }}
          membersMap={MEMBERS.default.reduce<Record<string, ScopeMember>>((acc, m) => {
            acc[m.user_id] = m;
            return acc;
          }, {})}
          currentUserId="u_me"
          showAssignee={true}
          onAction={vi.fn()}
          onQuickReschedule={onQuickReschedule}
          onBatchMigrateOverdue={onBatchMigrateOverdue}
        />
      );

      // Verify right-side button order on first card: [Clock] -> [完成] -> [Inspector]
      const articles = container.querySelectorAll("article");
      expect(articles).toHaveLength(3);
      const firstCardBtns = Array.from(articles[0].querySelectorAll("button")).map(
        (b) => b.getAttribute("aria-label") || b.textContent?.trim()
      );
      const clockIdx = firstCardBtns.indexOf("快捷改期");
      const completeIdx = firstCardBtns.indexOf("完成");
      const inspectorIdx = firstCardBtns.indexOf("查看任务详情");
      expect(clockIdx).toBeGreaterThan(-1);
      expect(completeIdx).toBe(clockIdx + 1);
      expect(inspectorIdx).toBe(completeIdx + 1);

      // Verify NowCue batch overdue popover trigger appears for the 2 overdue tasks
      const migrateBtn = screen.getByRole("button", { name: /调整 2 项逾期/ });
      fireEvent.click(migrateBtn);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /顺延至此刻后/ }));
      });
      expect(onBatchMigrateOverdue).toHaveBeenCalledTimes(1);
      expect(onBatchMigrateOverdue.mock.calls[0][1]).toBe("after_now");
      expect(onBatchMigrateOverdue.mock.calls[0][0]).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cleans up AppShell brand lockup, deduplicates help, and consolidates admin & logout into the bottom-left account menu", async () => {
    const onOpenAdmin = vi.fn();
    const onLogout = vi.fn().mockResolvedValue(undefined);
    const adminUser = {
      user_id: "u_admin",
      username: "linxi",
      email: "linxi@oncue.dev",
      is_instance_admin: true,
      display_name: "林希",
      personal_scope_id: "personal/u_admin",
      preferences: {
        work_preset: "STANDARD_9_18" as const,
        work_start_min: 540,
        work_end_min: 1080,
        timezone: "Asia/Shanghai",
        quiet_start_min: null,
        quiet_end_min: null,
        cooldown_minutes: 30,
        due_soon_minutes: 120,
    search_visibility: "exact_username" as const,
    direct_add_policy: "confirm_always" as const,
      },
    };

    const { rerender } = render(
      <AppShell
        user={adminUser}
        scopes={SCOPES}
        myScheduledCount={3}
        inboxCount={1}
        factsCount={2}
        reconnecting={false}
        onOpenAdmin={onOpenAdmin}
        onLogout={onLogout}
        onCreateScope={vi.fn()}
      >
        <div>内容区域</div>
      </AppShell>
    );

    expect(screen.getByText("OnCue", { selector: "span" })).toBeInTheDocument();
    expect(screen.queryByText("CUE")).not.toBeInTheDocument();

    const helpButtons = screen.getAllByRole("button", { name: /快捷键/ });
    expect(helpButtons).toHaveLength(1);
    fireEvent.click(helpButtons[0]);
    expect(useUIStore.getState().shortcutsOpen).toBe(true);

    // Logout & Admin must not be prominently rendered outside the account menu
    expect(screen.queryByRole("button", { name: /管理后台/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /退出/ })).not.toBeInTheDocument();

    // Open account popover from bottom-left profile trigger
    const menuTrigger = screen.getByRole("button", { name: "账号菜单" });
    fireEvent.click(menuTrigger);

    expect(await screen.findByRole("button", { name: "账号与偏好设置" })).toBeInTheDocument();
    const scopeMgmtBtn = screen.getByRole("button", { name: "工作区与成员" });
    expect(screen.getByRole("button", { name: "管理后台" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "退出登录" })).toBeInTheDocument();

    fireEvent.click(scopeMgmtBtn);
    expect(useUIStore.getState().settingsOpen).toBe(true);
    expect(useUIStore.getState().settingsTab).toBe("scopes");

    fireEvent.click(menuTrigger);
    const adminItem = await screen.findByRole("button", { name: "管理后台" });
    fireEvent.click(adminItem);
    expect(onOpenAdmin).toHaveBeenCalledTimes(1);

    fireEvent.click(menuTrigger);
    const logoutItem = await screen.findByRole("button", { name: "退出登录" });
    await act(async () => {
      fireEvent.click(logoutItem);
    });
    expect(onLogout).toHaveBeenCalledTimes(1);

    // Non-admin user must not see 管理后台 inside the popover
    rerender(
      <AppShell
        user={{ ...adminUser, is_instance_admin: false }}
        scopes={SCOPES}
        myScheduledCount={3}
        inboxCount={1}
        factsCount={2}
        reconnecting={false}
        onOpenAdmin={onOpenAdmin}
        onLogout={onLogout}
        onCreateScope={vi.fn()}
      >
        <div>内容区域</div>
      </AppShell>
    );

    fireEvent.click(screen.getByRole("button", { name: "账号菜单" }));
    await screen.findByRole("button", { name: "退出登录" });
    expect(screen.queryByRole("button", { name: "管理后台" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "账号菜单" }));
  });

  it("renders FlexibleBacklogDock prominently at the top of TimelineView with 1-click schedule & complete", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 11, 1, 14, 0, 0));
      const flexTask = makeTask({
        task_id: "t_flex_1",
        title: "整理周报模板",
        time_mode: "FLEXIBLE",
        duration_minutes: 45,
      });
      const scheduledTask = makeTask({
        task_id: "t_sched_1",
        title: "架构评审",
        time_mode: "EXACT",
        due_at: new Date(2026, 11, 1, 15, 0, 0).toISOString(),
        duration_minutes: 60,
      });
      const onAction = vi.fn().mockResolvedValue(undefined);
      const onQuickReschedule = vi.fn().mockResolvedValue(undefined);

      const { container } = render(
        <TimelineView
          tasks={[scheduledTask]}
          flexTasks={[flexTask]}
          allTasksById={{}}
          scopesById={{ default: SCOPES[0] }}
          membersMap={MEMBERS.default.reduce<Record<string, ScopeMember>>((acc, m) => {
            acc[m.user_id] = m;
            return acc;
          }, {})}
          currentUserId="u_me"
          showAssignee={false}
          onAction={onAction}
          onQuickReschedule={onQuickReschedule}
        />
      );

      const dock = screen.getByRole("region", { name: "本周弹性任务" });
      expect(dock).toBeInTheDocument();
      expect(screen.getByText("1 项待排期")).toBeInTheDocument();
      expect(screen.getByText("整理周报模板")).toBeInTheDocument();

      // Top dock renders before timeline day heading in document order
      const dayHeading = screen.getByRole("heading", { name: /今天/ });
      expect(
        Boolean(dock.compareDocumentPosition(dayHeading) & Node.DOCUMENT_POSITION_FOLLOWING)
      ).toBe(true);
      expect(container.querySelector("section button")).toBeTruthy();

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "顺延至此刻后" }));
      });
      expect(onQuickReschedule).toHaveBeenCalledTimes(1);
      expect(onQuickReschedule.mock.calls[0][0].task_id).toBe("t_flex_1");
      expect(onQuickReschedule.mock.calls[0][2]).toBe(45);

      await act(async () => {
        fireEvent.click(dock.querySelectorAll("button")[dock.querySelectorAll("button").length - 1]);
      });
      expect(onAction).toHaveBeenCalledWith(flexTask, "complete");
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides BYOK key form by default in SettingsDialog and shows managed AI quota + pre-due reminder preferences", async () => {
    const sampleUser = {
      user_id: "u_me",
      username: "linxi",
      email: "linxi@oncue.dev",
      display_name: "林希",
      is_instance_admin: false,
      personal_scope_id: "personal/u_me",
      preferences: {
        work_preset: "STANDARD_9_18" as const,
        work_start_min: 540,
        work_end_min: 1080,
        timezone: "Asia/Shanghai",
        quiet_start_min: 1320,
        quiet_end_min: 540,
        cooldown_minutes: 30,
        due_soon_minutes: 120,
    search_visibility: "exact_username" as const,
    direct_add_policy: "confirm_always" as const,
      },
    };

    const getLlmSpy = vi.spyOn(api, "getLLMConfig").mockResolvedValue({
      configured: true,
      source: "managed_official",
      allow_user_byok: false,
      base_url: "",
      model: "",
      planning_model: "",
      negotiation_model: "",
      has_api_key: false,
      ai_quota: {
        owner_type: "user",
        owner_id: "u_1",
        plan_id: "free",
        plan_name: "Free",
        daily_limit: 20,
        used_today: 3,
        remaining_today: 17,
        unlimited_reason: null,
      },
    });
    const patchPrefsSpy = vi.spyOn(api, "patchPreferences").mockResolvedValue({ user: sampleUser });

    useUIStore.setState({ settingsOpen: true, settingsTab: "llm" });

    const { rerender } = render(
      <SettingsDialog
        open={true}
        onOpenChange={vi.fn()}
        user={sampleUser}
        scopes={SCOPES}
        membersByScope={MEMBERS}
        capabilities={{
          api_version: "1",
          server_version: "0.1.0",
          initialized: true,
          registration_open: true,
          allow_user_byok: false,
          quota_enforcement_enabled: true,
          storage_backend: "sqlite",
          llm_configured: true,
          llm_source: "managed_official",
          llm_roles: { extraction: true },
        }}
        onChanged={vi.fn()}
      />
    );

    expect(await screen.findByText("已用 3 / 20 次")).toBeInTheDocument();
    expect(screen.getByText("站点托管 AI 服务")).toBeInTheDocument();
    expect(screen.getByText("Free")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("https://api.openai.com/v1")).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("sk-...")).not.toBeInTheDocument();

    // Switch to prefs tab and save due_soon_minutes = 60 via CueSelect
    fireEvent.click(screen.getByRole("button", { name: "日程偏好" }));
    const dueCombo = await screen.findByRole("combobox", { name: "开始前提醒时间" });
    fireEvent.click(dueCombo);
    const dueOption = await screen.findByRole("option", { name: "开始前 1 小时" });
    fireEvent.click(dueOption);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存偏好" }));
    });
    expect(patchPrefsSpy).toHaveBeenCalledWith(
      expect.objectContaining({ due_soon_minutes: 60 })
    );

    // When instance enables allow_user_byok=true, developer override inputs appear cleanly
    getLlmSpy.mockResolvedValue({
      configured: true,
      source: "managed_official",
      allow_user_byok: true,
      base_url: "https://dev.local/v1",
      model: "",
      planning_model: "",
      negotiation_model: "",
      has_api_key: false,
      ai_quota: {
        owner_type: "user",
        owner_id: "u_1",
        plan_id: "free",
        plan_name: "Free",
        daily_limit: 20,
        used_today: 3,
        remaining_today: 17,
      },
    });
    const capsByok = {
      api_version: "1",
      server_version: "0.1.0",
      initialized: true,
      registration_open: true,
      allow_user_byok: true,
      quota_enforcement_enabled: true,
      storage_backend: "sqlite",
      llm_configured: true,
      llm_source: "managed_official" as const,
      llm_roles: { extraction: true },
    };
    rerender(
      <SettingsDialog
        open={true}
        onOpenChange={vi.fn()}
        user={sampleUser}
        scopes={SCOPES}
        membersByScope={MEMBERS}
        capabilities={capsByok}
        onChanged={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "AI 服务与额度" }));
    expect(await screen.findByDisplayValue("https://dev.local/v1")).toBeInTheDocument();
    expect(screen.getByText("自定义模型接口")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("https://api.openai.com/v1")).toBeInTheDocument();
  });

  it("renders AdminConsole AI 模型与额度 tab and dispatches plan_tier updates", async () => {
    const adminUser = {
      user_id: "u_admin",
      username: "linxi",
      email: "linxi@oncue.dev",
      display_name: "林希",
      is_instance_admin: true,
      personal_scope_id: "personal/u_admin",
      preferences: {
        work_preset: "STANDARD_9_18" as const,
        work_start_min: 540,
        work_end_min: 1080,
        timezone: "Asia/Shanghai",
        quiet_start_min: null,
        quiet_end_min: null,
        cooldown_minutes: 30,
        due_soon_minutes: 120,
    search_visibility: "exact_username" as const,
    direct_add_policy: "confirm_always" as const,
      },
    };
    const settingsPayload = {
      registration_mode: "open" as const,
      email_verification_required: false,
      smtp_configured: false,
      smtp_host: "",
      smtp_port: 587,
      smtp_username: "",
      has_smtp_password: false,
      smtp_from: "",
      smtp_use_tls: true,
      public_base_url: "",
      llm_base_url: "https://api.example.com/v1",
      llm_model: "gpt-4o-mini",
      llm_planning_model: "",
      llm_negotiation_model: "",
      has_llm_api_key: true,
      llm_configured: true,
      llm_source: "admin_db" as const,
      allow_user_byok: false,
      quota_enforcement_enabled: true,
      updated_at: null,
    };

    vi.spyOn(adminApi, "overview").mockResolvedValue({
      admin: {
        user_id: "u_admin",
        username: "linxi",
        display_name: "林希",
        email: "linxi@oncue.dev",
        is_instance_admin: true,
        is_disabled: false,
        email_verified: true,
        email_verified_at: null,
        created_at: null,
      },
      stats: {
        total_users: 2,
        active_users: 2,
        disabled_users: 0,
        admin_users: 1,
        verified_email_users: 2,
        active_sessions: 1,
        active_admin_sessions: 1,
        total_scopes: 2,
        total_tasks: 5,
        pending_notifications: 0,
        db_size_bytes: 4096,
      },
      settings: settingsPayload,
    });
    vi.spyOn(adminApi, "listUsers").mockResolvedValue({
      items: [
        {
          user_id: "u_free",
          username: "zhouyue",
          display_name: "周越",
          email: "zhou@oncue.dev",
          is_instance_admin: false,
          is_disabled: false,
          email_verified: true,
          email_verified_at: null,
          created_at: null,
        },
      ],
      total: 1,
    });
    vi.spyOn(adminApi, "auditLogs").mockResolvedValue({ items: [] });
    const patchSettingsSpy = vi.spyOn(adminApi, "patchSettings").mockResolvedValue({
      settings: { ...settingsPayload },
    });
    vi.spyOn(adminApi, "patchUser").mockResolvedValue({
      user: {
        user_id: "u_free",
        username: "zhouyue",
        display_name: "周越",
        email: "zhou@oncue.dev",
        is_instance_admin: false,
        is_disabled: false,
        email_verified: true,
        email_verified_at: null,
        created_at: null,
      },
    });

    render(
      <AdminConsole
        user={adminUser}
        userLoading={false}
        adminEnabled={true}
        onBackWorkspace={vi.fn()}
        onGoLogin={vi.fn()}
      />
    );

    const aiNavBtn = await screen.findByRole("button", { name: "AI 模型与额度" });
    fireEvent.click(aiNavBtn);

    expect(await screen.findByText("站点大模型路由")).toBeInTheDocument();
    expect(screen.queryByLabelText(/免费版每日 AI 额度/)).not.toBeInTheDocument();
    expect(screen.getByText(/商业计费扩展统一维护/)).toBeInTheDocument();
    expect(patchSettingsSpy).not.toHaveBeenCalled();

    // Users drawer no longer exposes legacy plan_tier selector
    fireEvent.click(screen.getByRole("button", { name: /^用户/ }));
    const manageBtn = await screen.findByRole("button", { name: "管理" });
    fireEvent.click(manageBtn);
    expect(screen.queryByRole("combobox", { name: "用户 AI 套餐等级" })).not.toBeInTheDocument();
  });

  it("dispatches browser Notification only when opted in and permission granted", () => {
    const mockNotifCalls: Array<{ title: string; body?: string }> = [];
    const origNotif = window.Notification;
    class MockNotification {
      static permission: NotificationPermission = "granted";
      onclick: (() => void) | null = null;
      constructor(title: string, opts?: NotificationOptions) {
        mockNotifCalls.push({ title, body: opts?.body });
      }
      close() {}
    }
    Object.defineProperty(window, "Notification", {
      configurable: true,
      writable: true,
      value: MockNotification,
    });

    try {
      setDesktopNotificationEnabled(false);
      expect(getDesktopNotificationEnabled()).toBe(false);
      expect(showDesktopNotification({ title: "未开启不应弹窗" })).toBe(false);
      expect(mockNotifCalls).toHaveLength(0);

      setDesktopNotificationEnabled(true);
      expect(
        showDesktopNotification({ title: "即将到期：测试任务", body: "距离截止还有 30 分钟" })
      ).toBe(true);
      expect(mockNotifCalls).toEqual([
        { title: "即将到期：测试任务", body: "距离截止还有 30 分钟" },
      ]);
    } finally {
      Object.defineProperty(window, "Notification", {
        configurable: true,
        writable: true,
        value: origNotif,
      });
    }
  });

  it("supports keyboard navigation and custom option selection on CueSelect", async () => {
    const onValueChange = vi.fn();
    render(
      <CueSelect
        ariaLabel="测试时长"
        value="60"
        onValueChange={onValueChange}
        options={[
          { value: "30", label: "30 分钟", badge: "短" },
          { value: "60", label: "1 小时" },
          { value: "90", label: "1.5 小时" },
        ]}
      />
    );

    const trigger = screen.getByRole("combobox", { name: "测试时长" });
    expect(trigger).toHaveTextContent("1 小时");

    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    await screen.findByRole("listbox", { name: "测试时长" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(onValueChange).toHaveBeenCalledWith("90");
  });

  it("renders InspectorDrawer with inline ghost checklist row, CueSegmented, CueSelect, header overflow menu, and sticky save bar", async () => {
    vi.spyOn(api, "taskHistory").mockResolvedValue({ items: [] });
    vi.spyOn(api, "ripplePreview").mockResolvedValue({
      task_id: "t_insp",
      proposed_due_at: new Date(2026, 11, 2, 10, 0, 0).toISOString(),
      proposed_duration_minutes: 60,
      has_hard_conflict: false,
      has_negotiable_conflict: false,
      causes_cascade: false,
      conflicting_blocks: [],
      downstream_impacts: [],
    });
    vi.spyOn(api, "radar").mockResolvedValue({
      user_id: "u_zhou",
      active_task_count: 1,
      blocks: [],
      suggested_slots: [],
    });

    const sampleTask = makeTask({
      task_id: "t_insp",
      title: "设计评审会",
      checklist: ["核对周网格样式"],
      deliverable: "评审纪要.md",
      time_mode: "EXACT",
      due_at: new Date(2026, 11, 2, 10, 0, 0).toISOString(),
      duration_minutes: 60,
    });
    const onPatchTask = vi.fn().mockResolvedValue(undefined);
    useUIStore.setState({ inspectedTaskId: "t_insp" });

    render(
      <InspectorDrawer
        task={sampleTask}
        scope={SCOPES[0]}
        members={MEMBERS.default}
        currentUserId="u_me"
        onPatchTask={onPatchTask}
        onAction={vi.fn()}
        onAckFact={vi.fn()}
      />
    );

    // Wait for async taskHistory / ripple effects inside InspectorDrawer
    expect(await screen.findByText("无后续关联任务")).toBeInTheDocument();

    // "+ 加一条" button is gone; replaced by direct inline dashed ghost row
    expect(screen.queryByRole("button", { name: /\+ 加一条/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "保存修改" })).not.toBeInTheDocument();

    const ghostInput = screen.getByLabelText("添加执行步骤") as HTMLInputElement;
    fireEvent.change(ghostInput, { target: { value: "检查浏览器适配" } });
    fireEvent.keyDown(ghostInput, { key: "Enter" });

    // Adding step immediately shows numbered item & slides in sticky Save footer
    expect(screen.getByDisplayValue("检查浏览器适配")).toBeInTheDocument();
    const saveBtn = await screen.findByRole("button", { name: /保存更改/ });
    await act(async () => {
      fireEvent.click(saveBtn);
    });
    expect(onPatchTask).toHaveBeenCalledWith(
      "t_insp",
      { checklist: ["核对周网格样式", "检查浏览器适配"] },
      1
    );

    // Segmented mode control + custom CueSelect duration
    expect(screen.getByRole("radiogroup", { name: "时间模式" })).toBeInTheDocument();
    const durCombo = screen.getByRole("combobox", { name: "预计时长" });
    fireEvent.click(durCombo);
    const opt90 = await screen.findByRole("option", { name: "1.5 小时" });
    fireEvent.click(opt90);
    expect(durCombo).toHaveTextContent("1.5 小时");

    // Secondary actions stay tucked in the header overflow menu until opened
    expect(screen.queryByRole("button", { name: /完成并交接/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "更多任务操作" }));
    expect(await screen.findByRole("button", { name: /完成并交接/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /申请改期/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /取消此任务/ })).toBeInTheDocument();
  });

  it("shows plain-language stage copy and elapsed wait reassurance inside Composer after 3s and 6s", () => {
    vi.useFakeTimers();
    let unmount: (() => void) | undefined;
    try {
      const ref = createRef<HTMLTextAreaElement>();
      ({ unmount } = render(
        <Composer
          scopes={SCOPES}
          membersByScope={MEMBERS}
          capabilities={{
            api_version: "1",
            server_version: "0.2.0",
            initialized: true,
            registration_open: true,
            email_verification_required: false,
            llm_configured: true,
            llm_source: "managed_official",
            allow_user_byok: false,
            admin_enabled: true,
            storage_backend: "sqlite",
            llm_roles: { extraction: true, planning: true, negotiation: true },
          }}
          currentUserId="u_me"
          liveStage={{ run_id: "run_wait_1", stage: "extracting" }}
          textareaRef={ref}
          onCreatedTask={vi.fn()}
          onRunStarted={vi.fn()}
        />
      ));

      expect(screen.getByRole("status")).toHaveTextContent("正在逐条整理待办事项…");
      expect(screen.queryByText(/已等待/)).not.toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(3100);
      });
      expect(screen.getByText("已等待 3 秒")).toBeInTheDocument();
      expect(screen.queryByText(/无需重复点击/)).not.toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(screen.getByText("已等待 6 秒")).toBeInTheDocument();
      expect(screen.getByText(/内容较长，正在处理请稍候/)).toBeInTheDocument();
    } finally {
      unmount?.();
      vi.useRealTimers();
    }
  });

  it("renders AdminConsole Prompt 策略 tab, saves new version, and rolls back to default", async () => {
    const adminUser = {
      user_id: "u_admin_p",
      username: "linxi",
      email: "linxi@oncue.dev",
      display_name: "林希",
      is_instance_admin: true,
      personal_scope_id: "personal/u_admin_p",
      preferences: {
        work_preset: "STANDARD_9_18" as const,
        work_start_min: 540,
        work_end_min: 1080,
        timezone: "Asia/Shanghai",
        quiet_start_min: null,
        quiet_end_min: null,
        cooldown_minutes: 30,
        due_soon_minutes: 120,
    search_visibility: "exact_username" as const,
    direct_add_policy: "confirm_always" as const,
      },
    };
    const defaultPrompt = {
      prompt_key: "ingest_extract",
      title: "多语言捕捉与语义抽取 (Ingest Extract)",
      description: "主提取节点提示词",
      role: "extraction",
      variables: ["calendar_ref", "scope_id"],
      default_content: "Default template {{calendar_ref}}",
      active_content: "Default template {{calendar_ref}}",
      active_version: 0,
      is_override: false,
      updated_by: null,
      updated_at: null,
      versions: [],
    };
    const savedPrompt = {
      ...defaultPrompt,
      active_content: "Updated v1 {{calendar_ref}}",
      active_version: 1,
      is_override: true,
      updated_by: "@linxi",
      updated_at: "2026-12-01T12:00:00Z",
      versions: [
        {
          version: 1,
          content: "Updated v1 {{calendar_ref}}",
          is_active: true,
          change_note: "自定义规则",
          updated_by: "@linxi",
          created_at: "2026-12-01T12:00:00Z",
        },
      ],
    };

    vi.spyOn(adminApi, "overview").mockResolvedValue({
      admin: {
        user_id: "u_admin_p",
        username: "linxi",
        display_name: "林希",
        email: "linxi@oncue.dev",
        is_instance_admin: true,
        is_disabled: false,
        email_verified: true,
        email_verified_at: null,
        created_at: null,
      },
      stats: {
        total_users: 1,
        active_users: 1,
        disabled_users: 0,
        admin_users: 1,
        verified_email_users: 1,
        active_sessions: 1,
        active_admin_sessions: 1,
        total_scopes: 1,
        total_tasks: 1,
        pending_notifications: 0,
        db_size_bytes: 2048,
      },
      settings: {
        registration_mode: "open",
        email_verification_required: false,
        smtp_configured: false,
        smtp_host: "",
        smtp_port: 587,
        smtp_username: "",
        has_smtp_password: false,
        smtp_from: "",
        smtp_use_tls: true,
        public_base_url: "",
        updated_at: null,
      },
    });
    vi.spyOn(adminApi, "listUsers").mockResolvedValue({ items: [], total: 0 });
    vi.spyOn(adminApi, "auditLogs").mockResolvedValue({ items: [] });
    const listPromptsSpy = vi.spyOn(adminApi, "listPrompts").mockResolvedValue({ items: [defaultPrompt] });
    const updatePromptSpy = vi.spyOn(adminApi, "updatePrompt").mockResolvedValue({ prompt: savedPrompt });
    const rollbackPromptSpy = vi.spyOn(adminApi, "rollbackPrompt").mockResolvedValue({ prompt: defaultPrompt });

    render(
      <AdminConsole
        user={adminUser}
        userLoading={false}
        adminEnabled={true}
        onBackWorkspace={vi.fn()}
        onGoLogin={vi.fn()}
      />
    );

    const promptTabBtn = await screen.findByRole("button", { name: "Prompt 策略" });
    fireEvent.click(promptTabBtn);

    expect(await screen.findByText("数据库版本化 Prompt 策略")).toBeInTheDocument();
    expect(listPromptsSpy).toHaveBeenCalledTimes(1);

    const editor = screen.getByLabelText("Prompt 模板正文");
    fireEvent.change(editor, { target: { value: "Updated v1 {{calendar_ref}}" } });
    fireEvent.change(screen.getByPlaceholderText(/变更说明/), { target: { value: "自定义规则" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存新版本" }));
    });
    expect(updatePromptSpy).toHaveBeenCalledWith("ingest_extract", {
      content: "Updated v1 {{calendar_ref}}",
      change_note: "自定义规则",
    });

    const resetBtn = await screen.findByRole("button", { name: "恢复内置默认" });
    fireEvent.click(resetBtn);
    expect(rollbackPromptSpy).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "确认恢复" }));
    });
    expect(rollbackPromptSpy).toHaveBeenCalledWith("ingest_extract", 0);
  });

  it("shows perspective capsule in Composer for English second-person DM snippets", () => {
    const ref = createRef<HTMLTextAreaElement>();
    render(
      <Composer
        scopes={SCOPES}
        membersByScope={MEMBERS}
        capabilities={{
          api_version: "1",
          server_version: "0.2.0",
          initialized: true,
          registration_open: true,
          email_verification_required: false,
          llm_configured: true,
          llm_source: "managed_official",
          allow_user_byok: false,
          admin_enabled: true,
          storage_backend: "sqlite",
          llm_roles: { extraction: true, planning: true, negotiation: true },
        }}
        currentUserId="u_me"
        liveStage={null}
        textareaRef={ref}
        onCreatedTask={vi.fn()}
        onRunStarted={vi.fn()}
      />
    );
    const input = screen.getByPlaceholderText(/输入安排，或直接粘贴/);
    fireEvent.change(input, { target: { value: "Can you send me the slides tomorrow?" } });
    expect(screen.getByText("这条消息是谁发给谁的？")).toBeInTheDocument();
  });

  it("hides commercial Free/Pro quota UI in open-source default mode", async () => {
    const sampleUser = {
      user_id: "u_me",
      username: "linxi",
      email: "linxi@oncue.dev",
      display_name: "林希",
      is_instance_admin: true,
      personal_scope_id: "personal/u_me",
      preferences: {
        work_preset: "STANDARD_9_18" as const,
        work_start_min: 540,
        work_end_min: 1080,
        timezone: "Asia/Shanghai",
        quiet_start_min: null,
        quiet_end_min: null,
        cooldown_minutes: 30,
        due_soon_minutes: 120,
    search_visibility: "exact_username" as const,
    direct_add_policy: "confirm_always" as const,
      },
    };
    vi.spyOn(api, "getLLMConfig").mockResolvedValue({
      configured: true,
      source: "managed_official",
      allow_user_byok: false,
      base_url: "",
      model: "",
      planning_model: "",
      negotiation_model: "",
      has_api_key: false,
      ai_quota: {
        owner_type: "user",
        owner_id: "u_1",
        plan_id: "free",
        plan_name: "Free",
        daily_limit: null,
        used_today: 5,
        remaining_today: null,
        unlimited_reason: "community_edition",
      },
    });
    useUIStore.setState({ settingsOpen: true, settingsTab: "llm" });

    render(
      <SettingsDialog
        open={true}
        onOpenChange={vi.fn()}
        user={sampleUser}
        scopes={SCOPES}
        membersByScope={MEMBERS}
        capabilities={{
          api_version: "1",
          server_version: "0.2.0",
          initialized: true,
          registration_open: true,
          allow_user_byok: false,
          quota_enforcement_enabled: false,
          storage_backend: "sqlite",
          llm_configured: true,
          llm_source: "managed_official",
          llm_roles: { extraction: true },
        }}
        onChanged={vi.fn()}
      />
    );

    expect(await screen.findByRole("button", { name: "AI 模型服务" })).toBeInTheDocument();
    expect(screen.getByText("接入方式")).toBeInTheDocument();
    expect(screen.getByText("调用配额")).toBeInTheDocument();
    expect(screen.getByText("不限")).toBeInTheDocument();
    expect(screen.queryByText(/开源自托管/)).not.toBeInTheDocument();
    expect(screen.queryByText("免费版")).not.toBeInTheDocument();
    expect(screen.queryByText(/今日 AI 智能拆解与协商额度/)).not.toBeInTheDocument();
  });

  it("saves AdminConsole 站点设置 without Nginx snippet and downloads SQLite hot backup", async () => {
    const adminUser = {
      user_id: "u_admin",
      username: "linxi",
      email: "linxi@oncue.dev",
      display_name: "林希",
      is_instance_admin: true,
      personal_scope_id: "personal/u_admin",
      preferences: {
        work_preset: "STANDARD_9_18" as const,
        work_start_min: 540,
        work_end_min: 1080,
        timezone: "Asia/Shanghai",
        quiet_start_min: null,
        quiet_end_min: null,
        cooldown_minutes: 30,
        due_soon_minutes: 120,
    search_visibility: "exact_username" as const,
    direct_add_policy: "confirm_always" as const,
      },
    };
    const settingsPayload = {
      registration_mode: "open" as const,
      email_verification_required: false,
      smtp_configured: false,
      smtp_host: "",
      smtp_port: 587,
      smtp_username: "",
      has_smtp_password: false,
      smtp_from: "",
      smtp_use_tls: true,
      public_base_url: "",
      site_name: "OnCue",
      site_subtitle: "单人 / 团队统一排期工作台",
      announcement_banner: "",
      footer_text: "",
      icp_number: "",
      icp_url: "",
      default_timezone: "Asia/Shanghai",
      quota_enforcement_enabled: false,
      updated_at: null,
    };

    vi.spyOn(adminApi, "overview").mockResolvedValue({
      admin: {
        user_id: "u_admin",
        username: "linxi",
        display_name: "林希",
        email: "linxi@oncue.dev",
        is_instance_admin: true,
        is_disabled: false,
        email_verified: true,
        email_verified_at: null,
        created_at: null,
      },
      stats: {
        total_users: 1,
        active_users: 1,
        disabled_users: 0,
        admin_users: 1,
        verified_email_users: 1,
        active_sessions: 1,
        active_admin_sessions: 1,
        total_scopes: 1,
        total_tasks: 2,
        pending_notifications: 0,
        db_size_bytes: 8192,
      },
      settings: settingsPayload,
    });
    vi.spyOn(adminApi, "listUsers").mockResolvedValue({ items: [], total: 0 });
    vi.spyOn(adminApi, "auditLogs").mockResolvedValue({ items: [] });
    const patchSettingsSpy = vi.spyOn(adminApi, "patchSettings").mockResolvedValue({
      settings: {
        ...settingsPayload,
        public_base_url: "https://team.example.com",
        site_name: "Beta Schedule",
        announcement_banner: "周五例行维护",
        default_timezone: "Asia/Tokyo",
      },
    });
    const backupSpy = vi
      .spyOn(adminApi, "downloadBackup")
      .mockResolvedValue({ filename: "oncue-backup-20261202.db", size: 8192 });
    const onSettingsUpdated = vi.fn();

    render(
      <AdminConsole
        user={adminUser}
        userLoading={false}
        adminEnabled={true}
        onSettingsUpdated={onSettingsUpdated}
        onBackWorkspace={vi.fn()}
        onGoLogin={vi.fn()}
      />
    );

    const siteNavBtn = await screen.findByRole("button", { name: "站点设置" });
    fireEvent.click(siteNavBtn);

    expect(await screen.findByText("站点域名与访问地址")).toBeInTheDocument();
    expect(screen.queryByText(/nginx/i)).not.toBeInTheDocument();

    // Open-source default hides Free/Pro limits in AI 模型配置
    expect(screen.getByRole("button", { name: "AI 模型配置" })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/站点公开域名/), {
      target: { value: "https://team.example.com" },
    });
    fireEvent.change(screen.getByLabelText("站点名称"), {
      target: { value: "Beta Schedule" },
    });
    fireEvent.change(screen.getByLabelText(/全站公告横幅/), {
      target: { value: "周五例行维护" },
    });
    fireEvent.click(screen.getByRole("combobox", { name: "新用户默认时区" }));
    fireEvent.click(await screen.findByRole("option", { name: "Asia/Tokyo" }));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存站点设置" }));
    });
    expect(patchSettingsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        public_base_url: "https://team.example.com",
        site_name: "Beta Schedule",
        announcement_banner: "周五例行维护",
        default_timezone: "Asia/Tokyo",
      })
    );
    expect(onSettingsUpdated).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /下载数据库热备份/ }));
    });
    expect(backupSpy).toHaveBeenCalledTimes(1);
  });

  it("prefixes team invite and .ics calendar URLs with capabilities.site.public_base_url", async () => {
    const sampleUser = {
      user_id: "u_me",
      username: "linxi",
      email: "linxi@oncue.dev",
      display_name: "林希",
      is_instance_admin: false,
      personal_scope_id: "personal/u_me",
      preferences: {
        work_preset: "STANDARD_9_18" as const,
        work_start_min: 540,
        work_end_min: 1080,
        timezone: "Asia/Shanghai",
        quiet_start_min: null,
        quiet_end_min: null,
        cooldown_minutes: 30,
        due_soon_minutes: 120,
    search_visibility: "exact_username" as const,
    direct_add_policy: "confirm_always" as const,
      },
    };
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeTextMock },
    });
    vi.spyOn(api, "createInvite").mockResolvedValue({
      invite_code: "inv_domain_123",
      expires_at: "2026-12-09T00:00:00Z",
    });
    vi.spyOn(api, "listTokens").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listWebhooks").mockResolvedValue({ items: [] });

    useUIStore.setState({ settingsOpen: true, settingsTab: "scopes" });

    render(
      <SettingsDialog
        open={true}
        onOpenChange={vi.fn()}
        user={sampleUser}
        scopes={SCOPES}
        membersByScope={MEMBERS}
        capabilities={{
          api_version: "1",
          server_version: "0.2.0",
          initialized: true,
          registration_open: true,
          quota_enforcement_enabled: false,
          site: {
            site_name: "Acme Cue",
            site_subtitle: "研发排期",
            public_base_url: "https://cue.acme.internal/",
            announcement_banner: "",
            footer_text: "",
            icp_number: "",
            icp_url: "",
            default_timezone: "Asia/Shanghai",
          },
          storage_backend: "sqlite",
          llm_configured: false,
          llm_roles: {},
        }}
        onChanged={vi.fn()}
      />
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "生成成员邀请链接" }));
    });
    expect(await screen.findByText("https://cue.acme.internal/?invite=inv_domain_123")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /开发者/ }));
    const fullTitle = await screen.findByRole("button", { name: "完整标题地址" });
    await act(async () => {
      fireEvent.click(fullTitle);
    });
    expect(writeTextMock).toHaveBeenCalledWith(
      "https://cue.acme.internal/api/v1/me/calendar.ics?privacy=full"
    );
  });

  it("renders NotificationBell unread badge, filters categories, expands details, triggers deep-link, and marks all read", async () => {
    const sampleItems = [
      {
        notif_id: "unot_sched_1",
        category: "schedule" as const,
        kind: "DUE_SOON",
        title: "任务即将到期：提交周报",
        body: "请在今天 17:00 前完成周报并同步给团队。",
        detail: { source: "due_soon_worker", scope_id: "default" },
        action_type: "task",
        action_target_id: "task_abc_1",
        read: false,
        read_at: null,
        created_at: "2026-12-02T08:00:00Z",
      },
      {
        notif_id: "unot_plat_1",
        category: "platform" as const,
        kind: "PLATFORM_NOTICE",
        title: "系统升级公告",
        body: "今晚 23:00 进行例行数据库备份，预计耗时 2 分钟。",
        detail: { sender: "@linxi" },
        action_type: null,
        action_target_id: null,
        read: false,
        read_at: null,
        created_at: "2026-12-02T07:30:00Z",
      },
    ];
    vi.spyOn(api, "listNotifications").mockImplementation(async () => ({
      items: sampleItems,
      unread_count: sampleItems.filter((x) => !x.read).length,
      total: sampleItems.length,
    }));
    const markOneSpy = vi
      .spyOn(api, "markNotificationRead")
      .mockImplementation(async (id: string) => {
        const hit = sampleItems.find((x) => x.notif_id === id);
        if (hit) hit.read = true;
        return { read: true, unread_count: sampleItems.filter((x) => !x.read).length };
      });
    const markAllSpy = vi.spyOn(api, "markAllNotificationsRead").mockImplementation(async () => {
      for (const item of sampleItems) item.read = true;
      return { marked_count: 1, unread_count: 0 };
    });

    render(<NotificationBell />);

    const badge = await screen.findByTestId("notification-unread-badge");
    expect(badge).toHaveTextContent("2");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "通知中心" }));
    });
    expect(await screen.findByText("任务即将到期：提交周报")).toBeInTheDocument();
    expect(screen.getByText("系统升级公告")).toBeInTheDocument();

    // Filter to 系统通知
    fireEvent.click(screen.getByRole("button", { name: "系统通知" }));
    expect(screen.queryByText("任务即将到期：提交周报")).not.toBeInTheDocument();
    expect(screen.getByText("系统升级公告")).toBeInTheDocument();

    // Switch to 日程任务 and expand details -> marks single read + opens inspector on click
    fireEvent.click(screen.getByRole("button", { name: "日程任务" }));
    await act(async () => {
      fireEvent.click(screen.getByText("任务即将到期：提交周报"));
    });
    await waitFor(() => {
      expect(markOneSpy).toHaveBeenCalledWith("unot_sched_1");
    });
    expect(await screen.findByText("定时提醒")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "查看任务" }));
    expect(useUIStore.getState().inspectedTaskId).toBe("task_abc_1");

    // Reopen and mark all remaining as read
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "通知中心" }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "全部已读" }));
    });
    expect(markAllSpy).toHaveBeenCalled();
    expect(screen.queryByTestId("notification-unread-badge")).not.toBeInTheDocument();
  });

  it("supports LLM model discovery dropdown and manual input fallback plus standalone broadcast in AdminConsole", async () => {
    const adminUser = {
      user_id: "u_admin",
      username: "linxi",
      email: "linxi@oncue.dev",
      display_name: "林希",
      is_instance_admin: true,
      personal_scope_id: "personal/u_admin",
      preferences: {
        work_preset: "STANDARD_9_18" as const,
        work_start_min: 540,
        work_end_min: 1080,
        timezone: "Asia/Shanghai",
        quiet_start_min: null,
        quiet_end_min: null,
        cooldown_minutes: 30,
        due_soon_minutes: 120,
    search_visibility: "exact_username" as const,
    direct_add_policy: "confirm_always" as const,
      },
    };
    const settingsPayload = {
      registration_mode: "open" as const,
      email_verification_required: false,
      smtp_configured: false,
      smtp_host: "",
      smtp_port: 587,
      smtp_username: "",
      has_smtp_password: false,
      smtp_from: "",
      smtp_use_tls: true,
      public_base_url: "",
      site_name: "OnCue",
      site_subtitle: "单人 / 团队统一排期工作台",
      announcement_banner: "",
      footer_text: "",
      icp_number: "",
      icp_url: "",
      default_timezone: "Asia/Shanghai",
      llm_base_url: "https://api.example.com/v1",
      llm_model: "",
      quota_enforcement_enabled: false,
      updated_at: null,
    };

    vi.spyOn(adminApi, "overview").mockResolvedValue({
      admin: {
        user_id: "u_admin",
        username: "linxi",
        display_name: "林希",
        email: "linxi@oncue.dev",
        is_instance_admin: true,
        is_disabled: false,
        email_verified: true,
        email_verified_at: null,
        created_at: null,
      },
      stats: {
        total_users: 2,
        active_users: 2,
        disabled_users: 0,
        admin_users: 1,
        verified_email_users: 2,
        active_sessions: 1,
        active_admin_sessions: 1,
        total_scopes: 1,
        total_tasks: 1,
        pending_notifications: 0,
        db_size_bytes: 4096,
      },
      settings: settingsPayload,
      commercial: { edition: "community", billing_enabled: false, subscription_management: false, checkout_enabled: false, quota_enforcement_enabled: false, extensions: [] },
    });
    vi.spyOn(adminApi, "listUsers").mockResolvedValue({ items: [], total: 0 });
    vi.spyOn(adminApi, "auditLogs").mockResolvedValue({ items: [] });

    const fetchModelsSpy = vi
      .spyOn(adminApi, "fetchLlmModels")
      .mockResolvedValueOnce({
        ok: true,
        models: ["deepseek-chat", "deepseek-reasoner"],
        latency_ms: 42,
        error: null,
      })
      .mockResolvedValueOnce({
        ok: false,
        models: [],
        latency_ms: 15,
        error: "目标接口未开放模型列表，请手动填写",
      });
    const broadcastSpy = vi
      .spyOn(adminApi, "broadcastNotification")
      .mockResolvedValue({ sent_count: 2 });

    render(
      <AdminConsole
        user={adminUser}
        userLoading={false}
        adminEnabled={true}
        onBackWorkspace={vi.fn()}
        onGoLogin={vi.fn()}
      />
    );

    expect(await screen.findByText("无")).toBeInTheDocument();

    // Switch to AI 模型配置 -> test model fetch + combobox + failure fallback keeping manual input enabled
    fireEvent.click(screen.getByRole("button", { name: "AI 模型配置" }));
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "获取模型列表" }));
    });
    expect(fetchModelsSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/已获取 2 个模型/)).toBeInTheDocument();

    const defaultModelInput = screen.getByLabelText("默认模型（提取与日常解析）");
    fireEvent.click(screen.getByRole("button", { name: "选择默认模型（提取与日常解析）" }));
    fireEvent.click(await screen.findByRole("option", { name: "deepseek-reasoner" }));
    expect(defaultModelInput).toHaveValue("deepseek-reasoner");

    // Second fetch fails gracefully and manual editing continues working
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));
    });
    expect(await screen.findByText("目标接口未开放模型列表，请手动填写")).toBeInTheDocument();
    expect(defaultModelInput).not.toBeDisabled();
    fireEvent.change(defaultModelInput, { target: { value: "custom-local-model" } });
    expect(defaultModelInput).toHaveValue("custom-local-model");

    // Switch to 站点设置 -> standalone broadcast notification
    fireEvent.click(screen.getByRole("button", { name: "站点设置" }));
    fireEvent.change(await screen.findByLabelText("通知标题"), {
      target: { value: "版本发布说明" },
    });
    fireEvent.change(screen.getByLabelText("详细内容（选填）"), {
      target: { value: "新增通知中心与模型列表自动获取能力。" },
    });
    fireEvent.click(screen.getByRole("button", { name: "推送站内通知" }));
    expect(broadcastSpy).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "确认推送" }));
    });
    expect(broadcastSpy).toHaveBeenCalledWith({
      title: "版本发布说明",
      body: "新增通知中心与模型列表自动获取能力。",
      category: "platform",
    });
  });

  it("supports team governance preset, switches, and member role updates in ScopesTab", async () => {
    const updateScopeSpy = vi.spyOn(api, "updateScope").mockResolvedValue({
      scope: {
        ...SCOPES[0],
        governance: {
          mode: "HIERARCHICAL",
          allow_subordinate_direct_decline: false,
          allow_member_assign_others: false,
          allow_subordinate_cancel_superior_task: false,
        },
      },
    });
    const updateRoleSpy = vi.spyOn(api, "updateScopeMemberRole").mockResolvedValue({
      member: { ...MEMBERS.default[1], role: "ADMIN" },
    });

    render(
      <ScopesTab
        open={true}
        scopes={[
          {
            ...SCOPES[0],
            governance: {
              mode: "FLAT",
              allow_subordinate_direct_decline: true,
              allow_member_assign_others: true,
              allow_subordinate_cancel_superior_task: true,
            },
          },
        ]}
        membersByScope={MEMBERS}
        currentUserId="u_me"
        publicBaseUrl="https://oncue.example.com"
        onCopyText={vi.fn(async () => {})}
        onChanged={vi.fn()}
      />
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "上下级权责" }));
    });
    expect(updateScopeSpy).toHaveBeenCalledWith("default", { governance_mode: "HIERARCHICAL" });

    await act(async () => {
      fireEvent.click(
        screen.getByRole("switch", { name: "允许成员直接拒绝上级指派的任务" })
      );
    });
    expect(updateScopeSpy).toHaveBeenCalledWith("default", {
      allow_subordinate_direct_decline: false,
    });

    fireEvent.click(screen.getByRole("combobox", { name: "设置周越团队角色" }));
    const adminOption = await screen.findByRole("option", { name: "负责人" });
    await act(async () => {
      fireEvent.click(adminOption);
    });
    expect(updateRoleSpy).toHaveBeenCalledWith("default", "u_zhou", "ADMIN");
  });

  const BARGAIN_SAMPLE_TASK: TaskCard = {
    task_id: "t_sample_1",
    scope_id: "default",
    creator_id: "u_me",
    assignee_id: "u_zhou",
    pending_handoff_to: null,
    state: "PENDING_CONFIRM",
    title: "设计评审文档",
    checklist: ["核心结构", "接口列表"],
    deliverable: "评审纪要与接口草案",
    due_at: "2026-12-05T14:00:00+08:00",
    duration_minutes: 60,
    time_mode: "EXACT",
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
    created_at: "2026-12-03T10:00:00+08:00",
    updated_at: "2026-12-03T10:00:00+08:00",
  };

  it("renders separate Direct Decline vs Bargain controls and Leader decision card in InboxView", async () => {
    const blockedTask: TaskCard = {
      ...BARGAIN_SAMPLE_TASK,
      task_id: "t_hier",
      title: "上游指派核心需求",
      creator_id: "u_me",
      assignee_id: "u_zhou",
      state: "PENDING_CONFIRM",
      permissions: {
        can_direct_decline: false,
        decline_block_reason: "上下级权责模式下不可直接拒绝上级指派的任务，请改用「协商」。",
        can_negotiate: true,
        can_cancel: false,
        can_assign_others: false,
      },
    };
    const onOpenNegotiate = vi.fn();
    const onResolveNegotiation = vi.fn(async () => {});

    render(
      <InboxView
        cancelledNotices={[]}
        conflicts={[]}
        pendingConfirm={[blockedTask]}
        slotRequests={[]}
        myRebalances={[]}
        teamAApprovals={[]}
        taskNegotiations={[
          {
            negotiation_id: "neg_1",
            task_id: "t_other",
            scope_id: "default",
            initiator_id: "u_zhou",
            initiator_name: "周越",
            recipient_id: "u_me",
            kind: "counter_proposal",
            status: "OPEN",
            stance: "COUNTER_TERMS",
            raw_message: "周四排不下，周五上午 10:00 可以吗？",
            summary_for_recipient: "申请顺延至周五 10:00 并先交核心接口",
            proposed_changes: {
              due_at: "2026-12-06T10:00:00+08:00",
              duration_minutes: 90,
              deliverable: "核心接口草案",
            },
            impact_summary: { causes_cascade: true, downstream_titles: ["全流程联调"] },
            parse_source: "llm",
            task_title: "订单接口联调",
            created_at: "2026-12-03T10:00:00+08:00",
            updated_at: "2026-12-03T10:00:00+08:00",
          },
        ]}
        scopesById={{ default: SCOPES[0] }}
        membersMap={Object.fromEntries(MEMBERS.default.map((m) => [m.user_id, m]))}
        membersByScope={MEMBERS}
        currentUserId="u_zhou"
        onTaskAction={vi.fn(async () => {})}
        onOpenNegotiate={onOpenNegotiate}
        onResolveNegotiation={onResolveNegotiation}
        onRebalanceDecide={vi.fn(async () => {})}
        onRebalanceTeamARespond={vi.fn(async () => {})}
        onRebalanceWithdraw={vi.fn(async () => {})}
      />
    );

    const blockedBtn = screen.getByRole("button", { name: "不可拒绝" });
    expect(blockedBtn).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "协商" }));
    expect(onOpenNegotiate).toHaveBeenCalledWith(blockedTask);

    fireEvent.change(screen.getByPlaceholderText("补充说明（选填）"), {
      target: { value: "同意分阶段交付" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "采纳建议" }));
    });
    expect(onResolveNegotiation).toHaveBeenCalledWith("t_other", "neg_1", {
      decision: "accept",
      reply: "同意分阶段交付",
    });
  });

  it("parses natural-language bargain, shows editable preview with ripple alert, and submits via TaskNegotiateDialog", async () => {
    const parseSpy = vi.spyOn(api, "parseTaskNegotiation").mockResolvedValue({
      raw_message: "本周四赶不完，申请延后到周五上午，并先交核心接口。",
      parse_source: "llm",
      stance: "COUNTER_TERMS",
      summary_for_recipient: "建议延后到周五上午并收敛交付物为核心接口",
      proposed_changes: {
        due_at: "2026-12-06T10:00:00+08:00",
        duration_minutes: 90,
        deliverable: "核心接口草案",
      },
      impact_summary: {
        has_hard_conflict: false,
        causes_cascade: true,
        downstream_shift_count: 1,
        downstream_titles: ["集成回归测试"],
      },
    });
    const submitSpy = vi.spyOn(api, "submitTaskNegotiation").mockResolvedValue({
      negotiation: {
        negotiation_id: "neg_preview",
        task_id: BARGAIN_SAMPLE_TASK.task_id,
        scope_id: "default",
        initiator_id: "u_zhou",
        recipient_id: "u_me",
        kind: "counter_proposal",
        status: "OPEN",
        stance: "COUNTER_TERMS",
        raw_message: "本周四赶不完，申请延后到周五上午，并先交核心接口。",
        summary_for_recipient: "更新后的摘要：延后到周五并交核心接口",
        proposed_changes: { deliverable: "核心接口草案" },
        impact_summary: {},
        parse_source: "llm",
        created_at: null,
        updated_at: null,
      },
    });
    const onSubmitted = vi.fn();

    render(
      <TaskNegotiateDialog
        open={true}
        onOpenChange={vi.fn()}
        task={{ ...BARGAIN_SAMPLE_TASK, creator_id: "u_me", assignee_id: "u_zhou" }}
        members={MEMBERS.default}
        llmConfigured={true}
        onSubmitted={onSubmitted}
      />
    );

    const textarea = screen.getByPlaceholderText(/周四下午冲突，建议顺延至周五 10:00/);
    fireEvent.change(textarea, {
      target: { value: "本周四赶不完，申请延后到周五上午，并先交核心接口。" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "AI 解析方案" }));
    });
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/集成回归测试/)).toBeInTheDocument();

    const summaryInput = screen.getByPlaceholderText("简明概括本次调整建议");
    fireEvent.change(summaryInput, {
      target: { value: "更新后的摘要：延后到周五并交核心接口" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送方案" }));
    });

    expect(submitSpy).toHaveBeenCalledWith(
      BARGAIN_SAMPLE_TASK.task_id,
      expect.objectContaining({
        parse_source: "llm",
        stance: "COUNTER_TERMS",
        summary_for_recipient: "更新后的摘要：延后到周五并交核心接口",
      })
    );
    expect(onSubmitted).toHaveBeenCalledTimes(1);
  });
});

describe("Smart suggestions & formal default subtitle", () => {
  beforeEach(() => {
    useUIStore.setState({ targetScope: "default" });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it("renders formal default site subtitle when site config is omitted", () => {
    render(<AuthScreen initialized={true} onAuthenticated={vi.fn()} />);
    expect(screen.getByText("团队协作与日程协调系统")).toBeInTheDocument();
    expect(screen.queryByText(/单人\s*\/\s*团队统一排期工作台/)).not.toBeInTheDocument();
  });

  it("supports Layer 1 instant suggestion auto-fill and Layer 2 AI suggestions in TaskNegotiateDialog", async () => {
    const getSpy = vi.spyOn(api, "getTaskNegotiationSuggestions").mockResolvedValue({
      negotiation_presets: [
        {
          suggestion_id: "neg_slot_1",
          source: "deterministic",
          label: "顺延至周五 10:30 空闲窗口",
          description: "根据雷达空闲时段推荐顺延排期",
          stance: "COUNTER_TERMS",
          raw_message: "当前排期紧张，建议顺延到周五 10:30 空闲时段完成。",
          summary_for_recipient: "建议延后至周五 10:30 完成交付",
          proposed_changes: {
            due_at: "2026-12-04T10:30:00+08:00",
            duration_minutes: 90,
            deliverable: "接口联调报告",
          },
          impact_summary: {
            has_hard_conflict: false,
            causes_cascade: false,
            downstream_shift_count: 0,
            downstream_titles: [],
          },
        },
      ],
      decline_reasons: [...QUICK_DECLINE_REASONS],
    });
    const aiSpy = vi.spyOn(api, "generateAINegotiationSuggestions").mockResolvedValue({
      items: [
        {
          suggestion_id: "ai_neg_1",
          source: "llm",
          label: "AI 分阶段先交核心接口",
          description: "先交付核心链路以保证联调不断档",
          stance: "PROPOSE_CHANGES",
          raw_message: "本周四先交付核心接口草案，剩余边界用例下周一补齐。",
          summary_for_recipient: "建议拆分为先交核心接口草案，次周补齐用例",
          proposed_changes: {
            duration_minutes: 60,
            deliverable: "核心接口草案",
            checklist: ["提供订单主流程签名", "补齐异常码文档"],
          },
        },
      ],
    });
    const submitSpy = vi.spyOn(api, "submitTaskNegotiation").mockResolvedValue({
      negotiation: {
        negotiation_id: "neg_s1",
        task_id: "t_suggest_1",
        scope_id: "default",
        initiator_id: "u_zhou",
        recipient_id: "u_me",
        kind: "counter_proposal",
        status: "OPEN",
        stance: "PROPOSE_CHANGES",
        raw_message: "本周四先交付核心接口草案，剩余边界用例下周一补齐。",
        summary_for_recipient: "建议拆分为先交核心接口草案，次周补齐用例",
        proposed_changes: { deliverable: "核心接口草案" },
        impact_summary: {},
        parse_source: "llm",
        created_at: null,
        updated_at: null,
      },
    });
    const onSubmitted = vi.fn();

    render(
      <TaskNegotiateDialog
        open={true}
        onOpenChange={vi.fn()}
        task={{
          task_id: "t_suggest_1",
          scope_id: "default",
          creator_id: "u_me",
          assignee_id: "u_zhou",
          pending_handoff_to: null,
          state: "PENDING_CONFIRM",
          title: "支付网关回调对账",
          checklist: ["确认验签逻辑"],
          deliverable: "完整对账单",
          due_at: "2026-12-03T15:00:00+08:00",
          duration_minutes: 90,
          time_mode: "EXACT",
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
          created_at: "2026-12-02T09:00:00+08:00",
          updated_at: "2026-12-02T09:00:00+08:00",
        }}
        members={MEMBERS.default}
        llmConfigured={true}
        onSubmitted={onSubmitted}
      />
    );

    const presetChip = await screen.findByRole("button", { name: "顺延至周五 10:30 空闲窗口" });
    expect(getSpy).toHaveBeenCalledWith("t_suggest_1");

    fireEvent.click(presetChip);
    expect(screen.getByPlaceholderText("简明概括本次调整建议")).toHaveValue(
      "建议延后至周五 10:30 完成交付"
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "AI 生成推荐" }));
    });
    expect(aiSpy).toHaveBeenCalledWith("t_suggest_1");
    const aiChip = await screen.findByRole("button", { name: /AI 分阶段先交核心接口/ });
    fireEvent.click(aiChip);

    expect(screen.getByPlaceholderText("简明概括本次调整建议")).toHaveValue(
      "建议拆分为先交核心接口草案，次周补齐用例"
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送方案" }));
    });
    expect(submitSpy).toHaveBeenCalledWith(
      "t_suggest_1",
      expect.objectContaining({
        parse_source: "llm",
        stance: "PROPOSE_CHANGES",
        summary_for_recipient: "建议拆分为先交核心接口草案，次周补齐用例",
      })
    );
    expect(onSubmitted).toHaveBeenCalledTimes(1);
  });

  it("loads Layer 1 task recommendations and free-slot chips inside Composer quick create", async () => {
    const scopeSugSpy = vi.spyOn(api, "getScopeSuggestions").mockResolvedValue({
      assignee_id: "u_me",
      assignee_free_slots: [
        {
          start_at: "2026-12-04T10:30:00+08:00",
          end_at: "2026-12-04T11:30:00+08:00",
          label: "周五 10:30 空闲",
        },
      ],
      member_loads: [
        { user_id: "u_zhou", display_name: "周越", active_count: 0, status: "ACTIVE" },
      ],
      task_suggestions: [
        {
          suggestion_id: "task_sug_1",
          source: "deterministic",
          title: "周度研发进度对齐",
          checklist: ["同步本周阻塞项", "确认下周里程碑"],
          deliverable: "会议纪要",
          assignee_id: "u_zhou",
          assignee_name: "周越",
          duration_minutes: 30,
          time_mode: "EXACT",
          due_at: "2026-12-04T10:30:00+08:00",
          description: "团队成员周越当前负载最低",
        },
      ],
    });
    const aiTaskSpy = vi.spyOn(api, "generateAIScopeSuggestions").mockResolvedValue({
      items: [
        {
          suggestion_id: "ai_task_1",
          source: "llm",
          title: "核心接口限流压测",
          checklist: ["配置 QPS 阈值"],
          deliverable: "压测报告",
          assignee_id: "u_me",
          assignee_name: "我",
          duration_minutes: 60,
          time_mode: "EXACT",
          due_at: "2026-12-04T10:30:00+08:00",
          description: "AI 基于团队近期任务推荐",
        },
      ],
    });
    const createSpy = vi.spyOn(api, "createTask").mockResolvedValue({
      task: {
        task_id: "t_created_sug",
        scope_id: "default",
        creator_id: "u_me",
        assignee_id: "u_me",
        pending_handoff_to: null,
        state: "READY",
        title: "核心接口限流压测",
        checklist: ["配置 QPS 阈值"],
        deliverable: "压测报告",
        due_at: "2026-12-04T10:30:00+08:00",
        duration_minutes: 60,
        time_mode: "EXACT",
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
      },
      events: [],
    } as never);

    const ref = createRef<HTMLTextAreaElement>();
    render(
      <Composer
        scopes={SCOPES}
        membersByScope={MEMBERS}
        capabilities={{
          api_version: "1",
          server_version: "0.2.0",
          initialized: true,
          registration_open: true,
          email_verification_required: false,
          llm_configured: true,
          llm_source: "managed_official",
          allow_user_byok: false,
          admin_enabled: true,
          storage_backend: "sqlite",
          llm_roles: { extraction: true, planning: true, negotiation: true },
        }}
        currentUserId="u_me"
        liveStage={null}
        textareaRef={ref}
        onCreatedTask={vi.fn()}
        onRunStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "快速新建" }));
    await waitFor(() => expect(scopeSugSpy).toHaveBeenCalled());

    const taskChip = await screen.findByRole("button", { name: /周度研发进度对齐/ });
    fireEvent.click(taskChip);

    expect(screen.getByPlaceholderText("例如：调试会议室投影仪")).toHaveValue(
      "周度研发进度对齐"
    );
    expect(screen.getByPlaceholderText("交付物（选填）")).toHaveValue("会议纪要");

    const slotBtn = await screen.findByRole("button", { name: "周五 10:30 空闲" });
    fireEvent.click(slotBtn);
    expect((screen.getByLabelText("开始时间") as HTMLInputElement).value).toMatch(/^2026-12-04T/);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "AI 推荐" }));
    });
    expect(aiTaskSpy).toHaveBeenCalled();

    const aiTaskChip = await screen.findByRole("button", { name: /核心接口限流压测/ });
    fireEvent.click(aiTaskChip);
    expect(screen.getByPlaceholderText("例如：调试会议室投影仪")).toHaveValue(
      "核心接口限流压测"
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "创建任务" }));
    });
    expect(createSpy).toHaveBeenCalledWith(
      "default",
      expect.objectContaining({
        title: "核心接口限流压测",
        deliverable: "压测报告",
      })
    );
  });

  it("populates InboxView direct decline reason via quick-reason pills", async () => {
    const declinableTask: TaskCard = {
      task_id: "t_decline_pill",
      scope_id: "default",
      creator_id: "u_me",
      assignee_id: "u_zhou",
      pending_handoff_to: null,
      state: "PENDING_CONFIRM",
      title: "补充运维巡检脚本",
      checklist: ["检查磁盘阈值"],
      deliverable: "巡检脚本",
      due_at: "2026-12-03T15:00:00+08:00",
      duration_minutes: 60,
      time_mode: "EXACT",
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
      permissions: {
        can_direct_decline: true,
        decline_block_reason: null,
        can_negotiate: true,
        can_cancel: false,
        can_assign_others: false,
      },
      version: 1,
      created_at: "2026-12-02T09:00:00+08:00",
      updated_at: "2026-12-02T09:00:00+08:00",
    };
    const onTaskAction = vi.fn(async () => {});

    render(
      <InboxView
        cancelledNotices={[]}
        conflicts={[]}
        pendingConfirm={[declinableTask]}
        slotRequests={[]}
        myRebalances={[]}
        teamAApprovals={[]}
        taskNegotiations={[]}
        scopesById={{ default: SCOPES[0] }}
        membersMap={Object.fromEntries(MEMBERS.default.map((m) => [m.user_id, m]))}
        membersByScope={MEMBERS}
        currentUserId="u_zhou"
        onTaskAction={onTaskAction}
        onRebalanceDecide={vi.fn(async () => {})}
        onRebalanceTeamARespond={vi.fn(async () => {})}
        onRebalanceWithdraw={vi.fn(async () => {})}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    fireEvent.click(screen.getByRole("button", { name: QUICK_DECLINE_REASONS[0] }));
    expect(screen.getByPlaceholderText("拒绝原因（选填）")).toHaveValue(
      QUICK_DECLINE_REASONS[0]
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "确认拒绝" }));
    });
    expect(onTaskAction).toHaveBeenCalledWith(declinableTask, "decline", {
      reason: QUICK_DECLINE_REASONS[0],
    });
  });

  it("displays PostgreSQL and MySQL storage labels and native backup commands in Admin tabs", () => {
    const sampleStats = {
      total_users: 4,
      active_users: 4,
      disabled_users: 0,
      admin_users: 1,
      verified_email_users: 4,
      active_sessions: 2,
      active_admin_sessions: 1,
      total_scopes: 2,
      total_tasks: 12,
      pending_notifications: 0,
      db_size_bytes: 2 * 1024 * 1024,
    };
    const sampleSettings = {
      registration_mode: "open" as const,
      email_verification_required: false,
      smtp_configured: false,
      smtp_host: "",
      smtp_port: 587,
      smtp_username: "",
      has_smtp_password: false,
      smtp_from: "",
      smtp_use_tls: true,
      public_base_url: "",
      site_name: "OnCue",
      site_subtitle: "团队协作与日程协调系统",
      updated_at: null,
    };

    const { rerender } = render(
      <>
        <OverviewTab
          stats={sampleStats}
          settings={sampleSettings}
          storageBackend="postgresql"
          commercial={null}
          auditLogs={[]}
          onNavigate={vi.fn()}
        />
        <SiteSettingsTab
          stats={sampleStats}
          settings={sampleSettings}
          storageBackend="postgresql"
          onSettingsSaved={vi.fn(async () => {})}
          onBroadcastDone={vi.fn(async () => {})}
        />
      </>
    );

    expect(screen.getAllByText("PostgreSQL").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/pg_dump/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /下载数据库热备份/ })).not.toBeInTheDocument();

    rerender(
      <>
        <OverviewTab
          stats={sampleStats}
          settings={sampleSettings}
          storageBackend="mysql"
          commercial={null}
          auditLogs={[]}
          onNavigate={vi.fn()}
        />
        <SiteSettingsTab
          stats={sampleStats}
          settings={sampleSettings}
          storageBackend="mysql"
          onSettingsSaved={vi.fn(async () => {})}
          onBroadcastDone={vi.fn(async () => {})}
        />
      </>
    );

    expect(screen.getAllByText("MySQL").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/mysqldump --single-transaction/)).toBeInTheDocument();
  });

  it.each([
    ["采纳建议", "accept"],
    ["维持原安排", "reject"],
    ["取消任务", "cancel_task"],
  ])("submits the current negotiation reply for %s and refreshes the result", async (label, decision) => {
    const task = makeTask({ task_id: "t_1", title: "Review release" });
    const list = vi.spyOn(api, "listTaskNegotiations")
      .mockResolvedValueOnce({
        items: [{
          negotiation_id: "neg_1",
          task_id: task.task_id,
          scope_id: task.scope_id,
          initiator_id: "u_zhou",
          recipient_id: "u_me",
          kind: "counter_proposal",
          status: "OPEN",
          stance: "COUNTER_TERMS",
          raw_message: "推迟一天",
          summary_for_recipient: "推迟一天",
          proposed_changes: {},
          impact_summary: {},
          parse_source: "manual",
          created_at: null,
          updated_at: null,
        }],
      })
      .mockResolvedValueOnce({ items: [] });
    const resolve = vi.fn(async () => {});
    render(
      <TaskNegotiations
        task={task}
        members={[]}
        currentUserId="u_me"
        onResolveNegotiation={resolve}
      />
    );
    const input = await screen.findByPlaceholderText("补充说明（选填）");
    fireEvent.change(input, { target: { value: "已与团队确认" } });
    fireEvent.click(screen.getByRole("button", { name: label }));
    if (decision === "cancel_task") {
      expect(resolve).not.toHaveBeenCalled();
      fireEvent.click(await screen.findByRole("button", { name: "确认取消" }));
    }
    expect(resolve).toHaveBeenCalledWith("t_1", "neg_1", { decision, reply: "已与团队确认" });
    await waitFor(() => expect(screen.queryByText("推迟一天")).not.toBeInTheDocument());
    expect(list).toHaveBeenLastCalledWith("t_1");
  });

  it("keeps the latest audit entries when an older history request finishes last", async () => {
    type History = Awaited<ReturnType<typeof api.taskHistory>>;
    const task = makeTask({ task_id: "t_history", title: "Review history" });
    const entry = {
      audit_id: "audit_1",
      action: "attachment_added",
      actor_id: "u_me",
      diff: {},
      created_at: "2026-12-03T10:05:00+08:00",
    };
    let finishFirst!: (result: History) => void;
    const first = new Promise<History>((resolve) => {
      finishFirst = resolve;
    });
    vi.spyOn(api, "taskHistory")
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce({ items: [entry] });
    const { rerender } = render(<TaskHistory task={task} revision={0} />);
    fireEvent.click(screen.getByRole("button", { name: "原始记录与操作日志" }));
    rerender(<TaskHistory task={task} revision={1} />);
    expect(await screen.findByText("上传附件")).toBeInTheDocument();
    await act(async () => finishFirst({ items: [] }));
    expect(screen.getByText("上传附件")).toBeInTheDocument();
  });

  it("manages task attachments inside InspectorDrawer and displays S3 blob stats in OverviewTab", async () => {
    vi.spyOn(api, "taskHistory").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listTaskNegotiations").mockResolvedValue({ items: [] });
    vi.spyOn(api, "ripplePreview").mockResolvedValue({
      task_id: "t_att",
      proposed_due_at: new Date(2026, 11, 2, 10, 0, 0).toISOString(),
      proposed_duration_minutes: 60,
      has_hard_conflict: false,
      has_negotiable_conflict: false,
      causes_cascade: false,
      conflicting_blocks: [],
      downstream_impacts: [],
    });
    vi.spyOn(api, "radar").mockResolvedValue({
      user_id: "u_me",
      active_task_count: 1,
      blocks: [],
      suggested_slots: [],
    });

    const initialAtt = {
      attachment_id: "att_1",
      task_id: "t_att",
      scope_id: "default",
      uploader_id: "u_me",
            resource_owner_type: "user" as const,
            resource_owner_id: "u_1",
      filename: "测试计划.pdf",
      content_type: "application/pdf",
      size_bytes: 2048,
      sha256: "abc123",
      storage_backend: "local",
      download_url: "/api/v1/attachments/att_1/download",
      created_at: "2026-12-03T10:00:00+08:00",
    };
    const uploadedAtt = {
      attachment_id: "att_2",
      task_id: "t_att",
      scope_id: "default",
      uploader_id: "u_me",
            resource_owner_type: "user" as const,
            resource_owner_id: "u_1",
      filename: "架构图.png",
      content_type: "image/png",
      size_bytes: 4096,
      sha256: "def456",
      storage_backend: "s3",
      download_url: "/api/v1/attachments/att_2/download",
      created_at: "2026-12-03T10:05:00+08:00",
    };

    const listSpy = vi.spyOn(api, "listTaskAttachments").mockResolvedValue({ items: [initialAtt] });
    vi.spyOn(api, "fetchAttachmentBlobUrl").mockResolvedValue("blob:preview");
    const uploadSpy = vi
      .spyOn(api, "uploadTaskAttachment")
      .mockResolvedValue({ attachment: uploadedAtt });
    const downloadSpy = vi.spyOn(api, "downloadTaskAttachment").mockResolvedValue();
    const deleteSpy = vi
      .spyOn(api, "deleteTaskAttachment")
      .mockResolvedValue({ deleted: true, attachment_id: "att_2" });

    const sampleTask = makeTask({
      task_id: "t_att",
      title: "验证任务附件挂载",
    });
    useUIStore.setState({ inspectedTaskId: "t_att" });

    render(
      <>
        <InspectorDrawer
          task={sampleTask}
          scope={SCOPES[0]}
          members={MEMBERS.default}
          currentUserId="u_me"
          onPatchTask={vi.fn(async () => {})}
          onAction={vi.fn()}
          onAckFact={vi.fn()}
        />
        <OverviewTab
          stats={{
            total_users: 4,
            active_users: 4,
            disabled_users: 0,
            admin_users: 1,
            verified_email_users: 4,
            active_sessions: 2,
            active_admin_sessions: 1,
            total_scopes: 2,
            total_tasks: 12,
            pending_notifications: 0,
            db_size_bytes: 2 * 1024 * 1024,
            total_attachments: 5,
            attachment_size_bytes: 3 * 1024 * 1024,
          }}
          settings={{
            registration_mode: "open",
            email_verification_required: false,
            smtp_configured: false,
            smtp_host: "",
            smtp_port: 587,
            smtp_username: "",
            has_smtp_password: false,
            smtp_from: "",
            smtp_use_tls: true,
            public_base_url: "",
            site_name: "OnCue",
            site_subtitle: "团队协作与日程协调系统",
            updated_at: null,
          }}
          storageBackend="postgresql"
          blobBackend="s3"
          commercial={null}
          auditLogs={[]}
          onNavigate={vi.fn()}
        />
      </>
    );

    expect(await screen.findByText("测试计划.pdf")).toBeInTheDocument();
    expect(screen.getByText("2.0 KB")).toBeInTheDocument();
    expect(screen.getByText("S3 / RustFS · 5 个（3.00 MB）")).toBeInTheDocument();
    expect(listSpy).toHaveBeenCalledWith("t_att");

    const fileInput = screen.getByLabelText("上传任务附件") as HTMLInputElement;
    const pngFile = new File(["png"], "架构图.png", { type: "image/png" });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [pngFile] } });
    });

    expect(uploadSpy).toHaveBeenCalledWith("t_att", pngFile);
    expect(await screen.findByText("架构图.png")).toBeInTheDocument();
    expect(screen.getByText("4.0 KB")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "下载附件 测试计划.pdf" }));
    });
    expect(downloadSpy).toHaveBeenCalledWith(initialAtt);

    fireEvent.click(screen.getByRole("button", { name: "删除附件 架构图.png" }));
    expect(deleteSpy).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "确认删除" }));
    });
    expect(deleteSpy).toHaveBeenCalledWith("att_2");
    await waitFor(() => {
      expect(screen.queryByText("架构图.png")).not.toBeInTheDocument();
    });
  });

  it("enforces capabilities.limits in Composer and blocks file.text fallback on API errors", async () => {
    const ingestSpy = vi.spyOn(api, "ingest");
    const uploadSpy = vi
      .spyOn(api, "uploadFileForParse")
      .mockRejectedValue(new ApiProblemError(413, "PARSER_FILE_TOO_LARGE", "上传解析文件超出大小上限（最大 2 MB）。"));
    const ref = createRef<HTMLTextAreaElement>();
    useUIStore.setState({ targetScope: "default", toasts: [] });

    const { container } = render(
      <Composer
        scopes={SCOPES}
        membersByScope={MEMBERS}
        capabilities={{
          api_version: "1",
          server_version: "0.1.0",
          initialized: true,
          registration_open: true,
          storage_backend: "sqlite",
          llm_configured: true,
          llm_roles: { extraction: true },
          limits: {
            max_ingest_chars: 120,
            max_plan_chars: 60,
            max_parser_upload_bytes: 2048,
          },
        }}
        currentUserId="u_me"
        liveStage={null}
        textareaRef={ref}
        onCreatedTask={vi.fn()}
        onRunStarted={vi.fn()}
      />
    );

    const ta = screen.getByPlaceholderText(/输入安排，或直接粘贴/) as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "超".repeat(121) } });
    fireEvent.keyDown(ta, { key: "Enter", ctrlKey: true });

    await waitFor(() => {
      expect(useUIStore.getState().toasts.some((t) => t.message.includes("121/120"))).toBe(true);
    });
    expect(ingestSpy).not.toHaveBeenCalled();

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const validSizedFile = new File(["不应该泄入输入框的内容"], "minutes.txt", { type: "text/plain" });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [validSizedFile] } });
    });

    expect(uploadSpy).toHaveBeenCalledWith(validSizedFile);
    expect(ta.value).not.toContain("不应该泄入输入框的内容");
    expect(
      useUIStore.getState().toasts.some((t) => t.message.includes("上传解析文件超出大小上限"))
    ).toBe(true);
  });

  it("clears inMemoryAdminToken and invokes adminUnauthorizedHandler on adminApi.downloadBackup 401", async () => {
    setInMemoryAdminToken("adm_tok_test");
    const onUnauthorized = vi.fn();
    setAdminUnauthorizedHandler(onUnauthorized);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "UNAUTHORIZED", detail: "管理员认证已失效" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })
    );

    try {
      await expect(adminApi.downloadBackup()).rejects.toMatchObject({ status: 401 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(getInMemoryAdminToken()).toBeNull();
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
    } finally {
      setAdminUnauthorizedHandler(null);
      setInMemoryAdminToken(null);
    }
  });

  it("preserves dirty PromptsTab draft across syncTick refreshes", async () => {
    const basePrompt = {
      prompt_key: "ingest_extract",
      title: "多语言捕捉与语义抽取",
      description: "主提取节点提示词",
      role: "extraction" as const,
      variables: ["calendar_ref"],
      default_content: "Default template",
      active_content: "Server prompt v0",
      active_version: 0,
      is_override: false,
      updated_by: null,
      updated_at: null,
      versions: [],
    };
    const listPromptsSpy = vi
      .spyOn(adminApi, "listPrompts")
      .mockResolvedValueOnce({ items: [basePrompt] })
      .mockResolvedValueOnce({
        items: [
          {
            ...basePrompt,
            active_content: "Server prompt v1",
            active_version: 1,
            is_override: true,
          },
        ],
      });

    const { rerender } = render(<PromptsTab syncTick={0} />);
    const editor = (await screen.findByLabelText("Prompt 模板正文")) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(editor.value).toBe("Server prompt v0");
    });

    fireEvent.change(editor, { target: { value: "Unsaved local prompt edit" } });
    rerender(<PromptsTab syncTick={1} />);

    await waitFor(() => {
      expect(listPromptsSpy).toHaveBeenCalledTimes(2);
    });
    expect(editor.value).toBe("Unsaved local prompt edit");
  });

  it("preserves user BYOK input in AiServiceTab when SSE capabilities refetch arrives", async () => {
    const user: User = {
      user_id: "u_me",
      username: "linxi",
      email: null,
      display_name: "林希",
      is_instance_admin: false,
      personal_scope_id: "personal/u_me",
      preferences: {
        work_preset: "STANDARD_9_18",
        work_start_min: 540,
        work_end_min: 1080,
        timezone: "Asia/Shanghai",
        quiet_start_min: null,
        quiet_end_min: null,
        cooldown_minutes: 30,
        due_soon_minutes: 120,
    search_visibility: "exact_username" as const,
    direct_add_policy: "confirm_always" as const,
      },
    };
    const capV1: Capabilities = {
      api_version: "1",
      server_version: "0.1.0",
      initialized: true,
      registration_open: true,
      storage_backend: "sqlite",
      llm_configured: false,
      llm_roles: {},
      allow_user_byok: true,
    };
    vi.spyOn(api, "getLLMConfig").mockResolvedValue({
      configured: false,
      source: "none",
      allow_user_byok: true,
      base_url: "",
      model: "",
      planning_model: "",
      negotiation_model: "",
      has_api_key: false,
    });

    const { rerender } = render(
      <AiServiceTab
        open={true}
        user={user}
        capabilities={capV1}
        quotaEnabled={false}
        onChanged={vi.fn()}
        onCloseDialog={vi.fn()}
      />
    );

    const urlInput = (await screen.findByPlaceholderText(
      "https://api.openai.com/v1"
    )) as HTMLInputElement;
    fireEvent.change(urlInput, { target: { value: "https://my-byok.example/v1" } });

    rerender(
      <AiServiceTab
        open={true}
        user={user}
        capabilities={{ ...capV1, llm_configured: true, llm_source: "managed_official" }}
        quotaEnabled={false}
        onChanged={vi.fn()}
        onCloseDialog={vi.fn()}
      />
    );

    expect(urlInput.value).toBe("https://my-byok.example/v1");
  });
});
