import type { Dispatch, SetStateAction } from "react";
import { useRef, useState } from "react";
import { Copy, RotateCw, Trash2, Webhook } from "lucide-react";
import { useT } from "../../../i18n";
import { api, formatFriendlyError, validateHttpUrlInput } from "../../../lib/api";
import type { Organization, Scope, ScopeMember, WebhookDeliveryItem } from "../../../lib/types";
import { useUIStore } from "../../../store/uiStore";
import { CueSelect } from "../../ui/CueSelect";
import { InlineConfirm } from "../../ui/InlineConfirm";
import type { DeveloperWebhookItem } from "../DeveloperTab";

const WEBHOOK_EVENT_OPTIONS = [
  "task.created",
  "task.updated",
  "task.cancelled",
  "task.declined",
  "task.handed_off",
  "task.negotiation_submitted",
  "task.negotiation_resolved",
  "fact.created",
  "fact.value_updated",
  "fact.definition_changed",
  "rebalance.requested",
  "rebalance.approved",
  "rebalance.declined",
  "rebalance.deferred_to_team_a",
  "rebalance.handed_off",
  "rebalance.rejected_rollback",
  "rebalance.withdrawn",
  "member.added",
  "member.shadow_promoted",
  "scope.member_removed",
] as const;

interface DeveloperWebhooksSectionProps {
  webhooks: DeveloperWebhookItem[];
  setWebhooks: Dispatch<SetStateAction<DeveloperWebhookItem[]>>;
  scopes?: Scope[];
  orgs?: Organization[];
  membersByScope?: Record<string, ScopeMember[]>;
  currentUserId?: string;
  onCopyText: (txt: string, label: string) => Promise<void>;
}

export function DeveloperWebhooksSection({
  webhooks,
  setWebhooks,
  scopes = [],
  orgs = [],
  membersByScope = {},
  currentUserId,
  onCopyText,
}: DeveloperWebhooksSectionProps) {
  const { t, tPlural } = useT();
  const pushToast = useUIStore((s) => s.pushToast);

  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookScopeId, setWebhookScopeId] = useState("");
  const [selectedEvents, setSelectedEvents] = useState<string[]>(["*"]);
  const [webhookError, setWebhookError] = useState<string | null>(null);
  const [revealedWebhookSecret, setRevealedWebhookSecret] = useState<string | null>(null);
  const [confirmDeleteWebhookId, setConfirmDeleteWebhookId] = useState<string | null>(null);
  const [editingEventsId, setEditingEventsId] = useState<string | null>(null);
  const [editingEventsDraft, setEditingEventsDraft] = useState<string[]>(["*"]);
  const [savingEventsId, setSavingEventsId] = useState<string | null>(null);
  const [expandedWebhookId, setExpandedWebhookId] = useState<string | null>(null);
  const [deliveriesByWebhook, setDeliveriesByWebhook] = useState<
    Record<string, WebhookDeliveryItem[]>
  >({});
  const [loadingDeliveriesId, setLoadingDeliveriesId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [togglingWebhookId, setTogglingWebhookId] = useState<string | null>(null);
  const [replayingDeliveryId, setReplayingDeliveryId] = useState<string | null>(null);
  const deliveriesSeqRef = useRef<Record<string, number>>({});
  const teamScopes = scopes.filter((s) => s.effective_tier !== "PERSONAL");

  const canManageWebhook = (w: DeveloperWebhookItem) => {
    if (!currentUserId || !w.created_by) return true;
    if (w.created_by === currentUserId) return true;
    if (!w.scope_id) return false;
    const mem = (membersByScope[w.scope_id] || []).find((m) => m.user_id === currentUserId);
    if (mem && mem.status === "ACTIVE" && (mem.role === "OWNER" || mem.role === "ADMIN")) {
      return true;
    }
    const sc = scopes.find((s) => s.scope_id === w.scope_id);
    if (sc?.organization_id) {
      return orgs.some(
        (o) =>
          o.org_id === sc.organization_id &&
          o.status === "active" &&
          (o.my_role === "OWNER" || o.my_role === "ADMIN")
      );
    }
    return false;
  };

  const toggleEvent = (ev: string) => {
    setSelectedEvents((prev) => {
      if (ev === "*") return ["*"];
      const base = prev.filter((x) => x !== "*");
      const next = base.includes(ev) ? base.filter((x) => x !== ev) : [...base, ev];
      return next.length === 0 ? ["*"] : next;
    });
  };

  const loadDeliveries = async (webhookId: string) => {
    const reqId = (deliveriesSeqRef.current[webhookId] ?? 0) + 1;
    deliveriesSeqRef.current[webhookId] = reqId;
    setLoadingDeliveriesId(webhookId);
    try {
      const res = await api.listWebhookDeliveries(webhookId);
      if (deliveriesSeqRef.current[webhookId] !== reqId) return;
      setDeliveriesByWebhook((prev) => ({ ...prev, [webhookId]: res.items }));
    } catch (err) {
      if (deliveriesSeqRef.current[webhookId] !== reqId) return;
      pushToast({ message: formatFriendlyError(err, t("settings.dev.logsFailed")), tone: "warn" });
    } finally {
      if (deliveriesSeqRef.current[webhookId] === reqId) {
        setLoadingDeliveriesId((cur) => (cur === webhookId ? null : cur));
      }
    }
  };

  return (
    <div className="border-t border-[#E2E8F0] pt-4">
      <div className="mb-2 flex items-center gap-1.5 font-semibold text-[#0F172A]">
        <Webhook className="h-3.5 w-3.5" />
        <span>{t("settings.dev.webhooksHeading")}</span>
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          <input
            type="url"
            value={webhookUrl}
            onChange={(e) => {
              setWebhookUrl(e.target.value);
              if (webhookError) setWebhookError(null);
            }}
            placeholder="https://your-service.example.com/hooks/oncue"
            className="cue-field font-mono-num min-w-[200px] flex-1 rounded-lg px-2.5 py-1.5"
          />
          {teamScopes.length > 0 && (
            <CueSelect
              ariaLabel={t("settings.dev.webhookScopeAria")}
              size="sm"
              value={webhookScopeId}
              onValueChange={setWebhookScopeId}
              options={[
                { value: "", label: t("settings.dev.webhookScopeAll") },
                ...teamScopes.map((s) => ({
                  value: s.scope_id,
                  label: s.name,
                  dotColor: s.accent_color || "#0E7490",
                })),
              ]}
            />
          )}
          <button
            type="button"
            disabled={!webhookUrl.trim() || creating}
            onClick={async () => {
              const cleanedUrl = webhookUrl.trim();
              const urlErr = validateHttpUrlInput(cleanedUrl, t("settings.dev.webhookUrlLabel"));
              if (urlErr) {
                setWebhookError(urlErr);
                pushToast({ message: urlErr, tone: "warn" });
                return;
              }
              setWebhookError(null);
              setCreating(true);
              try {
                const res = await api.createWebhook({
                  url: cleanedUrl,
                  events: selectedEvents.length > 0 ? selectedEvents : ["*"],
                  scope_id: webhookScopeId || null,
                });
                setRevealedWebhookSecret(res.secret);
                setWebhookUrl("");
                setWebhookScopeId("");
                setSelectedEvents(["*"]);
                pushToast({ message: t("settings.dev.webhookAdded"), tone: "success" });
                try {
                  const list = await api.listWebhooks();
                  setWebhooks(list.items);
                } catch (refreshErr) {
                  pushToast({
                    message: formatFriendlyError(refreshErr, t("settings.dev.webhookRefreshFailed")),
                    tone: "warn",
                  });
                }
              } catch (err) {
                const msg = formatFriendlyError(err, t("settings.dev.webhookAddFailed"));
                setWebhookError(msg);
                pushToast({ message: msg, tone: "warn" });
              } finally {
                setCreating(false);
              }
            }}
            className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 font-medium hover:border-[#0E7490] disabled:opacity-50"
          >
            {t("settings.dev.webhookAdd")}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => toggleEvent("*")}
            className={`rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors ${
              selectedEvents.includes("*")
                ? "border-[#0E7490] bg-[#ECFEFF] text-[#0E7490]"
                : "border-[#E2E8F0] bg-white text-[#64748B] hover:border-[#CBD5E1]"
            }`}
          >
            *
          </button>
          {WEBHOOK_EVENT_OPTIONS.map((ev) => {
            const active = selectedEvents.includes(ev);
            return (
              <button
                key={ev}
                type="button"
                onClick={() => toggleEvent(ev)}
                className={`rounded-full border px-2 py-0.5 font-mono-num text-[10px] transition-colors ${
                  active
                    ? "border-[#0E7490] bg-[#ECFEFF] text-[#0E7490]"
                    : "border-[#E2E8F0] bg-white text-[#64748B] hover:border-[#CBD5E1]"
                }`}
              >
                {ev}
              </button>
            );
          })}
        </div>
      </div>
      {webhookError && (
        <div role="alert" className="mt-2 rounded-lg bg-[#FEF2F2] px-3 py-2 text-[11px] text-[#DC2626]">
          {webhookError}
        </div>
      )}
      {revealedWebhookSecret && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-[#FFFBEB] px-3 py-2 font-mono-num text-[11px] text-[#92400E]">
          <span className="truncate">
            {t("settings.dev.webhookSecretPrefix", { secret: revealedWebhookSecret })}
          </span>
          <button
            type="button"
            onClick={() =>
              void onCopyText(revealedWebhookSecret, t("settings.dev.webhookSecretLabel"))
            }
            className="inline-flex shrink-0 items-center gap-1 rounded bg-white px-2 py-0.5 text-[11px] font-medium text-[#0F172A]"
          >
            <Copy className="h-3 w-3" />
            {t("settings.dev.copySecret")}
          </button>
        </div>
      )}
      {webhooks.length > 0 && (
        <div className="mt-2 flex flex-col gap-1.5">
          {webhooks.map((w) => {
            const isExpanded = expandedWebhookId === w.webhook_id;
            const deliveries = deliveriesByWebhook[w.webhook_id] || [];
            const canManage = canManageWebhook(w);
            return (
              <div key={w.webhook_id} className="rounded-lg border border-[#E2E8F0] px-3 py-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-mono-num text-[11px] text-[#0F172A]">
                        {w.url}
                      </span>
                      {!w.active && (
                        <span className="shrink-0 rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] font-medium text-[#64748B]">
                          {t("settings.dev.webhookPaused")}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[#64748B]">
                      <span>
                        {w.scope_id
                          ? scopes.find((s) => s.scope_id === w.scope_id)?.name || w.scope_id
                          : t("settings.dev.webhookScopeAll")}
                      </span>
                      <span>·</span>
                      <span className="font-mono-num">{w.events.join(", ")}</span>
                    </div>
                  </div>
                  {canManage && (
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={togglingWebhookId === w.webhook_id}
                        onClick={async () => {
                          setTogglingWebhookId(w.webhook_id);
                          try {
                            const nextActive = !w.active;
                            const res = await api.updateWebhook(w.webhook_id, {
                              active: nextActive,
                            });
                            setWebhooks((prev) =>
                              prev.map((item) =>
                                item.webhook_id === w.webhook_id
                                  ? { ...item, ...res.webhook }
                                  : item
                              )
                            );
                            pushToast({
                              message: t("settings.dev.webhookStatusUpdated"),
                              tone: "info",
                            });
                          } catch (err) {
                            pushToast({
                              message: formatFriendlyError(
                                err,
                                t("settings.dev.webhookStatusFailed")
                              ),
                              tone: "warn",
                            });
                          } finally {
                            setTogglingWebhookId((cur) =>
                              cur === w.webhook_id ? null : cur
                            );
                          }
                        }}
                        className="text-[11px] text-[#475569] hover:text-[#0F172A] disabled:opacity-50"
                      >
                        {w.active
                          ? t("settings.dev.webhookPause")
                          : t("settings.dev.webhookResume")}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (editingEventsId === w.webhook_id) {
                            setEditingEventsId(null);
                          } else {
                            setEditingEventsId(w.webhook_id);
                            setEditingEventsDraft(w.events.length > 0 ? [...w.events] : ["*"]);
                          }
                        }}
                        className="text-[11px] text-[#475569] hover:text-[#0E7490]"
                      >
                        {t("settings.dev.webhookEditEvents")}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (isExpanded) {
                            setExpandedWebhookId(null);
                          } else {
                            setExpandedWebhookId(w.webhook_id);
                            void loadDeliveries(w.webhook_id);
                          }
                        }}
                        className="text-[11px] text-[#0E7490] hover:underline"
                      >
                        {isExpanded ? t("settings.dev.hideLogs") : t("settings.dev.showLogs")}
                      </button>
                      <InlineConfirm
                        confirming={confirmDeleteWebhookId === w.webhook_id}
                        onConfirmingChange={(next) =>
                          setConfirmDeleteWebhookId(next ? w.webhook_id : null)
                        }
                        onConfirm={async () => {
                          try {
                            await api.deleteWebhook(w.webhook_id);
                            const list = await api.listWebhooks();
                            setWebhooks(list.items);
                            pushToast({ message: t("settings.dev.webhookDeleted"), tone: "info" });
                          } catch (err) {
                            pushToast({
                              message: formatFriendlyError(err, t("settings.dev.webhookDeleteFailed")),
                              tone: "warn",
                            });
                            return false;
                          }
                        }}
                        triggerLabel=""
                        triggerAriaLabel={t("settings.dev.deleteWebhookAria", { url: w.url })}
                        triggerIcon={<Trash2 className="h-3.5 w-3.5" />}
                        triggerClassName="text-[#94A3B8] hover:text-[#DC2626]"
                        confirmLabel={t("common.action.delete")}
                        cancelLabel={t("common.action.cancel")}
                        confirmClassName="rounded bg-[#DC2626] px-2 py-0.5 text-[11px] font-medium text-white"
                        cancelClassName="text-[11px] text-[#64748B]"
                        confirmWrapperClassName="contents"
                      />
                    </div>
                  )}
                </div>
                {canManage && editingEventsId === w.webhook_id && (
                  <div className="mt-2 flex flex-col gap-2 border-t border-[#F1F5F9] pt-2 text-[10px]">
                    <div className="flex flex-wrap gap-1">
                      {["*", ...WEBHOOK_EVENT_OPTIONS].map((ev) => {
                        const active = editingEventsDraft.includes(ev);
                        return (
                          <button
                            key={ev}
                            type="button"
                            onClick={() =>
                              setEditingEventsDraft((prev) => {
                                if (ev === "*") return ["*"];
                                const base = prev.filter((x) => x !== "*");
                                const next = base.includes(ev)
                                  ? base.filter((x) => x !== ev)
                                  : [...base, ev];
                                return next.length === 0 ? ["*"] : next;
                              })
                            }
                            className={`rounded-full border px-2 py-0.5 font-mono-num ${
                              active
                                ? "border-[#0E7490] bg-[#ECFEFF] text-[#0E7490]"
                                : "border-[#E2E8F0] bg-white text-[#64748B]"
                            }`}
                          >
                            {ev}
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingEventsId(null)}
                        className="text-[#64748B] hover:text-[#0F172A]"
                      >
                        {t("common.action.cancel")}
                      </button>
                      <button
                        type="button"
                        disabled={savingEventsId === w.webhook_id}
                        onClick={async () => {
                          setSavingEventsId(w.webhook_id);
                          try {
                            const nextEvs = editingEventsDraft.length > 0 ? editingEventsDraft : ["*"];
                            const res = await api.updateWebhook(w.webhook_id, { events: nextEvs });
                            setWebhooks((prev) =>
                              prev.map((item) =>
                                item.webhook_id === w.webhook_id ? { ...item, ...res.webhook } : item
                              )
                            );
                            setEditingEventsId(null);
                            pushToast({ message: t("settings.dev.webhookStatusUpdated"), tone: "success" });
                          } catch (err) {
                            pushToast({
                              message: formatFriendlyError(err, t("settings.dev.webhookStatusFailed")),
                              tone: "warn",
                            });
                          } finally {
                            setSavingEventsId((cur) => (cur === w.webhook_id ? null : cur));
                          }
                        }}
                        className="rounded bg-[#0E7490] px-2.5 py-0.5 font-medium text-white disabled:opacity-50"
                      >
                        {t("common.action.save")}
                      </button>
                    </div>
                  </div>
                )}
                {canManage && isExpanded && (
                  <div className="mt-2 border-t border-[#F1F5F9] pt-2 text-[11px]">
                    {loadingDeliveriesId === w.webhook_id ? (
                      <div className="text-[#94A3B8]">{t("settings.dev.logsLoading")}</div>
                    ) : deliveries.length === 0 ? (
                      <div className="text-[#94A3B8]">{t("settings.dev.logsEmpty")}</div>
                    ) : (
                      <div className="flex flex-col gap-1">
                        {deliveries.slice(0, 10).map((d) => (
                          <div
                            key={d.delivery_id}
                            className="flex items-center justify-between gap-2 rounded bg-[#F8FAFC] px-2 py-1"
                          >
                            <div className="min-w-0">
                              <span
                                className={`mr-1.5 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                  d.status === "DELIVERED"
                                    ? "bg-[#ECFDF5] text-[#047857]"
                                    : d.status === "FAILED" || d.status === "DEAD"
                                      ? "bg-[#FEF2F2] text-[#B91C1C]"
                                      : "bg-[#FFFBEB] text-[#B45309]"
                                }`}
                              >
                                {d.status}
                              </span>
                              <span className="font-mono-num text-[#475569]">
                                #{d.event_id} · {tPlural("settings.dev.attemptCount", d.attempt_count)}
                                {d.last_status_code ? ` · HTTP ${d.last_status_code}` : ""}
                              </span>
                              {d.last_error && (
                                <span className="ml-1.5 text-[#DC2626]">{d.last_error}</span>
                              )}
                            </div>
                            <button
                              type="button"
                              disabled={replayingDeliveryId === d.delivery_id}
                              onClick={async () => {
                                setReplayingDeliveryId(d.delivery_id);
                                try {
                                  await api.replayWebhookDelivery(w.webhook_id, d.delivery_id);
                                  pushToast({ message: t("settings.dev.replayed"), tone: "success" });
                                  await loadDeliveries(w.webhook_id);
                                } catch (err) {
                                  pushToast({
                                    message: formatFriendlyError(err, t("settings.dev.replayFailed")),
                                    tone: "warn",
                                  });
                                } finally {
                                  setReplayingDeliveryId((cur) =>
                                    cur === d.delivery_id ? null : cur
                                  );
                                }
                              }}
                              className="inline-flex shrink-0 items-center gap-0.5 text-[10px] font-medium text-[#0E7490] hover:underline disabled:opacity-50"
                            >
                              <RotateCw className="h-3 w-3" />
                              {t("settings.dev.replay")}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
