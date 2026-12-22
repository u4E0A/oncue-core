import { useCallback, useRef, useState } from "react";
import { t } from "../i18n";
import { notifyQuotaOrError } from "../lib/quotaToast";
import type { Capabilities } from "../lib/types";

export interface AsyncRunOptions {
  key?: string;
  errorFallback?: string;
  capabilities?: Capabilities;
  rethrow?: boolean;
}

export function useAsyncRunner(defaultErrorFallback?: string) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const fallbackRef = useRef<string | undefined>(defaultErrorFallback);
  fallbackRef.current = defaultErrorFallback;

  const run = useCallback(
    async <Result>(
      fn: () => Promise<Result>,
      options: AsyncRunOptions = {}
    ): Promise<Result | undefined> => {
      if (inFlightRef.current) return undefined;
      inFlightRef.current = true;
      setBusyKey(options.key ?? "__default__");
      try {
        return await fn();
      } catch (err) {
        if (options.rethrow) throw err;
        notifyQuotaOrError(err, {
          fallback: options.errorFallback ?? fallbackRef.current ?? t("common.err.generic"),
          capabilities: options.capabilities,
        });
        return undefined;
      } finally {
        inFlightRef.current = false;
        setBusyKey(null);
      }
    },
    []
  );

  return { run, busy: busyKey !== null, busyKey };
}
