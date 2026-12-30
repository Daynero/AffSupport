import { useEffect, useState, type RefObject } from 'react';

/**
 * Whether a card is near the window. Hundreds of them are drawn as a frame and a name, and each has
 * its picture and its buttons only while it is about to be seen, so a change of the order costs one
 * screen of cards and not all of them. One observer watches them all.
 */
const AHEAD = '800px 0px';
const waiting = new WeakMap<Element, (near: boolean) => void>();
let observer: IntersectionObserver | null = null;

function watcher(): IntersectionObserver {
  observer ??= new IntersectionObserver(
    entries => {
      for (const { isIntersecting, target } of entries) waiting.get(target)?.(isIntersecting);
    },
    { rootMargin: AHEAD }
  );
  return observer;
}

/** `always`: it is drawn whole wherever it is, being among the first ones. */
export function useNear(node: RefObject<HTMLElement | null>, always: boolean): boolean {
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  const whole = always || near;
  useEffect(() => {
    const element = node.current;
    if (always || !element || typeof IntersectionObserver === 'undefined') return;
    // One that is being used (a name typed in it) stays whole wherever it is scrolled to.
    waiting.set(element, now => setNear(now || element.contains(document.activeElement)));
    watcher().observe(element);
    return () => {
      waiting.delete(element);
      watcher().unobserve(element);
    };
    // The element is another one when it is drawn whole, and is watched anew.
  }, [always, whole, node]);
  return whole;
}
