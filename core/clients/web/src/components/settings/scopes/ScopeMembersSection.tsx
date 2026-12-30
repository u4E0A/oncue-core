import { useEffect, useState } from "react";
import { Search, UserPlus } from "lucide-react";
import { formatIntlList, useT } from "../../../i18n";
import { api, formatFriendlyError } from "../../../lib/api";
import type { DirectoryUser, Scope, ScopeMember, ScopeRole } from "../../../lib/types";
import { useUIStore } from "../../../store/uiStore";
import { CueSelect } from "../../ui/CueSelect";
import { InlineConfirm } from "../../ui/InlineConfirm";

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
  const { t, tPlural } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const roleBadges: Record<ScopeRole, string> = {
    OWNER: t("settings.members.roleOwnerBadge"),
    ADMIN: t("settings.members.roleAdminBadge"),
    MEMBER: t("settings.members.roleMemberBadge"),
  };

  const [confirmRemoveUid, setConfirmRemoveUid] = useState<string | null>(null);
  const [removingUid, setRemovingUid] = useState<string | null>(null);
  const [updatingRoleUid, setUpdatingRoleUid] = useState<string | null>(null);
  const [memberSearchQ, setMemberSearchQ] = useState("");
  const [memberSearchResults, setMemberSearchResults] = useState<DirectoryUser[]>([]);
  const [isOrgRosterSearch, setIsOrgRosterSearch] = useState(false);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [addingUsername, setAddingUsername] = useState<string | null>(null);
  const [claimShadowId, setClaimShadowId] = useState("");
  const [shadowName, setShadowName] = useState("");
  const [shadowAliases, setShadowAliases] = useState("");

  useEffect(() => {
    setConfirmRemoveUid(null);
    setClaimShadowId("");
  }, [activeScope.scope_id]);

  useEffect(() => {
    if (!open) return;
    const q = memberSearchQ.trim();
    if (!q) {
      setMemberSearchResults([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearchingUsers(true);
      try {
        const res = await api.searchUsers(q, activeScope.scope_id);
        if (cancelled) return;
        setMemberSearchResults(res.items);
        setIsOrgRosterSearch(Boolean(res.is_org_roster));
      } catch {
        if (!cancelled) setMemberSearchResults([]);
      } finally {
        if (!cancelled) setSearchingUsers(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, memberSearchQ, activeScope.scope_id]);

  const ownerCount = activeMembers.filter((x) => x.role === "OWNER").length;

  return (
    <div>
      <div className="mb-2 font-semibold text-[#0F172A]">
        {t("settings.members.heading")}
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
                { value: "OWNER", label: t("settings.members.roleOwner") },
                { value: "ADMIN", label: t("settings.members.roleAdmin") },
                { value: "MEMBER", label: t("settings.members.roleMember") },
              ]
            : [
                { value: "ADMIN", label: t("settings.members.roleAdmin") },
                { value: "MEMBER", label: t("settings.members.roleMember") },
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
                    {t("settings.members.aliases", {
                      aliases: formatIntlList(m.unique_aliases),
                    })}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {activeScope.effective_tier !== "PERSONAL" &&
                  (canEditRole ? (
                    <CueSelect
                      ariaLabel={t("settings.members.roleAria", { name: m.display_name })}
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
                            message: t("settings.members.roleUpdated", {
                              name: m.display_name,
                              role: roleBadges[nextRole as ScopeRole],
                            }),
                            tone: "success",
                          });
                          onChanged();
                        } catch (err) {
                          pushToast({
                            message: formatFriendlyError(err, t("settings.members.roleFailed")),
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
                      {roleBadges[m.role] || m.role}
                    </span>
                  ))}
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] ${
                    m.status === "SHADOW"
                      ? "bg-[#FEF3C7] text-[#92400E]"
                      : "bg-[#ECFDF5] text-[#047857]"
                  }`}
                >
                  {m.status === "SHADOW"
                    ? t("settings.members.shadowBadge")
                    : t("settings.members.activeBadge")}
                </span>
                {m.status === "SHADOW" && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const inv = await api.createInvite(activeScope.scope_id, m.user_id);
                        onGeneratedInvite(`${publicBaseUrl}/?invite=${inv.invite_code}`);
                        pushToast({
                          message: t("settings.members.shadowInviteCreated"),
                          tone: "success",
                        });
                      } catch (err) {
                        pushToast({
                          message: formatFriendlyError(err, t("settings.scopes.inviteFailed")),
                          tone: "warn",
                        });
                      }
                    }}
                    className="text-[11px] text-[#0E7490] hover:underline"
                  >
                    {t("settings.members.createInvite")}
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
                              ? tPlural("settings.members.removedUnassigned", res.unassigned_tasks, {
                                  name: m.display_name,
                                })
                              : t("settings.members.removed", { name: m.display_name }),
                          tone: "info",
                        });
                        onChanged();
                      } catch (err) {
                        pushToast({
                          message: formatFriendlyError(err, t("settings.members.removeFailed")),
                          tone: "warn",
                        });
                        return false;
                      } finally {
                        setRemovingUid(null);
                      }
                    }}
                    triggerLabel={t("common.action.remove")}
                    confirmLabel={t("settings.members.confirmRemove")}
                    cancelLabel={t("common.action.cancel")}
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

      {(actorMember?.role === "OWNER" || actorMember?.role === "ADMIN" || !currentUserId) && (
        <div className="mt-4 rounded-xl border border-[#E2E8F0] bg-[#F4F7FA] p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="font-semibold text-[#0F172A]">
            {t("settings.members.searchHeading")}
          </span>
          {activeMembers.some((m) => m.status === "SHADOW") && (
            <CueSelect
              ariaLabel={t("settings.members.claimAria")}
              size="sm"
              value={claimShadowId}
              onValueChange={setClaimShadowId}
              options={[
                { value: "", label: t("settings.members.joinAsNew") },
                ...activeMembers
                  .filter((m) => m.status === "SHADOW")
                  .map((sh) => ({
                    value: sh.user_id,
                    label: t("settings.members.takeOverShadow", { name: sh.display_name }),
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
            placeholder={
              activeScope.organization_id
                ? t("settings.members.searchOrgPlaceholder")
                : t("settings.members.searchPlaceholder")
            }
            className="cue-field w-full rounded-lg py-1.5 pl-8 pr-3 text-xs"
          />
        </div>
        {isOrgRosterSearch && memberSearchQ.trim() && (
          <div className="mt-1 text-[10px] text-[#0E7490]">{t("settings.members.orgRosterHint")}</div>
        )}
        {memberSearchQ.trim() && (
          <div className="mt-2 flex flex-col gap-1.5">
            {searchingUsers ? (
              <div className="py-2 text-center text-[11px] text-[#94A3B8]">
                {t("settings.members.searching")}
              </div>
            ) : memberSearchResults.length === 0 ? (
              <div className="py-2 text-center text-[11px] text-[#94A3B8]">
                {t("settings.members.noResults")}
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
                      {t("settings.members.alreadyInScope")}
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
                          if (res.outcome === "pending") {
                            pushToast({
                              message: t("settings.members.invitePendingSent", {
                                name: u.display_name,
                              }),
                              tone: "info",
                            });
                          } else {
                            pushToast({
                              message:
                                res.reclaimed_tasks > 0
                                  ? tPlural("settings.members.addedReclaimed", res.reclaimed_tasks, {
                                      name: u.display_name,
                                    })
                                  : t("settings.members.added", { name: u.display_name }),
                              tone: "success",
                            });
                          }
                          setMemberSearchQ("");
                          setMemberSearchResults([]);
                          setClaimShadowId("");
                          onChanged();
                        } catch (err) {
                          pushToast({
                            message: formatFriendlyError(err, t("settings.members.addFailed")),
                            tone: "warn",
                          });
                        } finally {
                          setAddingUsername(null);
                        }
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#0E7490] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#155E75] disabled:opacity-50"
                    >
                      <UserPlus className="h-3 w-3" />
                      {t("settings.members.addBtn")}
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
          placeholder={t("settings.members.shadowNamePlaceholder")}
          className="cue-field min-w-[120px] flex-1 rounded-lg px-2.5 py-1.5"
        />
        <input
          type="text"
          value={shadowAliases}
          onChange={(e) => setShadowAliases(e.target.value)}
          placeholder={t("settings.members.shadowAliasPlaceholder")}
          className="cue-field min-w-[140px] flex-1 rounded-lg px-2.5 py-1.5"
        />
        <button
          type="button"
          disabled={!shadowName.trim()}
          onClick={async () => {
            const cleanName = shadowName.trim();
            if (cleanName.length > 40) {
              pushToast({ message: t("settings.members.errNameLen"), tone: "warn" });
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
              pushToast({ message: t("settings.members.shadowAdded"), tone: "success" });
              onChanged();
            } catch (err) {
              pushToast({
                message: formatFriendlyError(err, t("settings.members.shadowAddFailed")),
                tone: "warn",
              });
            }
          }}
          className="rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white disabled:opacity-40"
        >
          {t("settings.members.addShadowBtn")}
        </button>
      </div>
    </div>
  );
}
