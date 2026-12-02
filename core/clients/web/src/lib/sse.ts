import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useUIStore } from "../store/uiStore";
import { getStoredToken } from "./api";
import { showDesktopNotification } from "./desktopNotifications";

export function useRealtimeEvents(enabled: boolean) {
  const qc = useQueryClient();
  const [reconnecting, setReconnecting] = useState(false);
  const [liveStage, setLiveStage] = useState<{ run_id: string; stage: string } | null>(null);
  const lastEventIdRef = useRef<string | null>(null);
  const seenNotifIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!enabled) return;
    let source: EventSource | null = null;
    let closed = false;
    let disconnectTimer: number | null = null;
    let reconnectTimer: number | null = null;
    let backoffMs = 800;

    const connect = () => {
      if (closed) return;
      const tok = getStoredToken();
      const params = new URLSearchParams();
      if (tok) params.set("token", tok);
      if (lastEventIdRef.current) params.set("after_event_id", lastEventIdRef.current);
      const url = `/api/v1/me/events${params.toString() ? `?${params}` : ""}`;

      source = new EventSource(url, { withCredentials: true });
      source.onopen = () => {
        backoffMs = 800;
        if (disconnectTimer !== null) {
          window.clearTimeout(disconnectTimer);
          disconnectTimer = null;
        }
        setReconnecting(false);
      };

      const handleEvent = (ev: MessageEvent<string>) => {
        if (ev.lastEventId) lastEventIdRef.current = ev.lastEventId;
        try {
          const parsed = JSON.parse(ev.data) as {
            event_type?: string;
            occurred_at?: string;
            payload?: Record<string, unknown>;
          };
          if (parsed.event_type === "run.stage_changed" && parsed.payload) {
            setLiveStage({
              run_id: String(parsed.payload.run_id || ""),
              stage: String(parsed.payload.stage || ""),
            });
          } else if (
            parsed.event_type === "run.completed" ||
            parsed.event_type === "run.failed" ||
            parsed.event_type === "run.cancelled" ||
            parsed.event_type === "run.interrupted"
          ) {
            setLiveStage(null);
          } else if (parsed.event_type === "instance.settings_updated") {
            void qc.invalidateQueries({ queryKey: ["capabilities"] });
            void qc.invalidateQueries({ queryKey: ["billing-plans"] });
            void qc.invalidateQueries({ queryKey: ["billing-me"] });
            useUIStore.getState().bumpAdminSync();
          } else if (parsed.event_type === "billing.updated") {
            void qc.invalidateQueries({ queryKey: ["capabilities"] });
            void qc.invalidateQueries({ queryKey: ["me"] });
            void qc.invalidateQueries({ queryKey: ["billing-me"] });
            void qc.invalidateQueries({ queryKey: ["billing-plans"] });
            void qc.invalidateQueries({ queryKey: ["billing-orders"] });
            useUIStore.getState().bumpAdminSync();
          } else if (parsed.event_type === "scope.updated") {
            void qc.invalidateQueries({ queryKey: ["scopes"] });
            void qc.invalidateQueries({ queryKey: ["members"] });
          } else if (parsed.event_type === "notification.created") {
            void qc.invalidateQueries({ queryKey: ["notifications"] });
            useUIStore.getState().bumpAdminSync();
            useUIStore.getState().bumpNotifSync();
            const evKey = ev.lastEventId || String(parsed.payload?.title || "");
            const occurredMs = parsed.occurred_at ? new Date(parsed.occurred_at).getTime() : Date.now();
            const isRecent = !Number.isNaN(occurredMs) && Date.now() - occurredMs < 5 * 60_000;
            if (isRecent && parsed.payload?.title && !seenNotifIdsRef.current.has(`nc_${evKey}`)) {
              seenNotifIdsRef.current.add(`nc_${evKey}`);
              const t = String(parsed.payload.title);
              const b = String(parsed.payload.body || "");
              useUIStore.getState().pushToast({
                message: b ? `${t} · ${b}` : t,
                tone: "info",
              });
            }
          } else if (parsed.event_type === "notification.dispatched" && parsed.payload) {
            void qc.invalidateQueries({ queryKey: ["notifications"] });
            useUIStore.getState().bumpNotifSync();
            const notifId = String(parsed.payload.notif_id || ev.lastEventId || "");
            const occurredMs = parsed.occurred_at ? new Date(parsed.occurred_at).getTime() : Date.now();
            const isRecent = !Number.isNaN(occurredMs) && Date.now() - occurredMs < 5 * 60_000;
            if (isRecent && (!notifId || !seenNotifIdsRef.current.has(notifId))) {
              if (notifId) seenNotifIdsRef.current.add(notifId);
              const title = String(parsed.payload.title || "OnCue 日程提醒");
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
                onClick: () => {
                  if (taskId) useUIStore.getState().openInspector(taskId);
                },
              });
            }
          }
        } catch {
          // ignore parse error
        }
        void qc.invalidateQueries({ queryKey: ["my-schedule"] });
        void qc.invalidateQueries({ queryKey: ["my-inbox"] });
        void qc.invalidateQueries({ queryKey: ["scope-schedule"] });
        void qc.invalidateQueries({ queryKey: ["my-facts"] });
        void qc.invalidateQueries({ queryKey: ["notifications"] });
        useUIStore.getState().bumpNotifSync();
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
        "member.shadow_promoted",
        "notification.dispatched",
        "notification.created",
        "instance.settings_updated",
        "billing.updated",
      ];
      for (const et of eventTypes) {
        source.addEventListener(et, handleEvent as EventListener);
      }

      source.onerror = () => {
        source?.close();
        if (closed) return;
        if (disconnectTimer === null) {
          disconnectTimer = window.setTimeout(() => setReconnecting(true), 3000);
        }
        reconnectTimer = window.setTimeout(() => {
          backoffMs = Math.min(12000, Math.round(backoffMs * 1.8));
          connect();
        }, backoffMs);
      };
    };

    connect();
    return () => {
      closed = true;
      source?.close();
      if (disconnectTimer !== null) window.clearTimeout(disconnectTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    };
  }, [enabled, qc]);

  return { reconnecting, liveStage };
}
