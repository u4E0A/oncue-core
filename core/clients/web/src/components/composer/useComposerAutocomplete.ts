import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { t } from "../../i18n";
import { api } from "../../lib/api";
import type { RadarSnapshot, Scope, ScopeMember } from "../../lib/types";
import { SLASH_COMMANDS } from "./composerUtils";

export type AutocompleteItem =
  | { kind: "slash"; id: string; en: string; zh: string; label: string; desc: string }
  | { kind: "member"; user_id: string; name: string; handle: string | null; meta: string };

interface UseComposerAutocompleteOptions {
  text: string;
  setText: (next: string) => void;
  targetScope: string;
  setTargetScope: (scopeId: string) => void;
  scopes: Scope[];
  membersByScope: Record<string, ScopeMember[]>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onSubmitShortcut: () => void | Promise<void>;
}

export function useComposerAutocomplete({
  text,
  setText,
  targetScope,
  setTargetScope,
  scopes,
  membersByScope,
  textareaRef,
  onSubmitShortcut,
}: UseComposerAutocompleteOptions) {
  const [cursorPos, setCursorPos] = useState(0);
  const [acDismissed, setAcDismissed] = useState(false);
  const [acIndex, setAcIndex] = useState(0);
  const [radarData, setRadarData] = useState<{
    member: ScopeMember;
    snapshot: RadarSnapshot;
  } | null>(null);
  const composingRef = useRef(false);

  const scopeMembers = useMemo(() => {
    const list = membersByScope[targetScope] || [];
    return targetScope.startsWith("personal/") ? [] : list;
  }, [membersByScope, targetScope]);

  const effectiveCursor = Math.min(text.length, Math.max(0, cursorPos || text.length));
  const textBeforeCursor = text.slice(0, effectiveCursor);

  const acItems = useMemo<AutocompleteItem[]>(() => {
    if (acDismissed) return [];
    const slashMatch = text.match(/^\/([^\s]*)$/);
    if (slashMatch) {
      const q = slashMatch[1].toLowerCase();
      return SLASH_COMMANDS.filter(
        (c) =>
          c.en.slice(1).includes(q) ||
          c.zh.slice(1).includes(q) ||
          c.label.toLowerCase().includes(q)
      ).map((c) => ({ kind: "slash" as const, ...c }));
    }
    const atMatch = textBeforeCursor.match(/@([^\s@]*)$/);
    if (atMatch && scopeMembers.length > 0) {
      const q = atMatch[1].toLowerCase();
      return scopeMembers
        .filter(
          (m) =>
            m.display_name.toLowerCase().includes(q) ||
            (m.username && m.username.toLowerCase().includes(q)) ||
            m.unique_aliases.some((a) => a.toLowerCase().includes(q))
        )
        .map((m) => ({
          kind: "member" as const,
          user_id: m.user_id,
          name: m.display_name,
          handle: m.username || null,
          meta: m.status === "SHADOW" ? t("workspace.composer.memberShadow") : t("workspace.composer.memberActive"),
        }));
    }
    return [];
  }, [acDismissed, text, textBeforeCursor, scopeMembers]);

  useEffect(() => {
    setAcIndex(0);
  }, [acItems.length]);

  useEffect(() => {
    const mentionMatch = text.match(/@([^\s@，。,.:：;；!！?？]+)/);
    if (!mentionMatch || targetScope.startsWith("personal/")) {
      setRadarData(null);
      return;
    }
    const token = mentionMatch[1].toLowerCase();
    const matched = scopeMembers.find(
      (m) =>
        m.display_name.toLowerCase() === token ||
        (m.username && m.username.toLowerCase() === token) ||
        m.unique_aliases.some((a) => a.toLowerCase() === token)
    );
    if (!matched) {
      setRadarData(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const snap = await api.radar(targetScope, matched.user_id);
        if (!cancelled) setRadarData({ member: matched, snapshot: snap });
      } catch {
        if (!cancelled) setRadarData(null);
      }
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [text, targetScope, scopeMembers]);

  const applyAcItem = (idx: number) => {
    const item = acItems[idx];
    if (!item) return;
    if (item.kind === "slash") {
      let nextVal = `/${item.id} `;
      if (item.id === "private") {
        const personal = scopes.find((s) => s.effective_tier === "PERSONAL");
        if (personal) setTargetScope(personal.scope_id);
        nextVal = "/private ";
      }
      setText(nextVal);
      setCursorPos(nextVal.length);
      setAcDismissed(false);
    } else {
      const prefix = textBeforeCursor.replace(/@[^\s@]*$/, `@${item.name} `);
      const suffix = text.slice(effectiveCursor);
      const nextVal = `${prefix}${suffix}`;
      setText(nextVal);
      setCursorPos(prefix.length);
      setAcDismissed(false);
      window.setTimeout(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange?.(prefix.length, prefix.length);
        }
      }, 0);
      return;
    }
    textareaRef.current?.focus();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }
    if (acItems.length > 0) {
      if (e.key === "Escape") {
        e.preventDefault();
        setAcDismissed(true);
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setAcIndex((i) => (i + 1) % acItems.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setAcIndex((i) => (i - 1 + acItems.length) % acItems.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        applyAcItem(acIndex);
        return;
      }
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void onSubmitShortcut();
    }
  };

  return {
    scopeMembers,
    cursorPos,
    setCursorPos,
    acDismissed,
    setAcDismissed,
    acIndex,
    acItems,
    radarData,
    composingRef,
    applyAcItem,
    handleKeyDown,
  };
}
