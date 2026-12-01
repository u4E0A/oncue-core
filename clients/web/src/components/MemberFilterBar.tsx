import { useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, Search, UserPlus } from "lucide-react";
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
            ? "border-[#1C1917] bg-[#1C1917] text-white"
            : "border-[#E6E1D6] bg-white text-[#57534E] hover:text-[#1C1917]"
        }`}
      >
        {isCompactMode ? `全部成员 (${members.length})` : "全部成员"}
      </button>

      {isCompactMode && selfInTeam && (
        <button
          type="button"
          onClick={() => onSelect(currentUserId)}
          className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
            selectedMemberId === currentUserId
              ? "border-[#C84B31] bg-[#C84B31] text-white"
              : "border-[#E6E1D6] bg-white text-[#57534E] hover:text-[#1C1917]"
          }`}
        >
          只看我{taskCounts[currentUserId] ? ` · ${taskCounts[currentUserId]}` : ""}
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
                ? "border-[#1C1917] bg-[#1C1917] text-white"
                : "border-[#E6E1D6] bg-white text-[#57534E] hover:text-[#1C1917]"
            }`}
          >
            {m.display_name}
            {m.status === "SHADOW" ? " · 待认领" : ""}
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
              aria-label="展开更多团队成员筛选"
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                popoverOpen
                  ? "border-[#C84B31] bg-[#FDF1EE] text-[#C84B31]"
                  : "border-[#E6E1D6] bg-white text-[#57534E] hover:border-[#CFC8B9] hover:text-[#1C1917]"
              }`}
            >
              <span>更多成员 (+{hiddenCount})</span>
              <ChevronDown className="h-3 w-3" />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              align="start"
              sideOffset={6}
              className="z-50 w-72 rounded-xl border border-[#E6E1D6] bg-white p-2.5 text-xs shadow-xl"
            >
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#A8A29E]" />
                <input
                  autoFocus
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="筛选成员姓名、@账号或别名…"
                  className="w-full rounded-lg border border-[#E6E1D6] bg-[#FBF9F5] py-1.5 pl-8 pr-2.5 text-xs text-[#1C1917] outline-none focus:border-[#C84B31] focus:bg-white"
                />
              </div>

              {hasShadow && (
                <div className="mt-2 flex items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setShadowOnly(false)}
                    className={`rounded-md px-2 py-0.5 font-medium ${
                      !shadowOnly ? "bg-[#1C1917] text-white" : "bg-[#F4F1EA] text-[#57534E]"
                    }`}
                  >
                    全部 ({members.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setShadowOnly(true)}
                    className={`rounded-md px-2 py-0.5 font-medium ${
                      shadowOnly ? "bg-[#B45309] text-white" : "bg-[#F4F1EA] text-[#57534E]"
                    }`}
                  >
                    未认领席位
                  </button>
                </div>
              )}

              <div className="mt-2 flex max-h-60 flex-col gap-0.5 overflow-y-auto pr-0.5">
                {filteredPopoverMembers.length === 0 ? (
                  <div className="py-5 text-center text-[11px] text-[#A8A29E]">
                    无匹配成员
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
                            ? "bg-[#FDF1EE] text-[#7A271A]"
                            : "hover:bg-[#F7F4EE] text-[#1C1917]"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#F4F1EA] text-[10px] font-semibold text-[#1C1917]">
                            {m.display_name.slice(0, 1)}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 truncate font-medium">
                              <span className="truncate">{m.display_name}</span>
                              {m.status === "SHADOW" && (
                                <span className="rounded bg-[#FEF3C7] px-1 py-0.2 text-[9px] text-[#92400E]">
                                  未认领
                                </span>
                              )}
                            </div>
                            {m.username && (
                              <div className="font-mono-num truncate text-[10px] text-[#78716C]">
                                @{m.username}
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="font-mono-num text-[10px] text-[#78716C]">
                            {count} 项
                          </span>
                          {selected && <Check className="h-3.5 w-3.5 text-[#C84B31]" />}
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
        className="inline-flex items-center gap-1 rounded-full border border-dashed border-[#D5CEC0] bg-white px-2.5 py-1 text-[11px] text-[#57534E] hover:border-[#C84B31] hover:text-[#C84B31]"
      >
        <UserPlus className="h-3 w-3" />
        邀请 / 成员
      </button>
    </div>
  );
}
