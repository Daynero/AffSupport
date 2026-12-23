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

/** The motion tokens, read where they are declared (styles/tokens.css). */
export function slideTiming(): { duration: number; easing: string } {
  const style = getComputedStyle(document.documentElement);
  const raw = style.getPropertyValue('--motion-slow').trim();
  const amount = Number.parseFloat(raw);
  const duration = raw.endsWith('ms') ? amount : amount * 1000;
  return {
    duration: Number.isFinite(duration) ? duration : 0,
    easing: style.getPropertyValue('--ease-out-curve').trim() || 'ease-out'
  };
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
  const timing = slideTiming();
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
