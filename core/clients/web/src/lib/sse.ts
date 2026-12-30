import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useUIStore } from "../store/uiStore";
import { getAcceptLanguage, t } from "../i18n";
import { getStoredToken, parseApiProblemResponse, setStoredToken } from "./api";
import { resetClientSessionState } from "./sessionReset";
import { showDesktopNotification } from "./desktopNotifications";
import type { LiveStageInfo } from "./types";

export type SseStatus = "connected" | "reconnecting" | "rate_limited" | "offline" | "unauthorized";

export function useRealtimeEvents(userId: string | undefined) {
  const qc = useQueryClient();
  const [sseStatus, setSseStatus] = useState<SseStatus>("connected");
  const [sseNotice, setSseNotice] = useState<string | null>(null);
  const [liveStage, setLiveStage] = useState<LiveStageInfo | null>(null);
  const manualReconnectRef = useRef<(() => void) | null>(null);

  const reconnectNow = useCallback(() => {
    manualReconnectRef.current?.();
  }, []);

  useEffect(() => {
    setSseStatus(typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "connected");
    setSseNotice(null);
    setLiveStage(null);
    if (!userId) return;
    let lastEventId: string | null = null;
    const seenNotifIds = new Set<string>();
    let source: EventSource | null = null;
    let probeController: AbortController | null = null;
    let closed = false;
    let hadDisconnect = false;
    let disconnectTimer: number | null = null;
    let reconnectTimer: number | null = null;
    let backoffMs = 800;

    // Replays can deliver hundreds of events in one burst. Flush each query once
    // per window without postponing updates while the stream stays busy.
    const pending = new Set<string>();
    let refreshTimer: number | null = null;
    const refresh = (...keys: string[]) => {
      for (const key of keys) pending.add(key);
      if (refreshTimer !== null) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        for (const key of pending) {
          if (key === "admin") useUIStore.getState().bumpAdminSync();
          else if (key === "notifications") useUIStore.getState().bumpNotifSync();
          else if (key === "orgSync") useUIStore.getState().bumpOrgSync();
          else if (key === "tokensSync") useUIStore.getState().bumpTokensSync();
          else if (key === "scopeInvitesSync") useUIStore.getState().bumpScopeInvitesSync();
          else if (key === "billingSync") useUIStore.getState().bumpBillingSync();
          else void qc.invalidateQueries({ queryKey: [key] });
        }
        pending.clear();
      }, 80);
    };

    const refreshFullSnapshot = () => {
      refresh(
        "capabilities",
        "me",
        "admin",
        "scopes",
        "members-all",
        "organizations",
        "my-invites",
        "pending-runs",
        "tokens",
        "my-schedule",
        "my-inbox",
        "scope-schedule",
        "task",
        "my-facts",
        "notifications",
        "orgSync",
        "tokensSync",
        "scopeInvitesSync",
        "billingSync"
      );
    };

    const connect = () => {
      if (closed) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setSseStatus("offline");
        setSseNotice(t("workspace.sse.offlineNotice"));
        return;
      }
      const tok = getStoredToken();
      const params = new URLSearchParams();
      if (tok) params.set("token", tok);
      if (lastEventId) params.set("after_event_id", lastEventId);
      const url = `/api/v1/me/events${params.toString() ? `?${params}` : ""}`;

      const connection = new EventSource(url, { withCredentials: true });
      source = connection;
      connection.onopen = () => {
        if (closed || source !== connection) return;
        backoffMs = 800;
        if (disconnectTimer !== null) {
          window.clearTimeout(disconnectTimer);
          disconnectTimer = null;
        }
        setSseStatus("connected");
        setSseNotice(null);
        if (hadDisconnect) {
          hadDisconnect = false;
          refreshFullSnapshot();
        }
      };

      const handleEvent = (ev: MessageEvent<string>) => {
        if (closed || source !== connection) return;
        try {
          const parsed = JSON.parse(ev.data) as {
            event_type?: string;
            occurred_at?: string;
            payload?: Record<string, unknown>;
          };
          if (!parsed || parsed.event_type !== ev.type) return;
          if (ev.lastEventId) lastEventId = ev.lastEventId;
          if (parsed.event_type === "run.stage_changed" && parsed.payload) {
            setLiveStage({
              run_id: String(parsed.payload.run_id || ""),
              stage: String(parsed.payload.stage || ""),
              completed_chunks:
                typeof parsed.payload.completed_chunks === "number"
                  ? parsed.payload.completed_chunks
                  : undefined,
              total_chunks:
                typeof parsed.payload.total_chunks === "number"
                  ? parsed.payload.total_chunks
                  : undefined,
            });
            return;
          } else if (
            parsed.event_type === "run.completed" ||
            parsed.event_type === "run.failed" ||
            parsed.event_type === "run.cancelled" ||
            parsed.event_type === "run.interrupted"
          ) {
            setLiveStage(null);
            refresh("pending-runs");
          } else if (parsed.event_type === "stream.resync_required") {
            refreshFullSnapshot();
            return;
          } else if (parsed.event_type === "instance.settings_updated") {
            refresh("capabilities", "admin", "billingSync");
            return;
          } else if (parsed.event_type === "billing.updated") {
            refresh("capabilities", "me", "admin", "notifications", "billingSync", "orgSync");
            return;
          } else if (parsed.event_type === "scope.updated" || parsed.event_type.startsWith("member.")) {
            refresh("scopes", "members-all", "orgSync");
          } else if (parsed.event_type === "scope.member_removed") {
            refresh("scopes", "members-all", "my-schedule", "my-inbox", "scope-schedule", "orgSync");
            const targetUid = String(parsed.payload?.user_id || "");
            const removedScopeId = String(parsed.payload?.scope_id || "");
            const store = useUIStore.getState();
            if (targetUid === userId && removedScopeId && store.activeNav === `team:${removedScopeId}`) {
              store.setActiveNav("me");
            }
          } else if (parsed.event_type === "invite.created" || parsed.event_type === "invite.updated") {
            refresh("my-invites", "scopes", "organizations", "orgSync", "scopeInvitesSync");
          } else if (
            parsed.event_type === "organization.updated" ||
            parsed.event_type === "organization.member_removed"
          ) {
            refresh(
              "organizations",
              "scopes",
              "members-all",
              "my-invites",
              "tokens",
              "orgSync",
              "tokensSync",
              "scopeInvitesSync",
              "billingSync"
            );
            if (parsed.event_type === "organization.member_removed") {
              const targetUid = String(parsed.payload?.user_id || "");
              const store = useUIStore.getState();
              if (targetUid === userId && store.activeNav.startsWith("team:")) {
                const navScopeId = store.activeNav.slice(5);
                const cachedScopes = qc.getQueryData<{ items?: Array<{ scope_id: string; organization_id?: string | null }> }>(["scopes"]);
                const match = cachedScopes?.items?.find((s) => s.scope_id === navScopeId);
                const removedOrgId = String(parsed.payload?.org_id || "");
                if (!match || (removedOrgId && match.organization_id === removedOrgId)) {
                  store.setActiveNav("me");
                }
              }
            }
          } else if (parsed.event_type === "bot.grant_updated") {
            refresh("tokens", "organizations", "scopes", "tokensSync", "orgSync");
          } else if (parsed.event_type === "notification.created") {
            refresh("notifications", "admin");
            const evKey = ev.lastEventId || String(parsed.payload?.title || "");
            const occurredMs = parsed.occurred_at ? new Date(parsed.occurred_at).getTime() : Date.now();
            const isRecent = !Number.isNaN(occurredMs) && Date.now() - occurredMs < 5 * 60_000;
            if (isRecent && parsed.payload?.title && !seenNotifIds.has(`nc_${evKey}`)) {
              seenNotifIds.add(`nc_${evKey}`);
              const t = String(parsed.payload.title);
              const b = String(parsed.payload.body || "");
              useUIStore.getState().pushToast({
                message: b ? `${t} · ${b}` : t,
                tone: "info",
              });
            }
            return;
          } else if (parsed.event_type === "notification.dispatched" && parsed.payload) {
            refresh("notifications");
            const notifId = String(parsed.payload.notif_id || ev.lastEventId || "");
            const occurredMs = parsed.occurred_at ? new Date(parsed.occurred_at).getTime() : Date.now();
            const isRecent = !Number.isNaN(occurredMs) && Date.now() - occurredMs < 5 * 60_000;
            if (isRecent && (!notifId || !seenNotifIds.has(notifId))) {
              if (notifId) seenNotifIds.add(notifId);
              const title = String(parsed.payload.title || t("workspace.sse.reminderFallback"));
              const body = String(parsed.payload.body || "");
              const taskId = String(parsed.payload.task_id || "");
              const store = useUIStore.getState();
              store.pushToast({
                message: body ? `${title} · ${body}` : title,
                tone: "info",
              });
              showDesktopNotification({
                title,
                body,
                tag: notifId || undefined,
                onlyWhenHidden: true,
                onClick: () => {
                  if (taskId) useUIStore.getState().openInspector(taskId);
                },
              });
            }
            return;
          }
        } catch {
          return;
        }
        refresh("my-schedule", "my-inbox", "scope-schedule", "task", "my-facts", "notifications");
      };

      const eventTypes = [
        "task.created",
        "task.updated",
        "task.state_changed",
        "task.unlocked",
        "task.completed",
        "task.completion_undone",
        "task.cancelled",
        "task.cancel_acked",
        "task.handed_off",
        "task.relayed",
        "task.rigidity_changed",
        "task.slot_requested",
        "task.slot_filled",
        "task.declined",
        "task.negotiation_submitted",
        "task.negotiation_resolved",
        "scope.updated",
        "fact.created",
        "fact.value_updated",
        "fact.definition_changed",
        "fact.semantic_ack",
        "rebalance.requested",
        "rebalance.deferred_to_team_a",
        "rebalance.approved",
        "rebalance.rejected_rollback",
        "rebalance.declined",
        "rebalance.withdrawn",
        "rebalance.handed_off",
        "run.stage_changed",
        "run.interrupted",
        "run.completed",
        "run.failed",
        "run.cancelled",
        "member.added",
        "member.shadow_promoted",
        "scope.member_removed",
        "invite.created",
        "invite.updated",
        "organization.updated",
        "organization.member_removed",
        "bot.grant_updated",
        "notification.dispatched",
        "notification.created",
        "instance.settings_updated",
        "billing.updated",
        "stream.resync_required",
      ];
      for (const et of eventTypes) {
        connection.addEventListener(et, handleEvent as EventListener);
      }

      const scheduleStandardReconnect = () => {
        if (closed) return;
        hadDisconnect = true;
        setSseNotice(null);
        if (disconnectTimer === null) {
          disconnectTimer = window.setTimeout(() => setSseStatus("reconnecting"), 3000);
        }
        reconnectTimer = window.setTimeout(() => {
          backoffMs = Math.min(12000, Math.round(backoffMs * 1.8));
          connect();
        }, backoffMs);
      };

      connection.onerror = () => {
        if (closed || source !== connection) return;
        hadDisconnect = true;
        setLiveStage(null);
        connection.close();
        source = null;
        if (typeof fetch !== "function") {
          scheduleStandardReconnect();
          return;
        }
        probeController?.abort();
        probeController = typeof AbortController === "function" ? new AbortController() : null;
        void (async () => {
          try {
            const resp = await fetch(url, {
              method: "GET",
              headers: { "Accept-Language": getAcceptLanguage() },
              credentials: "include",
              signal: probeController?.signal,
            });
            if (closed) return;
            if (resp.ok) {
              probeController?.abort();
              scheduleStandardReconnect();
              return;
            }
            if (resp.status === 401) {
              closed = true;
              setStoredToken(null);
              resetClientSessionState(qc);
              setSseStatus("unauthorized");
              setLiveStage(null);
              void qc.invalidateQueries({ queryKey: ["me"] });
              return;
            }
            if (resp.status === 429) {
              const problem = await parseApiProblemResponse(
                resp,
                t("workspace.sse.rateLimitedFallback")
              );
              if (closed) return;
              const waitSec = Math.min(
                60,
                Math.max(problem.effectiveRetryAfterSeconds ?? 5, Math.ceil(backoffMs / 1000))
              );
              backoffMs = Math.min(60000, Math.max(backoffMs * 2, waitSec * 1000));
              if (disconnectTimer !== null) {
                window.clearTimeout(disconnectTimer);
                disconnectTimer = null;
              }
              setSseStatus("rate_limited");
              setSseNotice(problem.userMessage);
              reconnectTimer = window.setTimeout(connect, waitSec * 1000);
              return;
            }
            scheduleStandardReconnect();
          } catch {
            scheduleStandardReconnect();
          }
        })();
      };
    };

    const forceReconnect = () => {
      if (closed) return;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (disconnectTimer !== null) {
        window.clearTimeout(disconnectTimer);
        disconnectTimer = null;
      }
      probeController?.abort();
      source?.close();
      source = null;
      backoffMs = 800;
      hadDisconnect = true;
      setSseStatus("reconnecting");
      setSseNotice(null);
      connect();
    };
    manualReconnectRef.current = forceReconnect;

    const onOffline = () => {
      hadDisconnect = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      source?.close();
      source = null;
      setLiveStage(null);
      setSseStatus("offline");
      setSseNotice(t("workspace.sse.offlineNotice"));
    };

    const onOnline = () => {
      forceReconnect();
    };

    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);

    connect();
    return () => {
      closed = true;
      manualReconnectRef.current = null;
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      probeController?.abort();
      source?.close();
      if (disconnectTimer !== null) window.clearTimeout(disconnectTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    };
  }, [userId, qc]);

  return {
    reconnecting: sseStatus !== "connected",
    sseStatus,
    sseNotice,
    liveStage,
    reconnectNow,
  };
}
