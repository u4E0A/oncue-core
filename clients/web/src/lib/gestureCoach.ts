import { useCallback, useEffect, useState } from "react";

export type CoachId =
  | "week_drag_reschedule"
  | "week_resize_duration"
  | "week_other_card_locked"
  | "review_bidirectional_link"
  | "task_lock_guard";

export type CoachTriggerReason = "first_visit" | "manual" | "struggle";

export interface CoachRecord {
  seenCount: number;
  mastered: boolean;
  dismissed: boolean;
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export const COACH_STORAGE_KEY = "oncue.gesture_coach.v1";
export const COACH_FAIL_WINDOW_MS = 20_000;
export const COACH_FAIL_THRESHOLD = 2;

const DEFAULT_RECORD: CoachRecord = {
  seenCount: 0,
  mastered: false,
  dismissed: false,
};

let failureHistory = new Map<CoachId, number[]>();

function resolveStorage(storage?: StorageLike): StorageLike | null {
  if (storage) return storage;
  if (typeof window !== "undefined" && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

function readAllRecords(storage?: StorageLike): Partial<Record<CoachId, CoachRecord>> {
  const store = resolveStorage(storage);
  if (!store) return {};
  try {
    const raw = store.getItem(COACH_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Partial<Record<CoachId, CoachRecord>>)
      : {};
  } catch {
    return {};
  }
}

function writeRecord(id: CoachId, next: CoachRecord, storage?: StorageLike): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    const all = readAllRecords(store);
    all[id] = next;
    store.setItem(COACH_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota or private browsing errors cleanly
  }
}

export function getCoachState(id: CoachId, storage?: StorageLike): CoachRecord {
  const rec = readAllRecords(storage)[id];
  if (!rec) return { ...DEFAULT_RECORD };
  return {
    seenCount: Number(rec.seenCount) || 0,
    mastered: Boolean(rec.mastered),
    dismissed: Boolean(rec.dismissed),
  };
}

export function shouldAutoShowCoach(id: CoachId, storage?: StorageLike): boolean {
  const s = getCoachState(id, storage);
  return !s.dismissed && !s.mastered && s.seenCount === 0;
}

export function markCoachSeen(id: CoachId, storage?: StorageLike): CoachRecord {
  const cur = getCoachState(id, storage);
  const next: CoachRecord = { ...cur, seenCount: cur.seenCount + 1 };
  writeRecord(id, next, storage);
  return next;
}

export function markCoachDismissed(id: CoachId, storage?: StorageLike): CoachRecord {
  const cur = getCoachState(id, storage);
  const next: CoachRecord = { ...cur, dismissed: true };
  writeRecord(id, next, storage);
  return next;
}

export function recordCoachSuccess(id: CoachId, storage?: StorageLike): CoachRecord {
  failureHistory.delete(id);
  const cur = getCoachState(id, storage);
  const next: CoachRecord = {
    ...cur,
    mastered: true,
    dismissed: true,
  };
  writeRecord(id, next, storage);
  return next;
}

export function recordCoachFailure(
  id: CoachId,
  nowMs: number = Date.now(),
): { count: number; shouldReplay: boolean } {
  const prev = failureHistory.get(id) ?? [];
  const recent = prev.filter((ts) => nowMs - ts <= COACH_FAIL_WINDOW_MS);
  recent.push(nowMs);
  if (recent.length >= COACH_FAIL_THRESHOLD) {
    failureHistory.delete(id);
    return { count: recent.length, shouldReplay: true };
  }
  failureHistory.set(id, recent);
  return { count: recent.length, shouldReplay: false };
}

export function resetCoachRuntimeForTests(): void {
  failureHistory = new Map<CoachId, number[]>();
}

export interface GestureCoachHandle {
  id: CoachId;
  open: boolean;
  reason: CoachTriggerReason;
  playKey: number;
  replay: (reason?: CoachTriggerReason) => void;
  dismiss: () => void;
  recordFailure: () => boolean;
  recordSuccess: () => void;
}

export function useGestureCoach(
  id: CoachId,
  options: { autoShow?: boolean; autoHideMs?: number } = {},
): GestureCoachHandle {
  const { autoShow = true, autoHideMs = 8200 } = options;
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<CoachTriggerReason>("first_visit");
  const [playKey, setPlayKey] = useState(0);

  useEffect(() => {
    if (!autoShow) return;
    if (shouldAutoShowCoach(id)) {
      markCoachSeen(id);
      setReason("first_visit");
      setPlayKey((k) => k + 1);
      setOpen(true);
    }
  }, [id, autoShow]);

  useEffect(() => {
    if (!open || autoHideMs <= 0) return;
    const timer = window.setTimeout(() => {
      setOpen(false);
    }, reason === "struggle" ? autoHideMs + 1500 : autoHideMs);
    return () => window.clearTimeout(timer);
  }, [open, playKey, reason, autoHideMs]);

  const replay = useCallback((nextReason: CoachTriggerReason = "manual") => {
    setReason(nextReason);
    setPlayKey((k) => k + 1);
    setOpen(true);
  }, []);

  const dismiss = useCallback(() => {
    markCoachDismissed(id);
    setOpen(false);
  }, [id]);

  const recordFailure = useCallback(() => {
    const res = recordCoachFailure(id);
    if (res.shouldReplay) {
      setReason("struggle");
      setPlayKey((k) => k + 1);
      setOpen(true);
      return true;
    }
    return false;
  }, [id]);

  const recordSuccess = useCallback(() => {
    recordCoachSuccess(id);
    setOpen(false);
  }, [id]);

  return {
    id,
    open,
    reason,
    playKey,
    replay,
    dismiss,
    recordFailure,
    recordSuccess,
  };
}
