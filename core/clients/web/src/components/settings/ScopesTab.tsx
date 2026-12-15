import { useEffect, useState } from "react";
import { Copy, Link2, Search, Shield, UserPlus } from "lucide-react";
import { api, formatFriendlyError } from "../../lib/api";
import type {
  DirectoryUser,
  Scope,
  ScopeGovernanceMode,
  ScopeMember,
  ScopeRole,
  ScopeTier,
} from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { CueSegmented } from "../ui/CueSegmented";
import { CueSelect } from "../ui/CueSelect";

interface ScopesTabProps {
  open: boolean;
  scopes: Scope[];
  membersByScope: Record<string, ScopeMember[]>;
  currentUserId?: string;
  publicBaseUrl: string;
  onCopyText: (txt: string, label: string) => Promise<void>;
  onChanged: () => void;
}

const ROLE_LABELS: Record<ScopeRole, string> = {
  OWNER: "所有者 (OWNER)",
  ADMIN: "负责人 (ADMIN)",
  MEMBER: "成员 (MEMBER)",
};

const LINK_TIER_LABELS: Record<ScopeTier, string> = {
  SHARED: "共享日程详情",
  SCOPED: "仅忙闲（隐藏详情）",
  FEDERATED: "仅同步关键节点",
};

export function ScopesTab({
  open,
  scopes,
  membersByScope,
  currentUserId,
  publicBaseUrl,
  onCopyText,
  onChanged,
}: ScopesTabProps) {
  const pushToast = useUIStore((s) => s.pushToast);

  const [selectedScopeId, setSelectedScopeId] = useState(
    scopes.find((s) => s.effective_tier !== "PERSONAL")?.scope_id || scopes[0]?.scope_id || ""
  );
  const [renameDraft, setRenameDraft] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [confirmRemoveUid, setConfirmRemoveUid] = useState<string | null>(null);
  const [removingUid, setRemovingUid] = useState<string | null>(null);
  const [confirmLeaveSelf, setConfirmLeaveSelf] = useState(false);
  const [existingLinks, setExistingLinks] = useState<
    Array<{ source_scope_id: string; target_scope_id: string; tier: ScopeTier }>
  >([]);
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
  const [savingGov, setSavingGov] = useState(false);
  const [updatingRoleUid, setUpdatingRoleUid] = useState<string | null>(null);

  const activeScope = scopes.find((s) => s.scope_id === selectedScopeId) || scopes[0];
  const activeMembers = (activeScope && membersByScope[activeScope.scope_id]) || [];
  const actorMember = currentUserId
    ? activeMembers.find((m) => m.user_id === currentUserId)
    : undefined;
  const canManageGovernance =
    !currentUserId || actorMember?.role === "OWNER" || actorMember?.role === "ADMIN";
  const ownerCount = activeMembers.filter((m) => m.role === "OWNER").length;
  const canLeaveSelf =
    Boolean(currentUserId) &&
    Boolean(actorMember) &&
    activeScope?.effective_tier !== "PERSONAL" &&
    !(actorMember?.role === "OWNER" && ownerCount <= 1);

  useEffect(() => {
    if (!activeScope) return;
    setRenameDraft(activeScope.name);
    setConfirmRemoveUid(null);
    setConfirmLeaveSelf(false);
  }, [activeScope?.scope_id, activeScope?.name]);

  useEffect(() => {
    if (!open || !activeScope || activeScope.effective_tier === "PERSONAL") {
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
  }, [open, activeScope?.scope_id, activeScope?.effective_tier, scopes.length]);
  const governance = activeScope?.governance || {
    mode: "FLAT" as ScopeGovernanceMode,
    allow_subordinate_direct_decline: true,
    allow_member_assign_others: true,
    allow_subordinate_cancel_superior_task: true,
  };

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
            label: s.effective_tier === "PERSONAL" ? "个人空间" : s.name,
            dotColor: s.accent_color || "#0E7490",
          }))}
          className="min-w-[180px]"
        />
        {activeScope.effective_tier !== "PERSONAL" && (
          <button
            type="button"
            onClick={async () => {
              try {
                const inv = await api.createInvite(activeScope.scope_id);
                const link = `${publicBaseUrl}/?invite=${inv.invite_code}`;
                setGeneratedInvite(link);
                pushToast({ message: "已生成成员邀请链接", tone: "success" });
              } catch (err) {
                pushToast({
                  message: formatFriendlyError(err, "生成邀请链接失败"),
                  tone: "warn",
                });
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white"
          >
            <Link2 className="h-3.5 w-3.5" />
            生成成员邀请链接
          </button>
        )}
      </div>

      {activeScope.effective_tier === "PERSONAL" ? (
        <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4 text-xs text-[#475569]">
          <div className="font-semibold text-[#0F172A]">个人空间</div>
          <p className="mt-1.5 leading-relaxed">
            个人空间仅对你本人可见，团队成员与第三方自动化令牌均无法访问其中的任务细节。如需与同事协作或跨组共享忙闲，请切换至对应的团队工作区。
          </p>
        </div>
      ) : (
        <>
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

      {canManageGovernance && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
          <span className="text-[11px] font-medium text-[#475569]">工作区名称</span>
          <input
            type="text"
            aria-label="工作区名称"
            value={renameDraft}
            maxLength={40}
            onChange={(e) => setRenameDraft(e.target.value)}
            className="cue-field min-w-[160px] flex-1 rounded-lg px-2.5 py-1 text-xs"
          />
          <button
            type="button"
            disabled={savingName || !renameDraft.trim() || renameDraft.trim() === activeScope.name}
            onClick={async () => {
              const cleanName = renameDraft.trim();
              if (!cleanName) return;
              setSavingName(true);
              try {
                await api.updateScope(activeScope.scope_id, { name: cleanName });
                pushToast({ message: `工作区已重命名为「${cleanName}」`, tone: "success" });
                onChanged();
              } catch (err) {
                pushToast({
                  message: formatFriendlyError(err, "重命名工作区失败"),
                  tone: "warn",
                });
              } finally {
                setSavingName(false);
              }
            }}
            className="rounded-lg bg-[#0F172A] px-3 py-1 text-xs font-medium text-white disabled:opacity-45"
          >
            {savingName ? "保存中…" : "保存名称"}
          </button>
          {canLeaveSelf && (
            confirmLeaveSelf ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={removingUid === currentUserId}
                  onClick={async () => {
                    if (!currentUserId) return;
                    setRemovingUid(currentUserId);
                    try {
                      await api.removeScopeMember(activeScope.scope_id, currentUserId);
                      setConfirmLeaveSelf(false);
                      pushToast({ message: `已退出「${activeScope.name}」`, tone: "info" });
                      onChanged();
                    } catch (err) {
                      pushToast({
                        message: formatFriendlyError(err, "退出工作区失败"),
                        tone: "warn",
                      });
                    } finally {
                      setRemovingUid(null);
                    }
                  }}
                  className="rounded-lg bg-[#DC2626] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#B91C1C]"
                >
                  确认退出
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmLeaveSelf(false)}
                  className="text-[11px] text-[#64748B] hover:text-[#0F172A]"
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmLeaveSelf(true)}
                className="rounded-lg border border-[#FECACA] px-2.5 py-1 text-[11px] text-[#DC2626] hover:bg-[#FEF2F2]"
              >
                退出工作区
              </button>
            )
          )}
        </div>
      )}

      {!canManageGovernance && canLeaveSelf && (
        <div className="flex items-center justify-end">
          {confirmLeaveSelf ? (
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-[#64748B]">确定退出「{activeScope.name}」？</span>
              <button
                type="button"
                disabled={removingUid === currentUserId}
                onClick={async () => {
                  if (!currentUserId) return;
                  setRemovingUid(currentUserId);
                  try {
                    await api.removeScopeMember(activeScope.scope_id, currentUserId);
                    setConfirmLeaveSelf(false);
                    pushToast({ message: `已退出「${activeScope.name}」`, tone: "info" });
                    onChanged();
                  } catch (err) {
                    pushToast({
                      message: formatFriendlyError(err, "退出工作区失败"),
                      tone: "warn",
                    });
                  } finally {
                    setRemovingUid(null);
                  }
                }}
                className="rounded-lg bg-[#DC2626] px-2.5 py-1 text-[11px] font-medium text-white"
              >
                确认退出
              </button>
              <button
                type="button"
                onClick={() => setConfirmLeaveSelf(false)}
                className="text-[11px] text-[#64748B]"
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmLeaveSelf(true)}
              className="rounded-lg border border-[#FECACA] px-2.5 py-1 text-[11px] text-[#DC2626] hover:bg-[#FEF2F2]"
            >
              退出工作区
            </button>
          )}
        </div>
      )}

      <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-[#0F172A]">
              <Shield className="h-4 w-4 text-[#0E7490]" />
              <span>成员权限设置</span>
            </div>
            {!canManageGovernance && (
              <span className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[10px] text-[#64748B]">
                仅所有者 / 负责人可调整
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#475569]">协作结构模式</span>
            <CueSegmented<ScopeGovernanceMode>
              ariaLabel="团队协作结构模式"
              size="sm"
              disabled={!canManageGovernance || savingGov}
              value={governance.mode}
              onValueChange={async (mode) => {
                setSavingGov(true);
                try {
                  await api.updateScope(activeScope.scope_id, { governance_mode: mode });
                  pushToast({
                    message:
                      mode === "HIERARCHICAL"
                        ? "已切换为「上下级权责」默认策略"
                        : "已切换为「平级协作」默认策略",
                    tone: "success",
                  });
                  onChanged();
                } catch (err) {
                  const msg = formatFriendlyError(err, "更新权限模式失败");
                  pushToast({ message: msg, tone: "warn" });
                } finally {
                  setSavingGov(false);
                }
              }}
              options={[
                { value: "FLAT", label: "平级协作" },
                { value: "HIERARCHICAL", label: "上下级权责" },
              ]}
            />
          </div>

          <div className="mt-3 flex flex-col gap-2 border-t border-[#E2E8F0] pt-2.5">
            {(
              [
                {
                  key: "allow_subordinate_direct_decline" as const,
                  label: "允许成员直接拒绝上级指派的任务",
                  hint: "关闭后，成员不可直接拒绝，可通过「协商」说明原因或替代方案",
                  checked: governance.allow_subordinate_direct_decline,
                },
                {
                  key: "allow_member_assign_others" as const,
                  label: "允许普通成员将任务委派或转派给他人",
                  hint: "关闭后，普通成员仅可处理自己的任务，跨人指派需由管理员或所有者发起",
                  checked: governance.allow_member_assign_others,
                },
                {
                  key: "allow_subordinate_cancel_superior_task" as const,
                  label: "允许成员直接取消上级发起的任务",
                  hint: "关闭后，仅任务发起人或管理员可取消，负责人可通过协商建议取消",
                  checked: governance.allow_subordinate_cancel_superior_task,
                },
              ] as const
            ).map((sw) => (
              <div key={sw.key} className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[#0F172A]">{sw.label}</div>
                  <div className="text-[11px] text-[#64748B]">{sw.hint}</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={sw.checked}
                  aria-label={sw.label}
                  disabled={!canManageGovernance || savingGov}
                  onClick={async () => {
                    setSavingGov(true);
                    try {
                      await api.updateScope(activeScope.scope_id, { [sw.key]: !sw.checked });
                      pushToast({ message: "权限细项开关已更新", tone: "success" });
                      onChanged();
                    } catch (err) {
                      pushToast({
                        message: formatFriendlyError(err, "更新权限失败"),
                        tone: "warn",
                      });
                    } finally {
                      setSavingGov(false);
                    }
                  }}
                  className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-45 ${
                    sw.checked ? "bg-[#0E7490]" : "bg-[#CBD5E1]"
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-2xs transition-transform ${
                      sw.checked ? "translate-x-4.5" : "translate-x-1"
                    }`}
                  />
                </button>
              </div>
            ))}
          </div>
        </div>

      <div>
        <div className="mb-2 font-semibold text-[#0F172A]">
          成员列表（可拉入已注册账号，或先添加待认领成员）
        </div>
        <div className="flex flex-col gap-1.5">
          {activeMembers.map((m) => {
            const ownerCount = activeMembers.filter((x) => x.role === "OWNER").length;
            const actorIsOwner = actorMember?.role === "OWNER" || !currentUserId;
            const actorIsAdmin = actorMember?.role === "ADMIN";
            const canEditRole =
              activeScope.effective_tier !== "PERSONAL" &&
              (actorIsOwner
                ? !(m.role === "OWNER" && ownerCount <= 1)
                : actorIsAdmin && m.role === "MEMBER");
            const roleOptions: Array<{ value: ScopeRole; label: string }> = actorIsOwner
              ? [
                  { value: "OWNER", label: "所有者" },
                  { value: "ADMIN", label: "负责人" },
                  { value: "MEMBER", label: "成员" },
                ]
              : [
                  { value: "ADMIN", label: "负责人" },
                  { value: "MEMBER", label: "成员" },
                ];

            return (
              <div
                key={m.user_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] px-3 py-2"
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
                  {activeScope.effective_tier !== "PERSONAL" &&
                    (canEditRole ? (
                      <CueSelect
                        ariaLabel={`设置${m.display_name}团队角色`}
                        size="sm"
                        disabled={updatingRoleUid === m.user_id}
                        value={m.role}
                        onValueChange={async (nextRole) => {
                          setUpdatingRoleUid(m.user_id);
                          try {
                            await api.updateScopeMemberRole(
                              activeScope.scope_id,
                              m.user_id,
                              nextRole as ScopeRole
                            );
                            pushToast({
                              message: `已将「${m.display_name}」设为 ${ROLE_LABELS[nextRole as ScopeRole]}`,
                              tone: "success",
                            });
                            onChanged();
                          } catch (err) {
                            const msg = formatFriendlyError(err, "更新成员角色失败");
                            pushToast({ message: msg, tone: "warn" });
                          } finally {
                            setUpdatingRoleUid(null);
                          }
                        }}
                        options={roleOptions}
                      />
                    ) : (
                      <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] font-medium text-[#475569]">
                        {ROLE_LABELS[m.role] || m.role}
                      </span>
                    ))}
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] ${
                      m.status === "SHADOW"
                        ? "bg-[#FEF3C7] text-[#92400E]"
                        : "bg-[#ECFDF5] text-[#047857]"
                    }`}
                  >
                    {m.status === "SHADOW" ? "待认领成员" : "已加入"}
                  </span>
                  {m.status === "SHADOW" && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const inv = await api.createInvite(activeScope.scope_id, m.user_id);
                          setGeneratedInvite(`${publicBaseUrl}/?invite=${inv.invite_code}`);
                          pushToast({ message: "已生成待认领邀请链接", tone: "success" });
                        } catch (err) {
                          pushToast({
                            message: formatFriendlyError(err, "生成邀请链接失败"),
                            tone: "warn",
                          });
                        }
                      }}
                      className="text-[11px] text-[#0E7490] hover:underline"
                    >
                      生成邀请链接
                    </button>
                  )}
                  {Boolean(currentUserId) &&
                    m.user_id !== currentUserId &&
                    ((actorMember?.role === "OWNER" && m.role !== "OWNER") ||
                      (actorMember?.role === "ADMIN" && m.role === "MEMBER")) &&
                    (confirmRemoveUid === m.user_id ? (
                      <span className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={removingUid === m.user_id}
                          onClick={async () => {
                            setRemovingUid(m.user_id);
                            try {
                              const res = await api.removeScopeMember(activeScope.scope_id, m.user_id);
                              setConfirmRemoveUid(null);
                              pushToast({
                                message:
                                  res.unassigned_tasks > 0
                                    ? `已移除「${m.display_name}」，${res.unassigned_tasks} 项任务已转为待指派`
                                    : `已移除「${m.display_name}」`,
                                tone: "info",
                              });
                              onChanged();
                            } catch (err) {
                              pushToast({
                                message: formatFriendlyError(err, "移除成员失败"),
                                tone: "warn",
                              });
                            } finally {
                              setRemovingUid(null);
                            }
                          }}
                          className="rounded bg-[#DC2626] px-1.5 py-0.5 text-[10px] font-medium text-white"
                        >
                          确认移除
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRemoveUid(null)}
                          className="text-[10px] text-[#64748B]"
                        >
                          取消
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmRemoveUid(m.user_id)}
                        className="text-[11px] text-[#DC2626] hover:underline"
                      >
                        移除
                      </button>
                    ))}
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-4 rounded-xl border border-[#E2E8F0] bg-[#F4F7FA] p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="font-semibold text-[#0F172A]">搜索已注册账号并直接拉入团队</span>
              {activeMembers.some((m) => m.status === "SHADOW") && (
                <CueSelect
                  ariaLabel="可选替换待认领成员"
                  size="sm"
                  value={claimShadowId}
                  onValueChange={setClaimShadowId}
                  options={[
                    { value: "", label: "直接作为新成员加入" },
                    ...activeMembers
                      .filter((m) => m.status === "SHADOW")
                      .map((sh) => ({
                        value: sh.user_id,
                        label: `接管待认领成员「${sh.display_name}」`,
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
                placeholder="输入用户名、昵称或绑定邮箱搜索…"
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
                              const msg = formatFriendlyError(err, "拉入失败");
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
              const cleanName = shadowName.trim();
              if (cleanName.length > 40) {
                pushToast({ message: "成员名称不能超过 40 个字", tone: "warn" });
                return;
              }
              try {
                await api.addShadowMember(activeScope.scope_id, {
                  display_name: cleanName,
                  unique_aliases: shadowAliases
                    .split(/[,，]/)
                    .map((x) => x.trim())
                    .filter(Boolean),
                });
                setShadowName("");
                setShadowAliases("");
                pushToast({ message: "已添加待认领成员", tone: "success" });
                onChanged();
              } catch (err) {
                pushToast({
                  message: formatFriendlyError(err, "添加待认领成员失败"),
                  tone: "warn",
                });
              }
            }}
            className="rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white disabled:opacity-40"
          >
            添加待认领成员
          </button>
        </div>
      </div>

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
                    <span className="text-[#64748B]">· {LINK_TIER_LABELS[lk.tier] || lk.tier}</span>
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
        <div className="mb-2 font-semibold text-[#0F172A]">
          外部协作链接
        </div>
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
      )}
    </div>
  );
}
