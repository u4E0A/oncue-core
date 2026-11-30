import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AuthScreen } from "../src/components/AuthScreen";
import { Composer } from "../src/components/Composer";
import { TaskCardRow } from "../src/components/TaskCardRow";
import { ToastStack } from "../src/components/ToastStack";
import { useKeyboardShortcuts } from "../src/hooks/useKeyboardShortcuts";
import { api } from "../src/lib/api";
import { computeDayLanes } from "../src/lib/dateUtils";
import { useUIStore } from "../src/store/uiStore";
import type { Scope, ScopeMember, TaskCard } from "../src/lib/types";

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
        membersByScope={MEMBERS}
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
        membersByScope={MEMBERS}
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

    expect(screen.getByText("首次使用，创建你的首个账号")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("再次输入密码")).toBeInTheDocument();

    const pwInput = screen.getByPlaceholderText("至少 6 位");
    const confirmInput = screen.getByPlaceholderText("再次输入密码");
    fireEvent.change(pwInput, { target: { value: "secret123" } });
    fireEvent.change(confirmInput, { target: { value: "different456" } });

    expect(screen.getByText("两次输入的密码不一致")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "创建账号并进入" })).toBeDisabled();
  });

  it("switches cleanly between login and register when initialized=true", () => {
    render(<AuthScreen initialized={true} onAuthenticated={vi.fn()} />);

    expect(screen.queryByPlaceholderText("再次输入密码")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "登录进入工作台" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "注册新成员" }));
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
    expect(screen.getByText(/将认领席位「阿杰」及其 2 项待办任务/)).toBeInTheDocument();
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
    expect(screen.getByText("未关联账号")).toBeInTheDocument();

    const factBtn = screen.getByRole("button", { name: /主会场地址/ });
    fireEvent.click(factBtn);

    await waitFor(() => {
      expect(screen.getByText("漕河泾 3F 路演厅")).toBeInTheDocument();
      expect(screen.getByText("路演大厅 3 楼（含舞台侧门入口）")).toBeInTheDocument();
    });
  });
});
