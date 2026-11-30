import { useEffect } from "react";
import { useUIStore } from "../store/uiStore";

interface ShortcutHandlers {
  onFocusComposer: () => void;
  onToggleLock: (taskId: string) => void;
  orderedTaskIds: string[];
}

export function useKeyboardShortcuts({
  onFocusComposer,
  onToggleLock,
  orderedTaskIds,
}: ShortcutHandlers) {
  const {
    calMode,
    setCalMode,
    shiftWeek,
    resetWeek,
    focusedTaskId,
    setFocusedTaskId,
    inspectedTaskId,
    openInspector,
    closeInspector,
    toggleHideWaiting,
    commandOpen,
    setCommandOpen,
    shortcutsOpen,
    setShortcutsOpen,
    settingsOpen,
    closeSettings,
    toasts,
    dismissToast,
  } = useUIStore();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Never intercept during CJK IME composition
      if (e.isComposing || e.keyCode === 229) return;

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
          void undoable.onUndo();
          dismissToast(undoable.id);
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
        if (settingsOpen) {
          closeSettings();
          return;
        }
        if (inspectedTaskId) {
          closeInspector();
        }
        return;
      }

      if (inEditable || commandOpen || settingsOpen) return;

      const lower = e.key.toLowerCase();
      if (lower === "c") {
        e.preventDefault();
        onFocusComposer();
      } else if (e.key === "1") {
        setCalMode("timeline");
      } else if (e.key === "2") {
        setCalMode("week");
      } else if (e.key === "3") {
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
    calMode,
    commandOpen,
    focusedTaskId,
    inspectedTaskId,
    orderedTaskIds,
    settingsOpen,
    shortcutsOpen,
    toasts,
    closeInspector,
    closeSettings,
    dismissToast,
    onFocusComposer,
    onToggleLock,
    openInspector,
    resetWeek,
    setCalMode,
    setCommandOpen,
    setFocusedTaskId,
    setShortcutsOpen,
    shiftWeek,
    toggleHideWaiting,
  ]);
}
