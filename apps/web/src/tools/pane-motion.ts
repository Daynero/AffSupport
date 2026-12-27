import { prefersReducedMotion } from '../lib/navigation';

/** How far a pane travels: enough to say which side it came from, not a trip across the screen. */
const SHIFT_PX = 48;
/** With motion turned off the panes swap in place; only the arrival is softened. */
const REDUCED_FADE_MS = 150;

export interface Pose {
  x: number;
  opacity: number;
}

const REST: Pose = { x: 0, opacity: 1 };
const running = new WeakMap<HTMLElement, Animation>();

/** A number from the token layer (styles/tokens.css); a time comes in milliseconds. */
export function motionToken(name: string): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const amount = Number.parseFloat(raw);
  if (!Number.isFinite(amount)) return 0;
  // A build may shorten 300ms to .3s.
  return /[\d.]s$/u.test(raw) ? amount * 1000 : amount;
}

function curve(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || 'ease-out';
}

export function slideTiming(): { duration: number; easing: string } {
  return { duration: motionToken('--motion-slow'), easing: curve('--ease-out-curve') };
}

/** The panes and the marker above them are one move, so they take the same time. */
export function tabTiming(): { duration: number; easing: string } {
  return { duration: motionToken('--motion-tab'), easing: curve('--ease-tab') };
}

/** Where a pane stands this frame, or null when nothing is moving it. */
export function poseOf(pane: HTMLElement | null | undefined): Pose | null {
  if (!pane || !running.has(pane)) return null;
  const style = getComputedStyle(pane);
  const matrix = /matrix\(([^)]+)\)/u.exec(style.transform);
  return {
    x: matrix ? Number(matrix[1]!.split(',')[4]) || 0 : 0,
    opacity: Number(style.opacity)
  };
}

function play(
  pane: HTMLElement,
  from: Pose,
  to: Pose,
  timing: { duration: number; easing: string },
  done?: () => void
) {
  running.get(pane)?.cancel();
  const frame = ({ x, opacity }: Pose) => ({ transform: `translateX(${x}px)`, opacity });
  const animation = pane.animate([frame(from), frame(to)], { ...timing, fill: 'both' });
  running.set(pane, animation);
  const settle = () => {
    if (running.get(pane) !== animation) return;
    running.delete(pane);
    // The held last frame would keep a transform on the pane, and with it its own stacking.
    animation.cancel();
    done?.();
  };
  animation.finished.then(settle, () => {});
}

function rest(pane: HTMLElement) {
  running.get(pane)?.cancel();
  running.delete(pane);
  pane.classList.remove('is-leaving');
  pane.style.removeProperty('top');
  pane.style.removeProperty('left');
  pane.style.removeProperty('width');
}

/**
 * One pane leaves to one side as another arrives from the other.
 *
 * The leaving pane is taken out of the page's flow and held where it was seen,
 * so the page may take the arriving pane's height and scroll at once. `poses`
 * are where the two stood before the change: a press in the middle of a move
 * carries on from there rather than starting over.
 */
export function swipePanes(input: {
  from: HTMLElement | null;
  to: HTMLElement;
  frame: { top: number; left: number; width: number };
  direction: 1 | -1;
  poses: { from: Pose | null; to: Pose | null };
}) {
  const { from, to, frame, direction, poses } = input;
  rest(to);
  if (typeof to.animate !== 'function') return;
  if (prefersReducedMotion()) {
    if (from) rest(from);
    play(to, { x: 0, opacity: 0 }, REST, { duration: REDUCED_FADE_MS, easing: 'linear' });
    return;
  }
  const timing = tabTiming();
  if (from) {
    from.style.top = `${frame.top}px`;
    from.style.left = `${frame.left}px`;
    from.style.width = `${frame.width}px`;
    from.classList.add('is-leaving');
    // React has just hidden it; it stays drawn until its move ends (`inert` already).
    from.hidden = false;
    play(from, poses.from ?? REST, { x: -direction * SHIFT_PX, opacity: 0 }, timing, () => {
      rest(from);
      from.hidden = true;
    });
  }
  play(to, poses.to ?? { x: direction * SHIFT_PX, opacity: 0 }, REST, timing);
}
