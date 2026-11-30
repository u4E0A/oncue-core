import type { Transition } from "motion/react";

/** Crisp, zero-sluggishness springs strictly matching HCI spec (120-240ms) */
export const SPRING_SNAPPY: Transition = {
  type: "spring",
  stiffness: 420,
  damping: 32,
  mass: 0.8,
};

export const SPRING_DRAWER: Transition = {
  type: "spring",
  stiffness: 380,
  damping: 34,
  mass: 0.85,
};

export const SPRING_GENTLE: Transition = {
  type: "spring",
  stiffness: 340,
  damping: 28,
  mass: 0.8,
};

export const FADE_QUICK: Transition = {
  duration: 0.15,
  ease: [0.2, 0.8, 0.2, 1],
};
