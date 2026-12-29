import { useEffect, useRef, useState } from "react";
import { useT } from "../../../i18n";
import { api, formatFriendlyError, validateHttpUrlInput } from "../../../lib/api";
import { fromDatetimeLocalValue } from "../../../lib/dateUtils";
import { MAX_TITLE_VISUAL_UNITS, visualWidth } from "../../../lib/textWidth";
import type { Scope, ScopeTier } from "../../../lib/types";
import { useUIStore } from "../../../store/uiStore";
import { CueSelect } from "../../ui/CueSelect";
import { InlineConfirm } from "../../ui/InlineConfirm";

interface ScopeLinksAndBridgesSectionProps {
  open: boolean;
  scopes: Scope[];
  activeScope: Scope;
  createdBridgeSecret: string | null;
  setCreatedBridgeSecret: (secret: string | null) => void;
  onChanged: () => void;
}

export function ScopeLinksAndBridgesSection({
  open,
  scopes,
  activeScope,
  createdBridgeSecret,
  setCreatedBridgeSecret,
  onChanged,
}: ScopeLinksAndBridgesSectionProps) {
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const openInspector = useUIStore((s) => s.openInspector);
  const closeSettings = useUIStore((s) => s.closeSettings);
  const tierLabels: Record<ScopeTier, string> = {
    SHARED: t("settings.links.tierShared"),
    SCOPED: t("settings.links.tierScoped"),
    FEDERATED: t("settings.links.tierFederated"),
  };

  const [existingLinks, setExistingLinks] = useState<
    Array<{ source_scope_id: string; target_scope_id: string; tier: ScopeTier }>
  >([]);
  const [linkTargetScope, setLinkTargetScope] = useState("");
  const [linkTier, setLinkTier] = useState<ScopeTier>("SCOPED");
  const [bridges, setBridges] = useState<
    Array<{
      bridge_id: string;
      contract_task_id: string;
      peer_endpoint_url: string | null;
      status: string;
      created_at: string | null;
    }>
  >([]);
  const [bridgeTitle, setBridgeTitle] = useState("");
  const [bridgeDeliverable, setBridgeDeliverable] = useState("");
  const [bridgeDueLocal, setBridgeDueLocal] = useState("");
  const [bridgePeerUrl, setBridgePeerUrl] = useState("");
  const [confirmDeleteLinkPeer, setConfirmDeleteLinkPeer] = useState<string | null>(null);
  const [deletingLinkPeer, setDeletingLinkPeer] = useState<string | null>(null);
  const [confirmRevokeBridgeId, setConfirmRevokeBridgeId] = useState<string | null>(null);
  const [revokingBridgeId, setRevokingBridgeId] = useState<string | null>(null);
  const activeScopeIdRef = useRef(activeScope.scope_id);
  activeScopeIdRef.current = activeScope.scope_id;
  const teamScopes = scopes.filter((s) => s.effective_tier !== "PERSONAL");

  const refreshScopeLinks = async (scopeId: string) => {
    if (typeof api.listScopeLinks !== "function") return;
    try {
      const res = await api.listScopeLinks(scopeId);
      if (activeScopeIdRef.current === scopeId && res && Array.isArray(res.items)) {
        setExistingLinks(res.items);
      }
    } catch {
      if (activeScopeIdRef.current === scopeId) setExistingLinks([]);
    }
  };

  useEffect(() => {
    setLinkTargetScope("");
  }, [activeScope.scope_id]);

  useEffect(() => {
    if (!open || activeScope.effective_tier === "PERSONAL") {
      setBridges([]);
      return;
    }
    if (typeof api.listBridges !== "function") {
      setBridges([]);
      return;
    }
    let cancelled = false;
    Promise.resolve(api.listBridges(activeScope.scope_id))
      .then((res) => {
        if (!cancelled && res && Array.isArray(res.items)) {
          setBridges(res.items);
        }
      })
      .catch(() => {
        if (!cancelled) setBridges([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeScope.scope_id, activeScope.effective_tier]);

  useEffect(() => {
    if (!open || activeScope.effective_tier === "PERSONAL") {
      setExistingLinks([]);
      return;
    }
    if (typeof api.listScopeLinks !== "function") {
      setExistingLinks([]);
      return;
    }
    let cancelled = false;
    Promise.resolve(api.listScopeLinks(activeScope.scope_id))
      .then((res) => {
        if (!cancelled && res && Array.isArray(res.items)) {
          setExistingLinks(res.items);
        }
      })
      .catch(() => {
        if (!cancelled) setExistingLinks([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeScope.scope_id, activeScope.effective_tier, scopes.length]);

  return (
    <>
      {teamScopes.length > 1 && (
        <div className="border-t border-[#E2E8F0] pt-4">
          <div className="mb-2 font-semibold text-[#0F172A]">{t("settings.links.heading")}</div>
          {existingLinks.length > 0 && (
            <div className="mb-2.5 flex flex-wrap gap-1.5">
              {existingLinks.map((lk) => {
                const peerId =
                  lk.source_scope_id === activeScope.scope_id
                    ? lk.target_scope_id
                    : lk.source_scope_id;
                const peerName = scopes.find((s) => s.scope_id === peerId)?.name || peerId;
                return (
                  <span
                    key={`${lk.source_scope_id}-${lk.target_scope_id}`}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-0.5 text-[11px] text-[#0F172A]"
                  >
                    <span>{peerName}</span>
                    <span className="text-[#64748B]">
                      · {tierLabels[lk.tier] || lk.tier}
                    </span>
                    <InlineConfirm
                      confirming={confirmDeleteLinkPeer === peerId}
                      onConfirmingChange={(openConfirm) =>
                        setConfirmDeleteLinkPeer(openConfirm ? peerId : null)
                      }
                      busy={deletingLinkPeer === peerId}
                      onConfirm={async () => {
                        const scopeId = activeScope.scope_id;
                        setDeletingLinkPeer(peerId);
                        try {
                          await api.deleteScopeLink(scopeId, peerId);
                          await refreshScopeLinks(scopeId);
                          pushToast({ message: t("settings.links.deleted"), tone: "info" });
                          onChanged();
                        } catch (err) {
                          pushToast({
                            message: formatFriendlyError(err, t("settings.links.deleteFailed")),
                            tone: "warn",
                          });
                          return false;
                        } finally {
                          setDeletingLinkPeer(null);
                        }
                      }}
                      triggerLabel="×"
                      triggerAriaLabel={t("settings.links.deleteAria", { name: peerName })}
                      confirmLabel={t("common.action.confirm")}
                      cancelLabel={t("common.action.cancel")}
                      triggerClassName="ml-0.5 text-[#94A3B8] hover:text-[#DC2626]"
                      confirmClassName="rounded bg-[#DC2626] px-1.5 py-0.5 text-[10px] text-white"
                      cancelClassName="text-[10px] text-[#64748B] hover:text-[#0F172A]"
                      confirmWrapperClassName="inline-flex items-center gap-1"
                    />
                  </span>
                );
              })}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[#64748B]">{t("settings.links.targetLabel")}</span>
            <CueSelect
              ariaLabel={t("settings.links.targetAria")}
              size="sm"
              value={linkTargetScope}
              onValueChange={setLinkTargetScope}
              placeholder={t("settings.links.targetPlaceholder")}
              options={teamScopes
                .filter((s) => s.scope_id !== activeScope.scope_id)
                .map((s) => ({
                  value: s.scope_id,
                  label: s.name,
                  dotColor: s.accent_color || "#0E7490",
                }))}
            />
            <CueSelect
              ariaLabel={t("settings.links.visibilityAria")}
              size="sm"
              value={linkTier}
              onValueChange={setLinkTier}
              options={[
                { value: "SHARED", label: t("settings.links.tierShared") },
                { value: "SCOPED", label: t("settings.links.tierScoped") },
                { value: "FEDERATED", label: t("settings.links.tierFederated") },
              ]}
            />
            <button
              type="button"
              disabled={!linkTargetScope}
              onClick={async () => {
                const scopeId = activeScope.scope_id;
                try {
                  await api.setScopeLink(scopeId, linkTargetScope, linkTier);
                  await refreshScopeLinks(scopeId);
                  pushToast({ message: t("settings.links.saved"), tone: "success" });
                  onChanged();
                } catch (err) {
                  pushToast({
                    message: formatFriendlyError(err, t("settings.links.saveFailed")),
                    tone: "warn",
                  });
                }
              }}
              className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 font-medium hover:border-[#0E7490]"
            >
              {t("settings.links.saveRule")}
            </button>
          </div>
        </div>
      )}

      <div className="border-t border-[#E2E8F0] pt-4">
        <div className="mb-2 font-semibold text-[#0F172A]">{t("settings.links.bridgesHeading")}</div>
        {bridges.length > 0 && (
          <div className="mb-2.5 flex flex-col gap-1.5">
            {bridges.map((b) => (
              <div
                key={b.bridge_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-[11px]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono-num truncate text-[#0F172A]">{b.bridge_id}</span>
                    {b.contract_task_id && (
                      <button
                        type="button"
                        onClick={() => {
                          closeSettings();
                          openInspector(b.contract_task_id);
                        }}
                        title={t("settings.links.bridgeOpenTask", { id: b.contract_task_id })}
                        className="font-mono-num truncate text-[10px] text-[#0E7490] hover:underline"
                      >
                        {b.contract_task_id}
                      </button>
                    )}
                  </div>
                  {b.peer_endpoint_url && (
                    <div className="font-mono-num truncate text-[10px] text-[#64748B]">
                      {b.peer_endpoint_url}
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#475569]">
                    {b.status}
                  </span>
                  {b.status.toLowerCase() !== "revoked" && (
                    <InlineConfirm
                      confirming={confirmRevokeBridgeId === b.bridge_id}
                      onConfirmingChange={(openConfirm) =>
                        setConfirmRevokeBridgeId(openConfirm ? b.bridge_id : null)
                      }
                      busy={revokingBridgeId === b.bridge_id}
                      onConfirm={async () => {
                        const reqScopeId = activeScope.scope_id;
                        setRevokingBridgeId(b.bridge_id);
                        try {
                          await api.revokeBridge(reqScopeId, b.bridge_id);
                          if (typeof api.listBridges === "function") {
                            const r = await api.listBridges(reqScopeId);
                            if (activeScopeIdRef.current === reqScopeId && r && Array.isArray(r.items)) {
                              setBridges(r.items);
                            }
                          }
                          pushToast({ message: t("settings.links.bridgeRevoked"), tone: "info" });
                          onChanged();
                        } catch (err) {
                          pushToast({
                            message: formatFriendlyError(err, t("settings.links.bridgeRevokeFailed")),
                            tone: "warn",
                          });
                          return false;
                        } finally {
                          setRevokingBridgeId(null);
                        }
                      }}
                      triggerLabel={t("common.action.revoke")}
                      confirmLabel={t("common.action.confirm")}
                      cancelLabel={t("common.action.cancel")}
                      triggerClassName="text-[10px] text-[#DC2626] hover:underline"
                      confirmClassName="rounded bg-[#DC2626] px-1.5 py-0.5 text-[10px] text-white"
                      cancelClassName="text-[10px] text-[#64748B] hover:text-[#0F172A]"
                      confirmWrapperClassName="inline-flex items-center gap-1"
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="flex flex-col gap-2">
          <div className="flex gap-2">
            <input
              type="text"
              maxLength={MAX_TITLE_VISUAL_UNITS}
              value={bridgeTitle}
              onChange={(e) => setBridgeTitle(e.target.value)}
              placeholder={t("settings.links.bridgePlaceholder")}
              className="cue-field flex-1 rounded-lg px-2.5 py-1.5"
            />
            <button
              type="button"
              disabled={!bridgeTitle.trim()}
              onClick={async () => {
                const title = bridgeTitle.trim();
                if (title.length > 30 || visualWidth(title) > MAX_TITLE_VISUAL_UNITS) {
                  pushToast({ message: t("settings.links.errBridgeLen"), tone: "warn" });
                  return;
                }
                const cleanUrl = bridgePeerUrl.trim();
                if (cleanUrl) {
                  const urlErr = validateHttpUrlInput(cleanUrl, "URL");
                  if (urlErr) {
                    pushToast({ message: urlErr, tone: "warn" });
                    return;
                  }
                }
                const cleanDeliv = bridgeDeliverable.trim();
                if (cleanDeliv.length > 500) {
                  pushToast({
                    message: t("common.validate.deliverableTooLong", { maxChars: 500 }),
                    tone: "warn",
                  });
                  return;
                }
                try {
                  const reqScopeId = activeScope.scope_id;
                  const res = await api.createBridge(reqScopeId, {
                    contract_title: title,
                    deliverable: cleanDeliv || null,
                    due_at: bridgeDueLocal ? fromDatetimeLocalValue(bridgeDueLocal) : null,
                    peer_endpoint_url: cleanUrl || null,
                  });
                  if (activeScopeIdRef.current === reqScopeId) {
                    setCreatedBridgeSecret(
                      t("settings.links.bridgeSecretFmt", {
                        id: res.bridge.bridge_id,
                        token: res.bridge_token,
                      })
                    );
                    setBridgeTitle("");
                    setBridgeDeliverable("");
                    setBridgeDueLocal("");
                    setBridgePeerUrl("");
                  }
                  if (typeof api.listBridges === "function") {
                    api
                      .listBridges(reqScopeId)
                      .then((r) => {
                        if (activeScopeIdRef.current === reqScopeId && r && Array.isArray(r.items)) {
                          setBridges(r.items);
                        }
                      })
                      .catch(() => {});
                  }
                  onChanged();
                  pushToast({ message: t("settings.links.bridgeCreated"), tone: "success" });
                } catch (err) {
                  pushToast({
                    message: formatFriendlyError(err, t("settings.links.bridgeFailed")),
                    tone: "warn",
                  });
                }
              }}
              className="rounded-lg border border-[#E2E8F0] px-3 py-1.5 font-medium hover:border-[#0E7490]"
            >
              {t("settings.links.createBridge")}
            </button>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <input
              type="text"
              maxLength={500}
              value={bridgeDeliverable}
              onChange={(e) => setBridgeDeliverable(e.target.value)}
              placeholder={t("settings.links.bridgeDeliverablePlaceholder")}
              className="cue-field rounded-lg px-2.5 py-1.5 text-[11px]"
            />
            <input
              type="datetime-local"
              value={bridgeDueLocal}
              onChange={(e) => setBridgeDueLocal(e.target.value)}
              className="cue-field font-mono-num rounded-lg px-2.5 py-1.5 text-[11px]"
            />
            <input
              type="url"
              maxLength={2048}
              value={bridgePeerUrl}
              onChange={(e) => setBridgePeerUrl(e.target.value)}
              placeholder="https://peer.example.com/hook"
              className="cue-field font-mono-num rounded-lg px-2.5 py-1.5 text-[11px]"
            />
          </div>
        </div>
        {createdBridgeSecret && (
          <div className="mt-2 rounded-lg bg-[#ECFDF5] px-3 py-2 font-mono-num text-[11px] text-[#047857]">
            {t("settings.links.saveOnce", { secret: createdBridgeSecret })}
          </div>
        )}
      </div>
    </>
  );
}
