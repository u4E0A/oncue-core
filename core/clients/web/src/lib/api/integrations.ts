import type {
  ApiTokenItem,
  BotAuditLog,
  BotKind,
  BotScopeGrant,
  WebhookDeliveryItem,
} from "../types";
import { request } from "./http";

export const integrationsApi = {
  listTokens: (organizationId?: string) => {
    const qs = organizationId ? `?${new URLSearchParams({ organization_id: organizationId })}` : "";
    return request<{ items: ApiTokenItem[] }>(`/api/v1/tokens${qs}`);
  },
  createToken: (payload: {
    token_type: "pat" | "bot";
    name: string;
    permissions: string[];
    allowed_scope_ids?: string[] | null;
    expires_days?: number | null;
    bot_kind?: BotKind | null;
    organization_id?: string | null;
    allow_direct_write?: boolean;
  }) =>
    request<{ token: string; meta?: ApiTokenItem }>("/api/v1/tokens", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  revokeToken: (id: string) =>
    request<{ status: string }>(`/api/v1/tokens/${encodeURIComponent(id)}`, { method: "DELETE" }),
  upsertBotGrant: (
    tokenId: string,
    payload: { scope_id: string; permissions: string[]; expires_days?: number | null }
  ) =>
    request<{ grant: BotScopeGrant }>(`/api/v1/tokens/${encodeURIComponent(tokenId)}/grants`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  patchBotGrant: (
    tokenId: string,
    grantId: string,
    payload: { status?: "active" | "paused" | "revoked"; permissions?: string[] }
  ) =>
    request<{ grant: BotScopeGrant }>(
      `/api/v1/tokens/${encodeURIComponent(tokenId)}/grants/${encodeURIComponent(grantId)}`,
      { method: "PATCH", body: JSON.stringify(payload) }
    ),
  revokeBotGrant: (tokenId: string, grantId: string) =>
    request<{ grant: BotScopeGrant }>(
      `/api/v1/tokens/${encodeURIComponent(tokenId)}/grants/${encodeURIComponent(grantId)}`,
      { method: "DELETE" }
    ),
  listBotAudits: (tokenId: string, limit = 50) =>
    request<{ items: BotAuditLog[] }>(
      `/api/v1/tokens/${encodeURIComponent(tokenId)}/audit-logs?limit=${limit}`
    ),
  listScopeBotGrants: (scopeId: string) =>
    request<{
      items: Array<
        BotScopeGrant & {
          token_name: string;
          token_prefix: string;
          bot_kind: BotKind | null;
          organization_id: string | null;
          token_revoked_at: string | null;
          token_permissions: string[];
        }
      >;
    }>(`/api/v1/scopes/${encodeURI(scopeId)}/bot-grants`),

  listWebhooks: () =>
    request<{
      items: Array<{
        webhook_id: string;
        scope_id: string | null;
        url: string;
        events: string[];
        active: boolean;
        created_by?: string | null;
        created_at: string | null;
      }>;
    }>("/api/v1/webhooks"),
  createWebhook: (payload: { url: string; events: string[]; scope_id?: string | null }) =>
    request<{ webhook: { webhook_id: string }; secret: string }>("/api/v1/webhooks", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateWebhook: (id: string, payload: { active?: boolean; events?: string[] }) =>
    request<{
      webhook: {
        webhook_id: string;
        scope_id: string | null;
        url: string;
        events: string[];
        active: boolean;
        created_by?: string | null;
        created_at: string | null;
      };
    }>(`/api/v1/webhooks/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteWebhook: (id: string) =>
    request<{ status: string }>(`/api/v1/webhooks/${encodeURIComponent(id)}`, { method: "DELETE" }),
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
