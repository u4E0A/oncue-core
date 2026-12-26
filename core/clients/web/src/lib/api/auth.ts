import type {
  AIQuotaInfo,
  AuthSessionInfo,
  Capabilities,
  DirectoryUser,
  InvitePreview,
  LLMModelsResponse,
  MyInvitesResponse,
  NotificationCategory,
  OrganizationMember,
  ScopeMember,
  User,
  UserNotificationItem,
} from "../types";
import { request } from "./http";

export const authApi = {
  capabilities: () => request<Capabilities>("/api/v1/capabilities"),
  me: () => request<{ principal_type: string; bot_kind?: string | null; user: User }>("/api/v1/auth/me"),
  getMyUsage: () => request<{ ai_quota: AIQuotaInfo; [k: string]: unknown }>("/api/v1/me/usage"),
  getMyInvites: () => request<MyInvitesResponse>("/api/v1/me/invites"),
  acceptTargetedInvite: (inviteId: string) =>
    request<{ scope_id: string; member?: ScopeMember; reclaimed_tasks: number }>(
      `/api/v1/me/invites/${encodeURIComponent(inviteId)}/accept`,
      { method: "POST" }
    ),
  declineTargetedInvite: (inviteId: string) =>
    request<{ invite_id: string; status: string }>(
      `/api/v1/me/invites/${encodeURIComponent(inviteId)}/decline`,
      { method: "POST" }
    ),
  acceptOrgInvite: (inviteId: string) =>
    request<{ member: OrganizationMember }>(
      `/api/v1/me/org-invites/${encodeURIComponent(inviteId)}/accept`,
      { method: "POST" }
    ),
  declineOrgInvite: (inviteId: string) =>
    request<{ invite: Record<string, unknown> }>(
      `/api/v1/me/org-invites/${encodeURIComponent(inviteId)}/decline`,
      { method: "POST" }
    ),
  login: (username_or_email: string, password: string) =>
    request<{
      user: User;
      session_token: string;
    }>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({
        username_or_email,
        password,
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
    return request<{ is_org_roster?: boolean; items: DirectoryUser[] }>(`/api/v1/users/search?${qs}`);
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
};
