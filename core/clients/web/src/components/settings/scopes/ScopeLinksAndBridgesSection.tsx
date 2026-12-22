import { useEffect, useState } from "react";
import { api, formatFriendlyError } from "../../../lib/api";
import type { Scope, ScopeTier } from "../../../lib/types";
import { useUIStore } from "../../../store/uiStore";
import { CueSelect } from "../../ui/CueSelect";

const LINK_TIER_LABELS: Record<ScopeTier, string> = {
  SHARED: "共享日程详情",
  SCOPED: "仅忙闲（隐藏详情）",
  FEDERATED: "仅同步关键节点",
};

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
  const pushToast = useUIStore((s) => s.pushToast);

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
          <div className="mb-2 font-semibold text-[#0F172A]">跨工作区可见范围</div>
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
                      · {LINK_TIER_LABELS[lk.tier] || lk.tier}
                    </span>
                  </span>
                );
              })}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[#64748B]">对目标工作区</span>
            <CueSelect
              ariaLabel="目标工作区"
              size="sm"
              value={linkTargetScope}
              onValueChange={setLinkTargetScope}
              placeholder="选择工作区…"
              options={scopes
                .filter((s) => s.scope_id !== activeScope.scope_id)
                .map((s) => ({
                  value: s.scope_id,
                  label: s.name,
                  dotColor: s.accent_color || "#0E7490",
                }))}
            />
            <CueSelect
              ariaLabel="可见范围"
              size="sm"
              value={linkTier}
              onValueChange={setLinkTier}
              options={[
                { value: "SHARED", label: "共享日程详情" },
                { value: "SCOPED", label: "仅忙闲（隐藏详情）" },
                { value: "FEDERATED", label: "仅同步关键节点" },
              ]}
            />
            <button
              type="button"
              disabled={!linkTargetScope}
              onClick={async () => {
                try {
                  await api.setScopeLink(activeScope.scope_id, linkTargetScope, linkTier);
                  pushToast({ message: "跨工作区共享规则已更新", tone: "success" });
                  onChanged();
                } catch (err) {
                  pushToast({
                    message: formatFriendlyError(err, "更新跨工作区共享规则失败"),
                    tone: "warn",
                  });
                }
              }}
              className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 font-medium hover:border-[#0E7490]"
            >
              保存规则
            </button>
          </div>
        </div>
      )}

      <div className="border-t border-[#E2E8F0] pt-4">
        <div className="mb-2 font-semibold text-[#0F172A]">外部协作链接</div>
        <div className="flex gap-2">
          <input
            type="text"
            value={bridgeTitle}
            onChange={(e) => setBridgeTitle(e.target.value)}
            placeholder="例如：设计外包协作 - 视觉终稿交付"
            className="cue-field flex-1 rounded-lg px-2.5 py-1.5"
          />
          <button
            type="button"
            disabled={!bridgeTitle.trim()}
            onClick={async () => {
              const title = bridgeTitle.trim();
              if (title.length > 80) {
                pushToast({ message: "协作名称不能超过 80 个字", tone: "warn" });
                return;
              }
              try {
                const res = await api.createBridge(activeScope.scope_id, {
                  contract_title: title,
                });
                setCreatedBridgeSecret(
                  `凭证编号: ${res.bridge.bridge_id} | 密钥: ${res.bridge_token}`
                );
                setBridgeTitle("");
                pushToast({ message: "外部协作凭证已生成", tone: "success" });
              } catch (err) {
                pushToast({
                  message: formatFriendlyError(err, "生成协作凭证失败"),
                  tone: "warn",
                });
              }
            }}
            className="rounded-lg border border-[#E2E8F0] px-3 py-1.5 font-medium hover:border-[#0E7490]"
          >
            生成协作凭证
          </button>
        </div>
        {createdBridgeSecret && (
          <div className="mt-2 rounded-lg bg-[#ECFDF5] px-3 py-2 font-mono-num text-[11px] text-[#047857]">
            请立即保存（仅展示一次）：{createdBridgeSecret}
          </div>
        )}
      </div>
    </>
  );
}
