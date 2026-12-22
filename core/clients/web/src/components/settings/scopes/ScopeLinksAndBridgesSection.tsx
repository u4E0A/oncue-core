import { useEffect, useState } from "react";
import { useT } from "../../../i18n";
import { api, formatFriendlyError } from "../../../lib/api";
import type { Scope, ScopeTier } from "../../../lib/types";
import { useUIStore } from "../../../store/uiStore";
import { CueSelect } from "../../ui/CueSelect";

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
  const [bridgeTitle, setBridgeTitle] = useState("");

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
      {scopes.length > 1 && (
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
                    className="inline-flex items-center gap-1 rounded-full border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-0.5 text-[11px] text-[#0F172A]"
                  >
                    <span>{peerName}</span>
                    <span className="text-[#64748B]">
                      · {tierLabels[lk.tier] || lk.tier}
                    </span>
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
              options={scopes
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
                try {
                  await api.setScopeLink(activeScope.scope_id, linkTargetScope, linkTier);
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
        <div className="flex gap-2">
          <input
            type="text"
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
              if (title.length > 80) {
                pushToast({ message: t("settings.links.errBridgeLen"), tone: "warn" });
                return;
              }
              try {
                const res = await api.createBridge(activeScope.scope_id, {
                  contract_title: title,
                });
                setCreatedBridgeSecret(
                  t("settings.links.bridgeSecretFmt", {
                    id: res.bridge.bridge_id,
                    token: res.bridge_token,
                  })
                );
                setBridgeTitle("");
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
        {createdBridgeSecret && (
          <div className="mt-2 rounded-lg bg-[#ECFDF5] px-3 py-2 font-mono-num text-[11px] text-[#047857]">
            {t("settings.links.saveOnce", { secret: createdBridgeSecret })}
          </div>
        )}
      </div>
    </>
  );
}
