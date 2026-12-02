import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { Lock, RotateCcw, Unlock, X } from "lucide-react";
import type { CoachId, CoachTriggerReason, GestureCoachHandle } from "../lib/gestureCoach";
import { SPRING_SNAPPY } from "../lib/motion";

const COACH_META: Record<
  CoachId,
  { caption: string; retryCaption: string }
> = {
  week_drag_reschedule: {
    caption: "拖动卡片改期 · 停顿预览影响",
    retryCaption: "按住拖到目标时段 · 停顿预览影响",
  },
  week_resize_duration: {
    caption: "拖底边调整预计时长",
    retryCaption: "贴近卡片下边缘上下拉动",
  },
  week_other_card_locked: {
    caption: "他人任务点开申请改期",
    retryCaption: "他人任务无法拖动 · 点开申请改期",
  },
  review_bidirectional_link: {
    caption: "悬停对照原文 · 点标签改指派",
    retryCaption: "点右侧标签改指派，或点「+ 补录」",
  },
  task_lock_guard: {
    caption: "锁定个人重要时段",
    retryCaption: "仅负责人可锁定时间",
  },
};

function DemoCursor({
  x,
  y,
  times,
  duration,
  repeatDelay = 0.8,
  pressed,
  mode = "pointer",
}: {
  x: number[];
  y: number[];
  times: number[];
  duration: number;
  repeatDelay?: number;
  pressed?: number[];
  mode?: "pointer" | "grab" | "resize-y";
}) {
  const pressFrames = pressed ?? times.map(() => 0);
  const syncTransition = {
    duration,
    times,
    repeat: Infinity,
    repeatDelay,
    ease: "easeInOut" as const,
  };

  return (
    <motion.div
      data-testid="demo-cursor"
      data-cursor-mode={mode}
      animate={{ x, y }}
      transition={syncTransition}
      className="pointer-events-none absolute left-0 top-0 z-30"
    >
      {/* Ripple feedback ring anchored at exact cursor hotspot */}
      <motion.span
        animate={{
          opacity: pressFrames.map((p) => (p ? 0.9 : 0)),
          scale: pressFrames.map((p) => (p ? 1.05 : 0.4)),
        }}
        transition={syncTransition}
        className="absolute -left-2.5 -top-2.5 h-5 w-5 rounded-full border-2 border-[#0E7490]/80 bg-[#0E7490]/15"
      />

      {mode === "grab" ? (
        <>
          <motion.div
            animate={{ opacity: pressFrames.map((p) => (p ? 0 : 1)) }}
            transition={syncTransition}
            className="absolute -left-0.5 -top-0.5 drop-shadow-[0_2px_4px_rgba(15,23,42,0.28)]"
          >
            <svg
              data-cursor-shape="pointer"
              width="20"
              height="22"
              viewBox="0 0 20 22"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M2.5 2L15.5 10.2L9.8 11.7L12.5 17.6L10.1 18.7L7.4 12.8L2.5 16.5V2Z"
                fill="#0F172A"
                stroke="#FFFFFF"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
            </svg>
          </motion.div>
          <motion.div
            data-cursor-state="grab"
            animate={{
              opacity: pressFrames.map((p) => (p ? 1 : 0)),
              scale: pressFrames.map((p) => (p ? 0.94 : 1.05)),
            }}
            transition={syncTransition}
            className="absolute -left-[9px] -top-[8px] drop-shadow-[0_3px_6px_rgba(15,23,42,0.3)]"
          >
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path
                d="M5.2 7.5V5.2C5.2 4.5 5.7 4 6.4 4C7.1 4 7.6 4.5 7.6 5.2V7.2V4.5C7.6 3.8 8.1 3.3 8.8 3.3C9.5 3.3 10 3.8 10 4.5V7.2V4.8C10 4.1 10.5 3.6 11.2 3.6C11.9 3.6 12.4 4.1 12.4 4.8V7.4V5.9C12.4 5.3 12.9 4.8 13.5 4.8C14.1 4.8 14.6 5.3 14.6 5.9V10.4C14.6 13.1 12.6 15 9.8 15H8.6C6.9 15 5.6 14.1 4.6 12.5L3.1 10.2C2.7 9.6 2.9 8.8 3.5 8.4C4.1 8 4.8 8.2 5.2 8.8V7.5Z"
                fill="#0F172A"
                stroke="#FFFFFF"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
            </svg>
          </motion.div>
        </>
      ) : mode === "resize-y" ? (
        <>
          <motion.div
            animate={{ opacity: pressFrames.map((p) => (p ? 0 : 1)) }}
            transition={syncTransition}
            className="absolute -left-0.5 -top-0.5 drop-shadow-[0_2px_4px_rgba(15,23,42,0.28)]"
          >
            <svg
              data-cursor-shape="pointer"
              width="20"
              height="22"
              viewBox="0 0 20 22"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M2.5 2L15.5 10.2L9.8 11.7L12.5 17.6L10.1 18.7L7.4 12.8L2.5 16.5V2Z"
                fill="#0F172A"
                stroke="#FFFFFF"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
            </svg>
          </motion.div>
          <motion.div
            data-cursor-state="resize-y"
            animate={{
              opacity: pressFrames.map((p) => (p ? 1 : 0)),
              scale: pressFrames.map((p) => (p ? 0.96 : 1.05)),
            }}
            transition={syncTransition}
            className="absolute -left-[9px] -top-[9px] drop-shadow-[0_2px_5px_rgba(15,23,42,0.3)]"
          >
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path
                d="M9 1.8L5.6 5.2H7.9V12.8H5.6L9 16.2L12.4 12.8H10.1V5.2H12.4L9 1.8Z"
                fill="#0F172A"
                stroke="#FFFFFF"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
              <path d="M4.2 9H13.8" stroke="#FFFFFF" strokeWidth="2.4" strokeLinecap="round" />
              <path d="M4.2 9H13.8" stroke="#0F172A" strokeWidth="1.2" strokeLinecap="round" />
            </svg>
          </motion.div>
        </>
      ) : (
        <motion.div
          animate={{ scale: pressFrames.map((p) => (p ? 0.86 : 1)) }}
          transition={syncTransition}
          className="absolute -left-0.5 -top-0.5 drop-shadow-[0_2px_4px_rgba(15,23,42,0.28)]"
        >
          <svg
            data-cursor-shape="pointer"
            width="20"
            height="22"
            viewBox="0 0 20 22"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M2.5 2L15.5 10.2L9.8 11.7L12.5 17.6L10.1 18.7L7.4 12.8L2.5 16.5V2Z"
              fill="#0F172A"
              stroke="#FFFFFF"
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
          </svg>
        </motion.div>
      )}
    </motion.div>
  );
}

function DemoStage({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative flex h-[104px] w-full items-center justify-center overflow-hidden rounded-lg border border-[#E2E8F0] bg-[#F4F7FA]">
      <div data-testid="gesture-demo-stage" className="relative h-[96px] w-[224px] shrink-0">
        {children}
      </div>
    </div>
  );
}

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
  return (
    <DemoStage>
      <div className="absolute inset-1 grid grid-cols-3 gap-1.5">
        {["周三", "周四", "周五"].map((label) => (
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

      {/* Origin ghost slot in 周三 */}
      <motion.div
        animate={{ opacity: [0, 0, 1, 1, 1, 0.65, 0.65, 0] }}
        transition={WEEK_DRAG_TRANSITION}
        className="pointer-events-none absolute left-[8px] top-[24px] h-[22px] w-[60px] rounded border border-dashed border-[#A5F3FC] bg-[#ECFEFF]/55"
      />

      {/* Target drop highlight in 周四 */}
      <motion.div
        animate={{
          opacity: [0, 0, 0.35, 1, 0.9, 0, 0, 0],
          scale: [0.96, 0.96, 1, 1.03, 1, 0.98, 0.98, 0.96],
        }}
        transition={WEEK_DRAG_TRANSITION}
        className="pointer-events-none absolute left-[82px] top-[24px] h-[22px] w-[60px] rounded border border-dashed border-[#0E7490]/65 bg-[#ECFEFF]/75"
      />

      {/* Arc drag trajectory SVG */}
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

      {/* Downstream card shifting down in 周四 */}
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
          → 顺延预览
        </motion.span>
        <span className="truncate">后续发布</span>
      </motion.div>

      {/* Draggable card 联调接口 locked to cursor during grab */}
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
        联调接口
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
        <div className="flex items-center justify-between text-[9px] font-semibold text-[#0F172A]">
          <span>评审原型</span>
          <span className="relative h-3 w-7 text-right font-mono-num text-[8px] font-semibold text-[#0E7490]">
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
            15 分钟吸附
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
          <div className="text-[9px] text-[#0284C7]">团队 · 队友</div>
          <div className="mt-0.5 text-[10px] font-semibold text-[#0F172A]">拍活动样片</div>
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
          申请改期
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
          <div className="text-[9px] font-semibold text-[#0F172A]">拍活动样片</div>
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
              阿杰 ▾
            </motion.span>
            <motion.span
              animate={{ opacity: [0, 0, 0, 1, 1, 1, 0] }}
              transition={REVIEW_LINK_TRANSITION}
              className="absolute inset-0 flex items-center justify-center"
            >
              阿杰 ✓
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
  return (
    <DemoStage>
      <div className="absolute left-[16px] top-[20px] flex h-[56px] w-[192px] items-center justify-between rounded-lg border border-[#E2E8F0] border-l-[3px] border-l-[#0E7490] bg-white px-2.5 py-2 shadow-2xs">
        <div>
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] font-semibold text-[#0F172A]">医院复查</span>
            <motion.span
              animate={{ opacity: [0, 0, 1, 1, 1, 0] }}
              transition={TASK_LOCK_TRANSITION}
              className="rounded bg-[#FFFBEB] px-1 py-0.2 text-[7px] font-semibold text-[#B45309]"
            >
              已锁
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
  let scene: React.ReactNode;
  if (id === "week_drag_reschedule") scene = <WeekDragDemo />;
  else if (id === "week_resize_duration") scene = <WeekResizeDemo />;
  else if (id === "week_other_card_locked") scene = <WeekOtherCardDemo />;
  else if (id === "review_bidirectional_link") scene = <ReviewLinkDemo />;
  else scene = <TaskLockDemo />;

  return <MotionConfig reducedMotion="never">{scene}</MotionConfig>;
}

export function GestureCoachPopover({
  coach,
  className = "",
}: {
  coach: GestureCoachHandle;
  className?: string;
}) {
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
              aria-label="收起操作演示"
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

export function getCoachCaption(id: CoachId, reason: CoachTriggerReason): string {
  return reason === "struggle" ? COACH_META[id].retryCaption : COACH_META[id].caption;
}
