import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { moveFromPlaces, rememberPlaces } from './layout-move';

export type ScrollTarget = HTMLElement | Window;

export function scrollTarget(element: HTMLElement): ScrollTarget {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const overflow = window.getComputedStyle(parent).overflowY;
    if (/(auto|scroll)/.test(overflow) && parent.scrollHeight > parent.clientHeight) return parent;
  }
  return window;
}

export function viewportTop(target: ScrollTarget): number {
  return target === window ? 0 : (target as HTMLElement).getBoundingClientRect().top;
}

export function shiftScroll(target: ScrollTarget, delta: number): void {
  if (target === window) window.scrollBy(0, delta);
  else (target as HTMLElement).scrollTop += delta;
}

/**
 * Keeps the eye where it is while a list is about to stand otherwise: the chosen item (or, with
 * none in sight, the first one that is) stays at its height — the page is scrolled by as much as
 * it was moved — and every item travels to its new place.
 *
 * Returns what to run before the change is on the page (`BeforeChange`).
 */
export function useKeptEye({
  scope,
  flow,
  movers,
  items,
  chosen
}: {
  scope: RefObject<HTMLElement | null>;
  /** What changes when the list is laid out otherwise. */
  flow: string;
  /** The things that travel. */
  movers: string;
  /** The items one of which is held; null — nothing is. */
  items: string | null;
  chosen: (item: HTMLElement) => boolean;
}): () => void {
  const anchor = useRef<{ node: HTMLElement; top: number } | null>(null);
  const latest = useRef({ movers, items, chosen });
  latest.current = { movers, items, chosen };
  const before = useCallback(() => {
    const node = scope.current;
    if (!node) return;
    const { movers, items, chosen } = latest.current;
    rememberPlaces(node, movers);
    anchor.current = items ? eyeOn(node, items, chosen) : null;
  }, [scope]);
  useLayoutEffect(() => {
    const node = scope.current;
    const kept = anchor.current;
    anchor.current = null;
    if (node && kept?.node.isConnected) {
      const moved = kept.node.getBoundingClientRect().top - kept.top;
      if (Math.abs(moved) >= 1) shiftScroll(scrollTarget(node), moved);
    }
    moveFromPlaces(node);
  }, [flow, scope]);
  return before;
}

/** The item the reader is looking at and where it stands: the chosen one, or the first in sight. */
function eyeOn(scope: HTMLElement, items: string, chosen: (item: HTMLElement) => boolean) {
  const top = viewportTop(scrollTarget(scope));
  const inSight = (node: HTMLElement) => {
    const rect = node.getBoundingClientRect();
    return rect.bottom > top && rect.top < window.innerHeight;
  };
  const all = [...scope.querySelectorAll<HTMLElement>(items)];
  const held = all.find(chosen);
  const node = held && inSight(held) ? held : all.find(inSight);
  return node ? { node, top: node.getBoundingClientRect().top } : null;
}
