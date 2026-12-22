import { useState } from "react";
import { ChevronDown, ChevronUp, Plus } from "lucide-react";
import { api, formatFriendlyError } from "../../../lib/api";
import { formatShortDateTime } from "../../../lib/dateUtils";
import type { Scope } from "../../../lib/types";
import { useUIStore } from "../../../store/uiStore";
import { CueSelect } from "../../ui/CueSelect";
import { InlineConfirm } from "../../ui/InlineConfirm";
import type { DeveloperTokenItem } from "../DeveloperTab";

const PERMISSION_OPTIONS: Array<{ id: string; label: string }> = [
  { id: "schedule:read", label: "读取排期" },
  { id: "tasks:read", label: "读取任务" },
  { id: "tasks:write", label: "编辑任务" },
  { id: "tasks:act", label: "执行任务动作" },
  { id: "facts:read", label: "读取资料" },
  { id: "facts:write", label: "编辑资料" },
  { id: "ingest:run", label: "运行 AI 解析" },
  { id: "radar:read", label: "查看忙闲雷达" },
  { id: "rebalance:act", label: "跨组协调" },
  { id: "webhooks:manage", label: "管理 Webhook" },
];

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
      pushToast({ message: "令牌名称需为 1–60 个字符", tone: "warn" });
      return;
    }
    if (newTokenType === "bot" && selectedScopeIds.length === 0) {
      pushToast({ message: "服务令牌必须至少选择一个非个人工作区", tone: "warn" });
      return;
    }
    if (selectedPerms.length === 0) {
      pushToast({ message: "请至少选择一个权限点", tone: "warn" });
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
      pushToast({ message: "访问令牌已签发", tone: "success" });
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, "签发令牌失败"),
        tone: "warn",
      });
    }
  };

  return (
    <div>
      <div className="mb-2 font-semibold text-[#0F172A]">
        个人访问令牌与机器人凭据（PAT / Bot Token）
      </div>
      <div className="flex flex-wrap gap-2">
        <CueSelect
          ariaLabel="令牌类型"
          size="sm"
          value={newTokenType}
          onValueChange={(v) => toggleTokenType(v as "pat" | "bot")}
          options={[
            { value: "pat", label: "个人 PAT" },
            { value: "bot", label: "Webhook / IM Bot" },
          ]}
        />
        <input
          type="text"
          value={newTokenName}
          onChange={(e) => setNewTokenName(e.target.value)}
          placeholder="用途名称，如 CLI / 飞书同步器"
          className="cue-field min-w-[160px] flex-1 rounded-lg px-2.5 py-1.5"
        />
        <CueSelect
          ariaLabel="有效期"
          size="sm"
          value={expiresDays}
          onValueChange={setExpiresDays}
          options={[
            { value: "", label: "永不过期" },
            { value: "7", label: "7 天" },
            { value: "30", label: "30 天" },
            { value: "90", label: "90 天" },
            { value: "365", label: "365 天" },
          ]}
        />
        <button
          type="button"
          disabled={!newTokenName.trim() || (newTokenType === "bot" && selectedScopeIds.length === 0)}
          onClick={() => void handleCreateToken()}
          className="inline-flex items-center gap-1 rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" />
          签发令牌
        </button>
      </div>

      {(newTokenType === "bot" || teamScopes.length > 0) && (
        <div className="mt-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 text-[11px]">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="font-medium text-[#475569]">
              {newTokenType === "bot"
                ? "绑定工作区（Bot 必填，自动排除个人空间）："
                : "限制可用工作区（留空表示本人全部工作区）："}
            </span>
            <button
              type="button"
              onClick={() => setShowAdvancedTokenOpts((v) => !v)}
              className="inline-flex items-center gap-0.5 text-[#0E7490] hover:underline"
            >
              {showAdvancedTokenOpts ? "收起权限范围" : `细粒度权限 (${selectedPerms.length})`}
              {showAdvancedTokenOpts ? (
                <ChevronUp className="h-3 w-3" />
              ) : (
                <ChevronDown className="h-3 w-3" />
              )}
            </button>
          </div>
          {teamScopes.length === 0 ? (
            <div className="text-[#94A3B8]">暂无团队工作区，请先在工作区设置中创建</div>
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
              {PERMISSION_OPTIONS.map((p) => (
                <label
                  key={p.id}
                  className="inline-flex cursor-pointer items-center gap-1 rounded bg-white px-2 py-0.5 text-[10px] text-[#475569]"
                >
                  <input
                    type="checkbox"
                    checked={selectedPerms.includes(p.id)}
                    onChange={() => togglePerm(p.id)}
                    className="accent-[#0E7490]"
                  />
                  <span>{p.label}</span>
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
            onClick={() => void onCopyText(revealedToken, "访问令牌")}
            className="shrink-0 rounded bg-white px-2 py-0.5 text-[11px] font-medium text-[#0F172A]"
          >
            复制（仅展示一次）
          </button>
        </div>
      )}

      {tokens.length > 0 && (
        <div className="mt-2 flex flex-col gap-1">
          {tokens.map((t) => {
            const scopeNames = t.allowed_scope_ids?.map((id) => scopeNameMap[id] || id).join("、");
            return (
              <div
                key={t.token_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] px-3 py-1.5"
              >
                <div className="min-w-0">
                  <span className="font-medium text-[#0F172A]">{t.name}</span>
                  <span className="ml-2 font-mono-num text-[11px] text-[#64748B]">
                    {t.token_prefix}… · {t.token_type.toUpperCase()}
                  </span>
                  <div className="mt-0.5 flex flex-wrap gap-2 text-[10px] text-[#64748B]">
                    {scopeNames && <span>工作区：{scopeNames}</span>}
                    <span>{t.expires_at ? `过期：${formatShortDateTime(t.expires_at)}` : "永久有效"}</span>
                    {t.last_used_at && <span>最近使用：{formatShortDateTime(t.last_used_at)}</span>}
                  </div>
                </div>
                {t.revoked_at ? (
                  <span className="text-[11px] text-[#94A3B8]">已吊销</span>
                ) : (
                  <InlineConfirm
                    confirming={confirmRevokeTokenId === t.token_id}
                    onConfirmingChange={(next) =>
                      setConfirmRevokeTokenId(next ? t.token_id : null)
                    }
                    onConfirm={async () => {
                      try {
                        await api.revokeToken(t.token_id);
                        const list = await api.listTokens();
                        setTokens(list.items);
                        pushToast({ message: "已吊销访问令牌", tone: "info" });
                      } catch (err) {
                        pushToast({
                          message: formatFriendlyError(err, "吊销令牌失败"),
                          tone: "warn",
                        });
                        return false;
                      }
                    }}
                    triggerLabel="吊销"
                    confirmLabel="确认吊销"
                    cancelLabel="取消"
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
