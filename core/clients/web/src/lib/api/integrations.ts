import type { WebhookDeliveryItem } from "../types";
import { request } from "./http";

export const integrationsApi = {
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
