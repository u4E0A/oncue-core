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
} from "./types";

export class ApiProblemError extends Error {
  status: number;
  code: string;
  detail: string;
  meta: Record<string, unknown>;

  constructor(status: number, code: string, detail: string, meta: Record<string, unknown> = {}) {
    super(detail);
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.meta = meta;
  }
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
    let body: Record<string, unknown> = {};
    try {
      body = (await resp.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    throw new ApiProblemError(
      resp.status,
      String(body.code || "HTTP_ERROR"),
      String(body.detail || resp.statusText || "请求失败"),
      (body.meta as Record<string, unknown>) || {}
    );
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
  testLLMConfig: () =>
    request<{ ok: boolean; model: string; latency_ms: number; preview: string }>(
      "/api/v1/me/llm-config/test",
      { method: "POST" }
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
  search: (q: string) =>
    request<{
      tasks: TaskCard[];
      facts: CanonicalFact[];
      members: Array<{ user_id: string; username?: string | null; display_name: string; scope_id: string }>;
    }>(`/api/v1/me/search?q=${encodeURIComponent(q)}`),

  radar: (scopeId: string, uid: string, fromIso?: string, durationMinutes = 60) => {
    const qs = new URLSearchParams({ duration_minutes: String(durationMinutes) });
    if (fromIso) qs.set("from", fromIso);
    return request<RadarSnapshot>(
      `/api/v1/scopes/${encodeURI(scopeId)}/members/${encodeURIComponent(uid)}/radar?${qs}`
    );
  },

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
    }
  ) =>
    request<{ run: RunRecord }>(`/api/v1/scopes/${encodeURI(scopeId)}/ingest`, {
      method: "POST",
      body: JSON.stringify(payload),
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
      let body: Record<string, unknown> = {};
      try {
        body = (await resp.json()) as Record<string, unknown>;
      } catch {
        body = {};
      }
      throw new ApiProblemError(
        resp.status,
        String(body.code || "HTTP_ERROR"),
        String(body.detail || resp.statusText || "下载附件失败"),
        (body.meta as Record<string, unknown>) || {}
      );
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
        created_at: string;
        revoked_at: string | null;
      }>;
    }>("/api/v1/tokens"),
  createToken: (payload: {
    token_type: "pat" | "bot";
    name: string;
    permissions: string[];
    allowed_scope_ids?: string[] | null;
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
};
