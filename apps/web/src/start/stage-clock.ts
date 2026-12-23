import { useEffect, useRef, useState, type RefObject } from 'react';

/** The longest step the clock takes after a dropped frame, in seconds. */
const LONGEST_STEP = 0.1;
/** How much of a stage must be on screen for its clock to run. */
const SEEN_SHARE = 0.2;

const REDUCED = '(prefers-reduced-motion: reduce)';

/** Whether the person asked for less motion; a stage then shows its finished state. */
export function useCalm(): boolean {
  const [calm, setCalm] = useState(() => window.matchMedia?.(REDUCED).matches ?? false);
  useEffect(() => {
    const query = window.matchMedia?.(REDUCED);
    if (!query) return;
    const follow = () => setCalm(query.matches);
    query.addEventListener('change', follow);
    return () => query.removeEventListener('change', follow);
  }, []);
  return calm;
}

/** True while the element is on screen and the tab is in front: nobody else needs its frames. */
export function useOnStage(ref: RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(false);
  const [front, setFront] = useState(() => !document.hidden);
  useEffect(() => {
    const follow = () => setFront(!document.hidden);
    document.addEventListener('visibilitychange', follow);
    const element = ref.current;
    if (!element || typeof IntersectionObserver === 'undefined')
      return () => document.removeEventListener('visibilitychange', follow);
    const watcher = new IntersectionObserver(
      entries => setSeen((entries.at(-1)?.intersectionRatio ?? 0) >= SEEN_SHARE),
      { threshold: [0, SEEN_SHARE] }
    );
    watcher.observe(element);
    return () => {
      watcher.disconnect();
      document.removeEventListener('visibilitychange', follow);
    };
  }, [ref]);
  return seen && front;
}

/** Calls `step` with the seconds passed, once a frame, for as long as `running` holds. */
export function useFrames(running: boolean, step: (seconds: number) => void) {
  const latest = useRef(step);
  useEffect(() => {
    latest.current = step;
  });
  useEffect(() => {
    if (!running) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const seconds = Math.min(LONGEST_STEP, Math.max(0, now - last) / 1000);
      last = now;
      latest.current(seconds);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [running]);
}

/** A still copy of a picture. A copy would play its style rules' entrances again: they are cut. */
export function stillCopy(ghost: HTMLElement, into: HTMLElement) {
  ghost.inert = true;
  ghost.setAttribute('aria-hidden', 'true');
  into.append(ghost);
  for (const entrance of ghost.getAnimations?.({ subtree: true }) ?? []) entrance.cancel();
  return ghost;
}

/**
 * A still copy of a whole stage as it looks now. Cloning loses how far a list was scrolled and the
 * fading of copies already on their way out: the first is carried over, the second are left out.
 */
export function copyOf(pane: HTMLElement, into: HTMLElement) {
  const ghost = stillCopy(pane.cloneNode(true) as HTMLElement, into);
  const copies = ghost.querySelectorAll('*');
  pane.querySelectorAll('*').forEach((element, index) => {
    const copy = copies[index];
    if (!copy) return;
    if (element.scrollTop) copy.scrollTop = element.scrollTop;
    if (element.scrollLeft) copy.scrollLeft = element.scrollLeft;
  });
  ghost
    .querySelectorAll('.is-leaving, .show-ghosts > *, .sc-ghosts > *')
    .forEach(old => old.remove());
  return ghost;
}

/** The old picture melts over the new one, so a repeat never shows an empty frame. */
export function leaveGhost(pane: HTMLElement, ghosts: HTMLElement) {
  const ghost = copyOf(pane, ghosts);
  if (!ghost.animate) return ghost.remove();
  ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 500, fill: 'forwards' }).onfinish =
    () => ghost.remove();
}
