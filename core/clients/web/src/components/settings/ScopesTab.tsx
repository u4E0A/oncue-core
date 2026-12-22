import { useEffect, useState } from "react";
import { Copy, Link2 } from "lucide-react";
import { api, formatFriendlyError } from "../../lib/api";
import type { Scope, ScopeMember } from "../../lib/types";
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
  const pushToast = useUIStore((s) => s.pushToast);

  const [selectedScopeId, setSelectedScopeId] = useState(
    scopes.find((s) => s.effective_tier !== "PERSONAL")?.scope_id || scopes[0]?.scope_id || ""
  );
  const [renameDraft, setRenameDraft] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [leavingSelf, setLeavingSelf] = useState(false);
  const [confirmLeaveSelf, setConfirmLeaveSelf] = useState(false);
  const [generatedInvite, setGeneratedInvite] = useState<string | null>(null);
  const [createdBridgeSecret, setCreatedBridgeSecret] = useState<string | null>(null);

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
    setConfirmLeaveSelf(false);
  }, [activeScope?.scope_id, activeScope?.name]);

  if (!activeScope) return null;

  const handleLeaveSelf = async (): Promise<boolean | void> => {
    if (!currentUserId) return;
    setLeavingSelf(true);
    try {
      await api.removeScopeMember(activeScope.scope_id, currentUserId);
      pushToast({ message: `已退出「${activeScope.name}」`, tone: "info" });
      onChanged();
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, "退出工作区失败"),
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
      promptText={!canManageGovernance ? `确定退出「${activeScope.name}」？` : undefined}
      promptClassName="text-[11px] text-[#64748B]"
      triggerLabel="退出工作区"
      confirmLabel="确认退出"
      cancelLabel="取消"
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
                setGeneratedInvite(`${publicBaseUrl}/?invite=${inv.invite_code}`);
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

          {canManageGovernance ? (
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
                disabled={
                  savingName || !renameDraft.trim() || renameDraft.trim() === activeScope.name
                }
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
              {leaveConfirmControl}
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
        </>
      )}
    </div>
  );
}
