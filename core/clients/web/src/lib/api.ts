import type {
  AIQuotaInfo,
  AuthSessionInfo,
  CanonicalFact,
  Capabilities,
  DirectoryUser,
  InvitePreview,
  LLMModelsResponse,
  NegotiationSuggestionItem,
  NotificationCategory,
  RadarSnapshot,
  RebalanceItem,
  RippleImpact,
  RunRecord,
  Scope,
  ScopeGovernanceMode,
  ScopeMember,
  ScopeRole,
  ScopeSuggestionsResponse,
  TaskAction,
  TaskAssignSuggestionItem,
  TaskAttachmentItem,
  TaskCard,
  TaskNegotiationItem,
  TaskNegotiationLeaderDecision,
  TaskNegotiationParsePreview,
  TaskNegotiationProposedChanges,
  TaskNegotiationStance,
  TaskNegotiationSuggestionsResponse,
  User,
  UserNotificationItem,
  WebhookDeliveryItem,
} from "./types";

export function parseRetryAfterSeconds(
  metaValue?: unknown,
  headerValue?: string | null
): number | null {
  if (typeof metaValue === "number" && Number.isFinite(metaValue) && metaValue > 0) {
    return Math.ceil(metaValue);
  }
  if (typeof metaValue === "string") {
    const parsed = Number.parseInt(metaValue.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  if (headerValue) {
    const parsed = Number.parseInt(headerValue.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

export function formatRetryAfterHint(seconds: number): string {
  if (seconds < 60) return `请约 ${seconds} 秒后再试`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  if (rem === 0) return `请约 ${mins} 分钟后再试`;
  return `请约 ${mins} 分 ${rem} 秒后再试`;
}

export function formatLimitBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${bytes % (1024 * 1024) === 0 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

export function validateHttpUrlInput(raw: string, fieldLabel = "目标地址"): string | null {
  const cleaned = raw.trim();
  if (!cleaned) return `${fieldLabel}不能为空`;
  if (cleaned.length > 2048) return `${fieldLabel}长度不能超过 2048 个字符`;
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return `${fieldLabel}必须为有效的 http:// 或 https:// 地址`;
  }
  const scheme = parsed.protocol.toLowerCase();
  if (scheme !== "http:" && scheme !== "https:") {
    return `${fieldLabel}必须为有效的 http:// 或 https:// 地址`;
  }
  if (!parsed.hostname) {
    return `${fieldLabel}缺少有效主机名`;
  }
  if (parsed.username || parsed.password) {
    return `${fieldLabel}不允许携带内嵌用户名或密码凭据`;
  }
  return null;
}

export class ApiProblemError extends Error {
  status: number;
  code: string;
  detail: string;
  meta: Record<string, unknown>;
  retryAfterSeconds: number | null;

  constructor(
    status: number,
    code: string,
    detail: string,
    meta: Record<string, unknown> = {},
    retryAfterSeconds: number | null = null
  ) {
    super(detail);
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.meta = meta;
    this.retryAfterSeconds = retryAfterSeconds;
  }

  get effectiveRetryAfterSeconds(): number | null {
    return (
      this.retryAfterSeconds ??
      parseRetryAfterSeconds(this.meta?.retry_after_seconds)
    );
  }

  get isRateLimited(): boolean {
    return this.status === 429 && this.code === "RATE_LIMITED";
  }

  get isAiQuotaExceeded(): boolean {
    return this.status === 429 && this.code === "AI_QUOTA_EXCEEDED";
  }

  get isPlanLimitExceeded(): boolean {
    return this.code === "PLAN_LIMIT_EXCEEDED" && (this.status === 403 || this.status === 413);
  }

  get isQuotaOrPlanError(): boolean {
    return this.isPlanLimitExceeded || this.isAiQuotaExceeded;
  }

  get isPayloadTooLarge(): boolean {
    return (
      this.status === 413 &&
      (this.code === "INPUT_TOO_LARGE" ||
        this.code === "REQUEST_TOO_LARGE" ||
        this.code === "PARSER_FILE_TOO_LARGE" ||
        this.code === "ATTACHMENT_TOO_LARGE")
    );
  }

  get isStructuredLimitError(): boolean {
    return this.isQuotaOrPlanError || this.isRateLimited || this.isPayloadTooLarge;
  }

  get userMessage(): string {
    const cleanDetail = this.detail.trim();
    switch (this.code) {
      case "VERSION_CONFLICT":
        return cleanDetail || "数据已被他人更新，请刷新后重试";
      case "HARD_LOCK_CONFLICT":
        return cleanDetail || "目标时段与已锁定日程冲突，请选择其他时间";
      case "IDEMPOTENCY_CONFLICT":
        if (cleanDetail && !cleanDetail.includes("Idempotency-Key")) {
          return cleanDetail;
        }
        return "防重复提交参数与此前不一致，请刷新后重试";
      case "RATE_LIMITED": {
        const sec = this.effectiveRetryAfterSeconds;
        if (cleanDetail) {
          if (sec !== null && sec > 0 && !/\d+\s*(秒|分钟)/.test(cleanDetail)) {
            const trimmedEnd = cleanDetail.replace(/[。．.]+$/, "");
            return `${trimmedEnd}（${formatRetryAfterHint(sec)}）`;
          }
          return cleanDetail;
        }
        if (sec !== null && sec > 0) {
          return `操作过于频繁，${formatRetryAfterHint(sec)}`;
        }
        return "请求过于频繁，请稍后再试";
      }
      case "INPUT_TOO_LARGE": {
        if (cleanDetail) return cleanDetail;
        const maxChunks = this.meta?.max_chunks;
        if (typeof maxChunks === "number" && maxChunks > 0) {
          return `输入文本分段数超出单次上限（最多 ${maxChunks} 段），请拆分后再试`;
        }
        const maxChars = this.meta?.max_chars;
        if (typeof maxChars === "number" && maxChars > 0) {
          return `输入内容超出单次上限（最多 ${maxChars} 字），请精简或拆分后再试`;
        }
        return "输入内容超出单次上限，请精简或拆分后再试";
      }
      case "REQUEST_TOO_LARGE": {
        const maxBytes = this.meta?.max_bytes;
        if (typeof maxBytes === "number" && maxBytes > 0) {
          return `提交内容超出单次请求大小上限（最大 ${formatLimitBytes(maxBytes)}），请精简后重试`;
        }
        return cleanDetail || "提交内容超出单次请求大小上限，请精简后重试";
      }
      case "PARSER_FILE_TOO_LARGE":
        return cleanDetail || "上传解析的文件超出大小上限，请精简或拆分后再试";
      case "ATTACHMENT_TOO_LARGE": {
        if (cleanDetail) return cleanDetail;
        const maxFileBytes = this.meta?.max_file_bytes;
        if (typeof maxFileBytes === "number" && maxFileBytes > 0) {
          return `单个附件超出服务器上限（最大 ${formatLimitBytes(maxFileBytes)}），请压缩后重试`;
        }
        return "附件体积超出服务器允许上限";
      }
      case "LLM_NOT_CONFIGURED":
        return cleanDetail || "服务器尚未配置 AI 服务，请使用「快速新建」或联系管理员";
      case "EMAIL_NOT_VERIFIED":
        return cleanDetail || "账号尚未完成邮箱验证，请查收验证邮件后再登录";
      case "PLAN_LIMIT_EXCEEDED":
        return cleanDetail || "已达到当前套餐额度上限";
      case "AI_QUOTA_EXCEEDED":
        return cleanDetail || "今日 AI 额度已用完，请明日再试或升级套餐";
      case "BILLING_CONFIG_ERROR":
        return cleanDetail || "支付渠道或计费配置异常，请联系管理员";
      case "PAYMENT_CHANNEL_DISABLED":
        return cleanDetail || "当前支付渠道暂未启用，请选择其他支付方式";
      case "PAYMENT_GATEWAY_ERROR":
        return cleanDetail || "支付服务请求失败，请稍后重试";
      case "CURRENCY_MISMATCH":
        return cleanDetail || "当前套餐或支付渠道不支持所选结算币种";
      case "BILLING_NOT_FOUND":
        return cleanDetail || "未找到对应的套餐或支付订单";
      default:
        if (cleanDetail) return cleanDetail;
        if (this.status === 401) return "登录状态已失效，请重新登录";
        if (this.status === 403) return "无权执行此操作";
        if (this.status === 413) return "提交内容超出服务器大小上限，请精简或拆分后重试";
        if (this.status === 429) {
          const sec = this.effectiveRetryAfterSeconds;
          return sec !== null && sec > 0
            ? `操作过于频繁，${formatRetryAfterHint(sec)}`
            : "请求过于频繁，请稍后再试";
        }
        if (this.status === 502 || this.status === 503 || this.status === 504) {
          return "服务暂时不可用，请稍后重试";
        }
        return this.status > 0 ? `请求失败（${this.status}）` : "请求失败，请稍后重试";
    }
  }
}

function localizedFallbackDetail(
  status: number,
  fallbackMessage: string,
  retryAfterSeconds: number | null
): string {
  switch (status) {
    case 401:
      return "登录状态已失效，请重新登录";
    case 403:
      return "无权执行此操作";
    case 413:
      return "提交内容超出服务器大小上限，请精简或拆分后重试";
    case 429:
      return retryAfterSeconds !== null && retryAfterSeconds > 0
        ? `操作过于频繁，${formatRetryAfterHint(retryAfterSeconds)}`
        : "请求过于频繁，请稍后再试";
    case 502:
    case 503:
    case 504:
      return "服务暂时不可用，请稍后重试";
    default:
      return fallbackMessage || `请求失败（${status}）`;
  }
}

export async function parseApiProblemResponse(
  resp: Response,
  fallbackMessage = "请求失败"
): Promise<ApiProblemError> {
  let body: Record<string, unknown> = {};
  try {
    body = (await resp.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const meta =
    body.meta && typeof body.meta === "object"
      ? (body.meta as Record<string, unknown>)
      : {};
  const retryAfterHeader =
    typeof resp.headers?.get === "function" ? resp.headers.get("retry-after") : null;
  const retryAfterSeconds = parseRetryAfterSeconds(
    meta.retry_after_seconds,
    retryAfterHeader
  );
  const rawCode = typeof body.code === "string" ? body.code.trim() : "";
  const rawDetail = typeof body.detail === "string" ? body.detail.trim() : "";
  const code =
    rawCode ||
    (resp.status === 413
      ? "REQUEST_TOO_LARGE"
      : resp.status === 429
        ? "RATE_LIMITED"
        : `HTTP_${resp.status}`);
  const detail =
    rawDetail || localizedFallbackDetail(resp.status, fallbackMessage, retryAfterSeconds);
  return new ApiProblemError(resp.status, code, detail, meta, retryAfterSeconds);
}

export function formatFriendlyError(
  err: unknown,
  fallback = "操作失败，请稍后重试"
): string {
  if (err instanceof ApiProblemError) {
    return err.userMessage;
  }
  if (err instanceof TypeError) {
    return "无法连接到服务器，请检查网络后重试";
  }
  return fallback;
}

const SESSION_STORAGE_KEY = "oncue_session_token";

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(SESSION_STORAGE_KEY, token);
    else localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // ignore storage quota errors
  }
}

export function resolvePublicBaseUrl(publicBaseUrl?: string | null): string {
  const configured = (publicBaseUrl || "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  return typeof window !== "undefined" ? window.location.origin.replace(/\/+$/, "") : "";
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

const AUTH_EXEMPT_401_PATHS = new Set([
  "/api/v1/auth/login",
  "/api/v1/auth/register",
  "/api/v1/auth/reset-password",
  "/api/v1/auth/forgot-password",
  "/api/v1/auth/verify-email",
  "/api/v1/auth/me",
  "/api/v1/me",
]);

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type") && !(init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  const tok = getStoredToken();
  if (tok && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${tok}`);
  }
  const resp = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
  });
  if (!resp.ok) {
    if (resp.status === 401 && !AUTH_EXEMPT_401_PATHS.has(path.split("?")[0])) {
      setStoredToken(null);
      unauthorizedHandler?.();
    }
    throw await parseApiProblemResponse(resp, "请求失败");
  }
  if (resp.status === 204) return undefined as T;
  return (await resp.json()) as T;
}

export const api = {
  capabilities: () => request<Capabilities>("/api/v1/capabilities"),
  me: () => request<{ principal_type: string; user: User }>("/api/v1/auth/me"),
  login: (username_or_email: string, password: string, invite_code?: string) =>
    request<{
      user: User;
      session_token: string;
      invite_claimed?: { scope_id: string; reclaimed_tasks: number } | null;
    }>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({
        username_or_email,
        password,
        invite_code: invite_code || undefined,
      }),
    }),
  register: (payload: {
    username?: string;
    display_name: string;
    password: string;
    confirm_password?: string;
    email?: string;
    timezone?: string;
    invite_code?: string;
  }) =>
    request<{
      user: User;
      session_token: string | null;
      invite_claimed?: { scope_id: string; reclaimed_tasks: number } | null;
      verification_required?: boolean;
      verification_delivery?: "none" | "smtp" | "manual_required";
      message?: string | null;
    }>("/api/v1/auth/register", { method: "POST", body: JSON.stringify(payload) }),
  verifyEmail: (token: string) =>
    request<{
      verified: boolean;
      username: string;
      email: string | null;
      email_verified_at: string | null;
    }>("/api/v1/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ token }),
    }),
  resendVerification: (username_or_email: string) =>
    request<{ delivery: string; sent: boolean; message: string }>("/api/v1/auth/resend-verification", {
      method: "POST",
      body: JSON.stringify({ username_or_email }),
    }),
  forgotPassword: (username_or_email: string) =>
    request<{ sent: boolean; message: string }>("/api/v1/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify({ username_or_email }),
    }),
  resetPassword: (payload: { token: string; new_password: string }) =>
    request<{ reset: boolean; username: string }>("/api/v1/auth/reset-password", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  logout: () => request<{ status: string }>("/api/v1/auth/logout", { method: "POST" }),
  logoutAll: (keepCurrent = true) =>
    request<{ revoked_sessions: number; kept_current: boolean }>("/api/v1/auth/logout-all", {
      method: "POST",
      body: JSON.stringify({ keep_current: keepCurrent }),
    }),
  updateProfile: (payload: {
    username?: string;
    display_name?: string;
    email?: string;
    clear_email?: boolean;
  }) =>
    request<{ user: User }>("/api/v1/auth/profile", {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  searchUsers: (q: string, scopeId?: string) => {
    const qs = new URLSearchParams({ q });
    if (scopeId) qs.set("scope_id", scopeId);
    return request<{ items: DirectoryUser[] }>(`/api/v1/users/search?${qs}`);
  },
  changePassword: (payload: {
    current_password: string;
    new_password: string;
    revoke_other_sessions?: boolean;
  }) =>
    request<{ status: string; revoked_other_sessions: number }>("/api/v1/auth/change-password", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listSessions: () => request<{ items: AuthSessionInfo[] }>("/api/v1/auth/sessions"),
  revokeSession: (sessionId: string) =>
    request<{ status: string }>(`/api/v1/auth/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    }),
  previewInvite: (code: string) =>
    request<InvitePreview>(`/api/v1/invites/${encodeURIComponent(code)}`),
  patchPreferences: (payload: Record<string, unknown>) =>
    request<{ user: User }>("/api/v1/me/preferences", {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  getLLMConfig: () =>
    request<{
      configured: boolean;
      source: string;
      allow_user_byok?: boolean;
      base_url: string;
      model: string;
      planning_model: string;
      negotiation_model: string;
      has_api_key: boolean;
      ai_quota?: AIQuotaInfo | null;
    }>("/api/v1/me/llm-config"),
  putLLMConfig: (payload: {
    base_url: string;
    model: string;
    api_key: string;
    planning_model?: string;
    negotiation_model?: string;
  }) =>
    request<{ configured: boolean }>("/api/v1/me/llm-config", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteLLMConfig: () =>
    request<{ status: string }>("/api/v1/me/llm-config", {
      method: "DELETE",
    }),
  testLLMConfig: (payload?: {
    base_url?: string;
    api_key?: string;
    model?: string;
    role?: "extraction" | "planning" | "negotiation";
  }) =>
    request<{ ok: boolean; model: string; latency_ms: number; preview: string }>(
      "/api/v1/me/llm-config/test",
      payload ? { method: "POST", body: JSON.stringify(payload) } : { method: "POST" }
    ),
  fetchLLMModels: (payload: { base_url?: string; api_key?: string } = {}) =>
    request<LLMModelsResponse>("/api/v1/me/llm-config/models", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listNotifications: (params?: {
    category?: NotificationCategory;
    unread_only?: boolean;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.category) qs.set("category", params.category);
    if (params?.unread_only) qs.set("unread_only", "true");
    if (params?.limit !== undefined) qs.set("limit", String(params.limit));
    if (params?.offset !== undefined) qs.set("offset", String(params.offset));
    const qStr = qs.toString();
    return request<{ items: UserNotificationItem[]; unread_count: number; total: number }>(
      `/api/v1/me/notifications${qStr ? `?${qStr}` : ""}`
    );
  },
  markNotificationRead: (notifId: string) =>
    request<{ read: boolean; unread_count: number }>(
      `/api/v1/me/notifications/${encodeURIComponent(notifId)}/read`,
      { method: "POST" }
    ),
  markAllNotificationsRead: (category?: NotificationCategory) =>
    request<{ marked_count: number; unread_count: number }>("/api/v1/me/notifications/read-all", {
      method: "POST",
      body: JSON.stringify({ category: category ?? null }),
    }),

  listScopes: () => request<{ items: Scope[] }>("/api/v1/scopes"),
  createScope: (payload: { name: string; accent_color?: string }) =>
    request<{ scope: Scope }>("/api/v1/scopes", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateScope: (
    scopeId: string,
    payload: {
      name?: string;
      accent_color?: string;
      default_work_preset?: string;
      governance_mode?: ScopeGovernanceMode;
      allow_subordinate_direct_decline?: boolean;
      allow_member_assign_others?: boolean;
      allow_subordinate_cancel_superior_task?: boolean;
    }
  ) =>
    request<{ scope: Scope }>(`/api/v1/scopes/${encodeURI(scopeId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  updateScopeMemberRole: (scopeId: string, memberUserId: string, role: ScopeRole) =>
    request<{ member: ScopeMember }>(
      `/api/v1/scopes/${encodeURI(scopeId)}/members/${encodeURIComponent(memberUserId)}/role`,
      {
        method: "PATCH",
        body: JSON.stringify({ role }),
      }
    ),
  listMembers: (scopeId: string) =>
    request<{ items: ScopeMember[] }>(`/api/v1/scopes/${encodeURI(scopeId)}/members`),
  addShadowMember: (scopeId: string, payload: { display_name: string; unique_aliases?: string[] }) =>
    request<{ member: ScopeMember }>(`/api/v1/scopes/${encodeURI(scopeId)}/members`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  addRegisteredMember: (
    scopeId: string,
    payload: {
      target_username: string;
      unique_aliases?: string[];
      claim_shadow_user_id?: string | null;
    }
  ) =>
    request<{ member: ScopeMember; reclaimed_tasks: number }>(
      `/api/v1/scopes/${encodeURI(scopeId)}/members/add-user`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),
  removeScopeMember: (scopeId: string, memberUserId: string) =>
    request<{ removed: boolean; scope_id: string; user_id: string; unassigned_tasks: number }>(
      `/api/v1/scopes/${encodeURI(scopeId)}/members/${encodeURIComponent(memberUserId)}`,
      { method: "DELETE" }
    ),
  createInvite: (scopeId: string, shadow_user_id?: string | null) =>
    request<{ invite_code: string; expires_at: string }>(
      `/api/v1/scopes/${encodeURI(scopeId)}/invites`,
      { method: "POST", body: JSON.stringify({ shadow_user_id: shadow_user_id || null }) }
    ),
  acceptInvite: (code: string) =>
    request<{ scope_id: string; reclaimed_tasks: number }>(
      `/api/v1/invites/${encodeURIComponent(code)}/accept`,
      { method: "POST" }
    ),
  listScopeLinks: (scopeId: string) =>
    request<{
      items: Array<{
        source_scope_id: string;
        target_scope_id: string;
        tier: "SHARED" | "SCOPED" | "FEDERATED";
      }>;
    }>(`/api/v1/scopes/${encodeURI(scopeId)}/links`),
  setScopeLink: (sourceScopeId: string, target_scope_id: string, tier: "SHARED" | "SCOPED" | "FEDERATED") =>
    request<{ link: unknown }>(`/api/v1/scopes/${encodeURI(sourceScopeId)}/links`, {
      method: "POST",
      body: JSON.stringify({ target_scope_id, tier }),
    }),
  createBridge: (scopeId: string, payload: { contract_title: string; deliverable?: string }) =>
    request<{ bridge: { bridge_id: string }; bridge_token: string }>(
      `/api/v1/scopes/${encodeURI(scopeId)}/bridges`,
      { method: "POST", body: JSON.stringify(payload) }
    ),

  mySchedule: (includeDone = false) =>
    request<{
      scheduled_tasks: TaskCard[];
      flex_tasks: TaskCard[];
      rebalance_requests: RebalanceItem[];
    }>(`/api/v1/me/schedule?include_done=${includeDone}`),
  scopeSchedule: (scopeId: string, includeDone = false) =>
    request<{ items: TaskCard[] }>(
      `/api/v1/scopes/${encodeURI(scopeId)}/schedule?include_done=${includeDone}`
    ),
  myInbox: () =>
    request<{
      cancelled_notices: TaskCard[];
      conflicts: TaskCard[];
      pending_confirm: TaskCard[];
      slot_requests: TaskCard[];
      my_rebalances: RebalanceItem[];
      team_a_approvals: RebalanceItem[];
      task_negotiations?: TaskNegotiationItem[];
    }>("/api/v1/me/inbox"),
  search: (q: string, includeArchive = false) => {
    const qs = new URLSearchParams({ q });
    if (includeArchive) qs.set("include_archive", "true");
    return request<{
      tasks: TaskCard[];
      facts: CanonicalFact[];
      members: Array<{ user_id: string; username?: string | null; display_name: string; scope_id: string }>;
    }>(`/api/v1/me/search?${qs}`);
  },

  radar: (scopeId: string, uid: string, fromIso?: string, durationMinutes = 60) => {
    const qs = new URLSearchParams({ duration_minutes: String(durationMinutes) });
    if (fromIso) qs.set("from", fromIso);
    return request<RadarSnapshot>(
      `/api/v1/scopes/${encodeURI(scopeId)}/members/${encodeURIComponent(uid)}/radar?${qs}`
    );
  },

  getTask: (taskId: string) =>
    request<{ task: TaskCard }>(`/api/v1/tasks/${encodeURIComponent(taskId)}`),
  createTask: (scopeId: string, payload: Record<string, unknown>) =>
    request<{ task: TaskCard }>(`/api/v1/scopes/${encodeURI(scopeId)}/tasks`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  patchTask: (taskId: string, payload: Record<string, unknown>, expectedVersion?: number) =>
    request<{ task: TaskCard }>(`/api/v1/tasks/${encodeURIComponent(taskId)}`, {
      method: "PATCH",
      headers: expectedVersion ? { "If-Match": `"v${expectedVersion}"` } : undefined,
      body: JSON.stringify(payload),
    }),
  taskAction: (
    taskId: string,
    action: TaskAction,
    payload: Record<string, unknown> = {},
    expectedVersion?: number
  ) =>
    request<{ task: TaskCard; meta: Record<string, unknown> }>(
      `/api/v1/tasks/${encodeURIComponent(taskId)}/actions`,
      {
        method: "POST",
        headers: expectedVersion ? { "If-Match": `"v${expectedVersion}"` } : undefined,
        body: JSON.stringify({ action, payload }),
      }
    ),
  ripplePreview: (taskId: string, proposed_due_at: string, proposed_duration_minutes?: number) =>
    request<RippleImpact>(`/api/v1/tasks/${encodeURIComponent(taskId)}/ripple-preview`, {
      method: "POST",
      body: JSON.stringify({ proposed_due_at, proposed_duration_minutes }),
    }),
  taskHistory: (taskId: string) =>
    request<{
      items: Array<{
        audit_id: string;
        action: string;
        actor_id: string | null;
        diff: Record<string, unknown>;
        created_at: string;
      }>;
    }>(`/api/v1/tasks/${encodeURIComponent(taskId)}/history`),
  parseTaskNegotiation: (taskId: string, message: string) =>
    request<TaskNegotiationParsePreview>(
      `/api/v1/tasks/${encodeURIComponent(taskId)}/negotiations/parse`,
      {
        method: "POST",
        body: JSON.stringify({ message }),
      }
    ),
  submitTaskNegotiation: (
    taskId: string,
    payload: {
      raw_message: string;
      stance?: Exclude<TaskNegotiationStance, "DIRECT_DECLINE">;
      summary_for_recipient?: string;
      proposed_changes?: TaskNegotiationProposedChanges;
      parse_source?: "llm" | "manual";
    }
  ) =>
    request<{ negotiation: TaskNegotiationItem }>(
      `/api/v1/tasks/${encodeURIComponent(taskId)}/negotiations`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),
  listTaskNegotiations: (taskId: string) =>
    request<{ items: TaskNegotiationItem[] }>(
      `/api/v1/tasks/${encodeURIComponent(taskId)}/negotiations`
    ),
  resolveTaskNegotiation: (
    taskId: string,
    negotiationId: string,
    payload: {
      decision: TaskNegotiationLeaderDecision;
      reply?: string;
      assignee_id?: string;
      due_at?: string;
      duration_minutes?: number;
      time_mode?: string;
      deliverable?: string;
      checklist?: string[];
    }
  ) =>
    request<{ negotiation: TaskNegotiationItem; task: TaskCard }>(
      `/api/v1/tasks/${encodeURIComponent(taskId)}/negotiations/${encodeURIComponent(negotiationId)}/resolve`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),
  getTaskNegotiationSuggestions: (taskId: string) =>
    request<TaskNegotiationSuggestionsResponse>(
      `/api/v1/tasks/${encodeURIComponent(taskId)}/negotiations/suggestions`
    ),
  generateAINegotiationSuggestions: (taskId: string) =>
    request<{ items: NegotiationSuggestionItem[] }>(
      `/api/v1/tasks/${encodeURIComponent(taskId)}/negotiations/suggestions/ai`,
      { method: "POST" }
    ),
  getScopeSuggestions: (scopeId: string, assigneeId?: string) => {
    const qs = new URLSearchParams();
    if (assigneeId) qs.set("assignee_id", assigneeId);
    const suffix = qs.toString() ? `?${qs}` : "";
    return request<ScopeSuggestionsResponse>(
      `/api/v1/scopes/${encodeURI(scopeId)}/suggestions${suffix}`
    );
  },
  generateAIScopeSuggestions: (
    scopeId: string,
    payload: { assignee_id?: string; hint?: string } = {}
  ) =>
    request<{ items: TaskAssignSuggestionItem[] }>(
      `/api/v1/scopes/${encodeURI(scopeId)}/suggestions/ai`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),

  myFacts: () => request<{ items: CanonicalFact[] }>("/api/v1/me/facts"),
  createFact: (scopeId: string, payload: { label: string; definition: string; value: string }) =>
    request<{ fact: CanonicalFact }>(`/api/v1/scopes/${encodeURI(scopeId)}/facts`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateFact: (
    factId: string,
    payload: {
      update_mode: "value_only" | "semantic_definition";
      value?: string;
      definition?: string;
    },
    expectedVersion?: number
  ) =>
    request<{ fact: CanonicalFact; affected_task_ids: string[] }>(
      `/api/v1/facts/${encodeURIComponent(factId)}`,
      {
        method: "PATCH",
        headers: expectedVersion ? { "If-Match": `"v${expectedVersion}"` } : undefined,
        body: JSON.stringify(payload),
      }
    ),
  ackFactSemantic: (taskId: string, factId: string) =>
    request<{ task: TaskCard }>(
      `/api/v1/tasks/${encodeURIComponent(taskId)}/facts/${encodeURIComponent(factId)}/ack-semantic-change`,
      { method: "POST" }
    ),

  ingest: (
    scopeId: string,
    payload: {
      raw_text: string;
      mode: "auto" | "parse" | "plan" | "batch";
      perspective_meta: {
        speaker_id?: string | null;
        addressee_id?: string | null;
        input_mode: "self_composer" | "im_dm" | "pasted_dm_to_me" | "pasted_dm_from_me" | "group_chat";
      };
    },
    options?: { signal?: AbortSignal }
  ) =>
    request<{ run: RunRecord }>(`/api/v1/scopes/${encodeURI(scopeId)}/ingest`, {
      method: "POST",
      body: JSON.stringify(payload),
      signal: options?.signal,
    }),
  resumeRun: (runId: string, resume: Record<string, unknown>) =>
    request<{ run: RunRecord }>(`/api/v1/runs/${encodeURIComponent(runId)}/resume`, {
      method: "POST",
      body: JSON.stringify({ resume }),
    }),
  cancelRun: (runId: string) =>
    request<{ run: RunRecord }>(`/api/v1/runs/${encodeURIComponent(runId)}`, {
      method: "DELETE",
    }),
  listTaskAttachments: (taskId: string) =>
    request<{ items: TaskAttachmentItem[] }>(
      `/api/v1/tasks/${encodeURIComponent(taskId)}/attachments`
    ),
  uploadTaskAttachment: async (taskId: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return request<{ attachment: TaskAttachmentItem }>(
      `/api/v1/tasks/${encodeURIComponent(taskId)}/attachments`,
      { method: "POST", body: fd }
    );
  },
  deleteTaskAttachment: (attachmentId: string) =>
    request<{ deleted: boolean; attachment_id: string }>(
      `/api/v1/attachments/${encodeURIComponent(attachmentId)}`,
      { method: "DELETE" }
    ),
  fetchAttachmentBlobUrl: async (att: TaskAttachmentItem): Promise<string> => {
    const headers = new Headers();
    const tok = getStoredToken();
    if (tok) {
      headers.set("Authorization", `Bearer ${tok}`);
    }
    const url = att.download_url || `/api/v1/attachments/${encodeURIComponent(att.attachment_id)}/download`;
    const resp = await fetch(url, {
      method: "GET",
      headers,
      credentials: "include",
    });
    if (!resp.ok) {
      throw await parseApiProblemResponse(resp, "加载附件预览失败");
    }
    const blob = await resp.blob();
    return URL.createObjectURL(blob);
  },
  downloadTaskAttachment: async (att: TaskAttachmentItem): Promise<void> => {
    const headers = new Headers();
    const tok = getStoredToken();
    if (tok) {
      headers.set("Authorization", `Bearer ${tok}`);
    }
    const url = att.download_url || `/api/v1/attachments/${encodeURIComponent(att.attachment_id)}/download`;
    const resp = await fetch(url, {
      method: "GET",
      headers,
      credentials: "include",
    });
    if (!resp.ok) {
      throw await parseApiProblemResponse(resp, "下载附件失败");
    }
    const blob = await resp.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = att.filename || "attachment";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  },
  uploadFileForParse: async (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return request<{ raw_text: string; filename: string; char_count: number }>(
      "/api/v1/parsers/upload",
      { method: "POST", body: fd }
    );
  },

  rebalanceDecide: (
    rebalanceId: string,
    payload: { decision: "defer" | "handoff" | "decline"; handoff_to_user_id?: string; reason?: string }
  ) =>
    request<{ rebalance: RebalanceItem }>(`/api/v1/rebalance/${rebalanceId}/decide`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  rebalanceTeamARespond: (rebalanceId: string, decision: "approve" | "reject") =>
    request<{ rebalance: RebalanceItem }>(`/api/v1/rebalance/${rebalanceId}/team-a-respond`, {
      method: "POST",
      body: JSON.stringify({ decision }),
    }),
  rebalanceWithdraw: (rebalanceId: string) =>
    request<{ rebalance: RebalanceItem }>(`/api/v1/rebalance/${rebalanceId}/withdraw`, {
      method: "POST",
    }),

  listTokens: () =>
    request<{
      items: Array<{
        token_id: string;
        token_type: string;
        name: string;
        token_prefix: string;
        permissions?: string[];
        allowed_scope_ids?: string[] | null;
        created_at: string;
        expires_at?: string | null;
        revoked_at: string | null;
        last_used_at?: string | null;
      }>;
    }>("/api/v1/tokens"),
  createToken: (payload: {
    token_type: "pat" | "bot";
    name: string;
    permissions: string[];
    allowed_scope_ids?: string[] | null;
    expires_days?: number | null;
  }) => request<{ token: string }>("/api/v1/tokens", { method: "POST", body: JSON.stringify(payload) }),
  revokeToken: (id: string) => request<{ status: string }>(`/api/v1/tokens/${id}`, { method: "DELETE" }),

  listWebhooks: () =>
    request<{
      items: Array<{ webhook_id: string; url: string; events: string[]; active: boolean }>;
    }>("/api/v1/webhooks"),
  createWebhook: (payload: { url: string; events: string[]; scope_id?: string | null }) =>
    request<{ webhook: { webhook_id: string }; secret: string }>("/api/v1/webhooks", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteWebhook: (id: string) =>
    request<{ status: string }>(`/api/v1/webhooks/${id}`, { method: "DELETE" }),
  listWebhookDeliveries: (webhookId: string) =>
    request<{ items: WebhookDeliveryItem[] }>(
      `/api/v1/webhooks/${encodeURIComponent(webhookId)}/deliveries`
    ),
  replayWebhookDelivery: (webhookId: string, deliveryId: string) =>
    request<{ delivery: WebhookDeliveryItem }>(
      `/api/v1/webhooks/${encodeURIComponent(webhookId)}/deliveries/${encodeURIComponent(deliveryId)}/replay`,
      { method: "POST" }
    ),
};
