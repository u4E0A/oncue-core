import { useEffect, useState } from "react";
import { Copy, Link2 } from "lucide-react";
import { useT } from "../../i18n";
import { api, formatFriendlyError } from "../../lib/api";
import type { BotKind, BotScopeGrant, Scope, ScopeMember } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { CueSelect } from "../ui/CueSelect";
import { InlineConfirm } from "../ui/InlineConfirm";
import { ScopeGovernanceSection } from "./scopes/ScopeGovernanceSection";
import { ScopeLinksAndBridgesSection } from "./scopes/ScopeLinksAndBridgesSection";
import { ScopeMembersSection } from "./scopes/ScopeMembersSection";

interface ScopesTabProps {
  open: boolean;
  scopes: Scope[];
  membersByScope: Record<string, ScopeMember[]>;
  currentUserId?: string;
  publicBaseUrl: string;
  onCopyText: (txt: string, label: string) => Promise<void>;
  onChanged: () => void;
}

export function ScopesTab({
  open,
  scopes,
  membersByScope,
  currentUserId,
  publicBaseUrl,
  onCopyText,
  onChanged,
}: ScopesTabProps) {
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const scopeInvitesSyncTick = useUIStore((s) => s.scopeInvitesSyncTick);
  const tokensSyncTick = useUIStore((s) => s.tokensSyncTick);
  const orgSyncTick = useUIStore((s) => s.orgSyncTick);

  const [selectedScopeId, setSelectedScopeId] = useState(
    scopes.find((s) => s.effective_tier !== "PERSONAL")?.scope_id || scopes[0]?.scope_id || ""
  );
  const [renameDraft, setRenameDraft] = useState("");
  const [accentDraft, setAccentDraft] = useState("#0E7490");
  const [presetDraft, setPresetDraft] = useState("STANDARD_9_18");
  const [liaisonDraft, setLiaisonDraft] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [leavingSelf, setLeavingSelf] = useState(false);
  const [confirmLeaveSelf, setConfirmLeaveSelf] = useState(false);
  const [generatedInvite, setGeneratedInvite] = useState<string | null>(null);
  const [joinInviteInput, setJoinInviteInput] = useState("");
  const [joiningInvite, setJoiningInvite] = useState(false);
  const [createdBridgeSecret, setCreatedBridgeSecret] = useState<string | null>(null);
  const [outgoingInvites, setOutgoingInvites] = useState<
    Array<{
      invite_id: string;
      invite_kind: string;
      status: string;
      target_username?: string | null;
      target_display_name?: string | null;
      expires_at: string;
    }>
  >([]);
  const [scopeBotGrants, setScopeBotGrants] = useState<
    Array<
      BotScopeGrant & {
        token_name: string;
        token_prefix: string;
        bot_kind: BotKind | null;
        organization_id: string | null;
        token_revoked_at: string | null;
        token_permissions: string[];
      }
    >
  >([]);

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
    setAccentDraft(activeScope.accent_color || "#0E7490");
    setPresetDraft(activeScope.default_work_preset || "STANDARD_9_18");
    setLiaisonDraft(activeScope.liaison_user_id || "");
    setConfirmLeaveSelf(false);
  }, [
    activeScope?.scope_id,
    activeScope?.name,
    activeScope?.accent_color,
    activeScope?.default_work_preset,
    activeScope?.liaison_user_id,
  ]);

  useEffect(() => {
    if (!open || !activeScope || activeScope.effective_tier === "PERSONAL" || !canManageGovernance) {
      setOutgoingInvites([]);
      return;
    }
    let cancelled = false;
    api
      .listScopeInvites(activeScope.scope_id)
      .then((res) => {
        if (!cancelled) {
          setOutgoingInvites(res.items.filter((i) => i.status === "pending"));
        }
      })
      .catch(() => {
        if (!cancelled) setOutgoingInvites([]);
      });
    return () => {
      cancelled = true;
    };
  }, [
    open,
    activeScope?.scope_id,
    activeScope?.effective_tier,
    canManageGovernance,
    scopeInvitesSyncTick,
    orgSyncTick,
  ]);

  useEffect(() => {
    if (!open || !activeScope || activeScope.effective_tier === "PERSONAL" || !canManageGovernance) {
      setScopeBotGrants([]);
      return;
    }
    let cancelled = false;
    api
      .listScopeBotGrants(activeScope.scope_id)
      .then((res) => {
        if (!cancelled) setScopeBotGrants(res.items);
      })
      .catch(() => {
        if (!cancelled) setScopeBotGrants([]);
      });
    return () => {
      cancelled = true;
    };
  }, [
    open,
    activeScope?.scope_id,
    activeScope?.effective_tier,
    canManageGovernance,
    tokensSyncTick,
    orgSyncTick,
  ]);

  if (!activeScope) return null;

  const handleLeaveSelf = async (): Promise<boolean | void> => {
    if (!currentUserId) return;
    setLeavingSelf(true);
    try {
      await api.removeScopeMember(activeScope.scope_id, currentUserId);
      pushToast({ message: t("settings.scopes.leftToast", { name: activeScope.name }), tone: "info" });
      onChanged();
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, t("settings.scopes.leaveFailed")),
        tone: "warn",
      });
      return false;
    } finally {
      setLeavingSelf(false);
    }
  };

  const leaveConfirmControl = canLeaveSelf ? (
    <InlineConfirm
      confirming={confirmLeaveSelf}
      onConfirmingChange={setConfirmLeaveSelf}
      busy={leavingSelf}
      onConfirm={handleLeaveSelf}
      promptText={!canManageGovernance ? t("settings.scopes.leavePrompt", { name: activeScope.name }) : undefined}
      promptClassName="text-[11px] text-[#64748B]"
      triggerLabel={t("settings.scopes.leaveTrigger")}
      confirmLabel={t("settings.scopes.leaveConfirm")}
      cancelLabel={t("common.action.cancel")}
      triggerClassName="rounded-lg border border-[#FECACA] px-2.5 py-1 text-[11px] text-[#DC2626] hover:bg-[#FEF2F2]"
      confirmClassName="rounded-lg bg-[#DC2626] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#B91C1C]"
      cancelClassName="text-[11px] text-[#64748B] hover:text-[#0F172A]"
      confirmWrapperClassName="flex items-center gap-1.5"
    />
  ) : null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-2">
        <CueSelect
          ariaLabel={t("settings.scopes.selectAria")}
          variant="subtle"
          value={activeScope.scope_id}
          onValueChange={(val) => {
            setSelectedScopeId(val);
            setGeneratedInvite(null);
            setCreatedBridgeSecret(null);
          }}
          options={scopes.map((s) => ({
            value: s.scope_id,
            label: s.effective_tier === "PERSONAL" ? t("common.personalSpace") : s.name,
            dotColor: s.accent_color || "#0E7490",
          }))}
          className="min-w-[180px]"
        />
        {activeScope.effective_tier !== "PERSONAL" && canManageGovernance && (
          <button
            type="button"
            onClick={async () => {
              try {
                const inv = await api.createInvite(activeScope.scope_id);
                setGeneratedInvite(`${publicBaseUrl}/?invite=${inv.invite_code}`);
                pushToast({ message: t("settings.scopes.inviteCreated"), tone: "success" });
              } catch (err) {
                pushToast({
                  message: formatFriendlyError(err, t("settings.scopes.inviteFailed")),
                  tone: "warn",
                });
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white"
          >
            <Link2 className="h-3.5 w-3.5" />
            {t("settings.scopes.createInvite")}
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 text-xs">
        <input
          type="text"
          value={joinInviteInput}
          onChange={(e) => setJoinInviteInput(e.target.value)}
          placeholder={t("settings.scopes.joinInvitePlaceholder")}
          aria-label={t("settings.scopes.joinInvitePlaceholder")}
          className="cue-field min-w-[180px] flex-1 rounded-lg px-2.5 py-1 text-xs"
        />
        <button
          type="button"
          disabled={joiningInvite || !joinInviteInput.trim()}
          onClick={async () => {
            const raw = joinInviteInput.trim();
            let code = raw;
            try {
              const u = new URL(raw);
              const q = u.searchParams.get("invite");
              if (q) code = q.trim();
            } catch {
              // raw invite code
            }
            if (!code) return;
            setJoiningInvite(true);
            try {
              await api.acceptInvite(code);
              setJoinInviteInput("");
              pushToast({ message: t("settings.scopes.joinInviteSuccess"), tone: "success" });
              onChanged();
            } catch (err) {
              pushToast({
                message: formatFriendlyError(err, t("settings.scopes.joinInviteFailed")),
                tone: "warn",
              });
            } finally {
              setJoiningInvite(false);
            }
          }}
          className="rounded-lg bg-[#0E7490] px-3 py-1 text-xs font-medium text-white hover:bg-[#155E75] disabled:opacity-45"
        >
          {t("settings.scopes.joinInviteBtn")}
        </button>
      </div>

      {activeScope.effective_tier === "PERSONAL" ? (
        <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4 text-xs text-[#475569]">
          <div className="font-semibold text-[#0F172A]">{t("common.personalSpace")}</div>
          <p className="mt-1.5 leading-relaxed">{t("settings.scopes.personalDesc")}</p>
        </div>
      ) : (
        <>
          {activeScope.organization_id && (
            <div className="flex items-center justify-between rounded-lg border border-[#A5F3FC] bg-[#ECFEFF]/60 px-3 py-2 text-[11px] text-[#155E75]">
              <span>{t("settings.scopes.orgManagedBadge", { orgId: activeScope.organization_id })}</span>
            </div>
          )}

          {generatedInvite && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[#A5F3FC] bg-[#ECFEFF]/75 px-3 py-2">
              <span className="truncate font-mono-num text-[11px] text-[#0E7490]">
                {generatedInvite}
              </span>
              <button
                type="button"
                onClick={() => void onCopyText(generatedInvite, t("settings.scopes.inviteLabel"))}
                className="inline-flex shrink-0 items-center gap-1 rounded bg-white px-2 py-1 text-[11px] font-medium text-[#0F172A]"
              >
                <Copy className="h-3 w-3" />
                {t("common.action.copy")}
              </button>
            </div>
          )}

          {outgoingInvites.length > 0 && (
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
              <div className="mb-2 text-[11px] font-semibold text-[#0F172A]">
                {t("settings.scopes.pendingInvitesHeading")}
              </div>
              <div className="flex flex-col gap-1.5">
                {outgoingInvites.map((inv) => (
                  <div
                    key={inv.invite_id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[11px]"
                  >
                    <span className="truncate text-[#334155]">
                      {inv.target_display_name ||
                        (inv.target_username ? `@${inv.target_username}` : inv.invite_id)}
                      <span className="ml-1.5 text-[#94A3B8]">({inv.invite_kind})</span>
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.revokeScopeInvite(activeScope.scope_id, inv.invite_id);
                          setOutgoingInvites((prev) =>
                            prev.filter((x) => x.invite_id !== inv.invite_id)
                          );
                          pushToast({ message: t("settings.scopes.inviteRevoked"), tone: "info" });
                        } catch (err) {
                          pushToast({
                            message: formatFriendlyError(err, t("settings.scopes.inviteRevokeFailed")),
                            tone: "warn",
                          });
                        }
                      }}
                      className="shrink-0 text-[#DC2626] hover:underline"
                    >
                      {t("common.action.revoke")}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {canManageGovernance ? (
            <div className="flex flex-col gap-2.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-medium text-[#475569]">
                  {t("settings.scopes.nameLabel")}
                </span>
                <input
                  type="text"
                  aria-label={t("settings.scopes.nameLabel")}
                  value={renameDraft}
                  maxLength={40}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  className="cue-field min-w-[160px] flex-1 rounded-lg px-2.5 py-1 text-xs"
                />
                <button
                  type="button"
                  disabled={
                    savingName ||
                    !renameDraft.trim() ||
                    (renameDraft.trim() === activeScope.name &&
                      accentDraft === (activeScope.accent_color || "#0E7490") &&
                      presetDraft === (activeScope.default_work_preset || "STANDARD_9_18") &&
                      liaisonDraft === (activeScope.liaison_user_id || ""))
                  }
                  onClick={async () => {
                    const cleanName = renameDraft.trim();
                    if (!cleanName) return;
                    setSavingName(true);
                    try {
                      await api.updateScope(activeScope.scope_id, {
                        name: cleanName,
                        accent_color: accentDraft,
                        default_work_preset: presetDraft,
                        ...(liaisonDraft ? { liaison_user_id: liaisonDraft } : {}),
                      });
                      pushToast({
                        message: t("settings.scopes.settingsSaved"),
                        tone: "success",
                      });
                      onChanged();
                    } catch (err) {
                      pushToast({
                        message: formatFriendlyError(err, t("settings.scopes.settingsSaveFailed")),
                        tone: "warn",
                      });
                    } finally {
                      setSavingName(false);
                    }
                  }}
                  className="rounded-lg bg-[#0F172A] px-3 py-1 text-xs font-medium text-white disabled:opacity-45"
                >
                  {savingName ? t("common.action.saving") : t("common.action.save")}
                </button>
                {leaveConfirmControl}
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px]">
                <div className="flex items-center gap-1.5">
                  <span className="text-[#475569]">{t("settings.scopes.accentLabel")}</span>
                  {["#0E7490", "#4F46E5", "#157347", "#D97706", "#DC2626", "#7C3AED"].map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      aria-label={hex}
                      onClick={() => setAccentDraft(hex)}
                      style={{ backgroundColor: hex }}
                      className={`h-4 w-4 rounded-full border ${
                        accentDraft.toLowerCase() === hex.toLowerCase()
                          ? "border-[#0F172A] ring-2 ring-[#0F172A]/20"
                          : "border-white"
                      }`}
                    />
                  ))}
                  <input
                    type="text"
                    aria-label={t("settings.scopes.accentLabel")}
                    value={accentDraft}
                    maxLength={7}
                    onChange={(e) => setAccentDraft(e.target.value)}
                    className="cue-field font-mono-num w-20 rounded px-1.5 py-0.5 text-[11px]"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[#475569]">{t("settings.scopes.workPresetLabel")}</span>
                  <CueSelect
                    ariaLabel={t("settings.scopes.workPresetLabel")}
                    size="sm"
                    value={presetDraft}
                    onValueChange={setPresetDraft}
                    options={[
                      { value: "STANDARD_9_18", label: t("settings.scopes.presetStandard") },
                      { value: "DEV_10_20", label: t("settings.scopes.presetDev") },
                      { value: "CUSTOM", label: t("settings.scopes.presetCustom") },
                    ]}
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[#475569]">{t("settings.scopes.liaisonLabel")}</span>
                  <CueSelect
                    ariaLabel={t("settings.scopes.liaisonLabel")}
                    size="sm"
                    value={liaisonDraft}
                    onValueChange={setLiaisonDraft}
                    options={activeMembers
                      .filter((m) => m.status === "ACTIVE")
                      .map((m) => ({ value: m.user_id, label: m.display_name }))}
                  />
                </div>
              </div>
            </div>
          ) : (
            leaveConfirmControl && (
              <div className="flex items-center justify-end">{leaveConfirmControl}</div>
            )
          )}

          <ScopeGovernanceSection
            activeScope={activeScope}
            canManageGovernance={canManageGovernance}
            onChanged={onChanged}
          />

          <ScopeMembersSection
            open={open}
            activeScope={activeScope}
            activeMembers={activeMembers}
            actorMember={actorMember}
            currentUserId={currentUserId}
            publicBaseUrl={publicBaseUrl}
            onGeneratedInvite={setGeneratedInvite}
            onChanged={onChanged}
          />

          <ScopeLinksAndBridgesSection
            open={open}
            scopes={scopes}
            activeScope={activeScope}
            createdBridgeSecret={createdBridgeSecret}
            setCreatedBridgeSecret={setCreatedBridgeSecret}
            onChanged={onChanged}
          />

          {canManageGovernance && (
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
              <div className="mb-2 text-[11px] font-semibold text-[#0F172A]">
                {t("settings.scopes.botGrantsHeading")}
              </div>
              {scopeBotGrants.length === 0 ? (
                <div className="text-[11px] text-[#94A3B8]">
                  {t("settings.scopes.botGrantsEmpty")}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {scopeBotGrants.map((g) => (
                    <div
                      key={g.grant_id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[11px]"
                    >
                      <div className="min-w-0">
                        <span className="font-medium text-[#0F172A]">{g.token_name}</span>
                        <span className="font-mono-num ml-1.5 text-[10px] text-[#64748B]">
                          {g.token_prefix}... · {g.bot_kind || "workspace"} ·{" "}
                          {t(`settings.dev.grantStatus.${g.status}`)} · v{g.grant_version}
                        </span>
                      </div>
                      {!g.token_revoked_at && g.status !== "revoked" && (
                        <div className="flex items-center gap-2">
                          {g.status !== "active" && (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  const res = await api.patchBotGrant(g.token_id, g.grant_id, {
                                    status: "active",
                                  });
                                  setScopeBotGrants((prev) =>
                                    prev.map((x) =>
                                      x.grant_id === g.grant_id ? { ...x, ...res.grant } : x
                                    )
                                  );
                                  pushToast({
                                    message: t("settings.scopes.botGrantUpdated"),
                                    tone: "success",
                                  });
                                } catch (err) {
                                  pushToast({
                                    message: formatFriendlyError(
                                      err,
                                      t("settings.scopes.botGrantFailed")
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
                                  const res = await api.patchBotGrant(g.token_id, g.grant_id, {
                                    status: "paused",
                                  });
                                  setScopeBotGrants((prev) =>
                                    prev.map((x) =>
                                      x.grant_id === g.grant_id ? { ...x, ...res.grant } : x
                                    )
                                  );
                                  pushToast({
                                    message: t("settings.scopes.botGrantUpdated"),
                                    tone: "info",
                                  });
                                } catch (err) {
                                  pushToast({
                                    message: formatFriendlyError(
                                      err,
                                      t("settings.scopes.botGrantFailed")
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
                                const res = await api.revokeBotGrant(g.token_id, g.grant_id);
                                setScopeBotGrants((prev) =>
                                  prev.map((x) =>
                                    x.grant_id === g.grant_id ? { ...x, ...res.grant } : x
                                  )
                                );
                                pushToast({
                                  message: t("settings.scopes.botGrantUpdated"),
                                  tone: "info",
                                });
                              } catch (err) {
                                pushToast({
                                  message: formatFriendlyError(
                                    err,
                                    t("settings.scopes.botGrantFailed")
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
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
