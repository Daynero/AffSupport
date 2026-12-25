import { useEffect, useRef, useState } from 'react';

/** How long a press on «Оновити» may show «У черзі» without the server confirming anything. */
export const QUEUED_HOLD_MS = 90_000;

/**
 * The rows a person has just asked to update (091). A press is answered at once — the row says
 * «У черзі» — instead of standing unchanged until the server's answer comes back (it took seven
 * seconds). The mark is dropped when the row is running for real, when the command is refused, fails or
 * leaves the row out, with the first snapshot after the server took it, and after {@link QUEUED_HOLD_MS} whatever happens. It asks the server for nothing.
 */
export function useCatalogQueuedRows(input: {
  /** Whether the row's own state already shows the update (the server accepted it). */
  isActive: (catalogId: string) => boolean;
  /** Changes whenever the list the rows are read from does. */
  version: unknown;
}) {
  const [marks, setMarks] = useState<ReadonlyMap<string, number>>(() => new Map());
  const marksRef = useRef(marks);
  marksRef.current = marks;

  const mark = (ids: readonly string[]) =>
    setMarks(current => {
      const next = new Map(current);
      const at = Date.now();
      for (const id of ids) next.set(id, at);
      return next;
    });
  // Rows the server took: the mark goes with the first registry snapshot read after its answer,
  // whatever that snapshot shows — a round that failed at once must show «Помилка», not «У черзі».
  const taken = useRef(new Map<string, unknown>());
  const confirm = (ids: readonly string[]) => {
    for (const id of ids) taken.current.set(id, input.version);
  };
  const clear = (ids: readonly string[]) => {
    for (const id of ids) taken.current.delete(id);
    setMarks(current => {
      if (!ids.some(id => current.has(id))) return current;
      const next = new Map(current);
      for (const id of ids) next.delete(id);
      return next;
    });
  };

  useEffect(() => {
    const seen = [...taken.current].filter(([, version]) => version !== input.version);
    if (seen.length) {
      for (const [id] of seen) taken.current.delete(id);
      clear(seen.map(([id]) => id));
    }
    const running = [...marks.keys()].filter(id => input.isActive(id));
    if (running.length) clear(running);
  }, [input.version, marks]);

  useEffect(() => {
    if (!marks.size) return;
    const oldest = Math.min(...marks.values());
    const timer = setTimeout(
      () => {
        const now = Date.now();
        setMarks(current => {
          const next = new Map([...current].filter(([, at]) => now - at < QUEUED_HOLD_MS));
          return next.size === current.size ? current : next;
        });
      },
      Math.max(0, oldest + QUEUED_HOLD_MS - Date.now()) + 50
    );
    return () => clearTimeout(timer);
  }, [marks]);

  return { queued: new Set(marks.keys()) as ReadonlySet<string>, mark, clear, confirm };
}
