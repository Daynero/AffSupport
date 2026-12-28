import { useCallback, useEffect, useRef, useState } from 'react';
import { layoutKey, type LandingEditState, type LandingMedia } from '@video-compressor/shared';

/** The old frame is gone once the new one has come in over it. */
const LEAVE_MS = 600;

/** One opening of a page's frame: the frame is laid out by what was on the disk then. */
export interface Sheet {
  turn: number;
  state: LandingEditState;
}

export interface PageSheet extends Sheet {
  page: string;
  /**
   * `coming` opens unseen under the one in use, `leaving` stays until the new one has covered it.
   */
  role: 'live' | 'coming' | 'leaving';
}

/**
 * A moved, added or removed picture is laid out by Soty itself, so the frame has to open anew:
 * under the one that is seen, which works on until the new one looks the same (097).
 */
export function useSheets({
  pages,
  page,
  base,
  media,
  state,
  current,
  saved,
  held,
  flush
}: {
  /** The pages that are kept in their frames. */
  pages: readonly string[];
  page: string;
  /** Another one, and every frame has opened anew by itself. */
  base: string;
  media: readonly LandingMedia[];
  state: LandingEditState;
  current: () => LandingEditState;
  /** Everything is on the disk. */
  saved: boolean;
  /** A hand is on the page: it is not taken from under it. */
  held: boolean;
  flush: () => Promise<boolean>;
}) {
  const turns = useRef(0);
  const disk = useRef(state);
  if (saved) disk.current = state;
  const born = useRef({ base, sheets: new Map<string, Sheet>() });
  if (born.current.base !== base) born.current = { base, sheets: new Map() };
  const { sheets } = born.current;
  const hand = useRef(held);
  hand.current = held;
  for (const path of sheets.keys()) if (!pages.includes(path)) sheets.delete(path);
  const liveOf = (path: string): Sheet => {
    const known = sheets.get(path);
    if (known) return known;
    const sheet = { turn: (turns.current += 1), state: disk.current };
    sheets.set(path, sheet);
    return sheet;
  };
  const [next, setNext] = useState<(Sheet & { page: string; base: string }) | null>(null);
  const [old, setOld] = useState<(Sheet & { page: string; base: string }) | null>(null);
  const coming = next?.page === page && next.base === base ? next : null;
  const live = liveOf(page);

  const wanted = layoutKey(state, page, media);
  const opened = layoutKey((coming ?? live).state, page, media);
  /** Frames in which something was moved by hand: back home it goes only in a new one. */
  const drifted = useRef(new Set<number>());
  useEffect(() => {
    if (wanted !== layoutKey(live.state, page, media)) drifted.current.add(live.turn);
    if (held || (wanted === opened && (coming || !drifted.current.has(live.turn)))) return;
    let on = true;
    void flush().then(done => {
      if (!on || !done || layoutKey(current(), page, media) !== wanted) return;
      setNext({ page, base, turn: (turns.current += 1), state: current() });
    });
    return () => {
      on = false;
    };
    // `saved`: what could not be written before is written now, and the frame may open.
  }, [wanted, opened, held, saved, coming, live, page, base, media, flush, current]);

  useEffect(() => () => setNext(null), [page]);
  useEffect(() => {
    if (!old) return;
    const timer = window.setTimeout(() => setOld(null), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [old]);

  /** The new frame looks like the one over it; false: the landing or a hand is still busy. */
  const arrived = useCallback(
    (turn: number): boolean => {
      if (next?.turn !== turn || next.page !== page || next.base !== born.current.base)
        return false;
      if (
        hand.current ||
        layoutKey(current(), page, media) !== layoutKey(next.state, page, media)
      ) {
        // Not from under a hand: a press on the old frame would never end.
        // It is told once that it has come, so another one is opened in its place.
        setNext(null);
        return false;
      }
      const before = born.current.sheets.get(page);
      born.current.sheets.set(page, next);
      setOld(before ? { ...before, page, base: next.base } : null);
      setNext(null);
      return true;
    },
    [current, media, next, page]
  );

  const shown: PageSheet[] = pages.map(path => ({ ...liveOf(path), page: path, role: 'live' }));
  if (coming) shown.push({ ...coming, role: 'coming' });
  if (old && old.base === base && pages.includes(old.page)) shown.push({ ...old, role: 'leaving' });
  // Always in the order they were opened: a frame that is moved in the document loads anew.
  shown.sort((one, other) => one.turn - other.turn);
  return { shown, arrived };
}
