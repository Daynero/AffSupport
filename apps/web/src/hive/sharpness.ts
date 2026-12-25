/** Frames after the start that say nothing yet: shaders and pictures are still arriving. */
const WARM_UP = 90;
/** Frames after a step that are not counted: the step itself costs one or two. */
const SETTLE = 8;
const SAMPLE = 30;
/** One gap this long is a sleeping tab; another soon after it is a slow machine. */
const ASLEEP_MS = 250;
/** Soon is so much drawn time. */
const AWAKE_MS = 5000;
const SLOW_MS = 21;
const SMOOTH_MS = 18.5;
const DOWN = 0.93;
const UP = 1.07;
/** With this share of a slow frame spent on the main thread it is the processor that is late. */
const BUSY_SHARE = 0.6;

/** Frames longer than this on average are no motion any more. */
const HOPELESS_MS = 40;
/** They are averaged over this much time, so a single hitch decides nothing. */
const STRETCH_MS = 500;
/** Slow for so long, the wall goes straight to its least sharpness: there is no time for steps. */
const DROP_AFTER_MS = 900;
/** Slow for so long all the same, the machine cannot carry the wall. */
const GIVE_UP_MS = 2400;
/** While pictures and shaders arrive, long frames are usual on a good machine too. */
const DROP_LOADING_MS = 3000;
const GIVE_UP_LOADING_MS = 6000;
/** The most one frame adds: a computer may wake for a moment and sleep again. */
const LONGEST_MS = 1000;

export interface Sharpness {
  /** True once the machine has proved too slow for the wall even at its least sharpness. */
  readonly hopeless: boolean;
  /** Adds the time the main thread was taken by a frame. */
  busy(milliseconds: number): void;
  /**
   * Takes the length of a frame; returns the next number of pixels to a point, or null. `loading`
   * says that the wall is still getting its pictures.
   */
  frame(milliseconds: number, now: number, loading?: boolean): number | null;
}

/**
 * Fits the wall's sharpness to the machine in steps of 7 %, so no step is seen. A step down stays
 * only if it really gave frames. When frames are slow for another reason (a busy processor) the
 * sharpness comes straight back and is left alone for a while; when the machine is free again it
 * grows back a step at a time.
 *
 * When the main thread itself fills most of a slow frame, no step is tried at all: fewer pixels
 * would not help it, and resizing the canvas alone stops the page for 30–100 ms.
 *
 * Steps are for a machine that is a little late. One that shows a slide show gets the least
 * sharpness at once, and if that does not help either, it is `hopeless` within three seconds.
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
  let awake = AWAKE_MS;
  let stretch = { time: 0, frames: 0, own: 0 };
  let crawling = 0;
  let started = false;
  let hopeless = false;

  /** Watches for a slide show; returns the least sharpness when it is time to try it. */
  const watch = (frame: number, now: number, loading: boolean): number | null => {
    // New cells bring pictures later too, one to a frame: that is no loading any more.
    if (!loading && !started) {
      started = true;
      crawling = 0;
      stretch = { time: 0, frames: 0, own: 0 };
    }
    stretch.time += Math.min(frame, LONGEST_MS);
    stretch.frames++;
    if (stretch.time < STRETCH_MS) return null;
    const { time, frames, own } = stretch;
    stretch = { time: 0, frames: 0, own: 0 };
    if (time / frames <= HOPELESS_MS) {
      crawling = 0;
      return null;
    }
    crawling += time;
    hopeless ||= crawling >= (started ? GIVE_UP_MS : GIVE_UP_LOADING_MS);
    const floor = Math.min(most, least());
    const late = own > time * BUSY_SHARE;
    return !late && crawling >= (started ? DROP_AFTER_MS : DROP_LOADING_MS) && now > floor
      ? floor
      : null;
  };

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
    get hopeless() {
      return hopeless;
    },
    busy(milliseconds) {
      taken += milliseconds;
      stretch.own += milliseconds;
    },
    frame(milliseconds, now, loading = false) {
      const long = milliseconds >= ASLEEP_MS;
      const slept = long && awake >= AWAKE_MS;
      awake = long ? 0 : awake + milliseconds;
      if (slept) return null;
      const least = watch(milliseconds, now, loading);
      if (least !== null) {
        trial = null;
        sum = count = taken = slow = good = calm = 0;
        skip = SETTLE;
        return least;
      }
      if (++warm <= WARM_UP) {
        taken = 0;
        return null;
      }
      if (skip > 0) {
        skip--;
        taken = 0;
        return null;
      }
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
