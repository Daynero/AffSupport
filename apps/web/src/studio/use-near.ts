import { useEffect, useState, type RefObject } from 'react';

/**
 * Whether a card has come near the window. Hundreds of them are drawn as a frame and a name, and
 * each asks for its picture and gets its buttons only when it is about to be seen; from then on it
 * keeps them. One observer watches them all.
 */
const AHEAD = '600px 0px';
const waiting = new WeakMap<Element, () => void>();
let observer: IntersectionObserver | null = null;

function watcher(): IntersectionObserver {
  observer ??= new IntersectionObserver(
    entries => {
      for (const { isIntersecting, target } of entries) if (isIntersecting) waiting.get(target)?.();
    },
    { rootMargin: AHEAD }
  );
  return observer;
}

/** `early`: it is drawn whole from the start, being among the first ones. */
export function useNear(node: RefObject<HTMLElement | null>, early: boolean): boolean {
  const [near, setNear] = useState(early || typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const element = node.current;
    if (near || !element) return;
    waiting.set(element, () => setNear(true));
    watcher().observe(element);
    return () => {
      waiting.delete(element);
      watcher().unobserve(element);
    };
  }, [near, node]);
  return near;
}
