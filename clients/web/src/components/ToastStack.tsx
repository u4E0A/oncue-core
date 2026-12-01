import { useEffect } from "react";
import { AnimatePresence, motion } from "motion/react";
import { X } from "lucide-react";
import { SPRING_SNAPPY } from "../lib/motion";
import { useUIStore } from "../store/uiStore";

export function ToastStack() {
  const toasts = useUIStore((s) => s.toasts);
  const dismissToast = useUIStore((s) => s.dismissToast);

  useEffect(() => {
    const timers = toasts.map((t) => {
      const remaining = Math.max(50, t.createdAt + t.durationMs - Date.now());
      return window.setTimeout(() => dismissToast(t.id), remaining);
    });
    return () => {
      timers.forEach((id) => window.clearTimeout(id));
    };
  }, [toasts, dismissToast]);

  const dotColors: Record<string, string> = {
    info: "bg-[#818CF8]",
    success: "bg-[#34D399]",
    warn: "bg-[#FBBF24]",
  };

  return (
    <div
      className="fixed bottom-5 right-5 z-60 flex max-w-sm flex-col gap-2"
      aria-live="polite"
    >
      <AnimatePresence mode="popLayout">
        {toasts.map((toast) => (
          <motion.div
            key={toast.id}
            layout
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.96 }}
            transition={SPRING_SNAPPY}
            className="relative overflow-hidden rounded-[10px] border border-[#1E293B] bg-[#0F172A] px-3.5 py-2.5 text-xs text-[#F8FAFC] shadow-[0_10px_28px_rgba(15,23,42,0.28)]"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotColors[toast.tone] ?? dotColors.info}`}
                />
                <span>{toast.message}</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {toast.onUndo && (
                  <button
                    type="button"
                    onClick={() => {
                      void toast.onUndo?.();
                      dismissToast(toast.id);
                    }}
                    className="font-semibold text-[#67E8F9] underline underline-offset-2 hover:text-white"
                  >
                    {toast.undoLabel || "撤销"}
                  </button>
                )}
                <button
                  type="button"
                  aria-label="关闭通知"
                  onClick={() => dismissToast(toast.id)}
                  className="rounded p-0.5 text-[#94A3B8] hover:bg-[#1E293B] hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            {toast.onUndo && (
              <motion.div
                initial={{ scaleX: 1 }}
                animate={{ scaleX: 0 }}
                transition={{ duration: toast.durationMs / 1000, ease: "linear" }}
                style={{ transformOrigin: "left" }}
                className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#06B6D4]"
              />
            )}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
