import type {
  Organization,
  OrganizationAuditLog,
  OrganizationInvite,
  OrganizationMember,
  OrganizationScopeRow,
  OrganizationScopeTransfer,
  OrganizationUsageSummary,
  OrgRole,
  Scope,
  ScopeMember,
} from "../types";
import { request } from "./http";

export const orgsApi = {
  listOrganizations: (includeArchived = false) =>
    request<{ items: Organization[] }>(
      `/api/v1/organizations${includeArchived ? "?include_archived=true" : ""}`
    ),
  createOrganization: (payload: { name: string; slug?: string | null }) =>
    request<{ organization: Organization }>("/api/v1/organizations", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getOrganization: (orgId: string) =>
    request<{ organization: Organization }>(`/api/v1/organizations/${encodeURIComponent(orgId)}`),
  updateOrganization: (orgId: string, payload: { name: string }) =>
    request<{ organization: Organization }>(`/api/v1/organizations/${encodeURIComponent(orgId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  transferOrgOwnership: (
    orgId: string,
    payload: { target_user_id: string; current_password: string }
  ) =>
    request<{ member: OrganizationMember }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/transfer-ownership`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
  archiveOrganization: (orgId: string, current_password: string) =>
    request<{ organization: Organization }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/archive`,
      { method: "POST", body: JSON.stringify({ current_password }) }
    ),
  listOrgMembers: (orgId: string) =>
    request<{ items: OrganizationMember[] }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/members`
    ),
  updateOrgMemberRole: (orgId: string, userId: string, role: OrgRole) =>
    request<{ member: OrganizationMember }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}`,
      { method: "PATCH", body: JSON.stringify({ role }) }
    ),
  removeOrgMember: (orgId: string, userId: string) =>
    request<{ removed: boolean }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}`,
      { method: "DELETE" }
    ),
  listOrgInvites: (orgId: string) =>
    request<{ items: OrganizationInvite[] }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/invites`
    ),
  createOrgInvite: (
    orgId: string,
    payload: {
      target_username?: string;
      target_user_id?: string;
      role?: "ADMIN" | "MEMBER";
      expires_days?: number;
    }
  ) =>
    request<{ invite: OrganizationInvite }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/invites`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
  revokeOrgInvite: (orgId: string, inviteId: string) =>
    request<{ invite: OrganizationInvite }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/invites/${encodeURIComponent(inviteId)}`,
      { method: "DELETE" }
    ),
  listOrgScopes: (orgId: string) =>
    request<{ items: OrganizationScopeRow[] }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/scopes`
    ),
  createOrgScope: (
    orgId: string,
    payload: { name: string; accent_color?: string; default_work_preset?: string }
  ) =>
    request<{ scope: Scope }>(`/api/v1/organizations/${encodeURIComponent(orgId)}/scopes`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  explicitJoinOrgScope: (orgId: string, scopeId: string) =>
    request<{ member: ScopeMember }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/scopes/${encodeURI(scopeId)}/join-explicit`,
      { method: "POST" }
    ),
  assignOrgScopeMember: (
    orgId: string,
    scopeId: string,
    payload: { target_username?: string; target_user_id?: string; role?: "ADMIN" | "MEMBER" }
  ) =>
    request<{
      outcome: "joined" | "pending";
      member: ScopeMember | null;
      invite_id: string | null;
      reclaimed_tasks: number;
    }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/scopes/${encodeURI(scopeId)}/members`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
  listOrgTransfers: (orgId: string) =>
    request<{ items: OrganizationScopeTransfer[] }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/scope-transfers`
    ),
  requestAdoptScope: (
    orgId: string,
    payload: { scope_id: string; transfer_existing_attachments?: boolean; reason?: string }
  ) =>
    request<{ transfer: OrganizationScopeTransfer }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/scope-transfers/adopt`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
  requestDetachScope: (orgId: string, payload: { scope_id: string; reason?: string }) =>
    request<{ transfer: OrganizationScopeTransfer }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/scope-transfers/detach`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
  approveOrgTransfer: (orgId: string, transferId: string, current_password: string) =>
    request<{ transfer: OrganizationScopeTransfer }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/scope-transfers/${encodeURIComponent(transferId)}/approve`,
      { method: "POST", body: JSON.stringify({ current_password }) }
    ),
  rejectOrgTransfer: (orgId: string, transferId: string) =>
    request<{ transfer: OrganizationScopeTransfer }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/scope-transfers/${encodeURIComponent(transferId)}/reject`,
      { method: "POST" }
    ),
  cancelOrgTransfer: (orgId: string, transferId: string) =>
    request<{ transfer: OrganizationScopeTransfer }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/scope-transfers/${encodeURIComponent(transferId)}/cancel`,
      { method: "POST" }
    ),
  getOrgUsage: (orgId: string) =>
    request<OrganizationUsageSummary>(`/api/v1/organizations/${encodeURIComponent(orgId)}/usage`),
  listOrgAuditLogs: (orgId: string, params?: { action?: string; limit?: number; offset?: number }) => {
    const qs = new URLSearchParams();
    if (params?.action) qs.set("action", params.action);
    if (params?.limit !== undefined) qs.set("limit", String(params.limit));
    if (params?.offset !== undefined) qs.set("offset", String(params.offset));
    const suffix = qs.toString() ? `?${qs}` : "";
    return request<{ items: OrganizationAuditLog[]; total: number }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/audit-logs${suffix}`
    );
  },
};
