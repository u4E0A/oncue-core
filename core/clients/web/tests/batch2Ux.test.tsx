import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AuthScreen } from "../src/components/AuthScreen";
import { CommandPalette } from "../src/components/CommandPalette";
import { Composer } from "../src/components/Composer";
import { ReviewPanel } from "../src/components/ReviewPanel";
import { StagingModal } from "../src/components/StagingModal";
import { TaskNegotiateDialog } from "../src/components/TaskNegotiateDialog";
import { DeveloperTab } from "../src/components/settings/DeveloperTab";
import { PrefsTab } from "../src/components/settings/PrefsTab";
import { api, ApiProblemError } from "../src/lib/api";
import * as dateUtils from "../src/lib/dateUtils";
import type {
  Capabilities,
  DraftProposal,
  RunRecord,
  Scope,
  ScopeMember,
  TaskCard,
  User,
} from "../src/lib/types";
import { useUIStore } from "../src/store/uiStore";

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
      unique_aliases: ["linxi"],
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

function makeCaps(overrides: Partial<Capabilities> = {}): Capabilities {
  return {
    api_version: "1",
    server_version: "0.1.0",
    initialized: true,
    registration_open: true,
    storage_backend: "sqlite",
    llm_configured: false,
    llm_roles: {},
    smtp_configured: true,
    limits: {
      max_ingest_chars: 30000,
      max_plan_chars: 4000,
      max_ingest_chunks: 24,
      ingest_chunk_size: 1600,
      batch_threshold_chars: 2000,
    },
    ...overrides,
  };
}

function makeTask(partial: Partial<TaskCard> = {}): TaskCard {
  return {
    task_id: "t_1",
    title: "联调接口",
    scope_id: "default",
    creator_id: "u_me",
    assignee_id: "u_me",
    pending_handoff_to: null,
    state: "READY",
    checklist: ["确认字段"],
    deliverable: "接口文档",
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

beforeEach(() => {
  window.history.replaceState({}, "", "/");
  window.sessionStorage.clear();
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
    highlightedFactId: null,
    activeRun: null,
    commandOpen: false,
    shortcutsOpen: false,
    settingsOpen: false,
    settingsTab: "prefs",
    mobileSidebarOpen: false,
    composerDraft: "",
    composerPrefill: "",
    quickCreateSlot: null,
    toasts: [],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe("Batch 2 UX regression coverage", () => {
  it("supports zero-LLM quick create, persisted composerDraft, cursor-aware @ autocomplete, and chunk estimate badge", async () => {
    vi.spyOn(api, "getScopeSuggestions").mockResolvedValue({
      assignee_id: "u_me",
      assignee_free_slots: [],
      member_loads: [],
      task_suggestions: [],
    });
    const createTaskSpy = vi.spyOn(api, "createTask").mockResolvedValue({
      task: makeTask({ task_id: "t_quick", title: "调试会议室投影仪" }),
    });
    const onCreatedTask = vi.fn();

    const ref1 = createRef<HTMLTextAreaElement>();
    const { unmount } = render(
      <Composer
        scopes={SCOPES}
        membersByScope={MEMBERS}
        capabilities={makeCaps({ llm_configured: false })}
        currentUserId="u_me"
        liveStage={null}
        textareaRef={ref1}
        onCreatedTask={onCreatedTask}
        onRunStarted={vi.fn()}
      />
    );

    const ta = screen.getByPlaceholderText(/输入安排，或直接粘贴/) as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "调试会议室投影仪", selectionStart: 8 } });
    expect(useUIStore.getState().composerDraft).toBe("调试会议室投影仪");

    unmount();

    // Draft survives unmount/remount
    const ref2 = createRef<HTMLTextAreaElement>();
    render(
      <Composer
        scopes={SCOPES}
        membersByScope={MEMBERS}
        capabilities={makeCaps({ llm_configured: false })}
        currentUserId="u_me"
        liveStage={null}
        textareaRef={ref2}
        onCreatedTask={onCreatedTask}
        onRunStarted={vi.fn()}
      />
    );
    const taRemounted = screen.getByPlaceholderText(/输入安排，或直接粘贴/) as HTMLTextAreaElement;
    expect(taRemounted).toHaveValue("调试会议室投影仪");

    // Upfront Quick Create when LLM is not configured
    fireEvent.click(screen.getByRole("button", { name: "快速新建" }));
    const titleInput = await screen.findByPlaceholderText("例如：调试会议室投影仪");
    expect(titleInput).toHaveValue("调试会议室投影仪");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "创建任务" }));
    });
    expect(createTaskSpy).toHaveBeenCalledWith(
      "default",
      expect.objectContaining({ title: "调试会议室投影仪" })
    );
    expect(onCreatedTask).toHaveBeenCalledTimes(1);

    cleanup();

    // LLM mode: cursor-aware @ mention + Escape dismiss + chunk estimate badge
    const ref3 = createRef<HTMLTextAreaElement>();
    render(
      <Composer
        scopes={SCOPES}
        membersByScope={MEMBERS}
        capabilities={makeCaps({
          llm_configured: true,
          limits: {
            ...makeCaps().limits!,
            batch_threshold_chars: 15,
            ingest_chunk_size: 20,
          },
        })}
        currentUserId="u_me"
        liveStage={null}
        textareaRef={ref3}
        onCreatedTask={vi.fn()}
        onRunStarted={vi.fn()}
      />
    );
    const taLlm = screen.getByPlaceholderText(/输入安排，或直接粘贴/) as HTMLTextAreaElement;
    fireEvent.change(taLlm, { target: { value: "先联系 @", selectionStart: 5 } });
    expect(await screen.findByText(/@周越/)).toBeInTheDocument();

    fireEvent.keyDown(taLlm, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByText(/@周越/)).not.toBeInTheDocument();
    });

    const longText = "这是一段用于触发长文分段预估提示的测试会议纪要正文超过二十五个字符";
    fireEvent.change(taLlm, { target: { value: longText, selectionStart: longText.length } });
    expect(screen.getByText(/长文分段：约 \d+ 段/)).toBeInTheDocument();
  });

  it("StagingModal supports inline title editing, select all/deselect all, empty-title guard, and Escape discard confirm", async () => {
    const drafts: DraftProposal[] = [
      {
        draft_id: "d1",
        title: "初稿一",
        checklist: [],
        deliverable: null,
        assignee_id: "u_me",
        time_mode: "FLEXIBLE",
        exact_datetime: null,
        anchor_date: null,
        anchor: null,
        duration_minutes: 60,
        depends_on_draft_ids: [],
        fact_refs: [],
        missing_slots: [],
        source_span_id: "sp1",
        source_excerpt: "整理接口字段",
      },
    ];
    const run: RunRecord = {
      run_id: "r_stage",
      graph_name: "ingest",
      scope_id: "default",
      status: "WAITING_HUMAN",
      stage: "waiting_human",
      interrupt_payload: { kind: "staging_inbox", drafts, fact_candidates: [] },
      result: {},
      error_code: null,
      error_detail: null,
    };
    const onCancel = vi.fn().mockResolvedValue(undefined);

    render(<StagingModal run={run} membersMap={{}} onCommit={vi.fn()} onCancel={onCancel} />);

    const titleField = screen.getByLabelText("待导入任务标题") as HTMLInputElement;
    fireEvent.change(titleField, { target: { value: "" } });
    expect(screen.getByRole("button", { name: "确认导入" })).toBeDisabled();

    fireEvent.change(titleField, { target: { value: "接口联调定稿" } });
    expect(screen.getByRole("button", { name: "确认导入" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "取消全选" }));
    expect(screen.getByRole("button", { name: "全选" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认导入" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "全选" }));
    expect(screen.getByRole("button", { name: "确认导入" })).toBeEnabled();

    const dialog = screen.getByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    const confirmDiscardBtn = await screen.findByRole("button", { name: "确认放弃" });
    await act(async () => {
      fireEvent.click(confirmDiscardBtn);
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("ReviewPanel passes toggled fact_candidates to onConfirm and creates manual +补录 draft with empty checklist", async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const run: RunRecord = {
      run_id: "r_rev",
      graph_name: "ingest",
      scope_id: "default",
      status: "WAITING_HUMAN",
      stage: "waiting_human",
      interrupt_payload: {
        kind: "review_drafts",
        drafts: [
          {
            draft_id: "d1",
            title: "发版检查",
            checklist: ["核对版本号"],
            deliverable: null,
            assignee_id: "u_me",
            time_mode: "TBD",
            exact_datetime: null,
            anchor_date: null,
            anchor: null,
            duration_minutes: 60,
            depends_on_draft_ids: [],
            fact_refs: [],
            missing_slots: [],
            source_span_id: "sp1",
            source_excerpt: "周五前完成发版检查",
          },
        ],
        source_spans: [
          { span_id: "sp1", draft_id: "d1", start_char: 0, end_char: 10, excerpt: "周五前完成发版检查" },
          { span_id: "sp2", draft_id: "", start_char: 11, end_char: 20, excerpt: "顺便归档变更单" },
        ],
        fact_candidates: [
          { label: "上线窗口", definition: "变更窗口", value: "22:00" },
          { label: "回滚分支", definition: "备选分支", value: "release/v0.1" },
        ],
      },
      result: {},
      error_code: null,
      error_detail: null,
    };

    render(
      <ReviewPanel
        run={run}
        members={MEMBERS.default}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );

    // Uncheck second fact candidate
    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes).toHaveLength(2);
    fireEvent.click(checkboxes[1]);

    // Click + 补录 on unlinked span sp2
    fireEvent.click(screen.getByRole("button", { name: "补录" }));
    expect(screen.getByText("已提取 2 项任务")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "确认添加（2）" }));
    });

    expect(onConfirm).toHaveBeenCalledTimes(1);
    const [submittedDrafts, submittedFacts] = onConfirm.mock.calls[0];
    expect(submittedDrafts).toHaveLength(2);
    expect(submittedDrafts[1]).toMatchObject({
      checklist: [],
      source_span_id: "sp2",
    });
    expect(submittedFacts).toEqual([{ label: "上线窗口", definition: "变更窗口", value: "22:00" }]);
  });

  it("TaskNegotiateDialog supports direct manual submission and hides date/duration inputs for SUGGEST_CANCEL", async () => {
    vi.spyOn(api, "getTaskNegotiationSuggestions").mockResolvedValue({
      negotiation_presets: [],
      decline_reasons: [],
    });
    vi.spyOn(api, "ripplePreview").mockResolvedValue({
      task_id: "t_1",
      proposed_due_at: "2026-12-03T10:00:00Z",
      proposed_duration_minutes: 60,
      has_hard_conflict: false,
      has_negotiable_conflict: false,
      causes_cascade: false,
      conflicting_blocks: [],
      downstream_impacts: [],
    });
    const createNegSpy = vi.spyOn(api, "submitTaskNegotiation").mockResolvedValue({
      negotiation: {
        negotiation_id: "neg_1",
        task_id: "t_1",
        scope_id: "default",
        initiator_id: "u_me",
        recipient_id: "u_zhou",
        kind: "counter_proposal",
        status: "OPEN",
        stance: "SUGGEST_CANCEL",
        raw_message: "上游已取消，建议一并关闭",
        summary_for_recipient: "上游已取消",
        proposed_changes: {},
        impact_summary: {},
        parse_source: "manual",
        created_at: null,
        updated_at: null,
      },
    });
    const onSubmitted = vi.fn();

    render(
      <TaskNegotiateDialog
        open
        onOpenChange={vi.fn()}
        task={makeTask()}
        members={MEMBERS.default}
        llmConfigured={true}
        onSubmitted={onSubmitted}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "展开详细调整项" }));
    expect(await screen.findByLabelText("建议时间")).toBeInTheDocument();
    expect(screen.getByLabelText("预计时长（分钟）")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("combobox", { name: "协商诉求类型" }));
    fireEvent.click(await screen.findByRole("option", { name: "建议取消" }));

    expect(screen.queryByLabelText("建议时间")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("预计时长（分钟）")).not.toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/例如：周四下午冲突/), {
      target: { value: "上游已取消，建议一并关闭" },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送方案" }));
    });
    expect(createNegSpy).toHaveBeenCalledWith(
      "t_1",
      expect.objectContaining({
        stance: "SUGGEST_CANCEL",
        parse_source: "manual",
      })
    );
    expect(onSubmitted).toHaveBeenCalledTimes(1);
  });

  it("AuthScreen handles forgot-password, reset-password, and manual email verification token flows", async () => {
    const forgotSpy = vi.spyOn(api, "forgotPassword").mockResolvedValue({
      sent: true,
      message: "若账号已绑定邮箱，重置说明已发送",
    });
    const resetSpy = vi.spyOn(api, "resetPassword").mockResolvedValue({
      reset: true,
      username: "linxi",
    });
    const verifySpy = vi.spyOn(api, "verifyEmail").mockResolvedValue({
      verified: true,
      username: "linxi",
      email: "linxi@oncue.dev",
      email_verified_at: null,
    });

    // 1) Forgot password
    render(
      <AuthScreen
        initialized
        capabilities={makeCaps({ smtp_configured: true })}
        onAuthenticated={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "忘记密码？" }));
    fireEvent.change(screen.getByPlaceholderText("linxi 或 you@company.com"), {
      target: { value: "linxi" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送重置邮件" }));
    });
    expect(forgotSpy).toHaveBeenCalledWith("linxi");

    cleanup();

    // 2) Reset password via initialResetToken
    const onResetHandled = vi.fn();
    render(
      <AuthScreen
        initialized
        capabilities={makeCaps()}
        initialResetToken="oc_rst_demo123"
        onResetHandled={onResetHandled}
        onAuthenticated={vi.fn()}
      />
    );
    fireEvent.change(screen.getByPlaceholderText("至少 6 位"), {
      target: { value: "newSecret99" },
    });
    fireEvent.change(screen.getByPlaceholderText("再次输入新密码"), {
      target: { value: "newSecret99" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "确认重设密码" }));
    });
    expect(resetSpy).toHaveBeenCalledWith({
      token: "oc_rst_demo123",
      new_password: "newSecret99",
    });
    expect(onResetHandled).toHaveBeenCalledTimes(1);

    cleanup();

    // 3) Manual verification token on /verify-email without initial token
    window.history.replaceState({}, "", "/verify-email");
    render(<AuthScreen initialized capabilities={makeCaps()} onAuthenticated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("手动输入验证令牌"), {
      target: { value: "oc_evf_manual_1" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "提交验证" }));
    });
    expect(verifySpy).toHaveBeenCalledWith("oc_evf_manual_1");
  });

  it("DeveloperTab enforces Bot workspace selection, preserves 完整标题地址 alongside 1-click ICS, and replays webhook deliveries", async () => {
    const createTokenSpy = vi
      .spyOn(api, "createToken")
      .mockResolvedValueOnce({ token: "oc_bot_secret_1" })
      .mockResolvedValueOnce({ token: "oc_pat_ics_1" });
    vi.spyOn(api, "listTokens").mockResolvedValue({ items: [] });
    const listDelivSpy = vi.spyOn(api, "listWebhookDeliveries").mockResolvedValue({
      items: [
        {
          delivery_id: "dlv_1",
          webhook_id: "wh_1",
          event_id: 42,
          event_uid: "ev_42",
          status: "FAILED",
          attempt_count: 3,
          next_retry_at: null,
          last_status_code: 500,
          last_error: "HTTP 500",
          updated_at: "2026-12-03T10:00:00Z",
        },
      ],
    });
    const replaySpy = vi.spyOn(api, "replayWebhookDelivery").mockResolvedValue({
      delivery: {
        delivery_id: "dlv_1",
        webhook_id: "wh_1",
        event_id: 42,
        event_uid: "ev_42",
        status: "PENDING",
        attempt_count: 3,
        next_retry_at: null,
        last_status_code: 500,
        last_error: null,
        updated_at: "2026-12-03T10:05:00Z",
      },
    });
    const onCopyText = vi.fn().mockResolvedValue(undefined);

    const twoScopes: Scope[] = [
      ...SCOPES,
      {
        scope_id: "eng",
        name: "研发空间",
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

    render(
      <DeveloperTab
        initialTokens={[]}
        initialWebhooks={[
          { webhook_id: "wh_1", url: "https://hooks.acme.internal/cue", events: ["*"], active: true },
        ]}
        scopes={twoScopes}
        publicBaseUrl="https://cue.acme.internal"
        onCopyText={onCopyText}
      />
    );

    // 1) Bot token requires selecting a workspace
    fireEvent.click(screen.getByRole("combobox", { name: "令牌类型" }));
    fireEvent.click(await screen.findByRole("option", { name: "Webhook / IM Bot" }));
    fireEvent.change(screen.getByPlaceholderText("用途名称，如 CLI / 飞书同步器"), {
      target: { value: "飞书同步机器人" },
    });
    const issueBtn = screen.getByRole("button", { name: "签发令牌" });
    expect(issueBtn).toBeDisabled();

    fireEvent.click(screen.getByRole("checkbox", { name: "团队默认空间" }));
    expect(issueBtn).toBeEnabled();
    await act(async () => {
      fireEvent.click(issueBtn);
    });
    expect(createTokenSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        token_type: "bot",
        name: "飞书同步机器人",
        allowed_scope_ids: ["default"],
      })
    );

    // 2) Both 完整标题地址 and 1-click tokenized ICS generator work
    expect(screen.getByRole("button", { name: "完整标题地址" })).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "生成专属订阅链接" }));
    });
    expect(createTokenSpy).toHaveBeenCalledWith({
      token_type: "pat",
      name: "日历订阅 (ICS)",
      permissions: ["schedule:read"],
    });
    expect(
      await screen.findByText(
        "https://cue.acme.internal/api/v1/me/calendar.ics?privacy=full&token=oc_pat_ics_1"
      )
    ).toBeInTheDocument();
    expect(onCopyText).toHaveBeenCalledWith(
      "https://cue.acme.internal/api/v1/me/calendar.ics?privacy=full&token=oc_pat_ics_1",
      "专属日历订阅链接"
    );

    // 3) Webhook delivery log & replay
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "投递记录" }));
    });
    expect(listDelivSpy).toHaveBeenCalledWith("wh_1");
    expect(await screen.findByText(/#42 · 尝试 3 次/)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "重放" }));
    });
    expect(replaySpy).toHaveBeenCalledWith("wh_1", "dlv_1");
  });

  it("CommandPalette preserves filtered local commands alongside remote search, honors includeArchive, and surfaces search errors", async () => {
    const searchSpy = vi
      .spyOn(api, "search")
      .mockResolvedValueOnce({
        tasks: [makeTask({ task_id: "t_remote", title: "日程巡检" })],
        facts: [],
        members: [],
      })
      .mockResolvedValueOnce({
        tasks: [makeTask({ task_id: "t_arch", title: "已归档日程", state: "DONE" })],
        facts: [],
        members: [],
      })
      .mockRejectedValueOnce(new ApiProblemError(500, "INTERNAL", "搜索服务异常"));

    render(
      <CommandPalette
        open
        onOpenChange={vi.fn()}
        scopes={SCOPES}
        onSelectNav={vi.fn()}
        onSelectCalMode={vi.fn()}
        onFocusComposer={vi.fn()}
        onOpenInspector={vi.fn()}
        onOpenSettings={vi.fn()}
      />
    );

    const searchInput = screen.getByPlaceholderText("搜索任务、资料、成员，或输入指令…");
    fireEvent.change(searchInput, { target: { value: "日程" } });

    await waitFor(() => expect(searchSpy).toHaveBeenCalledWith("日程", false));
    expect(await screen.findByText("日程巡检")).toBeInTheDocument();
    expect(screen.getByText("日程偏好与时区设置")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "包含已完成" }));
    await waitFor(() => expect(searchSpy).toHaveBeenCalledWith("日程", true));
    expect(await screen.findByText("已归档日程")).toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: "日程异常" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("搜索服务异常");
  });

  it("PrefsTab detects browser timezone mismatch and syncs timezone on 1-click", async () => {
    vi.spyOn(dateUtils, "getBrowserTimezone").mockReturnValue("Asia/Shanghai");
    vi.spyOn(dateUtils, "getAllIanaTimezones").mockImplementation((extra) =>
      extra && extra !== "Asia/Shanghai" ? [extra, "Asia/Shanghai"] : ["Asia/Shanghai"]
    );
    const patchPrefsSpy = vi.spyOn(api, "patchPreferences").mockResolvedValue({
      user: makeUser(),
    });
    const onChanged = vi.fn();

    render(
      <PrefsTab
        open
        user={makeUser({
          preferences: {
            ...makeUser().preferences,
            timezone: "America/New_York",
          },
        })}
        onChanged={onChanged}
      />
    );

    const syncBtn = screen.getByRole("button", { name: "同步为浏览器时区" });
    expect(syncBtn).toBeInTheDocument();
    fireEvent.click(syncBtn);
    expect(screen.queryByRole("button", { name: "同步为浏览器时区" })).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存偏好" }));
    });
    expect(patchPrefsSpy).toHaveBeenCalledWith(
      expect.objectContaining({ timezone: "Asia/Shanghai" })
    );
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});
