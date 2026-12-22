import { useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, Search, UserPlus } from "lucide-react";
import { useT } from "../i18n";
import type { ScopeMember, TaskCard } from "../lib/types";

interface MemberFilterBarProps {
  members: ScopeMember[];
  tasks: TaskCard[];
  currentUserId: string;
  selectedMemberId: string;
  onSelect: (uid: string) => void;
  onOpenInvite: () => void;
}

const INLINE_CAP = 6;
const QUICK_ACCESS_LIMIT = 4;

export function MemberFilterBar({
  members,
  tasks,
  currentUserId,
  selectedMemberId,
  onSelect,
  onOpenInvite,
}: MemberFilterBarProps) {
  const { t, tPlural } = useT();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [shadowOnly, setShadowOnly] = useState(false);

  const taskCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const t of tasks) {
      if (t.state !== "DONE" && t.state !== "CANCELLED_NOTICE") {
        counts[t.assignee_id] = (counts[t.assignee_id] || 0) + 1;
      }
    }
    return counts;
  }, [tasks]);

  const isCompactMode = members.length > INLINE_CAP;
  const selfInTeam = members.some((m) => m.user_id === currentUserId);
  const hasShadow = members.some((m) => m.status === "SHADOW");

  const inlineMembers = useMemo(() => {
    if (!isCompactMode) return members;
    const nonSelf = members.filter((m) => m.user_id !== currentUserId);
    const ranked = [...nonSelf].sort((a, b) => {
      if (a.user_id === selectedMemberId) return -1;
      if (b.user_id === selectedMemberId) return 1;
      const diff = (taskCounts[b.user_id] || 0) - (taskCounts[a.user_id] || 0);
      return diff !== 0 ? diff : a.display_name.localeCompare(b.display_name);
    });
    return ranked.slice(0, QUICK_ACCESS_LIMIT);
  }, [isCompactMode, members, currentUserId, selectedMemberId, taskCounts]);

  const inlineIds = useMemo(
    () => new Set(inlineMembers.map((m) => m.user_id)),
    [inlineMembers]
  );
  const hiddenCount = members.filter(
    (m) => !inlineIds.has(m.user_id) && (!isCompactMode || m.user_id !== currentUserId)
  ).length;

  const filteredPopoverMembers = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^@/, "");
    return members.filter((m) => {
      if (shadowOnly && m.status !== "SHADOW") return false;
      if (!q) return true;
      return (
        m.display_name.toLowerCase().includes(q) ||
        (m.username && m.username.toLowerCase().includes(q)) ||
        m.unique_aliases.some((a) => a.toLowerCase().includes(q))
      );
    });
  }, [members, query, shadowOnly]);

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={() => onSelect("ALL")}
        className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
          selectedMemberId === "ALL"
            ? "border-[#0F172A] bg-[#0F172A] text-white"
            : "border-[#E2E8F0] bg-white text-[#475569] hover:text-[#0F172A]"
        }`}
      >
        {isCompactMode
          ? t("workspace.members.allCount", { count: members.length })
          : t("workspace.members.all")}
      </button>

      {isCompactMode && selfInTeam && (
        <button
          type="button"
          onClick={() => onSelect(currentUserId)}
          className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
            selectedMemberId === currentUserId
              ? "border-[#0E7490] bg-[#0E7490] text-white"
              : "border-[#E2E8F0] bg-white text-[#475569] hover:text-[#0F172A]"
          }`}
        >
          {t("workspace.members.onlyMe")}
          {taskCounts[currentUserId] ? ` · ${taskCounts[currentUserId]}` : ""}
        </button>
      )}

      {inlineMembers.map((m) => {
        const count = taskCounts[m.user_id] || 0;
        const active = selectedMemberId === m.user_id;
        return (
          <button
            key={m.user_id}
            type="button"
            onClick={() => onSelect(m.user_id)}
            className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
              active
                ? "border-[#0F172A] bg-[#0F172A] text-white"
                : "border-[#E2E8F0] bg-white text-[#475569] hover:text-[#0F172A]"
            }`}
          >
            {m.display_name}
            {m.status === "SHADOW" ? ` · ${t("workspace.members.unclaimed")}` : ""}
            {count > 0 ? ` (${count})` : ""}
          </button>
        );
      })}

      {hiddenCount > 0 && (
        <Popover.Root
          open={popoverOpen}
          onOpenChange={(open) => {
            setPopoverOpen(open);
            if (!open) {
              setQuery("");
              setShadowOnly(false);
            }
          }}
        >
          <Popover.Trigger asChild>
            <button
              type="button"
              aria-label={t("workspace.members.expandAria")}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                popoverOpen
                  ? "border-[#0E7490] bg-[#ECFEFF] text-[#0E7490]"
                  : "border-[#E2E8F0] bg-white text-[#475569] hover:border-[#CBD5E1] hover:text-[#0F172A]"
              }`}
            >
              <span>{t("workspace.members.more", { count: hiddenCount })}</span>
              <ChevronDown className="h-3 w-3" />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              align="start"
              sideOffset={6}
              className="z-50 w-72 rounded-xl border border-[#E2E8F0] bg-white p-2.5 text-xs shadow-xl"
            >
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8]" />
                <input
                  autoFocus
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("workspace.members.searchPlaceholder")}
                  className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] py-1.5 pl-8 pr-2.5 text-xs text-[#0F172A] outline-none focus:border-[#0E7490] focus:bg-white"
                />
              </div>

              {hasShadow && (
                <div className="mt-2 flex items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setShadowOnly(false)}
                    className={`rounded-md px-2 py-0.5 font-medium ${
                      !shadowOnly ? "bg-[#0F172A] text-white" : "bg-[#F1F5F9] text-[#475569]"
                    }`}
                  >
                    {t("workspace.members.allCount", { count: members.length })}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShadowOnly(true)}
                    className={`rounded-md px-2 py-0.5 font-medium ${
                      shadowOnly ? "bg-[#B45309] text-white" : "bg-[#F1F5F9] text-[#475569]"
                    }`}
                  >
                    {t("workspace.members.shadowOnly")}
                  </button>
                </div>
              )}

              <div className="mt-2 flex max-h-60 flex-col gap-0.5 overflow-y-auto pr-0.5">
                {filteredPopoverMembers.length === 0 ? (
                  <div className="py-5 text-center text-[11px] text-[#94A3B8]">
                    {t("workspace.members.empty")}
                  </div>
                ) : (
                  filteredPopoverMembers.map((m) => {
                    const selected = selectedMemberId === m.user_id;
                    const count = taskCounts[m.user_id] || 0;
                    return (
                      <button
                        key={m.user_id}
                        type="button"
                        onClick={() => {
                          onSelect(m.user_id);
                          setPopoverOpen(false);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                          selected
                            ? "bg-[#ECFEFF] text-[#164E63]"
                            : "hover:bg-[#F4F7FA] text-[#0F172A]"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#F1F5F9] text-[10px] font-semibold text-[#0F172A]">
                            {m.display_name.slice(0, 1)}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 truncate font-medium">
                              <span className="truncate">{m.display_name}</span>
                              {m.status === "SHADOW" && (
                                <span className="rounded bg-[#FEF3C7] px-1 py-0.2 text-[9px] text-[#92400E]">
                                  {t("workspace.members.unclaimed")}
                                </span>
                              )}
                            </div>
                            {m.username && (
                              <div className="font-mono-num truncate text-[10px] text-[#64748B]">
                                @{m.username}
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="font-mono-num text-[10px] text-[#64748B]">
                            {tPlural("workspace.timeline.count", count)}
                          </span>
                          {selected && <Check className="h-3.5 w-3.5 text-[#0E7490]" />}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}

      <button
        type="button"
        onClick={onOpenInvite}
        className="inline-flex items-center gap-1 rounded-full border border-dashed border-[#CBD5E1] bg-white px-2.5 py-1 text-[11px] text-[#475569] hover:border-[#0E7490] hover:text-[#0E7490]"
      >
        <UserPlus className="h-3 w-3" />
        {t("workspace.members.invite")}
      </button>
    </div>
  );
}
