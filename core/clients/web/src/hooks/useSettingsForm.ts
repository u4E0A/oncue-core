import { useEffect, useRef, useState } from "react";

/**
 * Tracks a draft object derived from server settings/capabilities.
 * Resyncs cleanly when the source reference updates while the draft is clean,
 * without clobbering unsaved edits during SSE refreshes.
 */
export function useSettingsForm<TSource, TDraft>(
  source: TSource,
  toDraft: (src: TSource) => TDraft,
  isDirtyFn: (draft: TDraft, src: TSource) => boolean
) {
  const [draft, setDraft] = useState<TDraft>(() => toDraft(source));
  const prevSourceRef = useRef(source);
  const dirty = isDirtyFn(draft, source);

  useEffect(() => {
    if (prevSourceRef.current === source) return;
    prevSourceRef.current = source;
    if (!dirty) {
      setDraft(toDraft(source));
    }
  }, [source, dirty, toDraft]);

  const resetFrom = (nextSource: TSource) => {
    prevSourceRef.current = nextSource;
    setDraft(toDraft(nextSource));
  };

  return { draft, setDraft, dirty, resetFrom };
}
