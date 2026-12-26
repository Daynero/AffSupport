import { useCallback, useEffect, useRef, useState } from 'react';
import {
  hasSize,
  isGone,
  isPlaced,
  onPage,
  type LandingBox,
  type LandingEditState,
  type LandingMedia,
  type LandingProjectView
} from '@video-compressor/shared';
import { DEVICE_WIDTH } from './Preview';

/** The page draws itself first; its unseen twin waits for that. */
const AFTER_MS = 600;
/** A page that did not answer is measured again, but not for ever. */
const TRIES = 3;
/** An export waits for the sizes no longer than this. */
const WAIT_MS = 90_000;

/** One of these may be what the stage itself told; the twin measures more widths. */
const STAGE: ReadonlySet<number> = new Set(Object.values(DEVICE_WIDTH));

type Boxes = Record<string, LandingBox[]>;

const measurable = (item: LandingMedia) => !item.sprite && item.kind !== 'background';

/** The original sizes of the pictures, measured in an unseen frame one page at a time (097). */
export function useMeasure(
  view: LandingProjectView,
  boxes: Boxes,
  current: () => LandingEditState,
  addBoxes: (boxes: Boxes) => void
) {
  /** The page in the unseen frame; `turn` tells one try from the next. */
  const [measuring, setMeasuring] = useState<{ page: string; turn: number } | null>(null);
  const known = useRef(boxes);
  known.current = boxes;
  const busy = useRef<string | null>(null);
  const queue = useRef<string[]>([]);
  const tries = useRef(new Map<string, number>());
  /** Pictures the twin has answered about: one seen on a single screen has a single box for good. */
  const answered = useRef(new Set<string>());
  /** Told when nothing is left to measure. */
  const waiting = useRef(new Set<() => void>());
  const timer = useRef(0);
  const turn = useRef(0);
  const live = useRef(true);

  const unknown = useCallback(
    (id: string, enough: (box: LandingBox) => boolean = hasSize) =>
      !answered.current.has(id) &&
      !known.current[id]?.some(box => enough(box) && !STAGE.has(box.v)),
    []
  );
  /** Pictures with a size of the person's that is known only where the stage showed them. */
  const guessed = useCallback(() => {
    const state = current();
    // An added field has no original to be measured.
    return view.media.filter(
      item =>
        measurable(item) &&
        !isGone(state, item.id) &&
        (state.media[item.id]?.scale !== undefined || isPlaced(state, item.id)) &&
        unknown(item.id)
    );
  }, [current, unknown, view.media]);

  const next = useCallback(() => {
    if (busy.current !== null || !live.current) return;
    const page = queue.current.shift();
    if (page === undefined) {
      const all = [...waiting.current];
      waiting.current.clear();
      for (const tell of all) tell();
      return;
    }
    busy.current = page;
    setMeasuring({ page, turn: (turn.current += 1) });
  }, []);
  const add = useCallback(
    (page: string) => {
      if (busy.current !== page && !queue.current.includes(page)) queue.current.push(page);
      next();
    },
    [next]
  );

  /** What the frame found on its page; null when the page did not answer. */
  const measured = useCallback(
    (found: Boxes | null) => {
      const page = busy.current;
      if (page === null) return;
      busy.current = null;
      setMeasuring(null);
      const count = (tries.current.get(page) ?? 0) + 1;
      tries.current.set(page, found ? TRIES : count);
      if (found) {
        for (const id of Object.keys(found)) answered.current.add(id);
        addBoxes(found);
      } else if (count < TRIES) queue.current.push(page);
      next();
    },
    [addBoxes, next]
  );

  /** This page is on the stage and drawn. */
  const visit = useCallback(
    (page: string) => {
      window.clearTimeout(timer.current);
      // Before 1.8.6 a box did not tell how far a picture may grow.
      const missing = view.media.some(
        item =>
          onPage(item, page) &&
          measurable(item) &&
          unknown(item.id, box => hasSize(box) && box.m !== undefined)
      );
      if (!missing || (tries.current.get(page) ?? 0) >= TRIES) return;
      timer.current = window.setTimeout(() => add(page), AFTER_MS);
    },
    [add, unknown, view.media]
  );

  /** Waits until every changed picture is measured; how many could not be, null once it is left. */
  const settle = useCallback(async (): Promise<number | null> => {
    const until = Date.now() + WAIT_MS;
    const asked = new Set<string>();
    while (live.current && Date.now() < until) {
      const pages = new Set(guessed().map(item => item.page));
      const more = [...pages].filter(page => !asked.has(page));
      if (!more.length) break;
      const done = new Promise<void>(resolve => {
        waiting.current.add(resolve);
        window.setTimeout(resolve, until - Date.now());
      });
      for (const page of more) {
        asked.add(page);
        // Given up on before, it gets one more chance.
        if ((tries.current.get(page) ?? 0) >= TRIES) tries.current.set(page, TRIES - 1);
        add(page);
      }
      await done;
    }
    return live.current ? guessed().length : null;
  }, [add, guessed]);

  useEffect(() => {
    live.current = true;
    const tell = waiting.current;
    return () => {
      live.current = false;
      window.clearTimeout(timer.current);
      for (const one of tell) one();
      tell.clear();
    };
  }, []);

  return { measuring, measured, visit, settle };
}
