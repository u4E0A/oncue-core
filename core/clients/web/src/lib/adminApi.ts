import { getAcceptLanguage, t } from "../i18n";
import { getStoredToken, parseApiProblemResponse } from "./api";
import {
  clearInMemoryAdminToken,
  getInMemoryAdminToken,
  setInMemoryAdminToken,
} from "./adminToken";
import type {
  AdminAuditLogItem,
  AdminPromptItem,
  AdminSettings,
  AdminStats,
  AdminUser,
  CommercialInfo,
  LLMModelsResponse,
  NotificationCategory,
  PlanTier,
} from "./types";

let adminUnauthorizedHandler: (() => void) | null = null;

export function setAdminUnauthorizedHandler(fn: (() => void) | null): void {
  adminUnauthorizedHandler = fn;
}

function handleAdminAuthFailure(status: number, notifyUnauthorized: boolean): void {
  if (status === 401 || status === 403) {
    clearInMemoryAdminToken();
    if (status === 401 && notifyUnauthorized) {
      adminUnauthorizedHandler?.();
    }
  }
}

export async function adminRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type") && init.body) {
    headers.set("Content-Type", "application/json");
  }
  const userToken = getStoredToken();
  if (userToken && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${userToken}`);
  }
  const adminToken = getInMemoryAdminToken();
  if (adminToken && !headers.has("X-Admin-Token")) {
    headers.set("X-Admin-Token", adminToken);
  }
  if (!headers.has("Accept-Language")) {
    headers.set("Accept-Language", getAcceptLanguage());
  }
  const resp = await fetch(`/api/v1/admin${path}`, {
    ...init,
    headers,
    credentials: "include",
  });
  if (!resp.ok) {
    handleAdminAuthFailure(resp.status, path !== "/auth/step-up");
    throw await parseApiProblemResponse(resp, t("admin.err.requestFailed"));
  }
  return (await resp.json()) as T;
}

export const adminApi = {
  stepUp: async (password: string) => {
    const res = await adminRequest<{ admin: AdminUser; admin_token: string; expires_at: string }>(
      "/auth/step-up",
      {
        method: "POST",
        body: JSON.stringify({ password }),
      }
    );
    setInMemoryAdminToken(res.admin_token);
    return res;
  },
  logout: async () => {
    try {
      await adminRequest<{ status: string }>("/auth/logout", { method: "POST" });
    } finally {
      clearInMemoryAdminToken();
    }
  },
  overview: () =>
    adminRequest<{
      admin: AdminUser;
      stats: AdminStats;
      settings: AdminSettings;
      storage_backend?: "sqlite" | "postgresql" | "mysql";
      blob_backend?: "local" | "s3";
      commercial?: CommercialInfo;
    }>("/overview"),
  listUsers: (
    q: string,
    status: "all" | "active" | "disabled" | "unverified" | "admin",
    limit = 25,
    offset = 0
  ) => {
    const qs = new URLSearchParams({
      q,
      status,
      limit: String(limit),
      offset: String(offset),
    });
    return adminRequest<{ items: AdminUser[]; total: number }>(`/users?${qs}`);
  },
  patchUser: (
    userId: string,
    payload: {
      is_disabled?: boolean;
      is_instance_admin?: boolean;
      email_verified?: boolean;
      plan_tier?: PlanTier;
    }
  ) =>
    adminRequest<{ user: AdminUser }>(`/users/${encodeURIComponent(userId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  resetUserPassword: (userId: string, new_password: string) =>
    adminRequest<{ reset: boolean; revoked_sessions: number }>(
      `/users/${encodeURIComponent(userId)}/reset-password`,
      { method: "POST", body: JSON.stringify({ new_password }) }
    ),
  revokeUserSessions: (userId: string) =>
    adminRequest<{ revoked_sessions: number }>(
      `/users/${encodeURIComponent(userId)}/revoke-sessions`,
      { method: "POST" }
    ),
  getSettings: () => adminRequest<{ settings: AdminSettings }>("/settings"),
  patchSettings: (payload: {
    registration_mode?: "open" | "invite_only" | "closed";
    email_verification_required?: boolean;
    smtp_host?: string;
    smtp_port?: number;
    smtp_username?: string;
    smtp_password?: string;
    clear_smtp_password?: boolean;
    smtp_from?: string;
    smtp_use_tls?: boolean;
    public_base_url?: string;
    site_name?: string;
    site_subtitle?: string;
    announcement_banner?: string;
    footer_text?: string;
    icp_number?: string;
    icp_url?: string;
    default_timezone?: string;
    default_locale?: string;
    notify_users_on_banner?: boolean;
    llm_base_url?: string;
    llm_model?: string;
    llm_planning_model?: string;
    llm_negotiation_model?: string;
    llm_api_key?: string;
    clear_llm_api_key?: boolean;
    allow_user_byok?: boolean;
    free_daily_ai_limit?: number;
    pro_daily_ai_limit?: number;
  }) =>
    adminRequest<{ settings: AdminSettings }>("/settings", {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  downloadBackup: async (): Promise<{ filename: string; size: number }> => {
    const headers = new Headers();
    const userToken = getStoredToken();
    if (userToken) {
      headers.set("Authorization", `Bearer ${userToken}`);
    }
    const adminToken = getInMemoryAdminToken();
    if (adminToken) {
      headers.set("X-Admin-Token", adminToken);
    }
    headers.set("Accept-Language", getAcceptLanguage());
    const resp = await fetch("/api/v1/admin/backup", {
      method: "GET",
      headers,
      credentials: "include",
    });
    if (!resp.ok) {
      handleAdminAuthFailure(resp.status, true);
      throw await parseApiProblemResponse(resp, t("admin.err.backupFailed"));
    }
    const cd = resp.headers.get("Content-Disposition") || "";
    const match = cd.match(/filename="?([^"]+)"?/i);
    const filename = match?.[1] || "oncue-backup.db";
    const blob = await resp.blob();
    if (typeof document !== "undefined" && typeof URL.createObjectURL === "function") {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return { filename, size: blob.size };
  },
  testSmtp: (
    to_email: string,
    overrides?: {
      smtp_host?: string;
      smtp_port?: number;
      smtp_username?: string;
      smtp_password?: string;
      clear_smtp_password?: boolean;
      smtp_from?: string;
      smtp_use_tls?: boolean;
    }
  ) =>
    adminRequest<{ sent_to: string; latency_ms: number }>("/settings/test-smtp", {
      method: "POST",
      body: JSON.stringify({ to_email, ...(overrides ?? {}) }),
    }),
  testLlm: (overrides?: {
    base_url?: string;
    api_key?: string;
    model?: string;
    role?: "extraction" | "planning" | "negotiation";
  }) =>
    adminRequest<{ ok: boolean; model: string; latency_ms: number; preview: string }>(
      "/settings/test-llm",
      overrides ? { method: "POST", body: JSON.stringify(overrides) } : { method: "POST" }
    ),
  fetchLlmModels: (payload: { base_url?: string; api_key?: string } = {}) =>
    adminRequest<LLMModelsResponse>("/settings/llm-models", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  broadcastNotification: (payload: {
    title: string;
    body: string;
    category?: NotificationCategory;
  }) =>
    adminRequest<{ sent_count: number }>("/notifications/broadcast", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  auditLogs: (limit = 50, action?: string, q?: string, offset = 0) => {
    const qs = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
    });
    if (action) qs.set("action", action);
    if (q && q.trim()) qs.set("q", q.trim());
    return adminRequest<{ items: AdminAuditLogItem[]; total?: number }>(`/audit-logs?${qs}`);
  },
  listPrompts: () => adminRequest<{ items: AdminPromptItem[] }>("/prompts"),
  updatePrompt: (promptKey: string, payload: { content: string; change_note?: string }) =>
    adminRequest<{ prompt: AdminPromptItem }>(`/prompts/${encodeURIComponent(promptKey)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  rollbackPrompt: (promptKey: string, version?: number | null) =>
    adminRequest<{ prompt: AdminPromptItem }>(`/prompts/${encodeURIComponent(promptKey)}/rollback`, {
      method: "POST",
      body: JSON.stringify({ version: version ?? 0 }),
    }),
};
