import { useRef, useState } from "react";
import { ChevronDown, ChevronUp, Plus, ShieldCheck } from "lucide-react";
import { formatIntlList, useT } from "../../../i18n";
import { api, formatFriendlyError } from "../../../lib/api";
import { formatShortDateTime } from "../../../lib/dateUtils";
import type { BotAuditLog, BotKind, Organization, Scope, ScopeMember } from "../../../lib/types";
import { useUIStore } from "../../../store/uiStore";
import { CueSelect } from "../../ui/CueSelect";
import { CueSwitch } from "../../ui/CueSwitch";
import { InlineConfirm } from "../../ui/InlineConfirm";
import type { DeveloperTokenItem } from "../DeveloperTab";

const PERMISSION_KEYS = [
  "schedule:read",
  "tasks:read",
  "tasks:write",
  "tasks:act",
  "facts:read",
  "facts:write",
  "ingest:run",
  "radar:read",
  "rebalance:act",
  "scopes:admin",
  "bridges:manage",
  "webhooks:manage",
] as const;

const DEFAULT_TOKEN_PERMISSIONS = [
  "tasks:read",
  "tasks:write",
  "schedule:read",
  "facts:read",
  "facts:write",
  "ingest:run",
];

interface DeveloperTokensSectionProps {
  tokens: DeveloperTokenItem[];
  setTokens: (items: DeveloperTokenItem[]) => void;
  scopes: Scope[];
  orgs?: Organization[];
  membersByScope?: Record<string, ScopeMember[]>;
  currentUserId?: string;
  onCopyText: (txt: string, label: string) => Promise<void>;
}

export function DeveloperTokensSection({
  tokens,
  setTokens,
  scopes,
  orgs = [],
  membersByScope = {},
  currentUserId,
  onCopyText,
}: DeveloperTokensSectionProps) {
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const personalScope = scopes.find((s) => s.effective_tier === "PERSONAL");
  const teamScopes = scopes.filter((s) => s.effective_tier !== "PERSONAL");
  const scopeNameMap = Object.fromEntries(scopes.map((s) => [s.scope_id, s.name]));

  const [newTokenName, setNewTokenName] = useState("");
  const [newTokenType, setNewTokenType] = useState<"pat" | "bot">("pat");
  const [botKind, setBotKind] = useState<BotKind>("workspace");
  const [botOrgId, setBotOrgId] = useState<string>("");
  const [allowDirectWrite, setAllowDirectWrite] = useState(false);
  const [selectedScopeIds, setSelectedScopeIds] = useState<string[]>([]);
  const [selectedPerms, setSelectedPerms] = useState<string[]>(DEFAULT_TOKEN_PERMISSIONS);
  const [expiresDays, setExpiresDays] = useState<string>("");
  const [showAdvancedTokenOpts, setShowAdvancedTokenOpts] = useState(false);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [confirmRevokeTokenId, setConfirmRevokeTokenId] = useState<string | null>(null);
  const [auditOpenTokenId, setAuditOpenTokenId] = useState<string | null>(null);
  const [auditLogsByToken, setAuditLogsByToken] = useState<Record<string, BotAuditLog[]>>({});
  const [addGrantScopeByToken, setAddGrantScopeByToken] = useState<Record<string, string>>({});
  const [addGrantPermsByToken, setAddGrantPermsByToken] = useState<Record<string, string[]>>({});
  const [addGrantExpiresByToken, setAddGrantExpiresByToken] = useState<Record<string, string>>({});
  const [editingGrantId, setEditingGrantId] = useState<string | null>(null);
  const [editingGrantPerms, setEditingGrantPerms] = useState<string[]>([]);
  const [savingGrantId, setSavingGrantId] = useState<string | null>(null);
  const [creatingToken, setCreatingToken] = useState(false);
  const auditSeqRef = useRef(0);

  const adminOrgs = orgs.filter((o) => o.my_role === "OWNER" || o.my_role === "ADMIN");
  const selectableScopes =
    newTokenType === "bot" && botKind === "personal"
      ? personalScope
        ? [personalScope]
        : []
      : newTokenType === "bot" && botKind === "organization" && botOrgId
        ? teamScopes.filter((s) => s.organization_id === botOrgId)
        : teamScopes;

  const toggleTokenType = (nextType: "pat" | "bot") => {
    setNewTokenType(nextType);
    setSelectedScopeIds([]);
    setAllowDirectWrite(false);
    if (nextType === "bot" && botKind === "workspace" && teamScopes.length === 1) {
      setSelectedScopeIds([teamScopes[0].scope_id]);
    }
  };

  const toggleBotKind = (nextKind: BotKind) => {
    setBotKind(nextKind);
    setAllowDirectWrite(false);
    if (nextKind === "personal" && personalScope) {
      setSelectedScopeIds([personalScope.scope_id]);
    } else {
      setSelectedScopeIds([]);
    }
    if (nextKind === "organization" && !adminOrgs.some((o) => o.org_id === botOrgId)) {
      setBotOrgId(adminOrgs[0]?.org_id || "");
    }
  };

  const toggleScopeSelection = (sid: string) => {
    setSelectedScopeIds((prev) =>
      prev.includes(sid) ? prev.filter((x) => x !== sid) : [...prev, sid]
    );
  };

  const togglePerm = (perm: string) => {
    setSelectedPerms((prev) =>
      prev.includes(perm) ? prev.filter((x) => x !== perm) : [...prev, perm]
    );
  };

  const refreshTokens = async () => {
    const list = await api.listTokens();
    setTokens(list.items);
  };

  const handleCreateToken = async () => {
    if (creatingToken) return;
    const name = newTokenName.trim();
    if (!name || name.length > 60) {
      pushToast({ message: t("settings.dev.errNameLen"), tone: "warn" });
      return;
    }
    if (newTokenType === "bot" && botKind === "organization" && !botOrgId) {
      pushToast({ message: t("settings.dev.errBotOrg"), tone: "warn" });
      return;
    }
    if (newTokenType === "bot" && botKind !== "organization" && selectedScopeIds.length === 0) {
      pushToast({ message: t("settings.dev.errBotScope"), tone: "warn" });
      return;
    }
    if (selectedPerms.length === 0) {
      pushToast({ message: t("settings.dev.errPerms"), tone: "warn" });
      return;
    }
    setCreatingToken(true);
    try {
      const res = await api.createToken({
        token_type: newTokenType,
        name,
        permissions: selectedPerms,
        allowed_scope_ids: selectedScopeIds.length > 0 ? selectedScopeIds : null,
        expires_days: expiresDays ? Number(expiresDays) : null,
        bot_kind: newTokenType === "bot" ? botKind : undefined,
        organization_id: newTokenType === "bot" && botKind === "organization" ? botOrgId : undefined,
        allow_direct_write: newTokenType === "bot" && botKind === "personal" ? allowDirectWrite : false,
      });
      setRevealedToken(res.token);
      setNewTokenName("");
      await refreshTokens();
      pushToast({ message: t("settings.dev.tokenIssued"), tone: "success" });
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, t("settings.dev.tokenIssueFailed")),
        tone: "warn",
      });
    } finally {
      setCreatingToken(false);
    }
  };

  const handleToggleAudit = async (tokenId: string) => {
    if (auditOpenTokenId === tokenId) {
      auditSeqRef.current++;
      setAuditOpenTokenId(null);
      return;
    }
    const seq = ++auditSeqRef.current;
    setAuditOpenTokenId(tokenId);
    try {
      const res = await api.listBotAudits(tokenId, 30);
      if (auditSeqRef.current !== seq) return;
      setAuditLogsByToken((prev) => ({ ...prev, [tokenId]: res.items }));
    } catch {
      if (auditSeqRef.current !== seq) return;
      setAuditLogsByToken((prev) => ({ ...prev, [tokenId]: [] }));
    }
  };

  return (
    <div>
      <div className="mb-2 font-semibold text-[#0F172A]">{t("settings.dev.tokensHeading")}</div>
      <div className="flex flex-wrap gap-2">
        <CueSelect
          ariaLabel={t("settings.dev.tokenTypeAria")}
          size="sm"
          value={newTokenType}
          onValueChange={(v) => toggleTokenType(v as "pat" | "bot")}
          options={[
            { value: "pat", label: t("settings.dev.tokenTypePat") },
            { value: "bot", label: t("settings.dev.tokenTypeBot") },
          ]}
        />
        {newTokenType === "bot" && (
          <CueSelect<BotKind>
            ariaLabel={t("settings.dev.botKindAria")}
            size="sm"
            value={botKind}
            onValueChange={toggleBotKind}
            options={[
              { value: "personal", label: t("settings.dev.botKindPersonal") },
              { value: "workspace", label: t("settings.dev.botKindWorkspace") },
              { value: "organization", label: t("settings.dev.botKindOrg") },
            ]}
          />
        )}
        {newTokenType === "bot" && botKind === "organization" && (
          <CueSelect
            ariaLabel={t("settings.dev.botOrgAria")}
            size="sm"
            value={botOrgId}
            onValueChange={(nextOrgId) => {
              setBotOrgId(nextOrgId);
              setSelectedScopeIds([]);
            }}
            options={
              adminOrgs.length > 0
                ? adminOrgs.map((o) => ({ value: o.org_id, label: o.name }))
                : [{ value: "", label: t("settings.dev.noOrgsOption") }]
            }
          />
        )}
        <input
          type="text"
          value={newTokenName}
          onChange={(e) => setNewTokenName(e.target.value)}
          placeholder={t("settings.dev.tokenNamePlaceholder")}
          className="cue-field min-w-[160px] flex-1 rounded-lg px-2.5 py-1.5"
        />
        <CueSelect
          ariaLabel={t("settings.dev.expiryAria")}
          size="sm"
          value={expiresDays}
          onValueChange={setExpiresDays}
          options={[
            { value: "", label: t("settings.dev.expiryNever") },
            { value: "7", label: t("settings.dev.expiryDays", { days: 7 }) },
            { value: "30", label: t("settings.dev.expiryDays", { days: 30 }) },
            { value: "90", label: t("settings.dev.expiryDays", { days: 90 }) },
            { value: "365", label: t("settings.dev.expiryDays", { days: 365 }) },
          ]}
        />
        <button
          type="button"
          disabled={
            creatingToken ||
            !newTokenName.trim() ||
            (newTokenType === "bot" && botKind !== "organization" && selectedScopeIds.length === 0) ||
            (newTokenType === "bot" && botKind === "organization" && !botOrgId)
          }
          onClick={() => void handleCreateToken()}
          className="inline-flex items-center gap-1 rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" />
          {t("settings.dev.issueBtn")}
        </button>
      </div>

      {(newTokenType === "bot" || teamScopes.length > 0) && (
        <div className="mt-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 text-[11px]">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="font-medium text-[#475569]">
              {newTokenType === "bot"
                ? t("settings.dev.botScopeLabel")
                : t("settings.dev.patScopeLabel")}
            </span>
            <button
              type="button"
              onClick={() => setShowAdvancedTokenOpts((v) => !v)}
              className="inline-flex items-center gap-0.5 text-[#0E7490] hover:underline"
            >
              {showAdvancedTokenOpts
                ? t("settings.dev.hidePerms")
                : t("settings.dev.showPerms", { count: selectedPerms.length })}
              {showAdvancedTokenOpts ? (
                <ChevronUp className="h-3 w-3" />
              ) : (
                <ChevronDown className="h-3 w-3" />
              )}
            </button>
          </div>
          {selectableScopes.length === 0 ? (
            <div className="text-[#94A3B8]">{t("settings.dev.noTeamScopes")}</div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {selectableScopes.map((sc) => (
                <label
                  key={sc.scope_id}
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[#0F172A]"
                >
                  <input
                    type="checkbox"
                    checked={selectedScopeIds.includes(sc.scope_id)}
                    onChange={() => toggleScopeSelection(sc.scope_id)}
                    className="accent-[#0E7490]"
                  />
                  <span>{sc.effective_tier === "PERSONAL" ? t("common.personalSpace") : sc.name}</span>
                </label>
              ))}
            </div>
          )}
          {newTokenType === "bot" && botKind === "personal" && (
            <div className="mt-2 flex items-center justify-between gap-3 rounded border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-2">
              <div>
                <div className="font-medium text-[#92400E]">{t("settings.dev.directWriteTitle")}</div>
                <div className="text-[10px] text-[#B45309]">{t("settings.dev.directWriteDesc")}</div>
              </div>
              <CueSwitch
                checked={allowDirectWrite}
                onCheckedChange={setAllowDirectWrite}
                ariaLabel={t("settings.dev.directWriteTitle")}
                tone="ink"
              />
            </div>
          )}
          {showAdvancedTokenOpts && (
            <div className="mt-2 flex flex-wrap gap-1.5 border-t border-[#E2E8F0] pt-2">
              {PERMISSION_KEYS.map((permId) => (
                <label
                  key={permId}
                  className="inline-flex cursor-pointer items-center gap-1 rounded bg-white px-2 py-0.5 text-[10px] text-[#475569]"
                >
                  <input
                    type="checkbox"
                    checked={selectedPerms.includes(permId)}
                    onChange={() => togglePerm(permId)}
                    className="accent-[#0E7490]"
                  />
                  <span>{t(`settings.dev.perm.${permId}`)}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      )}

      {revealedToken && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-[#10B981]/40 bg-[#ECFDF5] px-3 py-2">
          <span className="truncate font-mono-num text-[11px] text-[#047857]">
            {revealedToken}
          </span>
          <button
            type="button"
            onClick={() => void onCopyText(revealedToken, t("settings.dev.tokenCopyLabel"))}
            className="shrink-0 rounded bg-white px-2 py-0.5 text-[11px] font-medium text-[#0F172A]"
          >
            {t("settings.dev.copyOnce")}
          </button>
        </div>
      )}

      {tokens.length > 0 && (
        <div className="mt-2 flex flex-col gap-1.5">
          {tokens.map((tok) => {
            const scopeNames = tok.allowed_scope_ids
              ? formatIntlList(tok.allowed_scope_ids.map((id) => scopeNameMap[id] || id))
              : "";
            const isBot = tok.token_type === "bot";
            const audits = auditLogsByToken[tok.token_id] ?? [];
            return (
              <div
                key={tok.token_id}
                className="flex flex-col gap-2 rounded-lg border border-[#E2E8F0] px-3 py-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-medium text-[#0F172A]">{tok.name}</span>
                    <span className="ml-2 font-mono-num text-[11px] text-[#64748B]">
                      {tok.token_prefix}... · {tok.token_type.toUpperCase()}
                      {tok.bot_kind ? ` · ${t(`settings.dev.botKindBadge.${tok.bot_kind}`)}` : ""}
                    </span>
                    <div className="mt-0.5 flex flex-wrap gap-2 text-[10px] text-[#64748B]">
                      {scopeNames && (
                        <span>{t("settings.dev.scopesPrefix", { names: scopeNames })}</span>
                      )}
                      {isBot && tok.bot_kind === "personal" && (
                        <span>
                          {tok.allow_direct_write
                            ? t("settings.dev.directWriteOn")
                            : t("settings.dev.directWriteOff")}
                        </span>
                      )}
                      <span>
                        {tok.expires_at
                          ? t("settings.dev.expiresPrefix", {
                              date: formatShortDateTime(tok.expires_at),
                            })
                          : t("settings.dev.neverExpires")}
                      </span>
                      {tok.last_used_at && (
                        <span>
                          {t("settings.dev.lastUsedPrefix", {
                            date: formatShortDateTime(tok.last_used_at),
                          })}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {isBot && (
                      <button
                        type="button"
                        onClick={() => void handleToggleAudit(tok.token_id)}
                        className="inline-flex items-center gap-1 text-[11px] text-[#0E7490] hover:underline"
                      >
                        <ShieldCheck className="h-3 w-3" />
                        {t("settings.dev.auditBtn")}
                      </button>
                    )}
                    {tok.revoked_at ? (
                      <span className="text-[11px] text-[#94A3B8]">{t("settings.dev.revoked")}</span>
                    ) : (
                      <InlineConfirm
                        confirming={confirmRevokeTokenId === tok.token_id}
                        onConfirmingChange={(next) =>
                          setConfirmRevokeTokenId(next ? tok.token_id : null)
                        }
                        onConfirm={async () => {
                          try {
                            await api.revokeToken(tok.token_id);
                            await refreshTokens();
                            pushToast({ message: t("settings.dev.revokedToast"), tone: "info" });
                          } catch (err) {
                            pushToast({
                              message: formatFriendlyError(err, t("settings.dev.revokeFailed")),
                              tone: "warn",
                            });
                            return false;
                          }
                        }}
                        triggerLabel={t("settings.dev.revokeBtn")}
                        confirmLabel={t("settings.dev.revokeConfirm")}
                        cancelLabel={t("common.action.cancel")}
                        triggerClassName="text-[11px] text-[#DC2626] hover:underline"
                        confirmClassName="rounded bg-[#DC2626] px-2 py-0.5 text-[11px] font-medium text-white"
                        cancelClassName="text-[11px] text-[#64748B] hover:text-[#0F172A]"
                        confirmWrapperClassName="flex items-center gap-1.5"
                      />
                    )}
                  </div>
                </div>

                {isBot && tok.grants && tok.grants.length > 0 && (
                  <div className="flex flex-col gap-1 border-t border-[#F1F5F9] pt-1.5 text-[10px]">
                    {tok.grants.map((g) => (
                      <div key={g.grant_id} className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[#475569]">
                          {scopeNameMap[g.scope_id] || g.scope_id} ·{" "}
                          <span className="font-medium">
                            {t(`settings.dev.grantStatus.${g.status}`)}
                          </span>{" "}
                          · v{g.grant_version}
                        </span>
                        {!tok.revoked_at && g.status !== "revoked" && (() => {
                          const gScope = scopes.find((s) => s.scope_id === g.scope_id);
                          const isPersonalGrant =
                            gScope?.effective_tier === "PERSONAL" ||
                            (Boolean(currentUserId) && g.scope_id === `personal/${currentUserId}`);
                          const isScopeAdm = Boolean(
                            currentUserId &&
                              (membersByScope[g.scope_id] ?? []).some(
                                (m) =>
                                  m.user_id === currentUserId &&
                                  m.status === "ACTIVE" &&
                                  (m.role === "OWNER" || m.role === "ADMIN")
                              )
                          );
                          const isOrgAdm = Boolean(
                            gScope?.organization_id &&
                              adminOrgs.some(
                                (o) => o.org_id === gScope.organization_id && o.status === "active"
                              )
                          );
                          const canApproveGrant =
                            !currentUserId || isPersonalGrant || isScopeAdm || isOrgAdm;
                          return (
                          <div className="flex items-center gap-2">
                            {g.status !== "active" && canApproveGrant && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await api.patchBotGrant(tok.token_id, g.grant_id, {
                                      status: "active",
                                    });
                                    await refreshTokens();
                                    pushToast({
                                      message: t("settings.dev.grantUpdated"),
                                      tone: "success",
                                    });
                                  } catch (err) {
                                    pushToast({
                                      message: formatFriendlyError(
                                        err,
                                        t("settings.dev.grantFailed")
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
                                    await api.patchBotGrant(tok.token_id, g.grant_id, {
                                      status: "paused",
                                    });
                                    await refreshTokens();
                                    pushToast({
                                      message: t("settings.dev.grantUpdated"),
                                      tone: "info",
                                    });
                                  } catch (err) {
                                    pushToast({
                                      message: formatFriendlyError(
                                        err,
                                        t("settings.dev.grantFailed")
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
                                  await api.revokeBotGrant(tok.token_id, g.grant_id);
                                  await refreshTokens();
                                  pushToast({
                                    message: t("settings.dev.grantUpdated"),
                                    tone: "info",
                                  });
                                } catch (err) {
                                  pushToast({
                                    message: formatFriendlyError(
                                      err,
                                      t("settings.dev.grantFailed")
                                    ),
                                    tone: "warn",
                                  });
                                }
                              }}
                              className="text-[#DC2626] hover:underline"
                            >
                              {t("common.action.revoke")}
                            </button>
                            {canApproveGrant && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (editingGrantId === g.grant_id) {
                                    setEditingGrantId(null);
                                  } else {
                                    setEditingGrantId(g.grant_id);
                                    setEditingGrantPerms(
                                      g.permissions && g.permissions.length > 0
                                        ? [...g.permissions]
                                        : [...DEFAULT_TOKEN_PERMISSIONS]
                                    );
                                  }
                                }}
                                className="text-[#0E7490] hover:underline"
                              >
                                {t("settings.dev.grantEditPerms")}
                              </button>
                            )}
                          </div>
                          );
                        })()}
                        {editingGrantId === g.grant_id && (
                          <div className="mt-1 flex w-full flex-col gap-1.5 rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2">
                            <div className="flex flex-wrap gap-1">
                              {PERMISSION_KEYS.map((perm) => {
                                const checked = editingGrantPerms.includes(perm);
                                return (
                                  <button
                                    key={perm}
                                    type="button"
                                    onClick={() =>
                                      setEditingGrantPerms((prev) =>
                                        prev.includes(perm)
                                          ? prev.filter((x) => x !== perm)
                                          : [...prev, perm]
                                      )
                                    }
                                    className={`rounded-full border px-2 py-0.5 font-mono-num text-[10px] ${
                                      checked
                                        ? "border-[#0E7490] bg-[#ECFEFF] text-[#0E7490]"
                                        : "border-[#E2E8F0] bg-white text-[#64748B]"
                                    }`}
                                  >
                                    {perm}
                                  </button>
                                );
                              })}
                            </div>
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingGrantId(null)}
                                className="text-[#64748B]"
                              >
                                {t("common.action.cancel")}
                              </button>
                              <button
                                type="button"
                                disabled={savingGrantId === g.grant_id || editingGrantPerms.length === 0}
                                onClick={async () => {
                                  setSavingGrantId(g.grant_id);
                                  try {
                                    await api.patchBotGrant(tok.token_id, g.grant_id, {
                                      permissions: editingGrantPerms,
                                    });
                                    setEditingGrantId(null);
                                    await refreshTokens();
                                    pushToast({ message: t("settings.dev.grantUpdated"), tone: "success" });
                                  } catch (err) {
                                    pushToast({
                                      message: formatFriendlyError(err, t("settings.dev.grantFailed")),
                                      tone: "warn",
                                    });
                                  } finally {
                                    setSavingGrantId((cur) => (cur === g.grant_id ? null : cur));
                                  }
                                }}
                                className="rounded bg-[#0E7490] px-2 py-0.5 font-medium text-white disabled:opacity-45"
                              >
                                {t("common.action.save")}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {isBot &&
                  !tok.revoked_at &&
                  (() => {
                    const existing = new Set(
                      (tok.grants ?? [])
                        .filter((g) => g.status !== "revoked")
                        .map((g) => g.scope_id)
                    );
                    const candidateScopes =
                      tok.bot_kind === "personal"
                        ? (personalScope ? [personalScope] : []).concat(teamScopes)
                        : tok.bot_kind === "organization" && tok.organization_id
                          ? teamScopes.filter((s) => s.organization_id === tok.organization_id)
                          : teamScopes;
                    const addable = candidateScopes.filter((s) => !existing.has(s.scope_id));
                    if (addable.length === 0) return null;
                    const chosen = addGrantScopeByToken[tok.token_id] || "";
                    const tokenBasePerms =
                      tok.permissions && tok.permissions.length > 0
                        ? tok.permissions
                        : DEFAULT_TOKEN_PERMISSIONS;
                    const chosenPerms = addGrantPermsByToken[tok.token_id] ?? tokenBasePerms;
                    const chosenExpiry = addGrantExpiresByToken[tok.token_id] ?? "";
                    return (
                      <div className="flex flex-col gap-1.5 border-t border-[#F1F5F9] pt-1.5 text-[10px]">
                        <div className="flex flex-wrap items-center gap-2">
                          <CueSelect
                            ariaLabel={t("settings.dev.grantAddBtn")}
                            size="sm"
                            value={chosen}
                            onValueChange={(sid) =>
                              setAddGrantScopeByToken((prev) => ({
                                ...prev,
                                [tok.token_id]: sid,
                              }))
                            }
                            options={[
                              { value: "", label: t("settings.dev.grantScopePlaceholder") },
                              ...addable.map((s) => ({
                                value: s.scope_id,
                                label:
                                  s.effective_tier === "PERSONAL"
                                    ? t("common.personalSpace")
                                    : s.name,
                              })),
                            ]}
                          />
                          <CueSelect
                            ariaLabel={t("settings.dev.grantExpiryAria")}
                            size="sm"
                            value={chosenExpiry}
                            onValueChange={(val) =>
                              setAddGrantExpiresByToken((prev) => ({
                                ...prev,
                                [tok.token_id]: val,
                              }))
                            }
                            options={[
                              { value: "", label: t("settings.dev.expiryNever") },
                              { value: "7", label: t("settings.dev.expiryDays", { days: 7 }) },
                              { value: "30", label: t("settings.dev.expiryDays", { days: 30 }) },
                              { value: "90", label: t("settings.dev.expiryDays", { days: 90 }) },
                              { value: "365", label: t("settings.dev.expiryDays", { days: 365 }) },
                            ]}
                          />
                          <button
                            type="button"
                            disabled={!chosen || chosenPerms.length === 0}
                            onClick={async () => {
                              try {
                                await api.upsertBotGrant(tok.token_id, {
                                  scope_id: chosen,
                                  permissions: chosenPerms,
                                  expires_days: chosenExpiry ? Number(chosenExpiry) : undefined,
                                });
                                setAddGrantScopeByToken((prev) => ({
                                  ...prev,
                                  [tok.token_id]: "",
                                }));
                                setAddGrantPermsByToken((prev) => {
                                  const next = { ...prev };
                                  delete next[tok.token_id];
                                  return next;
                                });
                                setAddGrantExpiresByToken((prev) => {
                                  const next = { ...prev };
                                  delete next[tok.token_id];
                                  return next;
                                });
                                await refreshTokens();
                                pushToast({
                                  message: t("settings.dev.grantUpdated"),
                                  tone: "success",
                                });
                              } catch (err) {
                                pushToast({
                                  message: formatFriendlyError(err, t("settings.dev.grantFailed")),
                                  tone: "warn",
                                });
                              }
                            }}
                            className="rounded border border-[#CBD5E1] bg-white px-2 py-0.5 font-medium text-[#0F172A] disabled:opacity-40"
                          >
                            {t("settings.dev.grantAddBtn")}
                          </button>
                        </div>
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="mr-1 text-[#64748B]">
                            {t("settings.dev.grantPermsLabel")}:
                          </span>
                          {tokenBasePerms.map((perm) => {
                            const checked = chosenPerms.includes(perm);
                            return (
                              <button
                                key={perm}
                                type="button"
                                onClick={() =>
                                  setAddGrantPermsByToken((prev) => {
                                    const cur = prev[tok.token_id] ?? tokenBasePerms;
                                    const next = cur.includes(perm)
                                      ? cur.filter((p) => p !== perm)
                                      : [...cur, perm];
                                    return { ...prev, [tok.token_id]: next };
                                  })
                                }
                                className={`rounded border px-1.5 py-0.5 font-mono-num ${
                                  checked
                                    ? "border-[#0E7490] bg-[#ECFEFF] text-[#0E7490]"
                                    : "border-[#E2E8F0] bg-white text-[#94A3B8]"
                                }`}
                              >
                                {perm}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}

                {auditOpenTokenId === tok.token_id && (
                  <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-2 text-[10px]">
                    {audits.length === 0 ? (
                      <div className="text-[#94A3B8]">{t("settings.dev.auditEmpty")}</div>
                    ) : (
                      <div className="flex flex-col gap-1">
                        {audits.map((a) => (
                          <div key={a.log_id} className="flex justify-between gap-2 text-[#475569]">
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
          })}
        </div>
      )}
    </div>
  );
}
