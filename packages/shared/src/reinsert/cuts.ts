/**
 * Hard cuts and shots of a finished video, from tiny frames and no model.
 *
 * The caller reads the video as 64×64 RGB frames (rgb24, 12288 bytes each) on the video's own
 * frame grid and pushes them one at a time; a long video never has to sit in memory here. The
 * finder keeps only the differences between neighbours (one number per frame), the last few frames,
 * and the first frame of the shot that is open. Whoever calls keeps the 64×64 frames if the
 * refinement needs them afterwards (see `refine.ts`: it asks for them through `frameAt(n)`).
 *
 * A cut is a spike in the difference between two neighbours. The finder is generous: a false cut
 * only splits a shot in two, a missed cut would hide a boundary.
 */

/** Side of an analysis frame, in pixels. */
export const CUT_SIDE = 64;
/** Bytes of one analysis frame: 64 × 64 × RGB. */
export const CUT_FRAME_BYTES = CUT_SIDE * CUT_SIDE * 3;

/** A difference below this (mean level of 255 over the frame) is never a cut. */
export const CUT_MIN_DIFF = 12;
/** A cut must be at least this many times the typical difference around it... */
export const CUT_RATIO = 1.5;
/** ...where the typical difference is the median around it plus this. */
export const CUT_MEDIAN_PAD = 0.5;
/** Neighbours on each side that make up "around it". A 30 fps picture in a 60 fps file repeats frames, and a flash has two peaks, so the median, not the nearest frame, is the yardstick. */
export const CUT_AROUND = 6;
/** A last shot calmer than this (mean difference) ... */
export const TAIL_MAX_MOTION = 1;
/** ...and longer than this many seconds is the still tail a restitch adds, not footage. */
export const TAIL_MIN_SECONDS = 8;
/** Where in a shot its key frame sits, as a share of the shot's length. */
export const KEY_FRAME_AT = 0.4;
/** A shot shorter than this many seconds gets no key frame: too short to show a model. */
export const KEY_MIN_SECONDS = 0.4;
/** The most key frames sent to the model; beyond it the longest shots win. */
export const MAX_KEY_FRAMES = 120;

/** One shot between two cuts. Numbers are rounded the way the spike printed them, rules read them so. */
export interface CutSegment {
  /** Position in the list: the number a label refers to. */
  i: number;
  start: number;
  /** Not part of the shot. */
  end: number;
  frames: number;
  seconds: number;
  /** Mean difference between neighbours inside the shot. */
  motion: number;
  /** Difference between the first and the last frame of the shot. */
  span: number;
  /** Difference between the frame before the shot and its first frame; 0 for the first shot. */
  jump: number;
  /** The biggest difference between neighbours inside the shot. */
  maxInner: number;
  maxAt: number;
  /** The last shot is a still tail added by a restitch: neither footage nor an insert. */
  tail: boolean;
}

export interface CutResult {
  fps: number;
  frames: number;
  /** Frame numbers where a new shot starts (not 0). */
  cuts: number[];
  segments: CutSegment[];
  /** `diffs[n]` is the difference between frame n - 1 and frame n; `diffs[0]` is 0. */
  diffs: Float64Array;
}

export interface CutFinder {
  /** Next frame, `CUT_FRAME_BYTES` of RGB. Copied: the caller may reuse its buffer. */
  push(frame: Uint8Array | Uint8ClampedArray): void;
  finish(): CutResult;
}

/** Mean absolute difference per byte, 0..255. */
export function frameDifference(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  length = a.length
): number {
  let sum = 0;
  for (let i = 0; i < length; i++) {
    const d = a[i] - b[i];
    sum += d < 0 ? -d : d;
  }
  return sum / length;
}

const round1 = (x: number) => +x.toFixed(1);

const RING = 2 * CUT_AROUND + 2;

export function createCutFinder(fps: number): CutFinder {
  let diffs = new Float64Array(1024);
  let count = 0;
  const ring = Array.from({ length: RING }, () => new Uint8Array(CUT_FRAME_BYTES));
  const startFrame = new Uint8Array(CUT_FRAME_BYTES);
  const cuts: number[] = [];
  const segments: CutSegment[] = [];
  let segStart = 0;
  let nextCheck = 1;
  const around = new Float64Array(2 * CUT_AROUND);

  function isCut(n: number, last: number): boolean {
    const d = diffs[n];
    if (d < CUT_MIN_DIFF || d < diffs[n - 1] || (n + 1 <= last && d < diffs[n + 1])) return false;
    let size = 0;
    for (let k = Math.max(1, n - CUT_AROUND); k <= Math.min(last, n + CUT_AROUND); k++) {
      if (k === n) continue;
      // Insertion sort into `around`: at most 12 numbers.
      const v = diffs[k];
      let p = size++;
      while (p > 0 && around[p - 1] > v) {
        around[p] = around[p - 1];
        p--;
      }
      around[p] = v;
    }
    return d >= CUT_RATIO * (around[Math.floor(size / 2)] + CUT_MEDIAN_PAD);
  }

  function closeSegment(end: number, endFrame: Uint8Array) {
    const a = segStart;
    let motion = 0;
    let maxInner = 0;
    let maxAt = 0;
    for (let n = a + 1; n < end; n++) {
      motion += diffs[n];
      if (diffs[n] > maxInner) {
        maxInner = round1(diffs[n]);
        maxAt = n;
      }
    }
    segments.push({
      i: segments.length,
      start: a,
      end,
      frames: end - a,
      seconds: +((end - a) / fps).toFixed(3),
      motion: +(motion / Math.max(1, end - a - 1)).toFixed(2),
      span: round1(frameDifference(startFrame, endFrame)),
      jump: a > 0 ? round1(diffs[a]) : 0,
      maxInner,
      maxAt,
      tail: false
    });
  }

  /** Decides every frame whose neighbourhood is complete, or all that are left when `final`. */
  function scan(final: boolean) {
    const last = count - 1;
    while (nextCheck <= last && (final || nextCheck + CUT_AROUND <= last)) {
      const n = nextCheck++;
      if (!isCut(n, last)) continue;
      cuts.push(n);
      closeSegment(n, ring[(n - 1) % RING]);
      segStart = n;
      startFrame.set(ring[n % RING]);
    }
  }

  return {
    push(frame) {
      if (frame.length !== CUT_FRAME_BYTES)
        throw new Error(`cut frame must be ${CUT_FRAME_BYTES} bytes`);
      const n = count++;
      if (n >= diffs.length) {
        const grown = new Float64Array(diffs.length * 2);
        grown.set(diffs);
        diffs = grown;
      }
      const slot = ring[n % RING];
      slot.set(frame);
      if (n === 0) startFrame.set(frame);
      else diffs[n] = frameDifference(ring[(n - 1) % RING], slot);
      scan(false);
    },
    finish() {
      scan(true);
      if (count > 0) {
        closeSegment(count, ring[(count - 1) % RING]);
        const lastSeg = segments[segments.length - 1];
        lastSeg.tail = lastSeg.motion < TAIL_MAX_MOTION && lastSeg.seconds > TAIL_MIN_SECONDS;
      }
      return { fps, frames: count, cuts, segments, diffs: diffs.slice(0, count) };
    }
  };
}

export interface KeyFrame {
  /** Index into the segment list. */
  segment: number;
  frame: number;
}

/**
 * The frame to show a model for each shot worth showing: 40 % into the shot, shots of at least
 * 0.4 s, never the tail. Over `max` shots, the longest ones stay; the answer keeps video order.
 */
export function pickKeyFrames(
  segments: readonly Pick<CutSegment, 'i' | 'start' | 'frames' | 'tail'>[],
  fps: number,
  max = MAX_KEY_FRAMES
): KeyFrame[] {
  let chosen = segments.filter(s => s.frames >= fps * KEY_MIN_SECONDS && !s.tail);
  if (chosen.length > max) {
    chosen = [...chosen]
      .sort((x, y) => y.frames - x.frames || x.i - y.i)
      .slice(0, max)
      .sort((x, y) => x.i - y.i);
  }
  return chosen.map(s => ({ segment: s.i, frame: s.start + Math.floor(s.frames * KEY_FRAME_AT) }));
}
