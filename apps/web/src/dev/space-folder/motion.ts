import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** A motion token in milliseconds; one millisecond when less motion is asked for. */
export function motionMs(token: `--motion-${string}`): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  const number = Number.parseFloat(value) || 0;
  return value.endsWith('ms') ? number : number * 1000;
}

/**
 * Things removed from a list stay in their places while they fade, and only then does the list
 * close up. `leaving` names them; a thing that is still there is always drawn as it is now.
 */
export function useLeaving<T extends { id: string }>(
  items: readonly T[],
  token: `--motion-${string}` = '--motion-fast'
) {
  const [held, setHeld] = useState(items);
  const live = new Map(items.map(item => [item.id, item]));
  const leaving = new Set(held.filter(item => !live.has(item.id)).map(item => item.id));
  const key = items.map(item => item.id).join(' ');
  const latest = useRef(items);
  useLayoutEffect(() => {
    latest.current = items;
  });
  useEffect(() => {
    if (!leaving.size) {
      setHeld(latest.current);
      return;
    }
    const timer = window.setTimeout(() => setHeld(latest.current), motionMs(token));
    return () => window.clearTimeout(timer);
    // The list is compared by its names: a file that only moved on is the same list.
  }, [key, token]);
  return {
    items: leaving.size ? held.map(item => live.get(item.id) ?? item) : items,
    leaving
  };
}

/** A value that is still shown while its surface fades away. */
export function useLingering<T>(value: T | null, token: `--motion-${string}` = '--motion-base') {
  const [held, setHeld] = useState(value);
  useEffect(() => {
    if (value !== null) {
      setHeld(value);
      return;
    }
    const timer = window.setTimeout(() => setHeld(null), motionMs(token));
    return () => window.clearTimeout(timer);
  }, [token, value]);
  return { shown: value ?? held, leaving: value === null };
}

/**
 * Rows that a change moved travel to their new places. A row that comes from far below enters
 * from the list's edge instead of racing across thousands of pixels, so the list closes up as
 * one piece.
 */
export function useRowTravel(scope: RefObject<HTMLElement | null>, key: string) {
  const places = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const list = scope.current;
    if (!list) return;
    const before = places.current;
    const now = new Map<string, number>();
    const reach = list.clientHeight;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const styles = getComputedStyle(document.documentElement);
    for (const row of list.querySelectorAll<HTMLElement>('[data-row]')) {
      const id = row.dataset.row!;
      const top = row.offsetTop;
      now.set(id, top);
      const was = before.get(id);
      if (still || was === undefined || was === top) continue;
      const seen = (at: number) =>
        at + row.offsetHeight > list.scrollTop && at < list.scrollTop + reach;
      if (!seen(top) && !seen(was)) continue;
      const shift = Math.max(-reach, Math.min(reach, was - top));
      row.animate([{ transform: `translateY(${shift}px)` }, { transform: 'none' }], {
        duration: motionMs('--motion-slow'),
        easing: styles.getPropertyValue('--ease-out-curve').trim() || 'ease-out'
      });
    }
    places.current = now;
  }, [key, scope]);
}
