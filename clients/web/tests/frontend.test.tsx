import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AuthScreen } from "../src/components/AuthScreen";
import { Composer } from "../src/components/Composer";
import { ToastStack } from "../src/components/ToastStack";
import { useKeyboardShortcuts } from "../src/hooks/useKeyboardShortcuts";
import { api } from "../src/lib/api";
import { useUIStore } from "../src/store/uiStore";
import type { Scope, ScopeMember } from "../src/lib/types";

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
