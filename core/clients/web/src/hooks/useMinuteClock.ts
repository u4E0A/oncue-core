import { useEffect, useState } from "react";
import { toLocalDateKey } from "../lib/dateUtils";

export function useMinuteClock(enabled = true, intervalMs = 60_000): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [enabled, intervalMs]);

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
