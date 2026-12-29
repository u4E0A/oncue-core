import { useEffect, useState } from "react";
import { computeDurationFromLocalRange, computeEndDatetimeLocal } from "../lib/dateUtils";

/**
 * Keeps a free-edit draft string for End Time `<input type="datetime-local">`
 * so intermediate invalid edits (e.g., changing clock before date when switching
 * from same-day to overnight) never snap back before the user finishes editing.
 */
export function useEndTimeDraft(params: {
  dueLocal: string;
  durationMin: number;
  active: boolean;
  onDurationChange: (minutes: number) => void;
  rangeErrorText: string;
  resetKey?: string;
}) {
  const { dueLocal, durationMin, active, onDurationChange, rangeErrorText, resetKey } = params;
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(null);
    setError(null);
  }, [resetKey]);

  const derived = active ? computeEndDatetimeLocal(dueLocal, durationMin) : "";
  const value = draft ?? derived;

  const onChange = (nextValue: string) => {
    setDraft(nextValue);
    const nextDur = computeDurationFromLocalRange(dueLocal, nextValue);
    if (nextDur === null) {
      setError(rangeErrorText);
      return;
    }
    setError(null);
    onDurationChange(nextDur);
  };

  const reset = () => {
    setDraft(null);
    setError(null);
  };

  return { value, error, onChange, reset, derived };
}
