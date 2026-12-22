import { AnimatePresence, motion } from "motion/react";
import { RotateCcw, X } from "lucide-react";
import { useT } from "../i18n";
import type { CoachId, GestureCoachHandle } from "../lib/gestureCoach";
import { SPRING_SNAPPY } from "../lib/motion";
import { COACH_META, getCoachCaption } from "./coach/coachMeta";
import { GestureDemoScene } from "./coach/DemoScenes";

export { GestureDemoScene, getCoachCaption };

export function GestureCoachPopover({
  coach,
  className = "",
}: {
  coach: GestureCoachHandle;
  className?: string;
}) {
  const { t } = useT();
  const meta = COACH_META[coach.id];
  const isStruggle = coach.reason === "struggle";

  return (
    <AnimatePresence>
      {coach.open && (
        <motion.aside
          key={coach.playKey}
          role="status"
          aria-live="polite"
          initial={{ opacity: 0, y: -6, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -4, scale: 0.97 }}
          transition={SPRING_SNAPPY}
          className={`pointer-events-auto w-[256px] rounded-xl border bg-white p-2.5 shadow-[0_14px_34px_rgba(15,23,42,0.12)] ${
            isStruggle ? "border-[#FCD34D]" : "border-[#E2E8F0]"
          } ${className}`}
        >
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {isStruggle ? (
                <RotateCcw className="h-3 w-3 shrink-0 text-[#D97706]" />
              ) : (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#0E7490]" />
              )}
              <span
                className={`truncate text-[11px] font-medium ${
                  isStruggle ? "text-[#92400E]" : "text-[#0F172A]"
                }`}
              >
                {isStruggle ? meta.retryCaption : meta.caption}
              </span>
            </div>
            <button
              type="button"
              aria-label={t("common.coach.dismiss")}
              onClick={coach.dismiss}
              className="rounded p-0.5 text-[#94A3B8] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
            >
              <X className="h-3 w-3" />
            </button>
          </div>

          <GestureDemoScene id={coach.id} />
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

export function GestureCoachGallery() {
  const items: Array<{ id: CoachId; title: string }> = [
    { id: "week_drag_reschedule", title: COACH_META.week_drag_reschedule.caption },
    { id: "week_resize_duration", title: COACH_META.week_resize_duration.caption },
    { id: "review_bidirectional_link", title: COACH_META.review_bidirectional_link.caption },
    { id: "task_lock_guard", title: COACH_META.task_lock_guard.caption },
  ];
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {items.map((item) => (
        <div
          key={item.id}
          className="flex flex-col gap-1.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-2.5"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#0F172A]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#0E7490]" />
            <span>{item.title}</span>
          </div>
          <GestureDemoScene id={item.id} />
        </div>
      ))}
    </div>
  );
}
