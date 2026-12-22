import { useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { BookMarked, Calendar, CheckSquare, Compass, PlusCircle, Search, Settings, Users } from "lucide-react";
import { api, formatFriendlyError } from "../lib/api";
import { formatShortDateTime, STATE_META } from "../lib/dateUtils";
import type { CalMode, CanonicalFact, NavTarget, Scope, TaskCard } from "../lib/types";

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scopes: Scope[];
  onSelectNav: (nav: NavTarget) => void;
  onSelectCalMode: (mode: CalMode) => void;
  onFocusComposer: () => void;
  onOpenInspector: (taskId: string) => void;
  onOpenSettings: (tab?: "account" | "prefs" | "llm" | "scopes" | "dev" | "billing") => void;
  onSelectMember?: (scopeId: string, userId: string) => void;
  onSelectFact?: (factId: string) => void;
}

interface PaletteItem {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  run: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  scopes,
  onSelectNav,
  onSelectCalMode,
  onFocusComposer,
  onOpenInspector,
  onOpenSettings,
  onSelectMember,
  onSelectFact,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [includeArchive, setIncludeArchive] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [searchResults, setSearchResults] = useState<{
    tasks: TaskCard[];
    facts: CanonicalFact[];
    members: Array<{ user_id: string; username?: string | null; display_name: string; scope_id: string }>;
  }>({ tasks: [], facts: [], members: [] });
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const composingRef = useRef(false);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveIdx(0);
      setSearchResults({ tasks: [], facts: [], members: [] });
      setSearchError(null);
      return;
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchResults({ tasks: [], facts: [], members: [] });
      setSearchError(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      setSearchError(null);
      try {
        const res = await api.search(trimmed, includeArchive);
        if (cancelled) return;
        setSearchResults(res);
      } catch (err) {
        if (cancelled) return;
        setSearchResults({ tasks: [], facts: [], members: [] });
        setSearchError(formatFriendlyError(err, "搜索失败，请稍后重试"));
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, includeArchive]);

  const localCommands = useMemo<PaletteItem[]>(
    () => [
      {
        id: "act:composer",
        group: "快速动作",
        title: "新建任务或粘贴文本",
        subtitle: "快捷键 C",
        run: () => {
          onOpenChange(false);
          onFocusComposer();
        },
      },
      {
        id: "nav:timeline",
        group: "视图切换",
        title: "切换到时间轴",
        subtitle: "快捷键 1",
        run: () => {
          onSelectNav("me");
          onSelectCalMode("timeline");
          onOpenChange(false);
        },
      },
      {
        id: "nav:week",
        group: "视图切换",
        title: "切换到周视图",
        subtitle: "快捷键 2",
        run: () => {
          onSelectNav("me");
          onSelectCalMode("week");
          onOpenChange(false);
        },
      },
      {
        id: "nav:board",
        group: "视图切换",
        title: "切换到看板",
        subtitle: "快捷键 3",
        run: () => {
          onSelectNav("me");
          onSelectCalMode("board");
          onOpenChange(false);
        },
      },
      {
        id: "nav:inbox",
        group: "导航",
        title: "打开待处理",
        run: () => {
          onSelectNav("inbox");
          onOpenChange(false);
        },
      },
      {
        id: "nav:facts",
        group: "导航",
        title: "打开项目资料",
        run: () => {
          onSelectNav("facts");
          onOpenChange(false);
        },
      },
      ...scopes
        .filter((s) => s.effective_tier !== "PERSONAL")
        .map((s) => ({
          id: `scope:${s.scope_id}`,
          group: "工作区",
          title: `进入工作区：${s.name}`,
          run: () => {
            onSelectNav(`team:${s.scope_id}`);
            onOpenChange(false);
          },
        })),
      {
        id: "set:llm",
        group: "设置与扩展",
        title: "AI 服务设置",
        run: () => {
          onOpenChange(false);
          onOpenSettings("llm");
        },
      },
      {
        id: "set:prefs",
        group: "设置与扩展",
        title: "日程偏好与时区设置",
        run: () => {
          onOpenChange(false);
          onOpenSettings("prefs");
        },
      },
      {
        id: "set:dev",
        group: "设置与扩展",
        title: "开发者与日历订阅设置",
        run: () => {
          onOpenChange(false);
          onOpenSettings("dev");
        },
      },
    ],
    [scopes, onSelectNav, onSelectCalMode, onFocusComposer, onOpenSettings, onOpenChange]
  );

  const items = useMemo<PaletteItem[]>(() => {
    const trimmed = query.trim().toLowerCase();
    if (trimmed) {
      const out: PaletteItem[] = [];
      for (const t of searchResults.tasks) {
        out.push({
          id: `t:${t.task_id}`,
          group: "任务",
          title: t.title,
          subtitle: `${formatShortDateTime(t.due_at)} · ${STATE_META[t.state]?.label ?? t.state}`,
          run: () => {
            onOpenInspector(t.task_id);
            onOpenChange(false);
          },
        });
      }
      for (const f of searchResults.facts) {
        out.push({
          id: `f:${f.fact_id}`,
          group: "项目资料",
          title: `${f.label}：${f.value}`,
          subtitle: f.definition,
          run: () => {
            if (onSelectFact) onSelectFact(f.fact_id);
            else onSelectNav("facts");
            onOpenChange(false);
          },
        });
      }
      for (const m of searchResults.members) {
        const spaceName = scopes.find((s) => s.scope_id === m.scope_id)?.name || m.scope_id;
        out.push({
          id: `m:${m.scope_id}:${m.user_id}`,
          group: "工作区成员",
          title: m.username ? `${m.display_name} (@${m.username})` : m.display_name,
          subtitle: spaceName,
          run: () => {
            if (onSelectMember) onSelectMember(m.scope_id, m.user_id);
            else onSelectNav(`team:${m.scope_id}`);
            onOpenChange(false);
          },
        });
      }
      for (const cmd of localCommands) {
        if (
          cmd.title.toLowerCase().includes(trimmed) ||
          (cmd.subtitle && cmd.subtitle.toLowerCase().includes(trimmed)) ||
          cmd.group.toLowerCase().includes(trimmed)
        ) {
          out.push(cmd);
        }
      }
      return out;
    }

    return localCommands;
  }, [
    query,
    searchResults,
    scopes,
    localCommands,
    onSelectNav,
    onSelectMember,
    onSelectFact,
    onOpenInspector,
    onOpenChange,
  ]);

  useEffect(() => {
    setActiveIdx(0);
  }, [items.length]);

  useEffect(() => {
    itemRefs.current[activeIdx]?.scrollIntoView?.({ block: "nearest" });
  }, [activeIdx]);

  const getIcon = (group: string) => {
    if (group === "任务") return <CheckSquare className="h-3.5 w-3.5 text-[#0E7490]" />;
    if (group === "项目资料") return <BookMarked className="h-3.5 w-3.5 text-[#157347]" />;
    if (group === "工作区" || group === "工作区成员") return <Users className="h-3.5 w-3.5 text-[#64748B]" />;
    if (group === "快速动作") return <PlusCircle className="h-3.5 w-3.5 text-[#0E7490]" />;
    if (group === "设置与扩展") return <Settings className="h-3.5 w-3.5 text-[#64748B]" />;
    if (group === "视图切换") return <Calendar className="h-3.5 w-3.5 text-[#64748B]" />;
    return <Compass className="h-3.5 w-3.5 text-[#64748B]" />;
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[#0F172A]/20 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed left-1/2 top-[16vh] z-50 w-[92vw] max-w-lg -translate-x-1/2 overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-2xl">
          <Dialog.Title className="sr-only">全局命令与搜索</Dialog.Title>
          <div className="flex items-center gap-2 border-b border-[#E2E8F0] px-4 py-3">
            <Search className="h-4 w-4 shrink-0 text-[#94A3B8]" />
            <input
              autoFocus
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={() => {
                composingRef.current = false;
              }}
              onKeyDown={(e) => {
                if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "ArrowDown" && items.length > 0) {
                  e.preventDefault();
                  setActiveIdx((i) => (i + 1) % items.length);
                } else if (e.key === "ArrowUp" && items.length > 0) {
                  e.preventDefault();
                  setActiveIdx((i) => (i - 1 + items.length) % items.length);
                } else if (e.key === "Enter" && items[activeIdx]) {
                  e.preventDefault();
                  items[activeIdx].run();
                }
              }}
              placeholder="搜索任务、资料、成员，或输入指令…"
              className="min-w-0 flex-1 bg-transparent text-sm text-[#0F172A] placeholder:text-[#94A3B8] outline-none"
            />
            <label className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[11px] text-[#64748B]">
              <input
                type="checkbox"
                checked={includeArchive}
                onChange={(e) => setIncludeArchive(e.target.checked)}
                className="accent-[#0E7490]"
              />
              <span>包含已完成</span>
            </label>
            {searching && <span className="shrink-0 text-[11px] text-[#94A3B8]">搜索中…</span>}
          </div>

          <div className="max-h-[54vh] overflow-y-auto p-2">
            {searchError && (
              <div
                role="alert"
                className="mb-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]"
              >
                {searchError}
              </div>
            )}
            {items.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-[#94A3B8]">
                {searchError
                  ? "远端搜索暂时不可用"
                  : query.trim()
                    ? "未找到匹配的任务、资料、成员或指令"
                    : "暂无快捷命令"}
              </div>
            ) : (
              items.map((item, idx) => (
                <button
                  key={item.id}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => item.run()}
                  className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-xs transition-colors ${
                    idx === activeIdx ? "bg-[#F1F5F9] text-[#0F172A]" : "text-[#475569]"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    {getIcon(item.group)}
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[#0F172A]">{item.title}</div>
                      {item.subtitle && (
                        <div className="truncate text-[11px] text-[#64748B]">{item.subtitle}</div>
                      )}
                    </div>
                  </div>
                  <span className="shrink-0 text-[10px] text-[#94A3B8]">{item.group}</span>
                </button>
              ))
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
