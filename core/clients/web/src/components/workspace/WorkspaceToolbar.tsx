import { useState } from "react";
import { motion } from "motion/react";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown } from "lucide-react";
import { useT } from "../../i18n";
import { SPRING_SNAPPY } from "../../lib/motion";
import type { CalMode, NavTarget, Scope, ScopeMember, TaskCard } from "../../lib/types";
import { MemberFilterBar } from "../MemberFilterBar";

interface WorkspaceToolbarProps {
  activeNav: NavTarget;
  activeTeamScopeId: string | null;
  calMode: CalMode;
  onSelectCalMode: (mode: CalMode) => void;
  scopes: Scope[];
  scopeFilter: string;
  onSelectScopeFilter: (scopeId: string) => void;
  activeTeamMembers: ScopeMember[];
  scopeScheduleItems: TaskCard[];
  currentUserId: string;
  teamMemberFilter: string;
  onSelectTeamMember: (userId: string) => void;
  onOpenInviteSettings: () => void;
  onOpenRebalance?: () => void;
  showCompletedBoard: boolean;
  onToggleShowCompletedBoard: () => void;
  hideWaiting: boolean;
  onToggleHideWaiting: () => void;
}

export function WorkspaceToolbar({
  activeNav,
  activeTeamScopeId,
  calMode,
  onSelectCalMode,
  scopes,
  scopeFilter,
  onSelectScopeFilter,
  activeTeamMembers,
  scopeScheduleItems,
  currentUserId,
  teamMemberFilter,
  onSelectTeamMember,
  onOpenInviteSettings,
  onOpenRebalance,
  showCompletedBoard,
  onToggleShowCompletedBoard,
  hideWaiting,
  onToggleHideWaiting,
}: WorkspaceToolbarProps) {
  const { t } = useT();
  const [overflowScopesOpen, setOverflowScopesOpen] = useState(false);

  const inlineScopes =
    scopes.length <= 6
      ? scopes
      : [
          ...scopes.filter((s) => s.scope_id === scopeFilter),
          ...scopes.filter((s) => s.scope_id !== scopeFilter),
        ].slice(0, 5);
  const overflowScopes =
    scopes.length <= 6
      ? []
      : scopes.filter((s) => !inlineScopes.some((x) => x.scope_id === s.scope_id));

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="inline-flex rounded-xl border border-[#E2E8F0] bg-[#F1F5F9] p-1">
        {(
          [
            { id: "timeline", label: t("workspace.toolbar.timeline") },
            { id: "week", label: t("workspace.toolbar.week") },
            { id: "board", label: t("workspace.toolbar.board") },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => onSelectCalMode(tab.id)}
            className="relative rounded-lg px-3 py-1 text-xs font-medium transition-colors"
          >
            {calMode === tab.id && (
              <motion.span
                layoutId="cal-mode-pill"
                transition={SPRING_SNAPPY}
                className="absolute inset-0 rounded-lg bg-[#0F172A] shadow-2xs"
              />
            )}
            <span
              className={`relative z-10 ${
                calMode === tab.id ? "text-[#F8FAFC]" : "text-[#475569] hover:text-[#0F172A]"
              }`}
            >
              {tab.label}
            </span>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        {activeNav === "me" && scopes.length > 1 && (
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => onSelectScopeFilter("ALL")}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                scopeFilter === "ALL"
                  ? "border-[#0F172A] bg-[#0F172A] text-white"
                  : "border-[#E2E8F0] bg-white text-[#475569] hover:text-[#0F172A]"
              }`}
            >
              {t("workspace.toolbar.allScopes")}
            </button>
            {inlineScopes.map((s) => (
              <button
                key={s.scope_id}
                type="button"
                onClick={() => onSelectScopeFilter(s.scope_id)}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  scopeFilter === s.scope_id
                    ? "border-[#0F172A] bg-[#0F172A] text-white"
                    : "border-[#E2E8F0] bg-white text-[#475569] hover:text-[#0F172A]"
                }`}
              >
                {s.effective_tier === "PERSONAL" ? t("workspace.toolbar.personalShort") : s.name}
              </button>
            ))}
            {overflowScopes.length > 0 && (
              <Popover.Root open={overflowScopesOpen} onOpenChange={setOverflowScopesOpen}>
                <Popover.Trigger asChild>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-full border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-medium text-[#475569] hover:border-[#CBD5E1] hover:text-[#0F172A]"
                  >
                    <span>{t("workspace.toolbar.moreScopes", { count: overflowScopes.length })}</span>
                    <ChevronDown className="h-3 w-3" />
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    align="end"
                    sideOffset={6}
                    className="z-50 flex max-h-60 w-52 flex-col gap-0.5 overflow-y-auto rounded-xl border border-[#E2E8F0] bg-white p-1.5 text-xs shadow-xl"
                  >
                    {overflowScopes.map((s) => (
                      <button
                        key={s.scope_id}
                        type="button"
                        onClick={() => {
                          onSelectScopeFilter(s.scope_id);
                          setOverflowScopesOpen(false);
                        }}
                        className="rounded-lg px-2.5 py-1.5 text-left text-[#0F172A] hover:bg-[#F4F7FA]"
                      >
                        {s.effective_tier === "PERSONAL" ? t("workspace.toolbar.personalShort") : s.name}
                      </button>
                    ))}
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            )}
          </div>
        )}

        {activeTeamScopeId && (
          <MemberFilterBar
            members={activeTeamMembers}
            tasks={scopeScheduleItems}
            currentUserId={currentUserId}
            selectedMemberId={teamMemberFilter}
            onSelect={onSelectTeamMember}
            onOpenInvite={onOpenInviteSettings}
          />
        )}

        {activeTeamScopeId &&
          onOpenRebalance &&
          activeTeamMembers.some((m) => m.status === "ACTIVE" && m.user_id !== currentUserId) && (
            <button
              type="button"
              onClick={onOpenRebalance}
              className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-medium text-[#475569] transition-colors hover:border-[#0E7490] hover:text-[#0E7490]"
            >
              {t("workspace.rebalance.triggerBtn")}
            </button>
          )}

        {calMode === "board" && (
          <button
            type="button"
            onClick={onToggleShowCompletedBoard}
            className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
              showCompletedBoard
                ? "border-[#A5F3FC] bg-[#ECFEFF] text-[#0E7490]"
                : "border-[#E2E8F0] bg-white text-[#475569]"
            }`}
          >
            {t("workspace.toolbar.showDone")}
          </button>
        )}

        <button
          type="button"
          onClick={onToggleHideWaiting}
          className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
            hideWaiting
              ? "border-[#A5F3FC] bg-[#ECFEFF] text-[#0E7490]"
              : "border-[#E2E8F0] bg-white text-[#475569]"
          }`}
        >
          {t("workspace.toolbar.readyOnly")}
          <kbd className="font-mono-num ml-1 rounded border border-[#CBD5E1]/80 bg-[#F8FAFC] px-1 text-[10px] text-[#64748B]">
            E
          </kbd>
        </button>
      </div>
    </div>
  );
}
