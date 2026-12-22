import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { X } from "lucide-react";
import { useT } from "../i18n";
import { formatFriendlyError } from "../lib/api";
import { SPRING_SNAPPY } from "../lib/motion";
import { type ToastItem, useUIStore } from "../store/uiStore";

const DOT_COLORS: Record<string, string> = {
  info: "bg-[#818CF8]",
  success: "bg-[#34D399]",
  warn: "bg-[#FBBF24]",
};

function ToastRow({
  toast,
  onDismiss,
  onActionError,
}: {
  toast: ToastItem;
  onDismiss: (id: string) => void;
  onActionError: (err: unknown) => void;
}) {
  const { t } = useT();
  const [paused, setPaused] = useState(false);
  const remainingRef = useRef(toast.durationMs);

  useEffect(() => {
    if (paused) return;
    const waitMs = Math.max(50, remainingRef.current);
    const startedAt = Date.now();
    const timer = window.setTimeout(() => onDismiss(toast.id), waitMs);
    return () => {
      window.clearTimeout(timer);
      remainingRef.current = Math.max(50, waitMs - (Date.now() - startedAt));
    };
  }, [paused, toast.id, onDismiss]);

  const runAction = (fn: (() => Promise<void> | void) | undefined) => {
    if (!fn) return;
    onDismiss(toast.id);
    void Promise.resolve(fn()).catch(onActionError);
  };

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 18, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 12, scale: 0.96 }}
      transition={SPRING_SNAPPY}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setPaused(false);
        }
      }}
      className="relative overflow-hidden rounded-[10px] border border-[#1E293B] bg-[#0F172A] px-3.5 py-2.5 text-xs text-[#F8FAFC] shadow-[0_10px_28px_rgba(15,23,42,0.28)]"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_COLORS[toast.tone] ?? DOT_COLORS.info}`}
          />
          <span>{toast.message}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {toast.onUndo ? (
            <button
              type="button"
              onClick={() => runAction(toast.onUndo)}
              className="font-semibold text-[#67E8F9] underline underline-offset-2 hover:text-white"
            >
              {toast.undoLabel || t("common.action.undo")}
            </button>
          ) : toast.onAction ? (
            <button
              type="button"
              onClick={() => runAction(toast.onAction)}
              className="font-semibold text-[#67E8F9] underline underline-offset-2 hover:text-white"
            >
              {toast.actionLabel || t("common.action.view")}
            </button>
          ) : null}
          <button
            type="button"
            aria-label={t("common.action.dismissNotification")}
            onClick={() => onDismiss(toast.id)}
            className="rounded p-0.5 text-[#94A3B8] hover:bg-[#1E293B] hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      {toast.onUndo && (
        <motion.div
          initial={{ scaleX: 1 }}
          animate={{ scaleX: paused ? undefined : 0 }}
          transition={{ duration: toast.durationMs / 1000, ease: "linear" }}
          style={{ transformOrigin: "left" }}
          className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#06B6D4]"
        />
      )}
    </motion.div>
  );
}

export function ToastStack() {
  const { t } = useT();
  const toasts = useUIStore((s) => s.toasts);
  const dismissToast = useUIStore((s) => s.dismissToast);
  const pushToast = useUIStore((s) => s.pushToast);
  const inspectedTaskId = useUIStore((s) => s.inspectedTaskId);

  const handleActionError = (err: unknown) => {
    pushToast({
      message: formatFriendlyError(err, t("common.err.undoFailed")),
      tone: "warn",
    });
  };

  return (
    <div
      className={`fixed bottom-5 right-5 z-60 flex max-w-sm flex-col gap-2 transition-[right] ${
        inspectedTaskId ? "sm:right-[460px]" : ""
      }`}
      aria-live="polite"
    >
      <AnimatePresence mode="popLayout">
        {toasts.map((toast) => (
          <ToastRow
            key={toast.id}
            toast={toast}
            onDismiss={dismissToast}
            onActionError={handleActionError}
          />
        ))}
      </AnimatePresence>
    </div>
  );
}
