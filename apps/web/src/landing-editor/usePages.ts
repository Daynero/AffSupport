import { useCallback, useState } from 'react';

/** Pages left lately stay in their frames: they come back at once, scrolled as they were. */
const KEPT = 3;

interface Visit {
  page: string;
  /** Pages the person came through, the last one last. */
  past: string[];
  /** In their frames now, the latest first. */
  kept: string[];
}

/** Walking through the pages of a landing (097). `finish` takes what is being typed first. */
export function usePages(first: string, finish: () => Promise<void>) {
  const [visit, setVisit] = useState<Visit>({ page: first, past: [], kept: [first] });
  const [target, setTarget] = useState<string | null>(null);

  const move = useCallback(
    async (to: string, past: (visit: Visit) => string[], id: string | null) => {
      await finish();
      setVisit(before =>
        before.page === to
          ? before
          : {
              page: to,
              past: past(before),
              kept: [to, ...before.kept.filter(page => page !== to)].slice(0, KEPT)
            }
      );
      setTarget(id);
    },
    [finish]
  );
  /** `id`: a block or a picture to bring into view there. */
  const open = useCallback(
    (page: string, id: string | null = null) =>
      void move(page, before => [...before.past, before.page], id),
    [move]
  );
  const last = visit.past.at(-1);
  const back =
    last === undefined ? null : () => void move(last, before => before.past.slice(0, -1), null);
  const reached = useCallback(() => setTarget(null), []);

  return { page: visit.page, kept: visit.kept, target, reached, open, back };
}
