import type { ReactNode } from "react";
import { motion } from "motion/react";

function PointerSvg() {
  return (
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
  );
}

export function DemoCursor({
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
            <PointerSvg />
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
            <PointerSvg />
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
          <PointerSvg />
        </motion.div>
      )}
    </motion.div>
  );
}

export function DemoStage({ children }: { children: ReactNode }) {
  return (
    <div className="relative flex h-[104px] w-full items-center justify-center overflow-hidden rounded-lg border border-[#E2E8F0] bg-[#F4F7FA]">
      <div data-testid="gesture-demo-stage" className="relative h-[96px] w-[224px] shrink-0">
        {children}
      </div>
    </div>
  );
}
