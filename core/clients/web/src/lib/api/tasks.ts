import type {
  NegotiationSuggestionItem,
  RebalanceItem,
  RippleImpact,
  RunRecord,
  TaskAction,
  TaskAttachmentItem,
  TaskCard,
  TaskNegotiationItem,
  TaskNegotiationLeaderDecision,
  TaskNegotiationParsePreview,
  TaskNegotiationProposedChanges,
  TaskNegotiationStance,
  TaskNegotiationSuggestionsResponse,
} from "../types";
import { getAcceptLanguage, t } from "../../i18n";
import {
  getStoredToken,
  parseApiProblemResponse,
  request,
} from "./http";

async function fetchAttachmentBlob(
  att: TaskAttachmentItem,
  fallbackError: string
): Promise<Blob> {
  const headers = new Headers();
  const tok = getStoredToken();
  if (tok) {
    headers.set("Authorization", `Bearer ${tok}`);
  }
  headers.set("Accept-Language", getAcceptLanguage());
  const url =
    att.download_url || `/api/v1/attachments/${encodeURIComponent(att.attachment_id)}/download`;
  const resp = await fetch(url, {
    method: "GET",
    headers,
    credentials: "include",
  });
  if (!resp.ok) {
    throw await parseApiProblemResponse(resp, fallbackError);
  }
  return await resp.blob();
}

export const tasksApi = {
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
      clear_due_at?: boolean;
      duration_minutes?: number;
      time_mode?: string;
      flex_window_end?: string;
      clear_flex_window_end?: boolean;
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
  listRuns: (status?: string, limit = 30) => {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (status) qs.set("status", status);
    return request<{ items: RunRecord[] }>(`/api/v1/runs?${qs}`);
  },
  getRun: (runId: string) =>
    request<{ run: RunRecord }>(`/api/v1/runs/${encodeURIComponent(runId)}`),
  resumeRun: (runId: string, resume: Record<string, unknown>, draftHash?: string | null) =>
    request<{ run: RunRecord }>(`/api/v1/runs/${encodeURIComponent(runId)}/resume`, {
      method: "POST",
      body: JSON.stringify(draftHash ? { resume, draft_hash: draftHash } : { resume }),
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
  transferTaskAttachment: (
    attachmentId: string,
    payload: { to_owner_type: "user" | "organization"; to_owner_id: string; reason?: string }
  ) =>
    request<{ attachment: TaskAttachmentItem; audit: Record<string, unknown> }>(
      `/api/v1/attachments/${encodeURIComponent(attachmentId)}/transfer`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
  deleteTaskAttachment: (attachmentId: string) =>
    request<{ deleted: boolean; attachment_id: string }>(
      `/api/v1/attachments/${encodeURIComponent(attachmentId)}`,
      { method: "DELETE" }
    ),
  fetchAttachmentBlobUrl: async (att: TaskAttachmentItem): Promise<string> => {
    const blob = await fetchAttachmentBlob(att, t("inspector.attach.opFailed"));
    return URL.createObjectURL(blob);
  },
  downloadTaskAttachment: async (att: TaskAttachmentItem): Promise<void> => {
    const blob = await fetchAttachmentBlob(att, t("inspector.attach.downloadFailed"));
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
  initiateRebalance: (payload: {
    target_user_id: string;
    team_b_scope_id: string;
    team_b_title: string;
    team_b_checklist?: string[];
    team_b_start_at: string;
    team_b_duration_minutes?: number;
  }) =>
    request<{ rebalance: RebalanceItem }>("/api/v1/me/rebalance", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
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
};
