import { useEffect, useState } from "react";
import { Search, UserPlus } from "lucide-react";
import { api, formatFriendlyError } from "../../../lib/api";
import type { DirectoryUser, Scope, ScopeMember, ScopeRole } from "../../../lib/types";
import { useUIStore } from "../../../store/uiStore";
import { CueSelect } from "../../ui/CueSelect";
import { InlineConfirm } from "../../ui/InlineConfirm";

const ROLE_LABELS: Record<ScopeRole, string> = {
  OWNER: "所有者 (OWNER)",
  ADMIN: "负责人 (ADMIN)",
  MEMBER: "成员 (MEMBER)",
};

interface ScopeMembersSectionProps {
  open: boolean;
  activeScope: Scope;
  activeMembers: ScopeMember[];
  actorMember?: ScopeMember;
  currentUserId?: string;
  publicBaseUrl: string;
  onGeneratedInvite: (link: string) => void;
  onChanged: () => void;
}

export function ScopeMembersSection({
  open,
  activeScope,
  activeMembers,
  actorMember,
  currentUserId,
  publicBaseUrl,
  onGeneratedInvite,
  onChanged,
}: ScopeMembersSectionProps) {
  const pushToast = useUIStore((s) => s.pushToast);

  const [confirmRemoveUid, setConfirmRemoveUid] = useState<string | null>(null);
  const [removingUid, setRemovingUid] = useState<string | null>(null);
  const [updatingRoleUid, setUpdatingRoleUid] = useState<string | null>(null);
  const [memberSearchQ, setMemberSearchQ] = useState("");
  const [memberSearchResults, setMemberSearchResults] = useState<DirectoryUser[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [addingUsername, setAddingUsername] = useState<string | null>(null);
  const [claimShadowId, setClaimShadowId] = useState("");
  const [shadowName, setShadowName] = useState("");
  const [shadowAliases, setShadowAliases] = useState("");

  useEffect(() => {
    setConfirmRemoveUid(null);
  }, [activeScope.scope_id]);

  useEffect(() => {
    if (!open) return;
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
  }, [open, memberSearchQ, activeScope.scope_id]);

  const ownerCount = activeMembers.filter((x) => x.role === "OWNER").length;

  return (
    <div>
      <div className="mb-2 font-semibold text-[#0F172A]">
        成员列表（可拉入已注册账号，或先添加待认领成员）
      </div>
      <div className="flex flex-col gap-1.5">
        {activeMembers.map((m) => {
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
          const canRemove =
            Boolean(currentUserId) &&
            m.user_id !== currentUserId &&
            ((actorMember?.role === "OWNER" && m.role !== "OWNER") ||
              (actorMember?.role === "ADMIN" && m.role === "MEMBER"));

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
                          pushToast({
                            message: formatFriendlyError(err, "更新成员角色失败"),
                            tone: "warn",
                          });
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
                        onGeneratedInvite(`${publicBaseUrl}/?invite=${inv.invite_code}`);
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
                {canRemove && (
                  <InlineConfirm
                    confirming={confirmRemoveUid === m.user_id}
                    onConfirmingChange={(next) => setConfirmRemoveUid(next ? m.user_id : null)}
                    busy={removingUid === m.user_id}
                    onConfirm={async () => {
                      setRemovingUid(m.user_id);
                      try {
                        const res = await api.removeScopeMember(activeScope.scope_id, m.user_id);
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
                        return false;
                      } finally {
                        setRemovingUid(null);
                      }
                    }}
                    triggerLabel="移除"
                    confirmLabel="确认移除"
                    cancelLabel="取消"
                    triggerClassName="text-[11px] text-[#DC2626] hover:underline"
                    confirmClassName="rounded bg-[#DC2626] px-1.5 py-0.5 text-[10px] font-medium text-white"
                    cancelClassName="text-[10px] text-[#64748B]"
                    confirmWrapperClassName="flex items-center gap-1"
                  />
                )}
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
                          pushToast({
                            message: formatFriendlyError(err, "拉入失败"),
                            tone: "warn",
                          });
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
  );
}
