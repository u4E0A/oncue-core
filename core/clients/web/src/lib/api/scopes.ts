import type {
  CanonicalFact,
  RadarSnapshot,
  RebalanceItem,
  Scope,
  ScopeGovernanceMode,
  ScopeMember,
  ScopeRole,
  ScopeSuggestionsResponse,
  TaskAssignSuggestionItem,
  TaskCard,
  TaskNegotiationItem,
} from "../types";
import { request } from "./http";

export const scopesApi = {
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
      liaison_user_id?: string | null;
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
    request<{
      outcome: "joined" | "pending";
      member: ScopeMember | null;
      invite: {
        invite_id: string;
        scope_id: string;
        status: string;
        target_user_id: string | null;
        shadow_user_id: string | null;
        expires_at: string;
      } | null;
      reclaimed_tasks: number;
    }>(`/api/v1/scopes/${encodeURI(scopeId)}/members/add-user`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listScopeInvites: (scopeId: string) =>
    request<{
      items: Array<{
        invite_id: string;
        invite_kind: string;
        status: string;
        target_user_id: string | null;
        target_username?: string | null;
        target_display_name?: string | null;
        shadow_user_id: string | null;
        expires_at: string;
        created_at: string | null;
      }>;
    }>(`/api/v1/scopes/${encodeURI(scopeId)}/invites`),
  revokeScopeInvite: (scopeId: string, inviteId: string) =>
    request<{ invite_id: string; status: string }>(
      `/api/v1/scopes/${encodeURI(scopeId)}/invites/${encodeURIComponent(inviteId)}`,
      { method: "DELETE" }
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
  deleteScopeLink: (sourceScopeId: string, targetScopeId: string) =>
    request<{ deleted: boolean }>(
      `/api/v1/scopes/${encodeURI(sourceScopeId)}/links?target_scope_id=${encodeURIComponent(targetScopeId)}`,
      { method: "DELETE" }
    ),
  listBridges: (scopeId: string) =>
    request<{
      items: Array<{
        bridge_id: string;
        scope_id: string;
        contract_task_id: string;
        peer_endpoint_url: string | null;
        status: string;
        created_at: string | null;
      }>;
    }>(`/api/v1/scopes/${encodeURI(scopeId)}/bridges`),
  revokeBridge: (scopeId: string, bridgeId: string) =>
    request<{ status: string }>(
      `/api/v1/scopes/${encodeURI(scopeId)}/bridges/${encodeURIComponent(bridgeId)}`,
      { method: "DELETE" }
    ),
  createBridge: (
    scopeId: string,
    payload: {
      contract_title: string;
      deliverable?: string | null;
      due_at?: string | null;
      peer_endpoint_url?: string | null;
    }
  ) =>
    request<{
      bridge: {
        bridge_id: string;
        scope_id: string;
        contract_task_id: string;
        peer_endpoint_url: string | null;
        status: string;
        created_at: string | null;
      };
      bridge_token: string;
      contract_task?: TaskCard;
    }>(`/api/v1/scopes/${encodeURI(scopeId)}/bridges`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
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
      label?: string;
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
  listFactReferences: (factId: string) =>
    request<{ items: TaskCard[] }>(`/api/v1/facts/${encodeURIComponent(factId)}/references`),
  ackFactSemantic: (taskId: string, factId: string) =>
    request<{ task: TaskCard }>(
      `/api/v1/tasks/${encodeURIComponent(taskId)}/facts/${encodeURIComponent(factId)}/ack-semantic-change`,
      { method: "POST" }
    ),
};
