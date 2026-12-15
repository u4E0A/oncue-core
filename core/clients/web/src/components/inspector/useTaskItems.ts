import { useEffect, useRef, useState } from "react";
import type { TaskCard } from "../../lib/types";

// A refreshed task can arrive over SSE without its version changing.
export function useTaskItems<T>(
  task: TaskCard,
  load: (taskId: string) => Promise<{ items: T[] }>,
  revision = 0
) {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const request = useRef(0);

  useEffect(() => {
    const current = ++request.current;
    setLoading(true);
    void load(task.task_id)
      .then((result) => {
        if (request.current === current) setItems(result.items);
      })
      .catch(() => {
        if (request.current === current) setItems([]);
      })
      .finally(() => {
        if (request.current === current) setLoading(false);
      });
    return () => {
      request.current++;
    };
  }, [load, task, revision]);

  // A list requested before an upload or removal must not undo that mutation.
  function updateItems(update: (previous: T[]) => T[]) {
    request.current++;
    setLoading(false);
    setItems(update);
  }

  return { items, loading, updateItems };
}
