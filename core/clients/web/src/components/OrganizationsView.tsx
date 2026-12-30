import { useCallback, useEffect, useRef, useState } from "react";
import { Building2, LogIn, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { useT } from "../i18n";
import { api, formatFriendlyError } from "../lib/api";
import { copyTextWithToast } from "../lib/clipboard";
import { formatShortDateTime } from "../lib/dateUtils";
import { formatBytes } from "../lib/format";
import type {
  ApiTokenItem,
  BotAuditLog,
  Organization,
  OrganizationAuditLog,
  OrganizationInvite,
  OrganizationMember,
  OrganizationScopeRow,
  OrganizationScopeTransfer,
  OrganizationUsageSummary,
  OrgRole,
  Scope,
  ScopeMember,
} from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { CueSelect } from "./ui/CueSelect";
import { InlineConfirm } from "./ui/InlineConfirm";
import { PasswordInput } from "./ui/PasswordInput";

interface OrganizationsViewProps {
  currentUserId: string;
  scopes: Scope[];
  membersByScope: Record<string, ScopeMember[]>;
  onRefreshWorkspace: () => void;
  onOpenScope: (scopeId: string) => void;
}

type OrgSubTab = "overview" | "members" | "scopes" | "bots" | "audit";

export function OrganizationsView({
  currentUserId,
  scopes,
  membersByScope,
  onRefreshWorkspace,
  onOpenScope,
}: OrganizationsViewProps) {
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const orgSyncTick = useUIStore((s) => s.orgSyncTick);
  const tokensSyncTick = useUIStore((s) => s.tokensSyncTick);

  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string>("");
  const [subTab, setSubTab] = useState<OrgSubTab>("overview");
  const [newOrgName, setNewOrgName] = useState("");
  const [loading, setLoading] = useState(true);

  const [members, setMembers] = useState<OrganizationMember[]>([]);
  const [invites, setInvites] = useState<OrganizationInvite[]>([]);
  const [orgScopes, setOrgScopes] = useState<OrganizationScopeRow[]>([]);
  const [transfers, setTransfers] = useState<OrganizationScopeTransfer[]>([]);
  const [usage, setUsage] = useState<OrganizationUsageSummary | null>(null);
  const [audits, setAudits] = useState<OrganizationAuditLog[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditActionFilter, setAuditActionFilter] = useState("");
  const [auditAppliedAction, setAuditAppliedAction] = useState("");
  const [auditOffset, setAuditOffset] = useState(0);
  const [showArchived, setShowArchived] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [renamingOrg, setRenamingOrg] = useState(false);
  const [orgBots, setOrgBots] = useState<ApiTokenItem[]>([]);

  const [inviteUsername, setInviteUsername] = useState("");
  const [inviteRole, setInviteRole] = useState<"ADMIN" | "MEMBER">("MEMBER");
  const [newScopeName, setNewScopeName] = useState("");
  const [adoptScopeId, setAdoptScopeId] = useState("");
  const [adoptTransferAttachments, setAdoptTransferAttachments] = useState(false);
  const [assignMemberByScope, setAssignMemberByScope] = useState<Record<string, string>>({});
  const [assignRoleByScope, setAssignRoleByScope] = useState<Record<string, "ADMIN" | "MEMBER">>({});
  const [botGrantScopeByToken, setBotGrantScopeByToken] = useState<Record<string, string>>({});
  const [botAuditOpenId, setBotAuditOpenId] = useState<string | null>(null);
  const [botAudits, setBotAudits] = useState<Record<string, BotAuditLog[]>>({});
  const [confirmRemoveMemberId, setConfirmRemoveMemberId] = useState<string | null>(null);
  const [confirmLeaveOrg, setConfirmLeaveOrg] = useState(false);
  const [newBotName, setNewBotName] = useState("");
  const [newBotPerms, setNewBotPerms] = useState<string[]>(["tasks:read", "schedule:read"]);
  const [newBotExpiresDays, setNewBotExpiresDays] = useState<string>("");
  const [issuingBot, setIssuingBot] = useState(false);
  const [revealedBotToken, setRevealedBotToken] = useState<string | null>(null);
  const [passwordModal, setPasswordModal] = useState<{
    title: string;
    desc: string;
    onConfirm: (password: string) => Promise<void>;
  } | null>(null);
  const [confirmPassword, setConfirmPassword] = useState("");
  const [confirmBusy, setConfirmBusy] = useState(false);

  const mountedRef = useRef(true);
  const selectedOrgIdRef = useRef(selectedOrgId);
  const orgsSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const botAuditSeqRef = useRef(0);
  selectedOrgIdRef.current = selectedOrgId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const clearOrgDetailState = useCallback(() => {
    setMembers([]);
    setInvites([]);
    setOrgScopes([]);
    setTransfers([]);
    setUsage(null);
    setAudits([]);
    setAuditTotal(0);
    setAuditActionFilter("");
    setAuditAppliedAction("");
    setAuditOffset(0);
    setOrgBots([]);
    setBotAudits({});
    setBotAuditOpenId(null);
    setAssignMemberByScope({});
    setAssignRoleByScope({});
    setBotGrantScopeByToken({});
    setAdoptScopeId("");
    setInviteUsername("");
    setNewScopeName("");
    setConfirmRemoveMemberId(null);
    setConfirmLeaveOrg(false);
    setNewBotName("");
    setNewBotPerms(["tasks:read", "schedule:read"]);
    setNewBotExpiresDays("");
    setRevealedBotToken(null);
    setPasswordModal(null);
    setConfirmPassword("");
  }, []);

  const handleSelectOrg = (nextOrgId: string) => {
    if (nextOrgId === selectedOrgIdRef.current) return;
    detailSeqRef.current++;
    botAuditSeqRef.current++;
    selectedOrgIdRef.current = nextOrgId;
    clearOrgDetailState();
    setSelectedOrgId(nextOrgId);
  };

  const loadOrgs = useCallback(async () => {
    const seq = ++orgsSeqRef.current;
    try {
      const res = await api.listOrganizations(showArchived);
      if (!mountedRef.current || orgsSeqRef.current !== seq) return;
      setOrgs(res.items);
      const nextOrgId = res.items.some((o) => o.org_id === selectedOrgIdRef.current)
        ? selectedOrgIdRef.current
        : res.items[0]?.org_id || "";
      if (nextOrgId !== selectedOrgIdRef.current) {
        detailSeqRef.current++;
        botAuditSeqRef.current++;
        selectedOrgIdRef.current = nextOrgId;
        clearOrgDetailState();
        setSelectedOrgId(nextOrgId);
      } else if (!nextOrgId) {
        clearOrgDetailState();
      }
    } catch (err) {
      if (!mountedRef.current || orgsSeqRef.current !== seq) return;
      pushToast({ message: formatFriendlyError(err, t("orgs.loadFailed")), tone: "warn" });
    } finally {
      if (mountedRef.current && orgsSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [clearOrgDetailState, pushToast, showArchived, t]);

  const selectedOrg = orgs.find((o) => o.org_id === selectedOrgId) || null;
  const isOwner = selectedOrg?.my_role === "OWNER";
  const isAdmin = isOwner || selectedOrg?.my_role === "ADMIN";
  const isArchivedOrg = selectedOrg?.status === "archived";
  const activeOwnerCount = members.filter((m) => m.role === "OWNER" && m.status === "active").length;
  const canLeaveOrg = Boolean(
    selectedOrg && !isArchivedOrg && selectedOrg.my_role && !(isOwner && activeOwnerCount <= 1)
  );

  useEffect(() => {
    setRenameDraft(selectedOrg?.name || "");
  }, [selectedOrg?.org_id, selectedOrg?.name]);

  useEffect(() => {
    if (!passwordModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !confirmBusy) {
        setPasswordModal(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [passwordModal, confirmBusy]);

  const loadOrgDetail = useCallback(
    async (targetOrgId?: string) => {
      const reqOrgId = targetOrgId ?? selectedOrgIdRef.current;
      if (!reqOrgId || reqOrgId !== selectedOrgIdRef.current) return;
      const seq = ++detailSeqRef.current;
      try {
        const corePromise = Promise.all([
          api.listOrgMembers(reqOrgId),
          api.listOrgScopes(reqOrgId),
          api.listOrgTransfers(reqOrgId).catch(() => ({ items: [] as OrganizationScopeTransfer[] })),
        ]);
        const isArchived = selectedOrg?.org_id === reqOrgId && selectedOrg?.status === "archived";
        const adminPromise = isAdmin
          ? Promise.all([
              api.listOrgInvites(reqOrgId),
              api.getOrgUsage(reqOrgId),
              api.listOrgAuditLogs(reqOrgId, {
                action: auditAppliedAction || undefined,
                limit: 25,
                offset: auditOffset,
              }),
              isArchived ? Promise.resolve({ items: [] as ApiTokenItem[] }) : api.listTokens(reqOrgId),
            ])
          : Promise.resolve(null);
        const [[mRes, sRes, tRes], adminData] = await Promise.all([corePromise, adminPromise]);
        if (
          !mountedRef.current ||
          detailSeqRef.current !== seq ||
          selectedOrgIdRef.current !== reqOrgId
        ) {
          return;
        }
        setMembers(mRes.items);
        setOrgScopes(sRes.items);
        setTransfers(tRes.items);
        if (adminData) {
          const [iRes, uRes, aRes, bRes] = adminData;
          setInvites(iRes.items);
          setUsage(uRes);
          setAudits(aRes.items);
          setAuditTotal(aRes.total);
          setOrgBots(bRes.items);
        } else {
          setInvites([]);
          setUsage(null);
          setAudits([]);
          setAuditTotal(0);
          setOrgBots([]);
        }
      } catch (err) {
        if (
          !mountedRef.current ||
          detailSeqRef.current !== seq ||
          selectedOrgIdRef.current !== reqOrgId
        ) {
          return;
        }
        pushToast({ message: formatFriendlyError(err, t("orgs.loadFailed")), tone: "warn" });
      }
    },
    [
      selectedOrg?.org_id,
      selectedOrg?.status,
      isAdmin,
      auditAppliedAction,
      auditOffset,
      pushToast,
      t,
    ]
  );

  useEffect(() => {
    void loadOrgs();
  }, [loadOrgs, orgSyncTick]);

  useEffect(() => {
    if (!selectedOrgId) return;
    void loadOrgDetail(selectedOrgId);
  }, [selectedOrgId, loadOrgDetail, orgSyncTick, tokensSyncTick]);

  useEffect(() => {
    if (!isAdmin && (subTab === "bots" || subTab === "audit")) {
      setSubTab("overview");
    }
  }, [isAdmin, subTab]);

  const adoptableScopes = scopes.filter(
    (s) =>
      s.effective_tier !== "PERSONAL" &&
      !s.scope_id.startsWith("personal/") &&
      !s.organization_id &&
      (membersByScope[s.scope_id] ?? []).some(
        (m) => m.user_id === currentUserId && m.role === "OWNER"
      )
  );

  const handleCreateOrg = async () => {
    const clean = newOrgName.trim();
    if (!clean) return;
    try {
      const res = await api.createOrganization({ name: clean });
      setNewOrgName("");
      await loadOrgs();
      handleSelectOrg(res.organization.org_id);
      pushToast({ message: t("orgs.created"), tone: "success" });
    } catch (err) {
      pushToast({ message: formatFriendlyError(err, t("orgs.createFailed")), tone: "warn" });
    }
  };

  if (loading) {
    return <div className="py-10 text-center text-xs text-[#64748B]">{t("common.action.loading")}</div>;
  }

  return (
    <div className="flex flex-col gap-5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E2E8F0] bg-white p-4">
        <div className="flex items-center gap-2">
          <Building2 className="h-4 w-4 text-[#0E7490]" />
          <span className="text-sm font-semibold text-[#0F172A]">{t("orgs.title")}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#475569]">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="rounded border-[#CBD5E1]"
            />
            {t("orgs.showArchived")}
          </label>
          <input
            type="text"
            maxLength={80}
            value={newOrgName}
            onChange={(e) => setNewOrgName(e.target.value)}
            placeholder={t("orgs.newPlaceholder")}
            className="cue-field w-44 rounded-lg px-2.5 py-1.5 text-xs"
          />
          <button
            type="button"
            disabled={!newOrgName.trim()}
            onClick={() => void handleCreateOrg()}
            className="inline-flex items-center gap-1 rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            {t("common.action.create")}
          </button>
        </div>
      </div>

      {orgs.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#CBD5E1] bg-white px-6 py-12 text-center text-[#64748B]">
          {t("orgs.empty")}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            {orgs.map((o) => (
              <button
                key={o.org_id}
                type="button"
                onClick={() => handleSelectOrg(o.org_id)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  o.org_id === selectedOrgId
                    ? "border-[#0E7490] bg-[#ECFEFF] text-[#0E7490]"
                    : "border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F8FAFC]"
                }`}
              >
                {o.name}
                {o.my_role && <span className="ml-1.5 text-[10px] opacity-80">({o.my_role})</span>}
                {o.status === "archived" && (
                  <span className="ml-1.5 rounded bg-[#E2E8F0] px-1 py-0.5 text-[9px] text-[#475569]">
                    {t("orgs.archivedBadge")}
                  </span>
                )}
              </button>
            ))}
          </div>

          {selectedOrg && (
            <div className="rounded-xl border border-[#E2E8F0] bg-white p-4">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
                <div className="flex flex-wrap gap-1">
                  {(
                    [
                      { id: "overview", label: t("orgs.tabOverview") },
                      { id: "members", label: t("orgs.tabMembers") },
                      { id: "scopes", label: t("orgs.tabScopes") },
                      ...(isAdmin
                        ? [
                            { id: "bots" as const, label: t("orgs.tabBots") },
                            { id: "audit" as const, label: t("orgs.tabAudit") },
                          ]
                        : []),
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setSubTab(tab.id)}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                        subTab === tab.id
                          ? "bg-[#F1F5F9] text-[#0F172A]"
                          : "text-[#64748B] hover:text-[#0F172A]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  {canLeaveOrg && (
                    <InlineConfirm
                      confirming={confirmLeaveOrg}
                      onConfirmingChange={setConfirmLeaveOrg}
                      onConfirm={async () => {
                        try {
                          await api.removeOrgMember(selectedOrg.org_id, currentUserId);
                          await loadOrgs();
                          onRefreshWorkspace();
                          pushToast({ message: t("orgs.leftToast"), tone: "info" });
                        } catch (err) {
                          pushToast({
                            message: formatFriendlyError(err, t("orgs.leaveFailed")),
                            tone: "warn",
                          });
                          return false;
                        }
                      }}
                      triggerLabel={t("orgs.leaveBtn")}
                      triggerClassName="rounded-lg border border-[#E2E8F0] px-2.5 py-1 text-[11px] text-[#475569] hover:bg-[#F8FAFC]"
                      promptText={t("orgs.leavePrompt", { name: selectedOrg.name })}
                      confirmLabel={t("orgs.leaveConfirm")}
                      cancelLabel={t("common.action.cancel")}
                      confirmClassName="rounded bg-[#DC2626] px-2 py-0.5 text-[11px] font-medium text-white"
                      cancelClassName="text-[11px] text-[#64748B]"
                      confirmWrapperClassName="flex items-center gap-1.5"
                    />
                  )}
                  {isOwner && !isArchivedOrg && (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmPassword("");
                        setPasswordModal({
                          title: t("orgs.archiveTitle"),
                          desc: t("orgs.archiveDesc", { name: selectedOrg.name }),
                          onConfirm: async (pw) => {
                            await api.archiveOrganization(selectedOrg.org_id, pw);
                            await loadOrgs();
                            onRefreshWorkspace();
                            pushToast({ message: t("orgs.archivedToast"), tone: "info" });
                          },
                        });
                      }}
                      className="rounded-lg border border-[#FECACA] px-2.5 py-1 text-[11px] text-[#DC2626] hover:bg-[#FEF2F2]"
                    >
                      {t("orgs.archiveBtn")}
                    </button>
                  )}
                </div>
              </div>

              {subTab === "overview" && (
                <div className="flex flex-col gap-3">
                  {isOwner && !isArchivedOrg && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const clean = renameDraft.trim();
                        if (!clean || clean === selectedOrg.name || renamingOrg) return;
                        setRenamingOrg(true);
                        try {
                          await api.updateOrganization(selectedOrg.org_id, { name: clean });
                          await loadOrgs();
                          pushToast({ message: t("orgs.renameSaved"), tone: "success" });
                        } catch (err) {
                          pushToast({
                            message: formatFriendlyError(err, t("orgs.renameFailed")),
                            tone: "warn",
                          });
                        } finally {
                          setRenamingOrg(false);
                        }
                      }}
                      className="flex flex-wrap items-center gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5"
                    >
                      <span className="text-[11px] text-[#475569]">{t("orgs.renameLabel")}</span>
                      <input
                        type="text"
                        maxLength={80}
                        aria-label={t("orgs.renameLabel")}
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        className="cue-field min-w-[160px] flex-1 rounded-lg px-2.5 py-1 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={
                          renamingOrg || !renameDraft.trim() || renameDraft.trim() === selectedOrg.name
                        }
                        className="rounded-lg bg-[#0F172A] px-3 py-1 text-xs font-medium text-white disabled:opacity-40"
                      >
                        {t("common.action.save")}
                      </button>
                    </form>
                  )}
                  <div className="text-[11px] text-[#64748B]">{t("orgs.privacyNotice")}</div>
                  {usage ? (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <div className="rounded-lg border border-[#E2E8F0] p-3">
                        <div className="text-[10px] text-[#64748B]">{t("orgs.usageSeats")}</div>
                        <div className="font-mono-num mt-1 font-semibold text-[#0F172A]">
                          {usage.max_org_seats !== null
                            ? `${usage.occupied_seats} / ${usage.max_org_seats}`
                            : usage.occupied_seats}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#E2E8F0] p-3">
                        <div className="text-[10px] text-[#64748B]">{t("orgs.usageScopes")}</div>
                        <div className="font-mono-num mt-1 font-semibold text-[#0F172A]">
                          {usage.workspace_count}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#E2E8F0] p-3">
                        <div className="text-[10px] text-[#64748B]">{t("orgs.usageStorage")}</div>
                        <div className="font-mono-num mt-1 font-semibold text-[#0F172A]">
                          {usage.max_storage_bytes !== null
                            ? `${formatBytes(usage.used_storage_bytes)} / ${formatBytes(usage.max_storage_bytes)}`
                            : formatBytes(usage.used_storage_bytes)}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#E2E8F0] p-3">
                        <div className="text-[10px] text-[#64748B]">{t("orgs.usageAi")}</div>
                        <div className="font-mono-num mt-1 font-semibold text-[#0F172A]">
                          {usage.daily_ai_limit !== null
                            ? `${usage.used_ai_today} / ${usage.daily_ai_limit}`
                            : usage.used_ai_today}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-[#64748B]">
                      {t("orgs.memberViewSummary", {
                        role: selectedOrg.my_role || "MEMBER",
                        count: members.length,
                      })}
                    </div>
                  )}
                </div>
              )}

              {subTab === "members" && (
                <div className="flex flex-col gap-3">
                  {isAdmin && !isArchivedOrg && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                      <input
                        type="text"
                        value={inviteUsername}
                        onChange={(e) => setInviteUsername(e.target.value)}
                        placeholder={t("orgs.invitePlaceholder")}
                        className="cue-field min-w-[160px] flex-1 rounded-lg px-2.5 py-1.5"
                      />
                      <CueSelect<"ADMIN" | "MEMBER">
                        ariaLabel={t("orgs.inviteRoleAria")}
                        size="sm"
                        value={inviteRole}
                        onValueChange={setInviteRole}
                        options={
                          isOwner
                            ? [
                                { value: "MEMBER", label: "MEMBER" },
                                { value: "ADMIN", label: "ADMIN" },
                              ]
                            : [{ value: "MEMBER", label: "MEMBER" }]
                        }
                      />
                      <button
                        type="button"
                        disabled={!inviteUsername.trim()}
                        onClick={async () => {
                          try {
                            await api.createOrgInvite(selectedOrg.org_id, {
                              target_username: inviteUsername.trim(),
                              role: inviteRole,
                            });
                            setInviteUsername("");
                            await loadOrgDetail();
                            pushToast({ message: t("orgs.inviteSent"), tone: "success" });
                          } catch (err) {
                            pushToast({
                              message: formatFriendlyError(err, t("orgs.inviteFailed")),
                              tone: "warn",
                            });
                          }
                        }}
                        className="rounded-lg bg-[#0E7490] px-3 py-1.5 font-medium text-white disabled:opacity-40"
                      >
                        {t("orgs.inviteBtn")}
                      </button>
                    </div>
                  )}

                  <div className="flex flex-col gap-1.5">
                    {members.map((m) => (
                      <div
                        key={m.user_id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] px-3 py-2"
                      >
                        <div>
                          <span className="font-medium text-[#0F172A]">
                            {m.display_name || m.user_id}
                          </span>
                          {m.username && (
                            <span className="font-mono-num ml-1.5 text-[11px] text-[#64748B]">
                              @{m.username}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {isOwner && !isArchivedOrg && m.user_id !== currentUserId ? (
                            <>
                              <CueSelect<OrgRole>
                                ariaLabel={t("orgs.roleAria")}
                                size="sm"
                                value={m.role}
                                onValueChange={async (role) => {
                                  if (role === "OWNER") {
                                    setConfirmPassword("");
                                    setPasswordModal({
                                      title: t("orgs.transferOwnerTitle"),
                                      desc: t("orgs.transferOwnerDesc", {
                                        name: m.display_name || m.username || m.user_id,
                                      }),
                                      onConfirm: async (pw) => {
                                        await api.transferOrgOwnership(selectedOrg.org_id, {
                                          target_user_id: m.user_id,
                                          current_password: pw,
                                        });
                                        await loadOrgs();
                                        await loadOrgDetail();
                                        pushToast({
                                          message: t("orgs.ownerTransferred"),
                                          tone: "success",
                                        });
                                      },
                                    });
                                    return;
                                  }
                                  try {
                                    await api.updateOrgMemberRole(selectedOrg.org_id, m.user_id, role);
                                    await loadOrgDetail();
                                  } catch (err) {
                                    pushToast({
                                      message: formatFriendlyError(err, t("common.err.requestFailed")),
                                      tone: "warn",
                                    });
                                  }
                                }}
                                options={[
                                  { value: "MEMBER", label: "MEMBER" },
                                  { value: "ADMIN", label: "ADMIN" },
                                  { value: "OWNER", label: "OWNER" },
                                ]}
                              />
                              <InlineConfirm
                                confirming={confirmRemoveMemberId === m.user_id}
                                onConfirmingChange={(next) =>
                                  setConfirmRemoveMemberId(next ? m.user_id : null)
                                }
                                onConfirm={async () => {
                                  try {
                                    await api.removeOrgMember(selectedOrg.org_id, m.user_id);
                                    await loadOrgDetail();
                                    onRefreshWorkspace();
                                  } catch (err) {
                                    pushToast({
                                      message: formatFriendlyError(err, t("common.err.requestFailed")),
                                      tone: "warn",
                                    });
                                    return false;
                                  }
                                }}
                                triggerLabel=""
                                triggerAriaLabel={t("common.action.remove")}
                                triggerIcon={<Trash2 className="h-3.5 w-3.5" />}
                                triggerClassName="rounded p-1 text-[#DC2626] hover:bg-[#FEF2F2]"
                                confirmLabel={t("common.action.remove")}
                                cancelLabel={t("common.action.cancel")}
                                confirmClassName="rounded bg-[#DC2626] px-2 py-0.5 text-[11px] font-medium text-white"
                                cancelClassName="text-[11px] text-[#64748B]"
                                confirmWrapperClassName="contents"
                              />
                            </>
                          ) : (
                            <>
                              <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] font-medium text-[#475569]">
                                {m.role}
                              </span>
                              {isAdmin &&
                                !isOwner &&
                                !isArchivedOrg &&
                                m.role === "MEMBER" &&
                                m.user_id !== currentUserId && (
                                  <InlineConfirm
                                    confirming={confirmRemoveMemberId === m.user_id}
                                    onConfirmingChange={(next) =>
                                      setConfirmRemoveMemberId(next ? m.user_id : null)
                                    }
                                    onConfirm={async () => {
                                      try {
                                        await api.removeOrgMember(selectedOrg.org_id, m.user_id);
                                        await loadOrgDetail();
                                        onRefreshWorkspace();
                                      } catch (err) {
                                        pushToast({
                                          message: formatFriendlyError(
                                            err,
                                            t("common.err.requestFailed")
                                          ),
                                          tone: "warn",
                                        });
                                        return false;
                                      }
                                    }}
                                    triggerLabel=""
                                    triggerAriaLabel={t("common.action.remove")}
                                    triggerIcon={<Trash2 className="h-3.5 w-3.5" />}
                                    triggerClassName="rounded p-1 text-[#DC2626] hover:bg-[#FEF2F2]"
                                    confirmLabel={t("common.action.remove")}
                                    cancelLabel={t("common.action.cancel")}
                                    confirmClassName="rounded bg-[#DC2626] px-2 py-0.5 text-[11px] font-medium text-white"
                                    cancelClassName="text-[11px] text-[#64748B]"
                                    confirmWrapperClassName="contents"
                                  />
                                )}
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {invites.filter((i) => i.status === "pending").length > 0 && (
                    <div className="mt-2 flex flex-col gap-1.5 border-t border-[#E2E8F0] pt-3">
                      <div className="font-semibold text-[#0F172A]">{t("orgs.pendingInvites")}</div>
                      {invites
                        .filter((i) => i.status === "pending")
                        .map((i) => (
                          <div
                            key={i.invite_id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5"
                          >
                            <span>
                              {i.target_display_name || i.target_username || i.target_user_id} ·{" "}
                              {i.role}
                            </span>
                            {!isArchivedOrg && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await api.revokeOrgInvite(selectedOrg.org_id, i.invite_id);
                                    await loadOrgDetail();
                                  } catch (err) {
                                    pushToast({
                                      message: formatFriendlyError(err, t("common.err.requestFailed")),
                                      tone: "warn",
                                    });
                                  }
                                }}
                                className="text-[11px] text-[#DC2626] hover:underline"
                              >
                                {t("common.action.revoke")}
                              </button>
                            )}
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              )}

              {subTab === "scopes" && (
                <div className="flex flex-col gap-4">
                  {isAdmin && !isArchivedOrg && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                      <input
                        type="text"
                        value={newScopeName}
                        onChange={(e) => setNewScopeName(e.target.value)}
                        placeholder={t("orgs.newScopePlaceholder")}
                        className="cue-field min-w-[160px] flex-1 rounded-lg px-2.5 py-1.5"
                      />
                      <button
                        type="button"
                        disabled={!newScopeName.trim()}
                        onClick={async () => {
                          try {
                            await api.createOrgScope(selectedOrg.org_id, {
                              name: newScopeName.trim(),
                            });
                            setNewScopeName("");
                            await loadOrgDetail();
                            onRefreshWorkspace();
                            pushToast({ message: t("orgs.scopeCreated"), tone: "success" });
                          } catch (err) {
                            pushToast({
                              message: formatFriendlyError(err, t("common.err.requestFailed")),
                              tone: "warn",
                            });
                          }
                        }}
                        className="rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white disabled:opacity-40"
                      >
                        {t("orgs.createScopeBtn")}
                      </button>
                    </div>
                  )}

                  <div className="flex flex-col gap-2">
                    {orgScopes.map((sc) => {
                      const activeOrgMembers = members.filter((m) => m.status === "active");
                      const selectedUid = assignMemberByScope[sc.scope_id] || "";
                      const selectedRole = assignRoleByScope[sc.scope_id] || "MEMBER";
                      return (
                        <div
                          key={sc.scope_id}
                          className="flex flex-col gap-2 rounded-lg border border-[#E2E8F0] px-3 py-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="font-medium text-[#0F172A]">{sc.name}</div>
                              <div className="font-mono-num text-[10px] text-[#64748B]">
                                {sc.member_count} members · {formatBytes(sc.storage_bytes)}
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              {sc.joined ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenScope(sc.scope_id)}
                                  className="rounded-md border border-[#CBD5E1] px-2.5 py-1 text-[11px] font-medium text-[#0F172A]"
                                >
                                  {t("orgs.openScope")}
                                </button>
                              ) : isAdmin && !isArchivedOrg ? (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await api.explicitJoinOrgScope(selectedOrg.org_id, sc.scope_id);
                                      await loadOrgDetail();
                                      onRefreshWorkspace();
                                      pushToast({ message: t("orgs.explicitJoinedToast"), tone: "info" });
                                    } catch (err) {
                                      pushToast({
                                        message: formatFriendlyError(err, t("common.err.requestFailed")),
                                        tone: "warn",
                                      });
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md bg-[#0E7490] px-2.5 py-1 text-[11px] font-medium text-white"
                                >
                                  <LogIn className="h-3 w-3" />
                                  {t("orgs.explicitJoinBtn")}
                                </button>
                              ) : null}
                              {isOwner && !isArchivedOrg && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await api.requestDetachScope(selectedOrg.org_id, {
                                        scope_id: sc.scope_id,
                                      });
                                      await loadOrgDetail();
                                      pushToast({ message: t("orgs.detachRequested"), tone: "info" });
                                    } catch (err) {
                                      pushToast({
                                        message: formatFriendlyError(err, t("common.err.requestFailed")),
                                        tone: "warn",
                                      });
                                    }
                                  }}
                                  className="text-[11px] text-[#B45309] hover:underline"
                                >
                                  {t("orgs.detachBtn")}
                                </button>
                              )}
                            </div>
                          </div>
                          {isAdmin && selectedOrg.status === "active" && activeOrgMembers.length > 0 && (
                            <div className="flex flex-wrap items-center gap-2 border-t border-[#F1F5F9] pt-2">
                              <span className="text-[10px] font-medium text-[#64748B]">
                                {t("orgs.assignMemberLabel")}
                              </span>
                              <CueSelect
                                ariaLabel={t("orgs.assignMemberLabel")}
                                size="sm"
                                value={selectedUid}
                                onValueChange={(uid) =>
                                  setAssignMemberByScope((prev) => ({
                                    ...prev,
                                    [sc.scope_id]: uid,
                                  }))
                                }
                                options={[
                                  { value: "", label: t("orgs.assignSelectPlaceholder") },
                                  ...activeOrgMembers.map((m) => ({
                                    value: m.user_id,
                                    label: m.username
                                      ? `${m.display_name || m.username} (@${m.username})`
                                      : m.display_name || m.user_id,
                                  })),
                                ]}
                              />
                              <CueSelect<"ADMIN" | "MEMBER">
                                ariaLabel={t("orgs.roleAria")}
                                size="sm"
                                value={selectedRole}
                                onValueChange={(role) =>
                                  setAssignRoleByScope((prev) => ({
                                    ...prev,
                                    [sc.scope_id]: role,
                                  }))
                                }
                                options={[
                                  { value: "MEMBER", label: "MEMBER" },
                                  { value: "ADMIN", label: "ADMIN" },
                                ]}
                              />
                              <button
                                type="button"
                                disabled={!selectedUid}
                                onClick={async () => {
                                  try {
                                    const res = await api.assignOrgScopeMember(
                                      selectedOrg.org_id,
                                      sc.scope_id,
                                      { target_user_id: selectedUid, role: selectedRole }
                                    );
                                    setAssignMemberByScope((prev) => ({
                                      ...prev,
                                      [sc.scope_id]: "",
                                    }));
                                    await loadOrgDetail();
                                    onRefreshWorkspace();
                                    pushToast({
                                      message:
                                        res.outcome === "pending"
                                          ? t("orgs.assignPendingToast")
                                          : t("orgs.assignJoinedToast"),
                                      tone: res.outcome === "pending" ? "info" : "success",
                                    });
                                  } catch (err) {
                                    pushToast({
                                      message: formatFriendlyError(err, t("orgs.assignFailed")),
                                      tone: "warn",
                                    });
                                  }
                                }}
                                className="rounded-md bg-[#0F172A] px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-40"
                              >
                                {t("orgs.assignBtn")}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {selectedOrg.status === "active" && adoptableScopes.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-[#CBD5E1] p-3">
                      <CueSelect
                        ariaLabel={t("orgs.adoptScopeAria")}
                        size="sm"
                        value={adoptScopeId}
                        onValueChange={setAdoptScopeId}
                        options={[
                          { value: "", label: t("orgs.adoptSelectPlaceholder") },
                          ...adoptableScopes.map((s) => ({ value: s.scope_id, label: s.name })),
                        ]}
                      />
                      <label className="inline-flex items-center gap-1 text-[11px] text-[#475569]">
                        <input
                          type="checkbox"
                          checked={adoptTransferAttachments}
                          onChange={(e) => setAdoptTransferAttachments(e.target.checked)}
                        />
                        {t("orgs.adoptTransferAttachments")}
                      </label>
                      <button
                        type="button"
                        disabled={!adoptScopeId}
                        onClick={async () => {
                          try {
                            await api.requestAdoptScope(selectedOrg.org_id, {
                              scope_id: adoptScopeId,
                              transfer_existing_attachments: adoptTransferAttachments,
                            });
                            setAdoptScopeId("");
                            await loadOrgDetail();
                            pushToast({ message: t("orgs.adoptRequested"), tone: "info" });
                          } catch (err) {
                            pushToast({
                              message: formatFriendlyError(err, t("orgs.loadFailed")),
                              tone: "warn",
                            });
                          }
                        }}
                        className="rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white disabled:opacity-40"
                      >
                        {t("orgs.adoptRequestBtn")}
                      </button>
                    </div>
                  )}

                  {transfers.filter((tx) => tx.status === "pending").length > 0 && (
                    <div className="flex flex-col gap-1.5 border-t border-[#E2E8F0] pt-3">
                      <div className="font-semibold text-[#0F172A]">{t("orgs.pendingTransfers")}</div>
                      {transfers
                        .filter((tx) => tx.status === "pending")
                        .map((tx) => (
                          <div
                            key={tx.transfer_id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2"
                          >
                            <span>
                              {tx.kind.toUpperCase()} · {tx.scope_id}
                            </span>
                            <div className="flex items-center gap-2">
                              {isOwner && !isArchivedOrg && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmPassword("");
                                    setPasswordModal({
                                      title: t("orgs.approveTransferTitle"),
                                      desc: t("orgs.approveTransferDesc", {
                                        kind: tx.kind,
                                        scopeId: tx.scope_id,
                                      }),
                                      onConfirm: async (pw) => {
                                        await api.approveOrgTransfer(
                                          selectedOrg.org_id,
                                          tx.transfer_id,
                                          pw
                                        );
                                        await loadOrgDetail();
                                        onRefreshWorkspace();
                                        pushToast({
                                          message: t("orgs.transferApproved"),
                                          tone: "success",
                                        });
                                      },
                                    });
                                  }}
                                  className="rounded bg-[#0E7490] px-2 py-0.5 text-[11px] font-medium text-white"
                                >
                                  {t("common.action.approve")}
                                </button>
                              )}
                              {isOwner && !isArchivedOrg && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await api.rejectOrgTransfer(
                                        selectedOrg.org_id,
                                        tx.transfer_id
                                      );
                                      await loadOrgDetail();
                                      pushToast({
                                        message: t("orgs.transferRejected"),
                                        tone: "info",
                                      });
                                    } catch (err) {
                                      pushToast({
                                        message: formatFriendlyError(err, t("orgs.loadFailed")),
                                        tone: "warn",
                                      });
                                    }
                                  }}
                                  className="text-[11px] text-[#DC2626] hover:underline"
                                >
                                  {t("common.action.reject")}
                                </button>
                              )}
                              {!isArchivedOrg && (isOwner || tx.requested_by === currentUserId) && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await api.cancelOrgTransfer(
                                        selectedOrg.org_id,
                                        tx.transfer_id
                                      );
                                      await loadOrgDetail();
                                      pushToast({
                                        message: t("orgs.transferCancelled"),
                                        tone: "info",
                                      });
                                    } catch (err) {
                                      pushToast({
                                        message: formatFriendlyError(err, t("orgs.loadFailed")),
                                        tone: "warn",
                                      });
                                    }
                                  }}
                                  className="text-[11px] text-[#64748B] hover:underline"
                                >
                                  {t("common.action.cancel")}
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              )}

              {subTab === "bots" && (
                <div className="flex flex-col gap-3">
                  {isAdmin && selectedOrg.status === "active" && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const cleanName = newBotName.trim();
                        if (!cleanName || newBotPerms.length === 0 || issuingBot) return;
                        setIssuingBot(true);
                        try {
                          const res = await api.createToken({
                            token_type: "bot",
                            bot_kind: "organization",
                            organization_id: selectedOrg.org_id,
                            name: cleanName,
                            permissions: newBotPerms,
                            expires_days: newBotExpiresDays ? Number(newBotExpiresDays) : null,
                          });
                          setNewBotName("");
                          setRevealedBotToken(res.token);
                          await loadOrgDetail();
                          pushToast({ message: t("orgs.issueBotSuccess"), tone: "success" });
                        } catch (err) {
                          pushToast({
                            message: formatFriendlyError(err, t("orgs.issueBotFailed")),
                            tone: "warn",
                          });
                        } finally {
                          setIssuingBot(false);
                        }
                      }}
                      className="flex flex-col gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3"
                    >
                      <div className="text-[11px] font-semibold text-[#0F172A]">
                        {t("orgs.issueBotHeading")}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          maxLength={60}
                          value={newBotName}
                          onChange={(e) => setNewBotName(e.target.value)}
                          placeholder={t("orgs.issueBotNamePlaceholder")}
                          className="cue-field min-w-[160px] flex-1 rounded-lg px-2.5 py-1.5"
                        />
                        <CueSelect
                          ariaLabel={t("settings.dev.expiryAria")}
                          size="sm"
                          value={newBotExpiresDays}
                          onValueChange={setNewBotExpiresDays}
                          options={[
                            { value: "", label: t("settings.dev.expiryNever") },
                            { value: "30", label: t("settings.dev.expiryDays", { days: 30 }) },
                            { value: "90", label: t("settings.dev.expiryDays", { days: 90 }) },
                            { value: "365", label: t("settings.dev.expiryDays", { days: 365 }) },
                          ]}
                        />
                        <button
                          type="submit"
                          disabled={issuingBot || !newBotName.trim() || newBotPerms.length === 0}
                          className="rounded-lg bg-[#0E7490] px-3 py-1.5 font-medium text-white disabled:opacity-40"
                        >
                          {t("orgs.issueBotBtn")}
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-[#475569]">
                        {(
                          [
                            "schedule:read",
                            "tasks:read",
                            "tasks:write",
                            "tasks:act",
                            "facts:read",
                            "facts:write",
                            "ingest:run",
                            "radar:read",
                            "rebalance:act",
                          ] as const
                        ).map((permId) => (
                          <label key={permId} className="inline-flex cursor-pointer items-center gap-1">
                            <input
                              type="checkbox"
                              checked={newBotPerms.includes(permId)}
                              onChange={() =>
                                setNewBotPerms((prev) =>
                                  prev.includes(permId)
                                    ? prev.filter((x) => x !== permId)
                                    : [...prev, permId]
                                )
                              }
                            />
                            <span>{t(`settings.dev.perm.${permId}`)}</span>
                          </label>
                        ))}
                      </div>
                      {revealedBotToken && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#A5F3FC] bg-[#ECFEFF] px-3 py-2 text-[11px] text-[#0E7490]">
                          <code className="font-mono-num break-all">{revealedBotToken}</code>
                          <button
                            type="button"
                            onClick={() =>
                              void copyTextWithToast(
                                revealedBotToken,
                                t("settings.dev.tokenCopyLabel"),
                                pushToast
                              )
                            }
                            className="shrink-0 rounded bg-[#0E7490] px-2 py-0.5 text-white"
                          >
                            {t("settings.dev.copyOnce")}
                          </button>
                        </div>
                      )}
                    </form>
                  )}
                  {orgBots.length === 0 ? (
                    <div className="text-[#64748B]">{t("orgs.botsEmpty")}</div>
                  ) : (
                    orgBots.map((b) => {
                      const grantScopeId = botGrantScopeByToken[b.token_id] || "";
                      const existingScopeIds = new Set(
                        (b.grants ?? []).filter((g) => g.status !== "revoked").map((g) => g.scope_id)
                      );
                      const availableOrgScopes = orgScopes.filter(
                        (sc) => !existingScopeIds.has(sc.scope_id)
                      );
                      const auditItems = botAudits[b.token_id] ?? [];
                      return (
                        <div
                          key={b.token_id}
                          className="flex flex-col gap-2 rounded-lg border border-[#E2E8F0] px-3 py-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="font-medium text-[#0F172A]">{b.name}</div>
                              <div className="font-mono-num text-[10px] text-[#64748B]">
                                {b.token_prefix}... · {b.bot_kind || "organization"}
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={async () => {
                                  if (botAuditOpenId === b.token_id) {
                                    setBotAuditOpenId(null);
                                    return;
                                  }
                                  setBotAuditOpenId(b.token_id);
                                  const auditSeq = ++botAuditSeqRef.current;
                                  const reqOrgId = selectedOrgIdRef.current;
                                  try {
                                    const res = await api.listBotAudits(b.token_id, 30);
                                    if (
                                      !mountedRef.current ||
                                      botAuditSeqRef.current !== auditSeq ||
                                      selectedOrgIdRef.current !== reqOrgId
                                    ) {
                                      return;
                                    }
                                    setBotAudits((prev) => ({ ...prev, [b.token_id]: res.items }));
                                  } catch {
                                    if (
                                      !mountedRef.current ||
                                      botAuditSeqRef.current !== auditSeq ||
                                      selectedOrgIdRef.current !== reqOrgId
                                    ) {
                                      return;
                                    }
                                    setBotAudits((prev) => ({ ...prev, [b.token_id]: [] }));
                                  }
                                }}
                                className="text-[11px] text-[#0E7490] hover:underline"
                              >
                                {t("settings.dev.auditBtn")}
                              </button>
                              {b.revoked_at ? (
                                <span className="text-[10px] text-[#94A3B8]">
                                  {t("settings.dev.revoked")}
                                </span>
                              ) : !isArchivedOrg ? (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await api.revokeToken(b.token_id);
                                      await loadOrgDetail();
                                      pushToast({
                                        message: t("settings.dev.revokedToast"),
                                        tone: "info",
                                      });
                                    } catch (err) {
                                      pushToast({
                                        message: formatFriendlyError(
                                          err,
                                          t("orgs.botRevokeFailed")
                                        ),
                                        tone: "warn",
                                      });
                                    }
                                  }}
                                  className="text-[11px] text-[#DC2626] hover:underline"
                                >
                                  {t("settings.dev.revokeBtn")}
                                </button>
                              ) : null}
                            </div>
                          </div>

                          <div className="flex flex-col gap-1 border-t border-[#F1F5F9] pt-2 text-[11px]">
                            {(b.grants ?? []).length === 0 ? (
                              <div className="text-[#94A3B8]">{t("orgs.botGrantsEmpty")}</div>
                            ) : (
                              (b.grants ?? []).map((g) => {
                                const scName =
                                  orgScopes.find((s) => s.scope_id === g.scope_id)?.name ||
                                  scopes.find((s) => s.scope_id === g.scope_id)?.name ||
                                  g.scope_id;
                                const isScopeAdmin = (membersByScope[g.scope_id] ?? []).some(
                                  (m) =>
                                    m.user_id === currentUserId &&
                                    (m.role === "OWNER" || m.role === "ADMIN")
                                );
                                return (
                                  <div
                                    key={g.grant_id}
                                    className="flex flex-wrap items-center justify-between gap-2"
                                  >
                                    <span className="text-[#475569]">
                                      {scName} ·{" "}
                                      <span
                                        className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                          g.status === "active"
                                            ? "bg-[#ECFDF5] text-[#047857]"
                                            : g.status === "pending"
                                              ? "bg-[#FEF3C7] text-[#92400E]"
                                              : g.status === "paused"
                                                ? "bg-[#F1F5F9] text-[#475569]"
                                                : "bg-[#FEF2F2] text-[#B91C1C]"
                                        }`}
                                      >
                                        {t(`orgs.botGrantStatus.${g.status}`)}
                                      </span>{" "}
                                      · v{g.grant_version}
                                    </span>
                                    {!isArchivedOrg && !b.revoked_at && g.status !== "revoked" && (
                                      <div className="flex items-center gap-2">
                                        {isScopeAdmin && g.status !== "active" && (
                                          <button
                                            type="button"
                                            onClick={async () => {
                                              try {
                                                await api.patchBotGrant(b.token_id, g.grant_id, {
                                                  status: "active",
                                                });
                                                await loadOrgDetail();
                                                pushToast({
                                                  message: t("orgs.botGrantSaved"),
                                                  tone: "success",
                                                });
                                              } catch (err) {
                                                pushToast({
                                                  message: formatFriendlyError(
                                                    err,
                                                    t("orgs.botGrantFailed")
                                                  ),
                                                  tone: "warn",
                                                });
                                              }
                                            }}
                                            className="text-[#047857] hover:underline"
                                          >
                                            {g.status === "paused"
                                              ? t("settings.dev.grantResume")
                                              : t("settings.dev.grantApprove")}
                                          </button>
                                        )}
                                        {g.status === "active" && (
                                          <button
                                            type="button"
                                            onClick={async () => {
                                              try {
                                                await api.patchBotGrant(b.token_id, g.grant_id, {
                                                  status: "paused",
                                                });
                                                await loadOrgDetail();
                                                pushToast({
                                                  message: t("orgs.botGrantSaved"),
                                                  tone: "info",
                                                });
                                              } catch (err) {
                                                pushToast({
                                                  message: formatFriendlyError(
                                                    err,
                                                    t("orgs.botGrantFailed")
                                                  ),
                                                  tone: "warn",
                                                });
                                              }
                                            }}
                                            className="text-[#B45309] hover:underline"
                                          >
                                            {t("settings.dev.grantPause")}
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={async () => {
                                            try {
                                              await api.revokeBotGrant(b.token_id, g.grant_id);
                                              await loadOrgDetail();
                                              pushToast({
                                                message: t("orgs.botGrantSaved"),
                                                tone: "info",
                                              });
                                            } catch (err) {
                                              pushToast({
                                                message: formatFriendlyError(
                                                  err,
                                                  t("orgs.botGrantFailed")
                                                ),
                                                tone: "warn",
                                              });
                                            }
                                          }}
                                          className="text-[#DC2626] hover:underline"
                                        >
                                          {t("common.action.revoke")}
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                );
                              })
                            )}
                          </div>

                          {!b.revoked_at &&
                            selectedOrg.status === "active" &&
                            availableOrgScopes.length > 0 && (
                              <div className="flex flex-wrap items-center gap-2 border-t border-[#F1F5F9] pt-2">
                                <span className="text-[10px] font-medium text-[#64748B]">
                                  {t("orgs.botAddGrantHeading")}
                                </span>
                                <CueSelect
                                  ariaLabel={t("orgs.botAddGrantHeading")}
                                  size="sm"
                                  value={grantScopeId}
                                  onValueChange={(sid) =>
                                    setBotGrantScopeByToken((prev) => ({
                                      ...prev,
                                      [b.token_id]: sid,
                                    }))
                                  }
                                  options={[
                                    { value: "", label: t("orgs.botSelectScopePlaceholder") },
                                    ...availableOrgScopes.map((sc) => ({
                                      value: sc.scope_id,
                                      label: sc.name,
                                    })),
                                  ]}
                                />
                                <button
                                  type="button"
                                  disabled={!grantScopeId}
                                  onClick={async () => {
                                    try {
                                      const perms =
                                        b.permissions && b.permissions.length > 0
                                          ? b.permissions
                                          : ["tasks:read", "schedule:read"];
                                      await api.upsertBotGrant(b.token_id, {
                                        scope_id: grantScopeId,
                                        permissions: perms,
                                      });
                                      setBotGrantScopeByToken((prev) => ({
                                        ...prev,
                                        [b.token_id]: "",
                                      }));
                                      await loadOrgDetail();
                                      pushToast({
                                        message: t("orgs.botGrantSaved"),
                                        tone: "success",
                                      });
                                    } catch (err) {
                                      pushToast({
                                        message: formatFriendlyError(
                                          err,
                                          t("orgs.botGrantFailed")
                                        ),
                                        tone: "warn",
                                      });
                                    }
                                  }}
                                  className="rounded-md bg-[#0F172A] px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-40"
                                >
                                  {t("orgs.botGrantBtn")}
                                </button>
                              </div>
                            )}

                          {botAuditOpenId === b.token_id && (
                            <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2 text-[10px]">
                              {auditItems.length === 0 ? (
                                <div className="text-[#94A3B8]">{t("settings.dev.auditEmpty")}</div>
                              ) : (
                                <div className="flex flex-col gap-1">
                                  {auditItems.map((a) => (
                                    <div
                                      key={a.log_id}
                                      className="flex justify-between gap-2 text-[#475569]"
                                    >
                                      <span className="truncate">
                                        [{a.decision}] {a.action} · {a.summary}
                                      </span>
                                      <span className="shrink-0 font-mono-num text-[#94A3B8]">
                                        {a.created_at ? formatShortDateTime(a.created_at) : ""}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {subTab === "audit" && (
                <div className="flex flex-col gap-2.5">
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      setAuditOffset(0);
                      setAuditAppliedAction(auditActionFilter.trim());
                    }}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <input
                      type="text"
                      value={auditActionFilter}
                      onChange={(e) => setAuditActionFilter(e.target.value)}
                      placeholder={t("orgs.auditFilterPlaceholder")}
                      className="cue-field w-52 rounded-lg px-2.5 py-1 text-[11px]"
                    />
                    <button
                      type="submit"
                      className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-medium text-[#0F172A] hover:border-[#0E7490]"
                    >
                      {t("orgs.auditFilterBtn")}
                    </button>
                  </form>
                  {audits.length === 0 ? (
                    <div className="text-[#64748B]">{t("orgs.auditEmpty")}</div>
                  ) : (
                    <>
                      <div className="flex flex-col gap-1.5">
                        {audits.map((a) => (
                          <div
                            key={a.log_id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] px-3 py-1.5 text-[11px]"
                          >
                            <span>
                              <strong>{a.actor_label}</strong> · {a.action} · {a.summary}
                            </span>
                            <span className="font-mono-num text-[10px] text-[#94A3B8]">
                              {a.created_at ? formatShortDateTime(a.created_at) : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                      {auditTotal > 25 && (
                        <div className="flex items-center justify-between pt-1 text-[11px] text-[#64748B]">
                          <span>
                            {t("orgs.auditPageInfo", {
                              start: auditOffset + 1,
                              end: Math.min(auditOffset + audits.length, auditTotal),
                              total: auditTotal,
                            })}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={auditOffset <= 0}
                              onClick={() => setAuditOffset((prev) => Math.max(0, prev - 25))}
                              className="rounded border border-[#E2E8F0] px-2 py-0.5 disabled:opacity-40"
                            >
                              {t("orgs.auditPrev")}
                            </button>
                            <button
                              type="button"
                              disabled={auditOffset + 25 >= auditTotal}
                              onClick={() => setAuditOffset((prev) => prev + 25)}
                              className="rounded border border-[#E2E8F0] px-2 py-0.5 disabled:opacity-40"
                            >
                              {t("orgs.auditNext")}
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {passwordModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-[1px]"
          onClick={() => {
            if (!confirmBusy) setPasswordModal(null);
          }}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-label={passwordModal.title}
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!confirmPassword || confirmBusy) return;
              setConfirmBusy(true);
              try {
                await passwordModal.onConfirm(confirmPassword);
                setPasswordModal(null);
              } catch (err) {
                pushToast({
                  message: formatFriendlyError(err, t("orgs.confirmFailed")),
                  tone: "warn",
                });
              } finally {
                setConfirmBusy(false);
              }
            }}
            className="w-full max-w-sm rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-xl"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-[#0F172A]">
              <ShieldAlert className="h-4 w-4 text-[#B45309]" />
              <span>{passwordModal.title}</span>
            </div>
            <p className="mt-1.5 text-xs text-[#475569]">{passwordModal.desc}</p>
            <div className="mt-3">
              <PasswordInput
                autoFocus
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder={t("orgs.confirmPasswordPlaceholder")}
                className="cue-field w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => setPasswordModal(null)}
                className="rounded-lg border border-[#CBD5E1] px-3 py-1.5 text-xs text-[#475569]"
              >
                {t("common.action.cancel")}
              </button>
              <button
                type="submit"
                disabled={!confirmPassword || confirmBusy}
                className="rounded-lg bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
              >
                {t("common.action.confirm")}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
