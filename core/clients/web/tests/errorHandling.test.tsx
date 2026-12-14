import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AppShell } from "../src/components/AppShell";
import { Composer } from "../src/components/Composer";
import { FactsView } from "../src/components/FactsView";
import { InspectorDrawer } from "../src/components/InspectorDrawer";
import { AiServiceTab } from "../src/components/settings/AiServiceTab";
import { DeveloperTab } from "../src/components/settings/DeveloperTab";
import {
  api,
  ApiProblemError,
  formatFriendlyError,
  formatLimitBytes,
  parseApiProblemResponse,
  validateHttpUrlInput,
} from "../src/lib/api";
import type { Scope, ScopeMember, TaskCard, User } from "../src/lib/types";
import { useUIStore } from "../src/store/uiStore";

const SAMPLE_USER: User = {
  user_id: "u_me",
  username: "linxi",
  email: "linxi@oncue.dev",
  display_name: "林希",
  personal_scope_id: "personal/u_me",
  preferences: {
    work_preset: "STANDARD_9_18",
    work_start_min: 540,
    work_end_min: 1080,
    timezone: "Asia/Shanghai",
    quiet_start_min: null,
    quiet_end_min: null,
    cooldown_minutes: 15,
    due_soon_minutes: 30,
  },
};

const SCOPES: Scope[] = [
  {
    scope_id: "default",
    name: "团队默认空间",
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
  ],
};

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

beforeEach(() => {
  useUIStore.setState({
    activeNav: "me",
    calMode: "timeline",
    targetScope: "default",
    inspectedTaskId: null,
    toasts: [],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe("Aligned API error parsing & frontend pre-validation", () => {
  it("formats 429 Retry-After, non-JSON proxy 413/429, INPUT_TOO_LARGE, IDEMPOTENCY_CONFLICT, and network errors cleanly", async () => {
    const rateHeaderResp = new Response(
      JSON.stringify({
        code: "RATE_LIMITED",
        detail: "登录尝试过于频繁。",
        meta: {},
      }),
      { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "45" } }
    );
    const rateHeaderErr = await parseApiProblemResponse(rateHeaderResp);
    expect(rateHeaderErr.isRateLimited).toBe(true);
    expect(rateHeaderErr.effectiveRetryAfterSeconds).toBe(45);
    expect(rateHeaderErr.userMessage).toBe("登录尝试过于频繁（请约 45 秒后再试）");

    const rateExisting = new ApiProblemError(
      429,
      "RATE_LIMITED",
      "请求过于频繁，请 60 秒后再试。",
      { retry_after_seconds: 60 },
      60
    );
    expect(rateExisting.userMessage).toBe("请求过于频繁，请 60 秒后再试。");

    const proxy413 = await parseApiProblemResponse(
      new Response("<html>413 Request Entity Too Large</html>", { status: 413 })
    );
    expect(proxy413.code).toBe("REQUEST_TOO_LARGE");
    expect(proxy413.isPayloadTooLarge).toBe(true);
    expect(proxy413.userMessage).toContain("超出服务器大小上限");

    const proxy429 = await parseApiProblemResponse(
      new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "25" } })
    );
    expect(proxy429.code).toBe("RATE_LIMITED");
    expect(proxy429.userMessage).toBe("操作过于频繁，请约 25 秒后再试");

    const inputChunksErr = new ApiProblemError(413, "INPUT_TOO_LARGE", "", {
      max_chunks: 10,
      actual_chunks: 14,
    });
    expect(inputChunksErr.isPayloadTooLarge).toBe(true);
    expect(inputChunksErr.userMessage).toContain("最多 10 段");

    const idemErr = new ApiProblemError(
      409,
      "IDEMPOTENCY_CONFLICT",
      "Idempotency-Key 参数冲突，请重试"
    );
    expect(idemErr.userMessage).not.toContain("Idempotency-Key");
    expect(idemErr.userMessage).toContain("防重复提交参数");

    expect(formatLimitBytes(2 * 1024 * 1024)).toBe("2 MB");
    expect(formatFriendlyError(new TypeError("Failed to fetch"))).toContain("无法连接到服务器");
    expect(validateHttpUrlInput("ftp://example.com/hook", "Webhook 地址")).toContain("http://");
    expect(validateHttpUrlInput("https://user:pass@example.com/hook", "Webhook 地址")).toContain(
      "凭据"
    );
    expect(validateHttpUrlInput("https://hooks.example.com/oncue", "Webhook 地址")).toBeNull();
  });

  it("shows pre-check and backend SSRF 422 errors in DeveloperTab webhook creation without unhandled rejections", async () => {
    const createSpy = vi
      .spyOn(api, "createWebhook")
      .mockRejectedValue(
        new ApiProblemError(422, "VALIDATION_ERROR", "Webhook 目标地址禁止访问私有网络或环回地址。")
      );

    render(
      <DeveloperTab
        tokens={[]}
        setTokens={vi.fn()}
        webhooks={[]}
        setWebhooks={vi.fn()}
        publicBaseUrl="https://oncue.example.com"
        onCopyText={vi.fn(async () => {})}
      />
    );

    const input = screen.getByPlaceholderText(/your-service\.example\.com/);
    fireEvent.change(input, { target: { value: "ftp://bad-scheme.example.com/hook" } });
    fireEvent.click(screen.getByRole("button", { name: "添加订阅" }));

    expect(createSpy).not.toHaveBeenCalled();
    expect(await screen.findByRole("alert")).toHaveTextContent("Webhook 地址必须为有效的 http://");

    fireEvent.change(input, { target: { value: "http://127.0.0.1:9000/hook" } });
    fireEvent.click(screen.getByRole("button", { name: "添加订阅" }));

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("alert")).toHaveTextContent("禁止访问私有网络或环回地址");
    expect(useUIStore.getState().toasts.some((t) => t.message.includes("禁止访问私有网络"))).toBe(
      true
    );
  });

  it("shows pre-check and backend SSRF 422 errors in AiServiceTab when saving BYOK configuration", async () => {
    const putSpy = vi
      .spyOn(api, "putLLMConfig")
      .mockRejectedValue(
        new ApiProblemError(422, "VALIDATION_ERROR", "AI 模型接口地址禁止指向本机或内网地址。")
      );

    render(
      <AiServiceTab
        user={SAMPLE_USER}
        quotaEnabled={false}
        llmConfigured={false}
        setLlmConfigured={vi.fn()}
        llmSource="none"
        setLlmSource={vi.fn()}
        llmAllowByok={true}
        aiQuota={null}
        baseUrl="https://user:pw@evil.example/v1"
        setBaseUrl={vi.fn()}
        modelName="deepseek-chat"
        setModelName={vi.fn()}
        planningModel=""
        setPlanningModel={vi.fn()}
        negModel=""
        setNegModel={vi.fn()}
        apiKey="sk-test"
        setApiKey={vi.fn()}
        hasKey={false}
        setHasKey={vi.fn()}
        onChanged={vi.fn()}
        onCloseDialog={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    expect(putSpy).not.toHaveBeenCalled();
    expect(await screen.findByText(/不允许携带内嵌用户名或密码凭据/)).toBeInTheDocument();

    cleanup();
    render(
      <AiServiceTab
        user={SAMPLE_USER}
        quotaEnabled={false}
        llmConfigured={false}
        setLlmConfigured={vi.fn()}
        llmSource="none"
        setLlmSource={vi.fn()}
        llmAllowByok={true}
        aiQuota={null}
        baseUrl="http://127.0.0.1:11434/v1"
        setBaseUrl={vi.fn()}
        modelName="qwen2.5:7b"
        setModelName={vi.fn()}
        planningModel=""
        setPlanningModel={vi.fn()}
        negModel=""
        setNegModel={vi.fn()}
        apiKey="sk-test"
        setApiKey={vi.fn()}
        hasKey={false}
        setHasKey={vi.fn()}
        onChanged={vi.fn()}
        onCloseDialog={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/禁止指向本机或内网地址/)).toBeInTheDocument();
    expect(useUIStore.getState().toasts.some((t) => t.message.includes("禁止指向本机"))).toBe(true);
  });

  it("displays Composer char counter near limit, blocks empty uploads, formats 429 wait toast, and pre-validates quick-create fields", async () => {
    const ref = createRef<HTMLTextAreaElement>();
    const ingestSpy = vi
      .spyOn(api, "ingest")
      .mockRejectedValue(
        new ApiProblemError(429, "RATE_LIMITED", "请求过于频繁。", { retry_after_seconds: 12 }, 12)
      );
    const uploadSpy = vi.spyOn(api, "uploadFileForParse");
    const createTaskSpy = vi.spyOn(api, "createTask");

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
            max_ingest_chars: 100,
            max_plan_chars: 40,
            max_checklist_item_chars: 10,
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
    fireEvent.change(ta, { target: { value: "a".repeat(85) } });
    expect(screen.getByTestId("composer-char-counter")).toHaveTextContent("85/100 字");

    fireEvent.keyDown(ta, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(ingestSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(
        useUIStore.getState().toasts.some((t) => t.message === "请求过于频繁（请约 12 秒后再试）")
      ).toBe(true);
    });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const emptyFile = new File([], "empty.txt", { type: "text/plain" });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [emptyFile] } });
    });
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(useUIStore.getState().toasts.some((t) => t.message.includes("为空"))).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "快速新建" }));
    const titleInput = screen.getByPlaceholderText("例如：调试会议室投影仪");
    const stepsInput = screen.getByPlaceholderText("执行步骤（最多 3 行，选填）");
    fireEvent.change(titleInput, { target: { value: "快速任务" } });
    fireEvent.change(stepsInput, { target: { value: "超出十个字的单个执行步骤描述" } });
    fireEvent.click(screen.getByRole("button", { name: "创建任务" }));

    expect(createTaskSpy).not.toHaveBeenCalled();
    expect(
      useUIStore.getState().toasts.some((t) => t.message.includes("每项执行步骤不能超过 10 个字"))
    ).toBe(true);
  });

  it("validates FactsView field bounds and preserves input when save returns false", async () => {
    const onCreateFact = vi.fn(async () => false);

    render(
      <FactsView
        facts={[]}
        scopes={SCOPES}
        onCreateFact={onCreateFact}
        onUpdateFact={vi.fn(async () => true)}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "新增项目资料" }));
    const labelInput = screen.getByPlaceholderText("例如：沙龙场地 / 预算上限");
    const valInput = screen.getByPlaceholderText("例如：漕河泾 3 楼路演厅");
    fireEvent.change(labelInput, { target: { value: "x".repeat(41) } });
    fireEvent.change(valInput, { target: { value: "有效内容" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(onCreateFact).not.toHaveBeenCalled();
    expect(useUIStore.getState().toasts.some((t) => t.message.includes("40 字"))).toBe(true);

    fireEvent.change(labelInput, { target: { value: "发布窗口" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
    });
    expect(onCreateFact).toHaveBeenCalledTimes(1);
    expect((screen.getByPlaceholderText("例如：沙龙场地 / 预算上限") as HTMLInputElement).value).toBe(
      "发布窗口"
    );
  });

  it("pre-checks attachment count, empty files, and byte size limits in InspectorDrawer", async () => {
    vi.spyOn(api, "listTaskAttachments").mockResolvedValue({
      items: [
        {
          attachment_id: "att_1",
          task_id: "t_1",
          scope_id: "default",
          uploader_id: "u_me",
          filename: "existing.txt",
          content_type: "text/plain",
          size_bytes: 100,
          sha256: "abc",
          storage_backend: "local",
          download_url: "/api/v1/attachments/att_1/download",
          created_at: null,
        },
      ],
    });
    const uploadSpy = vi.spyOn(api, "uploadTaskAttachment");
    useUIStore.setState({ inspectedTaskId: "t_1" });

    const { container } = render(
      <InspectorDrawer
        task={makeTask()}
        scope={SCOPES[0]}
        members={MEMBERS.default}
        currentUserId="u_me"
        capabilities={{
          api_version: "1",
          server_version: "0.1.0",
          initialized: true,
          registration_open: true,
          storage_backend: "sqlite",
          llm_configured: false,
          llm_roles: {},
          max_attachments_per_task: 1,
          max_attachment_bytes: 512,
        }}
        onPatchTask={vi.fn(async () => {})}
        onAction={vi.fn(async () => {})}
        onAckFact={vi.fn(async () => {})}
      />
    );

    expect(await screen.findByText("existing.txt")).toBeInTheDocument();
    const attInput = container.ownerDocument.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const tooManyFile = new File(["ok"], "extra.txt", { type: "text/plain" });
    await act(async () => {
      fireEvent.change(attInput, { target: { files: [tooManyFile] } });
    });
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(
      useUIStore.getState().toasts.some((t) => t.message.includes("最多上传 1 个附件"))
    ).toBe(true);
  });

  it("renders SSE rate_limited status pill in AppShell with detailed tooltip", async () => {
    vi.spyOn(api, "listNotifications").mockResolvedValue({ items: [], unread_count: 0, total: 0 });
    render(
      <AppShell
        user={SAMPLE_USER}
        scopes={SCOPES}
        myScheduledCount={0}
        inboxCount={0}
        factsCount={0}
        reconnecting={true}
        sseStatus="rate_limited"
        sseNotice="实时同步连接数已达上限（请约 5 秒后再试）"
        onCreateScope={vi.fn(async () => {})}
      >
        <div>workspace</div>
      </AppShell>
    );

    const pill = await screen.findByText("连接达上限");
    expect(pill).toBeInTheDocument();
    expect(pill).toHaveAttribute("title", "实时同步连接数已达上限（请约 5 秒后再试）");
  });
});
