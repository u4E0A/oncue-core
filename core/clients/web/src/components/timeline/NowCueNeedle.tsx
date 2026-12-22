import { useState } from "react";
import { motion } from "motion/react";
import * as Popover from "@radix-ui/react-popover";
import { ArrowRight, CalendarClock, ChevronDown, Layers } from "lucide-react";
import { useT } from "../../i18n";
import type { TaskCard } from "../../lib/types";

const NOW_CROSS_SPRING = {
  type: "spring" as const,
  stiffness: 220,
  damping: 26,
  mass: 0.9,
};

interface NowCueNeedleProps {
  nowMs: number;
  crossPulseKey: number;
  overdueMovable: TaskCard[];
  onBatchMigrateOverdue?: (
    tasks: TaskCard[],
    mode: "after_now" | "tomorrow" | "flexible"
  ) => Promise<void>;
}

export function NowCueNeedle({
  nowMs,
  crossPulseKey,
  overdueMovable,
  onBatchMigrateOverdue,
}: NowCueNeedleProps) {
  const { t, tPlural } = useT();
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const d = new Date(nowMs);
  const stamp = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

  const runBatch = async (mode: "after_now" | "tomorrow" | "flexible") => {
    if (!onBatchMigrateOverdue || busy || overdueMovable.length === 0) return;
    setBusy(true);
    setMenuOpen(false);
    try {
      await onBatchMigrateOverdue(overdueMovable, mode);
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.div
      layout="position"
      transition={NOW_CROSS_SPRING}
      className="flex items-center gap-1.5 sm:gap-2"
      aria-label={t("workspace.now.label", { time: stamp })}
    >
      <div className="flex shrink-0 justify-end sm:w-[128px]">
        <motion.span
          key={crossPulseKey}
          initial={crossPulseKey > 0 ? { scale: 1.08 } : false}
          animate={{ scale: 1 }}
          transition={{ duration: 0.35 }}
          className="font-mono-num whitespace-nowrap rounded-full border border-[#A5F3FC] bg-[#ECFEFF] px-2 py-0.5 text-[10px] font-semibold text-[#0E7490]"
        >
          {t("workspace.now.label", { time: stamp })}
        </motion.span>
      </div>

      <div className="relative hidden w-5 shrink-0 flex-col items-center self-stretch sm:flex" aria-hidden="true">
        <span className="w-px flex-1 bg-[#E2E8F0]" />
        <motion.span
          key={crossPulseKey}
          initial={crossPulseKey > 0 ? { scale: 1.45 } : false}
          animate={{ scale: 1 }}
          transition={{ duration: 0.45 }}
          className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#0891B2] ring-4 ring-[#0891B2]/15"
        />
        <span className="w-px flex-1 bg-[#E2E8F0]" />
      </div>

      <div className="flex min-w-0 flex-1 items-center gap-2 py-1">
        <span className="h-2 w-2 shrink-0 rounded-full bg-[#0891B2] sm:hidden" />
        <div className="h-[1.5px] flex-1 bg-gradient-to-r from-[#0891B2]/75 via-[#0891B2]/30 to-transparent" />

        {overdueMovable.length > 0 && onBatchMigrateOverdue && (
          <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
            <Popover.Trigger asChild>
              <button
                type="button"
                disabled={busy}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#FCD34D] bg-[#FFFBEB] px-2.5 py-0.5 text-[11px] font-medium text-[#B45309] transition-colors hover:border-[#F59E0B] hover:bg-[#FEF3C7] disabled:opacity-50"
              >
                <span>{tPlural("workspace.now.adjustOverdue", overdueMovable.length)}</span>
                <ChevronDown className="h-3 w-3" />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="end"
                sideOffset={6}
                className="z-50 flex w-56 flex-col gap-1 rounded-xl border border-[#E2E8F0] bg-white p-1.5 text-xs shadow-lg"
              >
                <div className="px-2 py-1 text-[10px] font-medium text-[#64748B]">
                  {t("workspace.now.batchTitle")}
                </div>
                <button
                  type="button"
                  onClick={() => void runBatch("after_now")}
                  className="flex items-center justify-between rounded-lg px-2 py-1.5 text-left font-medium text-[#0E7490] transition-colors hover:bg-[#ECFEFF]"
                >
                  <span>{t("workspace.now.afterNow")}</span>
                  <ArrowRight className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => void runBatch("tomorrow")}
                  className="flex items-center justify-between rounded-lg px-2 py-1.5 text-left text-[#0F172A] transition-colors hover:bg-[#F1F5F9]"
                >
                  <span>{t("workspace.now.tomorrow10")}</span>
                  <CalendarClock className="h-3 w-3 text-[#64748B]" />
                </button>
                <button
                  type="button"
                  onClick={() => void runBatch("flexible")}
                  className="flex items-center justify-between rounded-lg border-t border-[#E2E8F0] px-2 pb-1 pt-1.5 text-left text-[#475569] transition-colors hover:text-[#0F172A]"
                >
                  <span>{t("workspace.now.allFlexible")}</span>
                  <Layers className="h-3 w-3 text-[#64748B]" />
                </button>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        )}
      </div>
    </motion.div>
  );
}
