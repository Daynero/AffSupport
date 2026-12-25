/** Frames after the start that say nothing yet: shaders and pictures are still arriving. */
const WARM_UP = 90;
/** Frames after a step that are not counted: the step itself costs one or two. */
const SETTLE = 8;
const SAMPLE = 30;
/** A gap this long is a sleeping tab, not a slow machine. */
const ASLEEP_MS = 250;
const SLOW_MS = 21;
const SMOOTH_MS = 18.5;
const DOWN = 0.93;
const UP = 1.07;
/** With this share of a slow frame spent on the main thread it is the processor that is late. */
const BUSY_SHARE = 0.6;

export interface Sharpness {
  /** False while the start is not over: frames say nothing yet and need no timing. */
  readonly counting: boolean;
  /** Adds the time the main thread was taken by a frame. */
  busy(milliseconds: number): void;
  /** Takes the length of a frame; returns the next number of pixels to a point, or null. */
  frame(milliseconds: number, now: number): number | null;
}

/**
 * Fits the wall's sharpness to the machine in steps of 7 %, so no step is seen. A step down stays
 * only if it really gave frames. When frames are slow for another reason (a busy processor) the
 * sharpness comes straight back and is left alone for a while; when the machine is free again it
 * grows back a step at a time.
 *
 * When the main thread itself fills most of a slow frame, no step is tried at all: fewer pixels
 * would not help it, and resizing the canvas alone stops the page for 30–100 ms.
 */
export function createSharpness(most: number, least: () => number): Sharpness {
  let warm = 0;
  let skip = 0;
  let sum = 0;
  let count = 0;
  let taken = 0;
  let slow = 0;
  let good = 0;
  let calm = 0;
  let retry = 6;
  let hold = 20;
  let block = 0;
  let trial: { from: number; frame: number; left: number } | null = null;

  const judge = (frame: number, own: number, now: number): number | null => {
    const floor = Math.min(most, least());
    if (block > 0) block--;
    if (!trial && frame > SLOW_MS && own > frame * BUSY_SHARE) {
      good = calm = slow = 0;
      return null;
    }
    if (trial) {
      if (frame < trial.frame * 0.955) {
        // It helped: the step stays.
        trial = null;
        retry = Math.min(60, retry * 2);
        slow = 1;
        return null;
      }
      if (trial.left-- > 0 && now > floor) return Math.max(floor, now * DOWN);
      // It did not: the pixels are not what is slow.
      const { from } = trial;
      trial = null;
      block = hold;
      hold = Math.min(160, hold * 2);
      return from;
    }
    if (frame > SLOW_MS) {
      good = calm = 0;
      if (++slow > 1 && now > floor && !block) {
        trial = { from: now, frame, left: 1 };
        slow = 0;
        return Math.max(floor, now * DOWN);
      }
      return null;
    }
    slow = 0;
    if (frame >= SMOOTH_MS) return null;
    if (now < most) {
      if (++good < retry) return null;
      good = retry - 1;
      return Math.min(most, now * UP);
    }
    if (++calm > 40) {
      retry = 6;
      hold = 20;
    }
    return null;
  };

  return {
    get counting() {
      return warm > WARM_UP;
    },
    busy(milliseconds) {
      taken += milliseconds;
    },
    frame(milliseconds, now) {
      if (++warm <= WARM_UP) return null;
      if (skip > 0) {
        skip--;
        taken = 0;
        return null;
      }
      if (milliseconds >= ASLEEP_MS) return null;
      sum += Math.min(milliseconds, 100);
      if (++count < SAMPLE) return null;
      const average = sum / count;
      const own = taken / count;
      sum = count = taken = 0;
      const next = judge(average, own, now);
      if (next !== null) skip = SETTLE;
      return next;
    }
  };
}
