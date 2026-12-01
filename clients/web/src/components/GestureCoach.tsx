import { AnimatePresence, motion } from "motion/react";
import { Lock, RotateCcw, Unlock, X } from "lucide-react";
import type { CoachId, CoachTriggerReason, GestureCoachHandle } from "../lib/gestureCoach";
import { SPRING_SNAPPY } from "../lib/motion";

const COACH_META: Record<
  CoachId,
  { caption: string; retryCaption: string }
> = {
  week_drag_reschedule: {
    caption: "拖卡片改期 · 停顿显涟漪",
    retryCaption: "按住拖到目标时段 · 停顿显涟漪",
  },
  week_resize_duration: {
    caption: "拖底边调整预估时长",
    retryCaption: "贴近卡片下边缘上下拉动",
  },
  week_other_card_locked: {
    caption: "他人任务点开申请改期",
    retryCaption: "他人任务不可直拖 · 点开申请改期",
  },
  review_bidirectional_link: {
    caption: "悬停对照 · 点胶囊改指派",
    retryCaption: "点右侧胶囊指派或点「+ 补录」",
  },
  task_lock_guard: {
    caption: "上锁锁定个人重要时段",
    retryCaption: "仅本人负责的任务可加锁",
  },
};

function AnimatedPointerCursor({
  animateProps,
  duration = 3.2,
  tapAt = [],
}: {
  animateProps: {
    x: number[];
    y: number[];
    scale?: number[];
  };
  duration?: number;
  tapAt?: number[];
}) {
  return (
    <motion.div
      animate={{
        x: animateProps.x,
        y: animateProps.y,
        scale: animateProps.scale ?? (tapAt.length > 0 ? tapAt : [1, 1, 1]),
      }}
      transition={{
        duration,
        repeat: Infinity,
        repeatDelay: 0.7,
        ease: "easeInOut",
      }}
      className="pointer-events-none absolute left-0 top-0 z-30 drop-shadow-[0_2px_4px_rgba(15,23,42,0.22)]"
    >
      <svg width="16" height="18" viewBox="0 0 16 18" fill="none" aria-hidden="true">
        <path
          d="M2.2 1.8L13.2 8.7L8.2 10.1L10.4 14.9L8.4 15.8L6.2 11L2.2 14.1V1.8Z"
          fill="#0F172A"
          stroke="#FFFFFF"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
      </svg>
    </motion.div>
  );
}

function WeekDragDemo() {
  return (
    <div className="relative h-[86px] w-full overflow-hidden rounded-lg border border-[#E2E8F0] bg-[#F4F7FA] p-2">
      <div className="grid h-full grid-cols-3 gap-1.5">
        {["周三", "周四", "周五"].map((label, idx) => (
          <div
            key={label}
            className="relative rounded-md border border-[#E2E8F0]/80 bg-white px-1.5 py-1"
          >
            <div className="font-mono-num text-[9px] text-[#94A3B8]">{label}</div>
            <div className="mt-2 h-px w-full bg-[#F1F5F9]" />
            <div className="mt-4 h-px w-full bg-[#F1F5F9]" />

            {idx === 0 && (
              <div className="mt-[-16px] h-[20px] rounded border border-dashed border-[#A5F3FC] bg-[#ECFEFF]/50" />
            )}

            {idx === 1 && (
              <>
                <div className="mt-[-16px] h-[18px] rounded border border-[#E2E8F0] border-l-2 border-l-[#94A3B8] bg-[#F4F7FA] px-1 text-[9px] leading-[16px] text-[#64748B]">
                  下游发布
                </div>
                <motion.div
                  animate={{
                    opacity: [0, 0, 1, 1, 0],
                    y: [-4, -4, 0, 0, -4],
                  }}
                  transition={{
                    duration: 3.4,
                    times: [0, 0.52, 0.64, 0.9, 1],
                    repeat: Infinity,
                    repeatDelay: 0.7,
                  }}
                  className="mt-1 h-[17px] rounded border border-dashed border-[#D97706] bg-[#FFFBEB] px-1 text-[8px] font-medium leading-[15px] text-[#B45309]"
                >
                  → 顺延预览
                </motion.div>
              </>
            )}
          </div>
        ))}
      </div>

      <motion.div
        animate={{
          x: [0, 0, 72, 72, 0],
          y: [0, -1, 14, 14, 0],
          scale: [1, 1.03, 1.03, 1, 1],
          boxShadow: [
            "0 1px 2px rgba(15,23,42,0.06)",
            "0 6px 14px rgba(14,116,144,0.22)",
            "0 6px 14px rgba(14,116,144,0.22)",
            "0 1px 2px rgba(15,23,42,0.06)",
            "0 1px 2px rgba(15,23,42,0.06)",
          ],
        }}
        transition={{
          duration: 3.4,
          times: [0, 0.16, 0.5, 0.9, 1],
          repeat: Infinity,
          repeatDelay: 0.7,
          ease: "easeInOut",
        }}
        className="absolute left-[13px] top-[25px] z-20 flex h-[20px] w-[58px] items-center rounded border border-[#0E7490] border-l-[3px] bg-white px-1.5 text-[9px] font-semibold text-[#0F172A]"
      >
        <motion.span
          animate={{
            opacity: [0, 0, 0.85, 0, 0],
            scale: [0.85, 0.85, 1.12, 1.28, 1.28],
          }}
          transition={{
            duration: 3.4,
            times: [0, 0.5, 0.62, 0.84, 1],
            repeat: Infinity,
            repeatDelay: 0.7,
          }}
          className="pointer-events-none absolute -inset-1 rounded-md border border-[#0E7490]/60"
        />
        联调接口
      </motion.div>

      <AnimatedPointerCursor
        duration={3.4}
        animateProps={{
          x: [22, 36, 108, 108, 22],
          y: [46, 33, 47, 47, 46],
          scale: [1, 0.84, 0.84, 1, 1],
        }}
      />
    </div>
  );
}

function WeekResizeDemo() {
  return (
    <div className="relative h-[86px] w-full overflow-hidden rounded-lg border border-[#E2E8F0] bg-[#F4F7FA] p-2">
      <div className="mx-auto flex h-full w-36 flex-col rounded-md border border-[#E2E8F0] bg-white px-2 py-1.5">
        <div className="flex justify-between font-mono-num text-[9px] text-[#94A3B8]">
          <span>10:00</span>
          <span>12:00</span>
        </div>
        <motion.div
          animate={{
            height: [24, 24, 44, 44, 24],
          }}
          transition={{
            duration: 3.0,
            times: [0, 0.18, 0.65, 0.88, 1],
            repeat: Infinity,
            repeatDelay: 0.7,
            ease: "easeInOut",
          }}
          className="relative mt-1 flex flex-col justify-between overflow-hidden rounded border border-[#0E7490] border-l-[3px] bg-[#ECFEFF]/75 px-2 py-1"
        >
          <div className="flex items-center justify-between text-[9px] font-semibold text-[#0F172A]">
            <span>评审原型</span>
            <motion.span
              animate={{ opacity: [0.6, 1, 1, 0.6] }}
              transition={{ duration: 3.0, repeat: Infinity, repeatDelay: 0.7 }}
              className="font-mono-num text-[9px] text-[#0E7490]"
            >
              15m 吸附
            </motion.span>
          </div>
          <div className="h-[3px] w-full rounded-full bg-[#0E7490]/45" />
        </motion.div>
      </div>

      <AnimatedPointerCursor
        duration={3.0}
        animateProps={{
          x: [92, 104, 104, 104, 92],
          y: [34, 46, 67, 67, 34],
          scale: [1, 0.85, 0.85, 1, 1],
        }}
      />
    </div>
  );
}

function WeekOtherCardDemo() {
  return (
    <div className="relative grid h-[86px] w-full grid-cols-[1fr_76px] gap-1.5 overflow-hidden rounded-lg border border-[#E2E8F0] bg-[#F4F7FA] p-2">
      <div className="flex items-center justify-center rounded-md border border-[#E2E8F0] bg-white p-2">
        <motion.div
          animate={{
            borderColor: ["#E2E8F0", "#0E7490", "#0E7490", "#E2E8F0"],
            scale: [1, 0.97, 1, 1],
          }}
          transition={{
            duration: 3.0,
            times: [0, 0.35, 0.55, 1],
            repeat: Infinity,
            repeatDelay: 0.7,
          }}
          className="w-full rounded border border-l-[3px] border-l-[#0EA5E9] bg-[#F8FAFC] px-2 py-1.5"
        >
          <div className="text-[9px] text-[#0284C7]">团队 · 队友</div>
          <div className="mt-0.5 text-[10px] font-semibold text-[#0F172A]">拍活动样片</div>
        </motion.div>
      </div>

      <motion.div
        animate={{
          opacity: [0.35, 0.35, 1, 1, 0.35],
          x: [6, 6, 0, 0, 6],
        }}
        transition={{
          duration: 3.0,
          times: [0, 0.38, 0.52, 0.9, 1],
          repeat: Infinity,
          repeatDelay: 0.7,
        }}
        className="flex flex-col justify-between rounded-md border border-[#A5F3FC] bg-white p-1.5"
      >
        <div className="h-1.5 w-10 rounded bg-[#E2E8F0]" />
        <div className="rounded bg-[#ECFEFF] px-1 py-1 text-center text-[8px] font-semibold text-[#0E7490]">
          申请改期
        </div>
      </motion.div>

      <AnimatedPointerCursor
        duration={3.0}
        animateProps={{
          x: [48, 72, 168, 168, 48],
          y: [52, 42, 54, 54, 52],
          scale: [1, 0.82, 0.85, 1, 1],
        }}
      />
    </div>
  );
}

function ReviewLinkDemo() {
  return (
    <div className="relative grid h-[86px] w-full grid-cols-2 gap-1.5 overflow-hidden rounded-lg border border-[#E2E8F0] bg-[#F4F7FA] p-2">
      <div className="flex flex-col justify-center gap-1.5 rounded-md border border-[#E2E8F0] bg-white p-2">
        <div className="h-2 w-4/5 rounded bg-[#F1F5F9]" />
        <motion.div
          animate={{
            backgroundColor: ["#F1F5F9", "#CFFAFE", "#CFFAFE", "#F1F5F9"],
          }}
          transition={{
            duration: 3.2,
            times: [0, 0.25, 0.78, 1],
            repeat: Infinity,
            repeatDelay: 0.7,
          }}
          className="h-2.5 w-full rounded border-l-2 border-[#0E7490] px-1"
        />
        <div className="h-2 w-2/3 rounded bg-[#F1F5F9]" />
      </div>

      <div className="flex flex-col justify-between rounded-md border border-[#E2E8F0] bg-white p-1.5">
        <motion.div
          animate={{
            borderColor: ["#E2E8F0", "#0E7490", "#0E7490", "#E2E8F0"],
          }}
          transition={{
            duration: 3.2,
            times: [0, 0.25, 0.78, 1],
            repeat: Infinity,
            repeatDelay: 0.7,
          }}
          className="flex flex-col gap-1.5 rounded border p-1.5"
        >
          <div className="text-[9px] font-semibold text-[#0F172A]">拍活动样片</div>
          <motion.div
            animate={{
              backgroundColor: ["#FFFBEB", "#FFFBEB", "#ECFEFF", "#FFFBEB"],
              color: ["#B45309", "#B45309", "#0E7490", "#B45309"],
            }}
            transition={{
              duration: 3.2,
              times: [0, 0.5, 0.65, 1],
              repeat: Infinity,
              repeatDelay: 0.7,
            }}
            className="w-fit rounded border border-dashed border-current px-1.5 py-0.5 text-[8px] font-medium"
          >
            阿杰 ▾
          </motion.div>
        </motion.div>
      </div>

      <AnimatedPointerCursor
        duration={3.2}
        animateProps={{
          x: [148, 148, 134, 134, 148],
          y: [18, 34, 52, 52, 18],
          scale: [1, 1, 0.84, 1, 1],
        }}
      />
    </div>
  );
}

function TaskLockDemo() {
  return (
    <div className="relative flex h-[86px] w-full items-center justify-center overflow-hidden rounded-lg border border-[#E2E8F0] bg-[#F4F7FA] p-2">
      <div className="flex w-44 items-center justify-between rounded-lg border border-[#E2E8F0] border-l-[3px] border-l-[#0E7490] bg-white px-2.5 py-2">
        <div>
          <div className="text-[10px] font-semibold text-[#0F172A]">医院复查</div>
          <div className="font-mono-num text-[9px] text-[#94A3B8]">15:00–16:30</div>
        </div>
        <motion.div
          animate={{
            scale: [1, 1, 1.22, 1, 1],
            backgroundColor: ["#F4F7FA", "#F4F7FA", "#FFFBEB", "#FFFBEB", "#F4F7FA"],
            color: ["#94A3B8", "#94A3B8", "#B45309", "#B45309", "#94A3B8"],
          }}
          transition={{
            duration: 2.8,
            times: [0, 0.3, 0.48, 0.85, 1],
            repeat: Infinity,
            repeatDelay: 0.7,
          }}
          className="relative flex h-6 w-6 items-center justify-center rounded-md border border-[#E2E8F0]"
        >
          <Lock className="h-3 w-3" />
          <motion.span
            animate={{ opacity: [1, 1, 0, 0, 1] }}
            transition={{ duration: 2.8, times: [0, 0.38, 0.45, 0.88, 1], repeat: Infinity, repeatDelay: 0.7 }}
            className="absolute inset-0 flex items-center justify-center bg-[#F4F7FA] text-[#64748B]"
          >
            <Unlock className="h-3 w-3" />
          </motion.span>
        </motion.div>
      </div>

      <AnimatedPointerCursor
        duration={2.8}
        animateProps={{
          x: [120, 168, 168, 168, 120],
          y: [52, 42, 42, 42, 52],
          scale: [1, 0.84, 1, 1, 1],
        }}
      />
    </div>
  );
}

export function GestureDemoScene({ id }: { id: CoachId }) {
  if (id === "week_drag_reschedule") return <WeekDragDemo />;
  if (id === "week_resize_duration") return <WeekResizeDemo />;
  if (id === "week_other_card_locked") return <WeekOtherCardDemo />;
  if (id === "review_bidirectional_link") return <ReviewLinkDemo />;
  return <TaskLockDemo />;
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
          className={`pointer-events-auto w-[252px] rounded-xl border bg-white p-2.5 shadow-[0_14px_34px_rgba(15,23,42,0.12)] ${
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
