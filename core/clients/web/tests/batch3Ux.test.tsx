import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AppShell } from "../src/components/AppShell";
import { Composer } from "../src/components/Composer";
import { GestureDemoScene } from "../src/components/GestureCoach";
import { ShortcutsModal } from "../src/components/ShortcutsModal";
import { TaskCardRow } from "../src/components/TaskCardRow";
import { WeekGridView } from "../src/components/WeekGridView";
import { AuditLogsTab } from "../src/components/admin/AuditLogsTab";
import { UsersTab } from "../src/components/admin/UsersTab";
import { TaskAttachments } from "../src/components/inspector/TaskAttachments";
import { PrefsTab } from "../src/components/settings/PrefsTab";
import { ScopesTab } from "../src/components/settings/ScopesTab";
import { api } from "../src/lib/api";
import {
  setDesktopNotificationEnabled,
  showDesktopNotification,
} from "../src/lib/desktopNotifications";
import { formatModShortcut, isMacPlatform } from "../src/lib/platform";
import { getThemePreference, setThemePreference } from "../src/lib/theme";
import type {
  AdminAuditLogItem,
  AdminUser,
  Scope,
  ScopeMember,
  TaskAttachmentItem,
  TaskCard,
  User,
} from "../src/lib/types";
import { buildWorkspaceSearch, parseWorkspaceUrl } from "../src/lib/urlState";
import { useUIStore } from "../src/store/uiStore";

const ORIGINAL_PLATFORM_DESC = Object.getOwnPropertyDescriptor(Navigator.prototype, "platform");
const ORIGINAL_UA_DESC = Object.getOwnPropertyDescriptor(Navigator.prototype, "userAgent");
const ORIGINAL_NOTIFICATION = window.Notification;
const ORIGINAL_VISIBILITY_DESC = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState");
const ORIGINAL_HAS_FOCUS = document.hasFocus;

function setMockPlatform(platform: string, userAgent: string) {
  Object.defineProperty(navigator, "platform", {
    configurable: true,
    get: () => platform,
  });
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    get: () => userAgent,
  });
}

function makeUser(partial: Partial<User> = {}): User {
  return {
    user_id: "u_me",
    username: "linxi",
    email: "linxi@oncue.dev",
    display_name: "林希",
    is_instance_admin: false,
    personal_scope_id: "personal/u_me",
    preferences: {
      work_preset: "STANDARD_9_18",
      work_start_min: 540,
      work_end_min: 1080,
      timezone: "Asia/Shanghai",
      quiet_start_min: 1320,
      quiet_end_min: 540,
      cooldown_minutes: 30,
      due_soon_minutes: 120,
    search_visibility: "exact_username",
    direct_add_policy: "confirm_always",
    },
    ...partial,
  };
}

function makeScope(partial: Partial<Scope> = {}): Scope {
  return {
    scope_id: "team_alpha",
    name: "核心研发",
    parent_scope_id: null,
    liaison_user_id: "u_me",
    accent_color: "#0E7490",
    default_work_preset: "STANDARD_9_18",
    default_work_start_min: 540,
    default_work_end_min: 1080,
    effective_tier: "SHARED",
    version: 1,
    ...partial,
  };
}

function makeTask(partial: Partial<TaskCard> = {}): TaskCard {
  return {
    task_id: "t_1",
    title: "联调接口",
    scope_id: "team_alpha",
    creator_id: "u_me",
    assignee_id: "u_me",
    pending_handoff_to: null,
    state: "READY",
    checklist: ["核对字段"],
    deliverable: "联调报告",
    due_at: "2026-12-03T10:00:00Z",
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

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.classList.remove("dark");
  document.documentElement.style.colorScheme = "";
  useUIStore.setState({
    activeNav: "me",
    calMode: "timeline",
    weekOffset: 0,
    inspectedTaskId: null,
    focusedTaskId: null,
    toasts: [],
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  document.documentElement.classList.remove("dark");
  document.documentElement.style.colorScheme = "";
  if (ORIGINAL_PLATFORM_DESC) {
    Object.defineProperty(Navigator.prototype, "platform", ORIGINAL_PLATFORM_DESC);
  }
  if (ORIGINAL_UA_DESC) {
    Object.defineProperty(Navigator.prototype, "userAgent", ORIGINAL_UA_DESC);
  }
  // @ts-expect-error clean any local navigator overrides
  delete navigator.platform;
  // @ts-expect-error clean any local navigator overrides
  delete navigator.userAgent;
  if (ORIGINAL_VISIBILITY_DESC) {
    Object.defineProperty(Document.prototype, "visibilityState", ORIGINAL_VISIBILITY_DESC);
  }
  // @ts-expect-error clean local document override
  delete document.visibilityState;
  document.hasFocus = ORIGINAL_HAS_FOCUS;
  window.Notification = ORIGINAL_NOTIFICATION;
});

describe("Batch 3 UX enhancements", () => {
  it("1. urlState parses and builds workspace deep links while omitting defaults and preserving special params", () => {
    const parsed = parseWorkspaceUrl("?nav=team%3Aalpha&view=week&week=2&task=t-1");
    expect(parsed).toEqual({
      nav: "team:alpha",
      view: "week",
      week: 2,
      task: "t-1",
    });

    const invalid = parseWorkspaceUrl("?nav=unknown&view=grid&week=999&task=");
    expect(invalid).toEqual({ task: null });

    const serialized = buildWorkspaceSearch(
      {
        activeNav: "team:alpha",
        calMode: "week",
        weekOffset: 2,
        inspectedTaskId: "t-1",
      },
      "?invite=inv_123&billing_order=ord_9&extra=drop"
    );
    expect(serialized).toBe(
      "?invite=inv_123&billing_order=ord_9&nav=team%3Aalpha&view=week&week=2&task=t-1"
    );

    const defaultsOnly = buildWorkspaceSearch(
      {
        activeNav: "me",
        calMode: "timeline",
        weekOffset: 0,
        inspectedTaskId: null,
      },
      "?billing_order=ord_9"
    );
    expect(defaultsOnly).toBe("?billing_order=ord_9");
  });

  it("2. theme manager and PrefsTab toggle light/dark mode classes cleanly", () => {
    expect(setThemePreference("dark")).toBe(true);
    expect(getThemePreference()).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");

    expect(setThemePreference("light")).toBe(false);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("light");

    render(<PrefsTab open user={makeUser()} onChanged={vi.fn()} />);
    expect(screen.getByRole("radiogroup", { name: "界面外观" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "深色" }));
    expect(getThemePreference()).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    fireEvent.click(screen.getByRole("radio", { name: "浅色" }));
    expect(getThemePreference()).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("3. platform shortcut labels adapt to OS and GestureDemoScene renders without forced motion override", () => {
    setMockPlatform("Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    expect(isMacPlatform()).toBe(false);
    expect(formatModShortcut("K")).toBe("Ctrl+K");

    const { unmount } = render(<ShortcutsModal open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "键盘快捷键" }));
    expect(screen.getByText("Ctrl+K")).toBeInTheDocument();
    expect(screen.getByText("Ctrl+Z")).toBeInTheDocument();
    unmount();

    setMockPlatform("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)");
    expect(isMacPlatform()).toBe(true);
    expect(formatModShortcut("K")).toBe("⌘K");

    render(<ShortcutsModal open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "键盘快捷键" }));
    expect(screen.getByText("⌘K")).toBeInTheDocument();
    expect(screen.getByText("⌘Z")).toBeInTheDocument();

    render(<GestureDemoScene id="week_drag_reschedule" />);
    expect(screen.getByTestId("gesture-demo-stage")).toBeInTheDocument();
  });

  it("4. TaskAttachments renders raster image previews + lightbox, blocks SVG preview, and uploads pasted images", async () => {
    const pngAtt: TaskAttachmentItem = {
      attachment_id: "att_png",
      task_id: "t_1",
      scope_id: "team_alpha",
      uploader_id: "u_me",
            resource_owner_type: "user",
            resource_owner_id: "u_1",
      filename: "mockup.png",
      content_type: "image/png",
      size_bytes: 2048,
      sha256: "abc",
      storage_backend: "local",
      download_url: "/api/v1/attachments/att_png/download",
      created_at: "2026-12-03T10:00:00Z",
    };
    const svgAtt: TaskAttachmentItem = {
      ...pngAtt,
      attachment_id: "att_svg",
      filename: "xss.svg",
      content_type: "image/svg+xml",
    };

    vi.spyOn(api, "listTaskAttachments").mockResolvedValue({ items: [pngAtt, svgAtt] });
    const fetchBlobSpy = vi
      .spyOn(api, "fetchAttachmentBlobUrl")
      .mockResolvedValue("blob:https://oncue.test/preview-png");
    const uploadSpy = vi
      .spyOn(api, "uploadTaskAttachment")
      .mockResolvedValue({ attachment: { ...pngAtt, attachment_id: "att_pasted", filename: "clip.png" } });
    const onChanged = vi.fn();

    render(<TaskAttachments task={makeTask()} onChanged={onChanged} />);

    const thumbBtn = await screen.findByRole("button", { name: "预览图片 mockup.png" });
    expect(thumbBtn).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "预览图片 xss.svg" })).not.toBeInTheDocument();
    expect(fetchBlobSpy).toHaveBeenCalledTimes(1);
    expect(fetchBlobSpy).toHaveBeenCalledWith(pngAtt);

    fireEvent.click(thumbBtn);
    expect(await screen.findByRole("button", { name: "关闭图片预览" })).toBeInTheDocument();
    expect(screen.getAllByAltText("mockup.png")).toHaveLength(2);

    const pastedFile = new File(["pngbytes"], "clip.png", { type: "image/png" });
    const pasteEvent = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, "clipboardData", {
      value: {
        items: [{ kind: "file", type: "image/png", getAsFile: () => pastedFile }],
        files: [pastedFile],
      },
    });
    await act(async () => {
      window.dispatchEvent(pasteEvent);
    });

    await waitFor(() => expect(uploadSpy).toHaveBeenCalledWith("t_1", pastedFile));
    expect(onChanged).toHaveBeenCalled();
  });

  it("5. ScopesTab hides team sections on personal scope, renames team scope, lists links, and removes members", async () => {
    const personalScope = makeScope({
      scope_id: "personal/u_me",
      name: "个人空间",
      effective_tier: "PERSONAL",
    });
    const teamScope = makeScope({ scope_id: "team_alpha", name: "核心研发", effective_tier: "SHARED" });
    const peerScope = makeScope({ scope_id: "team_beta", name: "设计协同", effective_tier: "SCOPED" });

    const membersByScope: Record<string, ScopeMember[]> = {
      "personal/u_me": [
        {
          scope_id: "personal/u_me",
          user_id: "u_me",
          display_name: "林希",
          unique_aliases: [],
          status: "ACTIVE",
          role: "OWNER",
        },
      ],
      team_alpha: [
        {
          scope_id: "team_alpha",
          user_id: "u_me",
          display_name: "林希",
          unique_aliases: [],
          status: "ACTIVE",
          role: "OWNER",
        },
        {
          scope_id: "team_alpha",
          user_id: "u_zhou",
          display_name: "周越",
          unique_aliases: [],
          status: "ACTIVE",
          role: "MEMBER",
        },
      ],
    };

    const { unmount } = render(
      <ScopesTab
        open
        scopes={[personalScope]}
        membersByScope={membersByScope}
        currentUserId="u_me"
        publicBaseUrl="https://oncue.example.com"
        onCopyText={vi.fn(async () => {})}
        onChanged={vi.fn()}
      />
    );
    expect(screen.getAllByText("个人空间").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("成员权限设置")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "工作区名称" })).not.toBeInTheDocument();
    unmount();

    const listLinksSpy = vi.spyOn(api, "listScopeLinks").mockResolvedValue({
      items: [{ source_scope_id: "team_alpha", target_scope_id: "team_beta", tier: "SCOPED" }],
    });
    const updateScopeSpy = vi
      .spyOn(api, "updateScope")
      .mockResolvedValue({ scope: { ...teamScope, name: "产品研创" } });
    const removeMemberSpy = vi.spyOn(api, "removeScopeMember").mockResolvedValue({
      removed: true,
      scope_id: "team_alpha",
      user_id: "u_zhou",
      unassigned_tasks: 2,
    });
    const onChanged = vi.fn();

    render(
      <ScopesTab
        open
        scopes={[teamScope, peerScope]}
        membersByScope={membersByScope}
        currentUserId="u_me"
        publicBaseUrl="https://oncue.example.com"
        onCopyText={vi.fn(async () => {})}
        onChanged={onChanged}
      />
    );

    await waitFor(() => expect(listLinksSpy).toHaveBeenCalledWith("team_alpha"));
    const linkBadges = await screen.findAllByText(/·\s*仅忙闲（隐藏详情）/);
    expect(linkBadges.length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("设计协同").length).toBeGreaterThanOrEqual(1);

    const renameInput = screen.getByRole("textbox", { name: "工作区名称" });
    fireEvent.change(renameInput, { target: { value: "产品研创" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
    });
    expect(updateScopeSpy).toHaveBeenCalledWith("team_alpha", {
      name: "产品研创",
      accent_color: "#0E7490",
      default_work_preset: "STANDARD_9_18",
      liaison_user_id: "u_me",
    });

    fireEvent.click(screen.getByRole("button", { name: "移除" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "确认移除" }));
    });
    expect(removeMemberSpy).toHaveBeenCalledWith("team_alpha", "u_zhou");
    expect(onChanged).toHaveBeenCalled();
  });

  it("6. UsersTab and AuditLogsTab render server pagination and audit keyword search", () => {
    const sampleUser: AdminUser = {
      user_id: "u_1",
      username: "alice",
      display_name: "Alice",
      email: "alice@oncue.dev",
      is_instance_admin: false,
      is_disabled: false,
      email_verified: true,
      email_verified_at: "2026-12-01T00:00:00Z",
      created_at: "2026-12-01T00:00:00Z",
    };
    const onUserPage = vi.fn();
    const { unmount } = render(
      <UsersTab
        users={[sampleUser]}
        total={60}
        page={0}
        pageSize={25}
        onPageChange={onUserPage}
        userQuery=""
        setUserQuery={vi.fn()}
        userStatus="all"
        setUserStatus={vi.fn()}
        quotaEnabled={false}
        onSelectUser={vi.fn()}
      />
    );
    expect(screen.getByText("共 60 位用户 · 第 1 / 3 页")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(onUserPage).toHaveBeenCalledWith(1);
    unmount();

    const sampleLog: AdminAuditLogItem = {
      log_id: "log_1",
      actor_user_id: "u_admin",
      actor_label: "admin",
      action: "admin.user_update",
      target_type: "user",
      target_id: "u_1",
      summary: "更新账号权限",
      meta: {},
      created_at: "2026-12-03T10:00:00Z",
    };
    const setAuditQuery = vi.fn();
    const onAuditPage = vi.fn();
    render(
      <AuditLogsTab
        auditFilter=""
        setAuditFilter={vi.fn()}
        auditQuery=""
        setAuditQuery={setAuditQuery}
        auditLogs={[sampleLog]}
        total={120}
        page={1}
        pageSize={50}
        onPageChange={onAuditPage}
      />
    );
    expect(screen.getByText("共 120 条记录 · 第 2 / 3 页")).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("搜索操作者、摘要或目标…"), {
      target: { value: "Alice" },
    });
    expect(setAuditQuery).toHaveBeenCalledWith("Alice");
    fireEvent.click(screen.getByRole("button", { name: "上一页" }));
    expect(onAuditPage).toHaveBeenCalledWith(0);
  });

  it("7. TaskCardRow prevents duplicate onAction calls while an action promise is pending", async () => {
    let resolveAction!: (val: boolean) => void;
    const onAction = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveAction = resolve;
        })
    );

    render(
      <TaskCardRow
        task={makeTask({ state: "READY" })}
        scope={makeScope()}
        allTasksById={{}}
        membersMap={{}}
        currentUserId="u_me"
        showAssignee={false}
        onAction={onAction}
      />
    );

    const completeBtn = screen.getByRole("button", { name: "完成" });
    fireEvent.click(completeBtn);
    fireEvent.click(completeBtn);

    expect(onAction).toHaveBeenCalledTimes(1);
    const pendingBtn = screen.getByRole("button", { name: "处理中…" });
    expect(pendingBtn).toBeDisabled();

    await act(async () => {
      resolveAction(true);
    });
    expect(screen.getByRole("button", { name: "完成" })).toBeEnabled();
  });

  it("8. AppShell displays exact working-hour minutes and desktopNotifications respects onlyWhenHidden", async () => {
    const listNotifSpy = vi.spyOn(api, "listNotifications").mockResolvedValue({
      items: [],
      unread_count: 0,
      total: 0,
    });

    render(
      <AppShell
        user={makeUser({
          preferences: {
            ...makeUser().preferences,
            work_start_min: 570,
            work_end_min: 1110,
          },
        })}
        scopes={[makeScope()]}
        myScheduledCount={1}
        inboxCount={0}
        factsCount={0}
        reconnecting={false}
        onCreateScope={vi.fn(async () => {})}
      >
        <div>workspace-content</div>
      </AppShell>
    );
    await waitFor(() => expect(listNotifSpy).toHaveBeenCalled());
    expect(screen.getByText(/@linxi · 09:30–18:30/)).toBeInTheDocument();

    const notifCalls: Array<{ title: string; options?: NotificationOptions }> = [];
    class MockNotification {
      static permission: NotificationPermission = "granted";
      onclick: (() => void) | null = null;
      close = vi.fn();
      constructor(title: string, options?: NotificationOptions) {
        notifCalls.push({ title, options });
      }
    }
    window.Notification = MockNotification as unknown as typeof Notification;
    setDesktopNotificationEnabled(true);
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    document.hasFocus = () => true;

    expect(
      showDesktopNotification({ title: "后台提醒", body: "即将开始", onlyWhenHidden: true })
    ).toBe(false);
    expect(notifCalls).toHaveLength(0);

    expect(
      showDesktopNotification({ title: "测试通知", body: "立即弹出", onlyWhenHidden: false })
    ).toBe(true);
    expect(notifCalls).toHaveLength(1);
    expect(notifCalls[0].title).toBe("测试通知");
  });

  it("9. WeekGridView places reset button before arrows, disables it on current week, and labels offset weeks", () => {
    useUIStore.setState({ weekOffset: 0 });
    render(
      <WeekGridView
        tasks={[makeTask()]}
        scopesById={{ team_alpha: makeScope() }}
        membersMap={{}}
        currentUserId="u_me"
        showAssignee={false}
        onReschedule={vi.fn(async () => {})}
      />
    );

    const resetBtn = screen.getByRole("button", { name: "本周" });
    const prevBtn = screen.getByRole("button", { name: "上一周" });
    const nextBtn = screen.getByRole("button", { name: "下一周" });

    expect(resetBtn).toBeDisabled();
    expect(resetBtn.compareDocumentPosition(prevBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(prevBtn.compareDocumentPosition(nextBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(/下周 ·/)).not.toBeInTheDocument();

    fireEvent.click(nextBtn);
    const backBtn = screen.getByRole("button", { name: "回到本周" });
    expect(backBtn).toBeEnabled();
    expect(screen.getByText(/下周 ·/)).toBeInTheDocument();

    fireEvent.click(nextBtn);
    expect(screen.getByText(/2 周后 ·/)).toBeInTheDocument();

    fireEvent.click(backBtn);
    expect(screen.getByRole("button", { name: "本周" })).toBeDisabled();
    expect(screen.queryByText(/周后 ·/)).not.toBeInTheDocument();
  });

  it("10. AppShell shows Personal Space in sidebar and syncs Composer targetScope per Plan A", async () => {
    const personal = makeScope({
      scope_id: "personal/u_me",
      name: "个人空间",
      effective_tier: "PERSONAL",
      accent_color: "#7C3AED",
    });
    const defaultTeam = makeScope({
      scope_id: "default",
      name: "默认工作区",
      effective_tier: "SHARED",
    });
    const scopes = [personal, defaultTeam];
    useUIStore.setState({
      activeNav: "me",
      scopeFilter: "ALL",
      targetScope: "",
      personalScopeId: "personal/u_me",
      teamMemberFilter: "ALL",
      composerDraft: "",
    });
    const textareaRef = { current: null as HTMLTextAreaElement | null };

    render(
      <AppShell
        user={makeUser()}
        scopes={scopes}
        myScheduledCount={0}
        inboxCount={0}
        factsCount={0}
        reconnecting={false}
        headerSummary=""
        onLogout={vi.fn(async () => {})}
        onCreateScope={vi.fn(async () => {})}
      >
        <Composer
          scopes={scopes}
          membersByScope={{}}
          capabilities={undefined}
          currentUserId="u_me"
          liveStage={null}
          textareaRef={textareaRef}
          onCreatedTask={vi.fn()}
          onRunStarted={vi.fn()}
        />
      </AppShell>
    );

    // 1. Fresh empty targetScope resolves to Personal Space instead of "default".
    await waitFor(() => {
      expect(useUIStore.getState().targetScope).toBe("personal/u_me");
    });

    // 2. Sidebar lists Personal Space before team workspaces under Workspaces.
    const sidebarPersonalBtn = screen.getByRole("button", { name: "个人空间" });
    const sidebarTeamBtn = screen.getByRole("button", { name: /默认工作区/ });
    expect(
      sidebarPersonalBtn.compareDocumentPosition(sidebarTeamBtn) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    // 3. Clicking team workspace in sidebar switches targetScope to that team.
    fireEvent.click(sidebarTeamBtn);
    expect(useUIStore.getState().activeNav).toBe("team:default");
    expect(useUIStore.getState().targetScope).toBe("default");

    // 4. Clicking Personal Space in sidebar switches back to me + personal filter + targetScope + heading.
    fireEvent.click(sidebarPersonalBtn);
    expect(useUIStore.getState().activeNav).toBe("me");
    expect(useUIStore.getState().scopeFilter).toBe("personal/u_me");
    expect(useUIStore.getState().targetScope).toBe("personal/u_me");
    expect(screen.getByRole("heading", { name: "个人空间" })).toBeInTheDocument();

    // 5. Clicking toolbar filter updates targetScope; ALL returns to personal space.
    act(() => {
      useUIStore.getState().setScopeFilter("default");
    });
    expect(useUIStore.getState().targetScope).toBe("default");
    act(() => {
      useUIStore.getState().setScopeFilter("ALL");
    });
    expect(useUIStore.getState().targetScope).toBe("personal/u_me");

    // 6. Clicking My Schedule resets scopeFilter to ALL and keeps targetScope on personal space.
    act(() => {
      useUIStore.getState().setScopeFilter("default");
    });
    fireEvent.click(screen.getByRole("button", { name: /我的排期/ }));
    expect(useUIStore.getState().scopeFilter).toBe("ALL");
    expect(useUIStore.getState().targetScope).toBe("personal/u_me");
    expect(screen.getByRole("heading", { name: "我的排期" })).toBeInTheDocument();

    // 7. Manual Composer targetScope override remains possible.
    act(() => {
      useUIStore.getState().setTargetScope("default");
    });
    expect(useUIStore.getState().targetScope).toBe("default");
  });
});
