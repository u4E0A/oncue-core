import { useEffect, useState } from "react";
import { toLocalDateKey } from "../lib/dateUtils";

export function useMinuteClock(
  enabled = true,
  options: { intervalMs?: number; alignToMinute?: boolean } = {}
): number {
  const { intervalMs = 60_000, alignToMinute = false } = options;
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    setNowMs(Date.now());
    let intervalId: number | undefined;
    let alignTimeoutId: number | undefined;

    if (alignToMinute) {
      const msUntilNextMin = 60_000 - (Date.now() % 60_000) + 50;
      alignTimeoutId = window.setTimeout(() => {
        setNowMs(Date.now());
        intervalId = window.setInterval(() => setNowMs(Date.now()), intervalMs);
      }, msUntilNextMin);
    } else {
      intervalId = window.setInterval(() => setNowMs(Date.now()), intervalMs);
    }

    return () => {
      if (alignTimeoutId !== undefined) window.clearTimeout(alignTimeoutId);
      if (intervalId !== undefined) window.clearInterval(intervalId);
    };
  }, [enabled, intervalMs, alignToMinute]);

  return nowMs;
}

export function useTodayDateKey(enabled = true): string {
  const [todayKey, setTodayKey] = useState(() => toLocalDateKey(new Date()));

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const sync = () => {
      const nextKey = toLocalDateKey(new Date());
      setTodayKey((prev) => (prev === nextKey ? prev : nextKey));
    };
    sync();
    const timer = window.setInterval(sync, 60_000);
    return () => window.clearInterval(timer);
  }, [enabled]);

  return todayKey;
}
