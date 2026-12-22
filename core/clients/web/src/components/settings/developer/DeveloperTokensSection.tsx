import { useState } from "react";
import { ChevronDown, ChevronUp, Plus } from "lucide-react";
import { formatIntlList, useT } from "../../../i18n";
import { api, formatFriendlyError } from "../../../lib/api";
import { formatShortDateTime } from "../../../lib/dateUtils";
import type { Scope } from "../../../lib/types";
import { useUIStore } from "../../../store/uiStore";
import { CueSelect } from "../../ui/CueSelect";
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
  onCopyText: (txt: string, label: string) => Promise<void>;
}

export function DeveloperTokensSection({
  tokens,
  setTokens,
  scopes,
  onCopyText,
}: DeveloperTokensSectionProps) {
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const teamScopes = scopes.filter((s) => s.effective_tier !== "PERSONAL");
  const scopeNameMap = Object.fromEntries(scopes.map((s) => [s.scope_id, s.name]));

  const [newTokenName, setNewTokenName] = useState("");
  const [newTokenType, setNewTokenType] = useState<"pat" | "bot">("pat");
  const [selectedScopeIds, setSelectedScopeIds] = useState<string[]>([]);
  const [selectedPerms, setSelectedPerms] = useState<string[]>(DEFAULT_TOKEN_PERMISSIONS);
  const [expiresDays, setExpiresDays] = useState<string>("");
  const [showAdvancedTokenOpts, setShowAdvancedTokenOpts] = useState(false);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [confirmRevokeTokenId, setConfirmRevokeTokenId] = useState<string | null>(null);

  const toggleTokenType = (nextType: "pat" | "bot") => {
    setNewTokenType(nextType);
    if (nextType === "bot" && selectedScopeIds.length === 0 && teamScopes.length === 1) {
      setSelectedScopeIds([teamScopes[0].scope_id]);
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

  const handleCreateToken = async () => {
    const name = newTokenName.trim();
    if (!name || name.length > 60) {
      pushToast({ message: t("settings.dev.errNameLen"), tone: "warn" });
      return;
    }
    if (newTokenType === "bot" && selectedScopeIds.length === 0) {
      pushToast({ message: t("settings.dev.errBotScope"), tone: "warn" });
      return;
    }
    if (selectedPerms.length === 0) {
      pushToast({ message: t("settings.dev.errPerms"), tone: "warn" });
      return;
    }
    try {
      const res = await api.createToken({
        token_type: newTokenType,
        name,
        permissions: selectedPerms,
        allowed_scope_ids: selectedScopeIds.length > 0 ? selectedScopeIds : null,
        expires_days: expiresDays ? Number(expiresDays) : null,
      });
      setRevealedToken(res.token);
      setNewTokenName("");
      const list = await api.listTokens();
      setTokens(list.items);
      pushToast({ message: t("settings.dev.tokenIssued"), tone: "success" });
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, t("settings.dev.tokenIssueFailed")),
        tone: "warn",
      });
    }
  };

  return (
    <div>
      <div className="mb-2 font-semibold text-[#0F172A]">
        {t("settings.dev.tokensHeading")}
      </div>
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
          disabled={!newTokenName.trim() || (newTokenType === "bot" && selectedScopeIds.length === 0)}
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
          {teamScopes.length === 0 ? (
            <div className="text-[#94A3B8]">{t("settings.dev.noTeamScopes")}</div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {teamScopes.map((sc) => (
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
                  <span>{sc.name}</span>
                </label>
              ))}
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
        <div className="mt-2 flex flex-col gap-1">
          {tokens.map((tok) => {
            const scopeNames = tok.allowed_scope_ids
              ? formatIntlList(tok.allowed_scope_ids.map((id) => scopeNameMap[id] || id))
              : "";
            return (
              <div
                key={tok.token_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] px-3 py-1.5"
              >
                <div className="min-w-0">
                  <span className="font-medium text-[#0F172A]">{tok.name}</span>
                  <span className="ml-2 font-mono-num text-[11px] text-[#64748B]">
                    {tok.token_prefix}… · {tok.token_type.toUpperCase()}
                  </span>
                  <div className="mt-0.5 flex flex-wrap gap-2 text-[10px] text-[#64748B]">
                    {scopeNames && (
                      <span>{t("settings.dev.scopesPrefix", { names: scopeNames })}</span>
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
                        const list = await api.listTokens();
                        setTokens(list.items);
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
            );
          })}
        </div>
      )}
    </div>
  );
}
