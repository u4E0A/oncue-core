import type { ReactNode } from "react";
import { motion } from "motion/react";
import { Lock, Unlock } from "lucide-react";
import { useT } from "../../i18n";
import type { CoachId } from "../../lib/gestureCoach";
import { DemoCursor, DemoStage } from "./DemoCursor";

const WEEK_DRAG_DURATION = 3.8;
const WEEK_DRAG_TIMES = [0, 0.14, 0.22, 0.5, 0.62, 0.78, 0.88, 1];
const WEEK_DRAG_TRANSITION = {
  duration: WEEK_DRAG_DURATION,
  times: WEEK_DRAG_TIMES,
  repeat: Infinity,
  repeatDelay: 0.8,
  ease: "easeInOut" as const,
};

function WeekDragDemo() {
  const { t } = useT();
  return (
    <DemoStage>
      <div className="absolute inset-1 grid grid-cols-3 gap-1.5">
        {[t("common.coach.demo.wed"), t("common.coach.demo.thu"), t("common.coach.demo.fri")].map((label) => (
          <div
            key={label}
            className="relative rounded-md border border-[#E2E8F0]/85 bg-white px-1.5 py-1"
          >
            <div className="font-mono-num text-[9px] leading-none text-[#94A3B8]">{label}</div>
            <div className="mt-[10px] h-px w-full bg-[#F1F5F9]" />
            <div className="mt-[25px] h-px w-full bg-[#F1F5F9]" />
          </div>
        ))}
      </div>

      <motion.div
        animate={{ opacity: [0, 0, 1, 1, 1, 0.65, 0.65, 0] }}
        transition={WEEK_DRAG_TRANSITION}
        className="pointer-events-none absolute left-[8px] top-[24px] h-[22px] w-[60px] rounded border border-dashed border-[#A5F3FC] bg-[#ECFEFF]/55"
      />

      <motion.div
        animate={{
          opacity: [0, 0, 0.35, 1, 0.9, 0, 0, 0],
          scale: [0.96, 0.96, 1, 1.03, 1, 0.98, 0.98, 0.96],
        }}
        transition={WEEK_DRAG_TRANSITION}
        className="pointer-events-none absolute left-[82px] top-[24px] h-[22px] w-[60px] rounded border border-dashed border-[#0E7490]/65 bg-[#ECFEFF]/75"
      />

      <svg
        viewBox="0 0 224 96"
        className="pointer-events-none absolute inset-0 z-10 h-full w-full"
        aria-hidden="true"
      >
        <motion.path
          d="M 42 32 Q 75 12 108 30"
          fill="none"
          stroke="#0E7490"
          strokeWidth="1.5"
          strokeDasharray="3 3"
          strokeLinecap="round"
          animate={{
            opacity: [0, 0, 0.45, 0.95, 0.5, 0, 0, 0],
            pathLength: [0, 0, 0.12, 1, 1, 1, 0, 0],
          }}
          transition={WEEK_DRAG_TRANSITION}
        />
      </svg>

      <motion.div
        animate={{
          y: [0, 0, 0, 0, 14, 14, 14, 0],
          borderColor: [
            "#E2E8F0",
            "#E2E8F0",
            "#E2E8F0",
            "#FCD34D",
            "#D97706",
            "#D97706",
            "#D97706",
            "#E2E8F0",
          ],
          backgroundColor: [
            "#F4F7FA",
            "#F4F7FA",
            "#F4F7FA",
            "#FFFBEB",
            "#FFFBEB",
            "#FFFBEB",
            "#FFFBEB",
            "#F4F7FA",
          ],
        }}
        transition={WEEK_DRAG_TRANSITION}
        className="absolute left-[82px] top-[50px] z-10 flex h-[18px] w-[60px] items-center rounded border border-l-2 border-l-[#94A3B8] px-1 text-[8px] font-medium text-[#475569]"
      >
        <motion.span
          animate={{ opacity: [0, 0, 0, 1, 1, 1, 1, 0] }}
          transition={WEEK_DRAG_TRANSITION}
          className="absolute -top-[11px] right-0 rounded border border-[#FCD34D] bg-[#FFFBEB] px-1 text-[7px] font-semibold leading-[10px] text-[#B45309]"
        >
          {t("common.coach.demo.shiftPreview")}
        </motion.span>
        <span className="truncate">{t("common.coach.demo.followUp")}</span>
      </motion.div>

      <motion.div
        data-testid="demo-drag-card"
        animate={{
          x: [0, 0, 0, 74, 74, 74, 74, 74],
          y: [0, 0, -2, -2, -2, 0, 0, 0],
          scale: [1, 1, 1.05, 1.05, 1.05, 1, 1, 1],
          opacity: [1, 1, 1, 1, 1, 1, 1, 0],
          boxShadow: [
            "0 1px 2px rgba(15,23,42,0.08)",
            "0 1px 2px rgba(15,23,42,0.08)",
            "0 8px 18px rgba(14,116,144,0.28)",
            "0 8px 18px rgba(14,116,144,0.28)",
            "0 8px 18px rgba(14,116,144,0.24)",
            "0 1px 3px rgba(15,23,42,0.1)",
            "0 1px 3px rgba(15,23,42,0.1)",
            "0 1px 2px rgba(15,23,42,0.06)",
          ],
        }}
        transition={WEEK_DRAG_TRANSITION}
        className="absolute left-[8px] top-[24px] z-20 flex h-[22px] w-[60px] items-center rounded border border-[#0E7490] border-l-[3px] bg-white px-1.5 text-[9px] font-semibold text-[#0F172A]"
      >
        <motion.span
          animate={{
            opacity: [0, 0, 0, 0, 0.9, 0, 0, 0],
            scale: [0.9, 0.9, 0.9, 0.95, 1.12, 1.25, 1.25, 1.25],
          }}
          transition={WEEK_DRAG_TRANSITION}
          className="pointer-events-none absolute -inset-1 rounded-md border border-[#0E7490]/65"
        />
        <span className="truncate">{t("common.coach.demo.apiSync")}</span>
      </motion.div>

      <DemoCursor
        mode="grab"
        duration={WEEK_DRAG_DURATION}
        times={WEEK_DRAG_TIMES}
        x={[18, 38, 38, 112, 112, 112, 128, 128]}
        y={[72, 36, 34, 34, 34, 36, 52, 52]}
        pressed={[0, 0, 1, 1, 1, 0, 0, 0]}
      />
    </DemoStage>
  );
}

const WEEK_RESIZE_DURATION = 3.4;
const WEEK_RESIZE_TIMES = [0, 0.16, 0.24, 0.41, 0.45, 0.58, 0.76, 0.88, 1];
const WEEK_RESIZE_TRANSITION = {
  duration: WEEK_RESIZE_DURATION,
  times: WEEK_RESIZE_TIMES,
  repeat: Infinity,
  repeatDelay: 0.8,
  ease: "easeInOut" as const,
};

function WeekResizeDemo() {
  const { t } = useT();
  return (
    <DemoStage>
      <div className="relative h-[88px] w-[156px] rounded-md border border-[#E2E8F0] bg-white px-2 py-1.5">
        <div className="font-mono-num text-[8px] leading-none text-[#94A3B8]">
          <div className="absolute left-2 top-[11px]">10:00</div>
          <div className="absolute left-2 top-[38px]">11:00</div>
          <div className="absolute left-2 top-[65px]">12:00</div>
        </div>
        <div className="ml-7 mt-2 h-px bg-[#F1F5F9]" />
        <div className="ml-7 mt-[26px] h-px bg-[#F1F5F9]" />
        <div className="ml-7 mt-[26px] h-px bg-[#F1F5F9]" />
      </div>

      <motion.div
        animate={{
          height: [26, 26, 26, 41, 44, 56, 56, 56, 56],
          opacity: [1, 1, 1, 1, 1, 1, 1, 1, 0],
          boxShadow: [
            "0 1px 2px rgba(15,23,42,0.06)",
            "0 1px 2px rgba(15,23,42,0.06)",
            "0 6px 14px rgba(14,116,144,0.22)",
            "0 6px 14px rgba(14,116,144,0.22)",
            "0 6px 14px rgba(14,116,144,0.22)",
            "0 6px 14px rgba(14,116,144,0.22)",
            "0 1px 2px rgba(15,23,42,0.08)",
            "0 1px 2px rgba(15,23,42,0.08)",
            "0 1px 2px rgba(15,23,42,0.06)",
          ],
        }}
        transition={WEEK_RESIZE_TRANSITION}
        className="absolute left-[66px] top-[18px] z-20 flex w-[114px] flex-col justify-between overflow-hidden rounded border border-[#0E7490] border-l-[3px] bg-[#ECFEFF]/85 px-2 py-1"
      >
        <div className="flex items-center justify-between gap-1 text-[9px] font-semibold text-[#0F172A]">
          <span className="truncate">{t("common.coach.demo.reviewProto")}</span>
          <span className="font-mono-num relative h-3 w-7 shrink-0 text-right text-[8px] font-semibold text-[#0E7490]">
            <motion.span
              animate={{ opacity: [1, 1, 1, 0, 0, 0, 0, 0, 0] }}
              transition={WEEK_RESIZE_TRANSITION}
              className="absolute right-0 top-0"
            >
              1h
            </motion.span>
            <motion.span
              animate={{ opacity: [0, 0, 0, 0, 1, 1, 1, 1, 0] }}
              transition={WEEK_RESIZE_TRANSITION}
              className="absolute right-0 top-0"
            >
              2h
            </motion.span>
          </span>
        </div>
        <div className="flex flex-col items-center gap-0.5">
          <motion.span
            animate={{ opacity: [0, 0, 0.85, 1, 1, 0.9, 0, 0, 0] }}
            transition={WEEK_RESIZE_TRANSITION}
            className="font-mono-num text-[7px] leading-none text-[#0E7490]/80"
          >
            {t("common.coach.demo.snap15")}
          </motion.span>
          <div className="h-[3px] w-8 rounded-full bg-[#0E7490]/55" />
        </div>
      </motion.div>

      <DemoCursor
        mode="resize-y"
        duration={WEEK_RESIZE_DURATION}
        times={WEEK_RESIZE_TIMES}
        x={[158, 123, 123, 123, 123, 123, 123, 142, 142]}
        y={[66, 44, 44, 59, 62, 74, 74, 78, 78]}
        pressed={[0, 0, 1, 1, 1, 1, 0, 0, 0]}
      />
    </DemoStage>
  );
}

const WEEK_OTHER_DURATION = 3.4;
const WEEK_OTHER_TIMES = [0, 0.16, 0.24, 0.44, 0.62, 0.72, 0.88, 1];
const WEEK_OTHER_TRANSITION = {
  duration: WEEK_OTHER_DURATION,
  times: WEEK_OTHER_TIMES,
  repeat: Infinity,
  repeatDelay: 0.8,
  ease: "easeInOut" as const,
};

function WeekOtherCardDemo() {
  const { t } = useT();
  return (
    <DemoStage>
      <div className="absolute left-[6px] top-[6px] flex h-[84px] w-[130px] items-center justify-center rounded-md border border-[#E2E8F0] bg-white p-2">
        <motion.div
          animate={{
            borderColor: [
              "#E2E8F0",
              "#E2E8F0",
              "#0E7490",
              "#0E7490",
              "#0E7490",
              "#0E7490",
              "#E2E8F0",
              "#E2E8F0",
            ],
            scale: [1, 1, 0.96, 1, 1, 1, 1, 1],
          }}
          transition={WEEK_OTHER_TRANSITION}
          className="h-[46px] w-[114px] rounded border border-l-[3px] border-l-[#0EA5E9] bg-[#F8FAFC] px-2 py-1.5"
        >
          <div className="truncate text-[9px] text-[#0284C7]">{t("common.coach.demo.teamTeammate")}</div>
          <div className="mt-0.5 truncate text-[10px] font-semibold text-[#0F172A]">{t("common.coach.demo.shootVideo")}</div>
        </motion.div>
      </div>

      <motion.div
        animate={{
          opacity: [0.3, 0.3, 0.45, 1, 1, 1, 1, 0.3],
          x: [14, 14, 10, 0, 0, 0, 0, 14],
        }}
        transition={WEEK_OTHER_TRANSITION}
        className="absolute left-[140px] top-[6px] flex h-[84px] w-[78px] flex-col justify-between rounded-md border border-[#A5F3FC] bg-white p-1.5"
      >
        <div className="space-y-1">
          <div className="h-1.5 w-10 rounded bg-[#E2E8F0]" />
          <div className="h-1.5 w-12 rounded bg-[#F1F5F9]" />
        </div>
        <motion.div
          animate={{
            scale: [1, 1, 1, 1, 0.94, 1.03, 1, 1],
            backgroundColor: [
              "#ECFEFF",
              "#ECFEFF",
              "#ECFEFF",
              "#ECFEFF",
              "#0E7490",
              "#0E7490",
              "#ECFEFF",
              "#ECFEFF",
            ],
            color: [
              "#0E7490",
              "#0E7490",
              "#0E7490",
              "#0E7490",
              "#FFFFFF",
              "#FFFFFF",
              "#0E7490",
              "#0E7490",
            ],
          }}
          transition={WEEK_OTHER_TRANSITION}
          className="rounded px-1 py-1 text-center text-[8px] font-semibold"
        >
          {t("common.coach.demo.requestMove")}
        </motion.div>
      </motion.div>

      <DemoCursor
        mode="pointer"
        duration={WEEK_OTHER_DURATION}
        times={WEEK_OTHER_TIMES}
        x={[36, 71, 71, 120, 179, 179, 179, 179]}
        y={[74, 48, 48, 48, 68, 68, 68, 68]}
        pressed={[0, 0, 1, 0, 1, 0, 0, 0]}
      />
    </DemoStage>
  );
}

const REVIEW_LINK_DURATION = 3.6;
const REVIEW_LINK_TIMES = [0, 0.16, 0.34, 0.56, 0.66, 0.84, 1];
const REVIEW_LINK_TRANSITION = {
  duration: REVIEW_LINK_DURATION,
  times: REVIEW_LINK_TIMES,
  repeat: Infinity,
  repeatDelay: 0.8,
  ease: "easeInOut" as const,
};

function ReviewLinkDemo() {
  const { t } = useT();
  return (
    <DemoStage>
      <div className="absolute left-[6px] top-[6px] flex h-[84px] w-[102px] flex-col justify-center gap-1.5 rounded-md border border-[#E2E8F0] bg-white p-2">
        <div className="h-2 w-4/5 rounded bg-[#F1F5F9]" />
        <motion.div
          animate={{
            backgroundColor: [
              "#F1F5F9",
              "#CFFAFE",
              "#CFFAFE",
              "#ECFEFF",
              "#ECFEFF",
              "#CFFAFE",
              "#F1F5F9",
            ],
          }}
          transition={REVIEW_LINK_TRANSITION}
          className="h-3 w-full rounded border-l-2 border-[#0E7490] px-1"
        />
        <div className="h-2 w-2/3 rounded bg-[#F1F5F9]" />
      </div>

      <div className="absolute left-[114px] top-[6px] flex h-[84px] w-[104px] flex-col justify-center rounded-md border border-[#E2E8F0] bg-white p-1.5">
        <motion.div
          animate={{
            borderColor: [
              "#E2E8F0",
              "#0E7490",
              "#0E7490",
              "#0E7490",
              "#0E7490",
              "#0E7490",
              "#E2E8F0",
            ],
          }}
          transition={REVIEW_LINK_TRANSITION}
          className="flex flex-col gap-1.5 rounded border p-1.5"
        >
          <div className="truncate text-[9px] font-semibold text-[#0F172A]">{t("common.coach.demo.shootVideo")}</div>
          <motion.div
            animate={{
              backgroundColor: [
                "#FFFBEB",
                "#FFFBEB",
                "#FFFBEB",
                "#ECFEFF",
                "#ECFEFF",
                "#ECFEFF",
                "#FFFBEB",
              ],
              color: [
                "#B45309",
                "#B45309",
                "#B45309",
                "#0E7490",
                "#0E7490",
                "#0E7490",
                "#B45309",
              ],
              scale: [1, 1, 1, 0.94, 1.04, 1, 1],
            }}
            transition={REVIEW_LINK_TRANSITION}
            className="relative w-fit rounded border border-dashed border-current px-1.5 py-0.5 text-[8px] font-medium"
          >
            <motion.span
              animate={{ opacity: [1, 1, 1, 0, 0, 0, 1] }}
              transition={REVIEW_LINK_TRANSITION}
            >
              {t("common.coach.demo.assigneeChip")} ▾
            </motion.span>
            <motion.span
              animate={{ opacity: [0, 0, 0, 1, 1, 1, 0] }}
              transition={REVIEW_LINK_TRANSITION}
              className="absolute inset-0 flex items-center justify-center"
            >
              {t("common.coach.demo.assigneeChip")} ✓
            </motion.span>
          </motion.div>
        </motion.div>
      </div>

      <DemoCursor
        mode="pointer"
        duration={REVIEW_LINK_DURATION}
        times={REVIEW_LINK_TIMES}
        x={[26, 57, 57, 146, 146, 166, 166]}
        y={[74, 48, 48, 62, 62, 66, 66]}
        pressed={[0, 0, 0, 1, 0, 0, 0]}
      />
    </DemoStage>
  );
}

const TASK_LOCK_DURATION = 3.0;
const TASK_LOCK_TIMES = [0, 0.22, 0.34, 0.44, 0.82, 1];
const TASK_LOCK_TRANSITION = {
  duration: TASK_LOCK_DURATION,
  times: TASK_LOCK_TIMES,
  repeat: Infinity,
  repeatDelay: 0.8,
  ease: "easeInOut" as const,
};

function TaskLockDemo() {
  const { t } = useT();
  return (
    <DemoStage>
      <div className="absolute left-[16px] top-[20px] flex h-[56px] w-[192px] items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] border-l-[3px] border-l-[#0E7490] bg-white px-2.5 py-2 shadow-2xs">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[10px] font-semibold text-[#0F172A]">{t("common.coach.demo.clinicCheck")}</span>
            <motion.span
              animate={{ opacity: [0, 0, 1, 1, 1, 0] }}
              transition={TASK_LOCK_TRANSITION}
              className="shrink-0 rounded bg-[#FFFBEB] px-1 py-0.2 text-[7px] font-semibold text-[#B45309]"
            >
              {t("common.coach.demo.locked")}
            </motion.span>
          </div>
          <div className="font-mono-num text-[9px] text-[#94A3B8]">15:00–16:30</div>
        </div>
        <motion.div
          animate={{
            scale: [1, 1, 1.18, 1, 1, 1],
            backgroundColor: ["#F4F7FA", "#F4F7FA", "#FFFBEB", "#FFFBEB", "#FFFBEB", "#F4F7FA"],
            color: ["#64748B", "#64748B", "#B45309", "#B45309", "#B45309", "#64748B"],
            borderColor: ["#E2E8F0", "#E2E8F0", "#FCD34D", "#FCD34D", "#FCD34D", "#E2E8F0"],
          }}
          transition={TASK_LOCK_TRANSITION}
          className="relative flex h-6 w-6 items-center justify-center overflow-hidden rounded-md border"
        >
          <Lock className="h-3 w-3" />
          <motion.span
            animate={{ opacity: [1, 1, 0, 0, 0, 1] }}
            transition={TASK_LOCK_TRANSITION}
            className="absolute inset-0 flex items-center justify-center bg-[#F4F7FA] text-[#64748B]"
          >
            <Unlock className="h-3 w-3" />
          </motion.span>
        </motion.div>
      </div>

      <DemoCursor
        mode="pointer"
        duration={TASK_LOCK_DURATION}
        times={TASK_LOCK_TIMES}
        x={[112, 184, 184, 184, 198, 198]}
        y={[72, 48, 48, 48, 56, 56]}
        pressed={[0, 0, 1, 0, 0, 0]}
      />
    </DemoStage>
  );
}

export function GestureDemoScene({ id }: { id: CoachId }) {
  let scene: ReactNode;
  if (id === "week_drag_reschedule") scene = <WeekDragDemo />;
  else if (id === "week_resize_duration") scene = <WeekResizeDemo />;
  else if (id === "week_other_card_locked") scene = <WeekOtherCardDemo />;
  else if (id === "review_bidirectional_link") scene = <ReviewLinkDemo />;
  else scene = <TaskLockDemo />;

  return <>{scene}</>;
}
