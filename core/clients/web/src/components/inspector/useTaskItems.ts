import { useEffect, useRef, useState } from "react";
import type { TaskCard } from "../../lib/types";

// Keep previously fetched items visible across version-unchanged SSE/focus refetches.
export function useTaskItems<T>(
  task: TaskCard,
  load: (taskId: string) => Promise<{ items: T[] }>,
  revision = 0
) {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const request = useRef(0);
  const loadedTaskId = useRef<string | null>(null);

  useEffect(() => {
    const current = ++request.current;
    const isNewTask = loadedTaskId.current !== task.task_id;
    if (isNewTask) {
      setItems([]);
      setLoading(true);
    }
    void load(task.task_id)
      .then((result) => {
        if (request.current === current) {
          loadedTaskId.current = task.task_id;
          setItems(result.items);
        }
      })
      .catch(() => {
        if (request.current === current && isNewTask) setItems([]);
      })
      .finally(() => {
        if (request.current === current) setLoading(false);
      });
    return () => {
      request.current++;
    };
  }, [load, task.task_id, task.version, task.updated_at, revision]);

  // A list requested before an upload or removal must not undo that mutation.
  function updateItems(update: (previous: T[]) => T[]) {
    request.current++;
    loadedTaskId.current = task.task_id;
    setLoading(false);
    setItems(update);
  }

  return { items, loading, updateItems };
}
