import { useEffect, useState } from "react";
import { Copy, Link2, Search, UserPlus } from "lucide-react";
import { api, ApiProblemError } from "../../lib/api";
import type { DirectoryUser, Scope, ScopeMember, ScopeTier } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { CueSelect } from "../ui/CueSelect";

interface ScopesTabProps {
  open: boolean;
  scopes: Scope[];
  membersByScope: Record<string, ScopeMember[]>;
  publicBaseUrl: string;
  onCopyText: (txt: string, label: string) => Promise<void>;
  onChanged: () => void;
}

export function ScopesTab({
  open,
  scopes,
  membersByScope,
  publicBaseUrl,
  onCopyText,
  onChanged,
}: ScopesTabProps) {
  const pushToast = useUIStore((s) => s.pushToast);

  const [selectedScopeId, setSelectedScopeId] = useState(
    scopes.find((s) => s.effective_tier !== "PERSONAL")?.scope_id || scopes[0]?.scope_id || ""
  );
  const [memberSearchQ, setMemberSearchQ] = useState("");
  const [memberSearchResults, setMemberSearchResults] = useState<DirectoryUser[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [addingUsername, setAddingUsername] = useState<string | null>(null);
  const [claimShadowId, setClaimShadowId] = useState("");
  const [shadowName, setShadowName] = useState("");
  const [shadowAliases, setShadowAliases] = useState("");
  const [generatedInvite, setGeneratedInvite] = useState<string | null>(null);
  const [linkTargetScope, setLinkTargetScope] = useState("");
  const [linkTier, setLinkTier] = useState<ScopeTier>("SCOPED");
  const [bridgeTitle, setBridgeTitle] = useState("");
  const [createdBridgeSecret, setCreatedBridgeSecret] = useState<string | null>(null);

  const activeScope = scopes.find((s) => s.scope_id === selectedScopeId) || scopes[0];
  const activeMembers = (activeScope && membersByScope[activeScope.scope_id]) || [];

  useEffect(() => {
    if (!open || !activeScope) return;
    const q = memberSearchQ.trim();
    if (!q) {
      setMemberSearchResults([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      setSearchingUsers(true);
      try {
        const res = await api.searchUsers(q, activeScope.scope_id);
        setMemberSearchResults(res.items);
      } catch {
        setMemberSearchResults([]);
      } finally {
        setSearchingUsers(false);
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [open, memberSearchQ, activeScope?.scope_id]);

  if (!activeScope) return null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-2">
        <CueSelect
          ariaLabel="选择管理的工作区"
          variant="subtle"
          value={activeScope.scope_id}
          onValueChange={(val) => {
            setSelectedScopeId(val);
            setGeneratedInvite(null);
            setCreatedBridgeSecret(null);
          }}
          options={scopes.map((s) => ({
            value: s.scope_id,
            label: s.effective_tier === "PERSONAL" ? "个人私有空间" : s.name,
            dotColor: s.accent_color || "#0E7490",
          }))}
          className="min-w-[180px]"
        />
        <button
          type="button"
          onClick={async () => {
            const inv = await api.createInvite(activeScope.scope_id);
            const link = `${publicBaseUrl}/?invite=${inv.invite_code}`;
            setGeneratedInvite(link);
          }}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white"
        >
          <Link2 className="h-3.5 w-3.5" />
          生成成员邀请链接
        </button>
      </div>

      {generatedInvite && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-[#A5F3FC] bg-[#ECFEFF]/75 px-3 py-2">
          <span className="truncate font-mono-num text-[11px] text-[#0E7490]">
            {generatedInvite}
          </span>
          <button
            type="button"
            onClick={() => void onCopyText(generatedInvite, "邀请链接")}
            className="inline-flex shrink-0 items-center gap-1 rounded bg-white px-2 py-1 text-[11px] font-medium text-[#0F172A]"
          >
            <Copy className="h-3 w-3" />
            复制
          </button>
        </div>
      )}

      <div>
        <div className="mb-2 font-semibold text-[#0F172A]">
          成员名录（可搜索账号直接拉入，或先添加待认领席位）
        </div>
        <div className="flex flex-col gap-1.5">
          {activeMembers.map((m) => (
            <div
              key={m.user_id}
              className="flex items-center justify-between rounded-lg border border-[#E2E8F0] px-3 py-2"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-[#0F172A]">{m.display_name}</span>
                {m.username && (
                  <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 font-mono-num text-[10px] text-[#475569]">
                    @{m.username}
                  </span>
                )}
                {m.unique_aliases.length > 0 && (
                  <span className="text-[11px] text-[#64748B]">
                    别名：{m.unique_aliases.join("、")}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] ${
                    m.status === "SHADOW"
                      ? "bg-[#FEF3C7] text-[#92400E]"
                      : "bg-[#ECFDF5] text-[#047857]"
                  }`}
                >
                  {m.status === "SHADOW" ? "待认领席位" : "已激活"}
                </span>
                {m.status === "SHADOW" && (
                  <button
                    type="button"
                    onClick={async () => {
                      const inv = await api.createInvite(activeScope.scope_id, m.user_id);
                      setGeneratedInvite(`${publicBaseUrl}/?invite=${inv.invite_code}`);
                    }}
                    className="text-[11px] text-[#0E7490] hover:underline"
                  >
                    生成专属认领链接
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        {activeScope.effective_tier !== "PERSONAL" && (
          <div className="mt-4 rounded-xl border border-[#E2E8F0] bg-[#F4F7FA] p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="font-semibold text-[#0F172A]">搜索已注册账号并直接拉入团队</span>
              {activeMembers.some((m) => m.status === "SHADOW") && (
                <CueSelect
                  ariaLabel="可选替换待认领席位"
                  size="sm"
                  value={claimShadowId}
                  onValueChange={setClaimShadowId}
                  options={[
                    { value: "", label: "直接作为新成员加入" },
                    ...activeMembers
                      .filter((m) => m.status === "SHADOW")
                      .map((sh) => ({
                        value: sh.user_id,
                        label: `接管待认领席位「${sh.display_name}」`,
                      })),
                  ]}
                  align="end"
                />
              )}
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8]" />
              <input
                type="text"
                value={memberSearchQ}
                onChange={(e) => setMemberSearchQ(e.target.value)}
                placeholder="输入 @账号ID、昵称或完整绑定邮箱搜索…"
                className="cue-field w-full rounded-lg py-1.5 pl-8 pr-3 text-xs"
              />
            </div>
            {memberSearchQ.trim() && (
              <div className="mt-2 flex flex-col gap-1.5">
                {searchingUsers ? (
                  <div className="py-2 text-center text-[11px] text-[#94A3B8]">检索中…</div>
                ) : memberSearchResults.length === 0 ? (
                  <div className="py-2 text-center text-[11px] text-[#94A3B8]">
                    未找到匹配的已注册账号
                  </div>
                ) : (
                  memberSearchResults.map((u) => (
                    <div
                      key={u.username}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-[#0F172A]">{u.display_name}</span>
                          <span className="font-mono-num text-[11px] text-[#0E7490]">
                            @{u.username}
                          </span>
                        </div>
                        {u.email_masked && (
                          <div className="font-mono-num text-[10px] text-[#64748B]">
                            {u.email_masked}
                          </div>
                        )}
                      </div>
                      {u.already_in_scope ? (
                        <span className="rounded bg-[#ECFDF5] px-2 py-0.5 text-[10px] font-medium text-[#047857]">
                          已在团队
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={addingUsername === u.username}
                          onClick={async () => {
                            setAddingUsername(u.username);
                            try {
                              const res = await api.addRegisteredMember(activeScope.scope_id, {
                                target_username: u.username,
                                claim_shadow_user_id: claimShadowId || null,
                              });
                              pushToast({
                                message:
                                  res.reclaimed_tasks > 0
                                    ? `已将「${u.display_name}」拉入团队并接管 ${res.reclaimed_tasks} 项任务`
                                    : `已将「${u.display_name}」拉入团队`,
                                tone: "success",
                              });
                              setMemberSearchQ("");
                              setMemberSearchResults([]);
                              setClaimShadowId("");
                              onChanged();
                            } catch (err) {
                              const msg = err instanceof ApiProblemError ? err.detail : "拉入失败";
                              pushToast({ message: msg, tone: "warn" });
                            } finally {
                              setAddingUsername(null);
                            }
                          }}
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#0E7490] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#155E75] disabled:opacity-50"
                        >
                          <UserPlus className="h-3 w-3" />
                          拉入团队
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}

        <div className="mt-2.5 flex flex-wrap gap-2">
          <input
            type="text"
            value={shadowName}
            onChange={(e) => setShadowName(e.target.value)}
            placeholder="新成员名称"
            className="cue-field min-w-[120px] flex-1 rounded-lg px-2.5 py-1.5"
          />
          <input
            type="text"
            value={shadowAliases}
            onChange={(e) => setShadowAliases(e.target.value)}
            placeholder="别名（逗号分隔，选填）"
            className="cue-field min-w-[140px] flex-1 rounded-lg px-2.5 py-1.5"
          />
          <button
            type="button"
            disabled={!shadowName.trim()}
            onClick={async () => {
              await api.addShadowMember(activeScope.scope_id, {
                display_name: shadowName.trim(),
                unique_aliases: shadowAliases
                  .split(/[,，]/)
                  .map((x) => x.trim())
                  .filter(Boolean),
              });
              setShadowName("");
              setShadowAliases("");
              pushToast({ message: "已添加待认领成员", tone: "success" });
              onChanged();
            }}
            className="rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white disabled:opacity-40"
          >
            添加成员席位
          </button>
        </div>
      </div>

      {scopes.length > 1 && (
        <div className="border-t border-[#E2E8F0] pt-4">
          <div className="mb-2 font-semibold text-[#0F172A]">跨空间可见度分级（ScopeLink）</div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[#64748B]">对目标空间</span>
            <CueSelect
              ariaLabel="目标关联空间"
              size="sm"
              value={linkTargetScope}
              onValueChange={setLinkTargetScope}
              placeholder="选择空间…"
              options={scopes
                .filter((s) => s.scope_id !== activeScope.scope_id)
                .map((s) => ({
                  value: s.scope_id,
                  label: s.name,
                  dotColor: s.accent_color || "#0E7490",
                }))}
            />
            <CueSelect
              ariaLabel="隐私分级"
              size="sm"
              value={linkTier}
              onValueChange={setLinkTier}
              options={[
                { value: "SHARED", label: "共享详情（同级团队）" },
                { value: "SCOPED", label: "仅交换空闲窗口（隔离层）" },
                { value: "FEDERATED", label: "外部桥接（脱敏里程碑）" },
              ]}
            />
            <button
              type="button"
              disabled={!linkTargetScope}
              onClick={async () => {
                await api.setScopeLink(activeScope.scope_id, linkTargetScope, linkTier);
                pushToast({ message: "跨空间隐私规则已更新", tone: "success" });
                onChanged();
              }}
              className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 font-medium hover:border-[#0E7490]"
            >
              应用规则
            </button>
          </div>
        </div>
      )}

      <div className="border-t border-[#E2E8F0] pt-4">
        <div className="mb-2 font-semibold text-[#0F172A]">
          外部协作者契约桥接（Federation Bridge）
        </div>
        <div className="flex gap-2">
          <input
            type="text"
            value={bridgeTitle}
            onChange={(e) => setBridgeTitle(e.target.value)}
            placeholder="例如：外包设计团队 - 视觉终稿交付桥接"
            className="cue-field flex-1 rounded-lg px-2.5 py-1.5"
          />
          <button
            type="button"
            disabled={!bridgeTitle.trim()}
            onClick={async () => {
              const res = await api.createBridge(activeScope.scope_id, {
                contract_title: bridgeTitle.trim(),
              });
              setCreatedBridgeSecret(
                `Bridge ID: ${res.bridge.bridge_id} | Token: ${res.bridge_token}`
              );
              setBridgeTitle("");
            }}
            className="rounded-lg border border-[#E2E8F0] px-3 py-1.5 font-medium hover:border-[#0E7490]"
          >
            签发外部桥接令牌
          </button>
        </div>
        {createdBridgeSecret && (
          <div className="mt-2 rounded-lg bg-[#ECFDF5] px-3 py-2 font-mono-num text-[11px] text-[#047857]">
            请立即保存（仅展示一次）：{createdBridgeSecret}
          </div>
        )}
      </div>
    </div>
  );
}
