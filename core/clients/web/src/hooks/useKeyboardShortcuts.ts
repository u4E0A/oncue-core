import { useEffect } from "react";
import { formatFriendlyError } from "../lib/api";
import { useUIStore } from "../store/uiStore";

interface ShortcutHandlers {
  onFocusComposer: () => void;
  onToggleLock: (taskId: string) => void;
  orderedTaskIds: string[];
  enabled?: boolean;
}

export function useKeyboardShortcuts({
  onFocusComposer,
  onToggleLock,
  orderedTaskIds,
  enabled = true,
}: ShortcutHandlers) {
  const {
    activeNav,
    setActiveNav,
    calMode,
    setCalMode,
    shiftWeek,
    resetWeek,
    focusedTaskId,
    setFocusedTaskId,
    inspectedTaskId,
    openInspector,
    toggleHideWaiting,
    commandOpen,
    setCommandOpen,
    shortcutsOpen,
    setShortcutsOpen,
    settingsOpen,
    closeSettings,
    mobileSidebarOpen,
    setMobileSidebarOpen,
    toasts,
    dismissToast,
    pushToast,
  } = useUIStore();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Never intercept during CJK IME composition
      if (e.isComposing || e.keyCode === 229) return;
      if (!enabled) return;

      const target = e.target as HTMLElement | null;
      const inEditable =
        !!target &&
        (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen(!commandOpen);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !inEditable) {
        const undoable = [...toasts].reverse().find((t) => typeof t.onUndo === "function");
        if (undoable && undoable.onUndo) {
          e.preventDefault();
          const undoFn = undoable.onUndo;
          dismissToast(undoable.id);
          void Promise.resolve(undoFn()).catch((err) => {
            pushToast({
              message: formatFriendlyError(err, "撤销失败，请刷新确认最新状态"),
              tone: "warn",
            });
          });
        }
        return;
      }

      if (e.key === "Escape") {
        if (commandOpen) {
          setCommandOpen(false);
          return;
        }
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
        if (mobileSidebarOpen) {
          setMobileSidebarOpen(false);
          return;
        }
        if (settingsOpen) {
          closeSettings();
        }
        // InspectorDrawer handles its own Escape via Radix Dialog so dirty-state prompts run.
        return;
      }

      const openDialog =
        typeof document !== "undefined" && Boolean(document.querySelector('[role="dialog"]'));
      if (
        inEditable ||
        commandOpen ||
        settingsOpen ||
        shortcutsOpen ||
        mobileSidebarOpen ||
        openDialog
      ) {
        return;
      }

      const lower = e.key.toLowerCase();
      if (lower === "c") {
        e.preventDefault();
        onFocusComposer();
      } else if (e.key === "1") {
        if (activeNav === "inbox" || activeNav === "facts") setActiveNav("me");
        setCalMode("timeline");
      } else if (e.key === "2") {
        if (activeNav === "inbox" || activeNav === "facts") setActiveNav("me");
        setCalMode("week");
      } else if (e.key === "3") {
        if (activeNav === "inbox" || activeNav === "facts") setActiveNav("me");
        setCalMode("board");
      } else if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen(!shortcutsOpen);
      } else if (lower === "e") {
        toggleHideWaiting();
      } else if (calMode === "week" && e.key === "ArrowLeft") {
        e.preventDefault();
        shiftWeek(-1);
      } else if (calMode === "week" && e.key === "ArrowRight") {
        e.preventDefault();
        shiftWeek(1);
      } else if (calMode === "week" && lower === "t") {
        resetWeek();
      } else if (lower === "j" && orderedTaskIds.length > 0) {
        e.preventDefault();
        const idx = focusedTaskId ? orderedTaskIds.indexOf(focusedTaskId) : -1;
        const next = orderedTaskIds[Math.min(orderedTaskIds.length - 1, idx + 1)];
        setFocusedTaskId(next);
      } else if (lower === "k" && orderedTaskIds.length > 0) {
        e.preventDefault();
        const idx = focusedTaskId ? orderedTaskIds.indexOf(focusedTaskId) : orderedTaskIds.length;
        const prev = orderedTaskIds[Math.max(0, idx - 1)];
        setFocusedTaskId(prev);
      } else if ((e.key === "Enter" || e.key === " ") && focusedTaskId && !inspectedTaskId) {
        const onInteractive = !!target?.closest(
          "button, a, [role='button'], [role='menuitem'], [role='option'], [role='tab'], summary"
        );
        if (onInteractive) return;
        e.preventDefault();
        openInspector(focusedTaskId);
      } else if (lower === "l" && (inspectedTaskId || focusedTaskId)) {
        e.preventDefault();
        onToggleLock((inspectedTaskId || focusedTaskId)!);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeNav,
    calMode,
    commandOpen,
    enabled,
    focusedTaskId,
    inspectedTaskId,
    mobileSidebarOpen,
    orderedTaskIds,
    settingsOpen,
    shortcutsOpen,
    toasts,
    closeSettings,
    dismissToast,
    onFocusComposer,
    onToggleLock,
    openInspector,
    pushToast,
    resetWeek,
    setActiveNav,
    setCalMode,
    setCommandOpen,
    setFocusedTaskId,
    setMobileSidebarOpen,
    setShortcutsOpen,
    shiftWeek,
    toggleHideWaiting,
  ]);
}
