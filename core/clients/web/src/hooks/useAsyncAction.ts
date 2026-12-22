import { useCallback, useRef, useState } from "react";
import { formatFriendlyError } from "../lib/api";
import type { ToastItem } from "../store/uiStore";

type PushToastFn = (
  toast: Omit<ToastItem, "id" | "createdAt" | "durationMs"> & { durationMs?: number }
) => string;

interface UseAsyncActionOptions {
  errorFallback?: string;
  pushToast?: PushToastFn;
}

export function useAsyncAction<Args extends unknown[], Result>(
  fn: (...args: Args) => Promise<Result>,
  options: UseAsyncActionOptions = {}
) {
  const [busy, setBusy] = useState(false);
  const inFlightRef = useRef(false);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const run = useCallback(async (...args: Args): Promise<Result | undefined> => {
    if (inFlightRef.current) return undefined;
    inFlightRef.current = true;
    setBusy(true);
    try {
      return await fnRef.current(...args);
    } catch (err) {
      if (optionsRef.current.pushToast) {
        optionsRef.current.pushToast({
          message: formatFriendlyError(err, optionsRef.current.errorFallback || "操作失败，请稍后重试"),
          tone: "warn",
        });
        return undefined;
      }
      throw err;
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }, []);

  return { run, busy };
}
