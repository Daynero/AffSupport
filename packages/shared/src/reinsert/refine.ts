/**
 * From the model's labels of whole shots to the exact frames of the old inserts.
 *
 * The model only says what a shot is (the presenter, an insert, a closing card). Here every frame
 * is compared with frames of the shots called "main": the distance to the nearest of them tells
 * a frame of the presenter from a frame of something else. That finds a dissolve (the picture is
 * between the two), a flash and a cut the first pass missed, to the frame.
 *
 * The frames come through `frameAt(n)`: 64×64 RGB frames of the whole video (see `cuts.ts`). One
 * big buffer or a file read, the caller decides; the function gets a frame, uses it and lets go,
 * except the few it keeps as references (those are copied). Ask for frames in any order, but
 * expect `N` calls per pass, so a file-backed caller should cache.
 *
 * Every frame against every reference is the dear part, and two shortcuts keep it cheap without
 * changing a single answer (`plain` turns both off; a test holds the two against each other):
 *
 * - A frame far from everything is not measured to the end. The rules below only ask whether a
 *   distance is above `hi` or below `lo`, and both only fall from round to round, so past a ceiling
 *   just above the first `hi` the exact number is never read. An insert is far from every
 *   reference alike, so without the ceiling each of them cost a full comparison. The two places
 *   that do read a number as it is — the frames the thresholds are taken from, and a shot nobody
 *   labelled that a ceiling could turn into the presenter — get it measured in full.
 * - A card and a restitched tail are not measured at all: nothing below reads their distances, and
 *   the held tail of a catalog video is often half of its frames.
 * - Before two frames are compared byte by byte, their sums over 8×8 blocks are. The difference
 *   of the sums is never above the difference of the frames, so a reference those sums already put
 *   too far is left out.
 *
 * A card (a closing picture with a call to action) and a restitched tail are neither an insert nor
 * the main track: they are left out of the places, so they are never replaced.
 */
import { CUT_FRAME_BYTES, CUT_SIDE, type CutSegment } from './cuts.js';
import type { FoundSlot } from './types.js';

export type SegmentLabel = 'main' | 'insert' | 'card';

/** Rows of an analysis frame that are compared: above the caption band (40 of 64). */
export const REFINE_ROWS = 40;
/** Bytes of one frame that are compared. */
const COMPARE_BYTES = CUT_SIDE * REFINE_ROWS * 3;
/** References are taken from this share of a main shot's start... */
const REF_FROM = 0.2;
/** ...to this share of it, away from its edges where a dissolve may still show. */
const REF_TO = 0.8;
/** References per second of main footage. */
const REFS_PER_SECOND = 4;
/** Frames whose distance is below `LO_FLOOR`, and at least `LO_OF_P95` × p95 of the main footage, are calm. */
const LO_FLOOR = 4;
const LO_OF_P95 = 1.6;
/** A frame in a main shot farther than this is an insert hiding in it. */
const HI_FLOOR = 8;
const HI_OF_P95 = 3;
/** The p95 used when there is no main footage to measure. */
const P95_FALLBACK = 3;
/** Rounds of self-learning: frames found to be main join the references. */
const LEARN_ROUNDS = 4;
/** A calm stretch of an insert shot shorter than this many seconds stays an insert. */
const MIN_MAIN_SECONDS = 0.3;
/** An insert run shorter than this many seconds is a flash between two shots of the presenter: not touched. */
const MIN_INSERT_SECONDS = 0.3;
/** A dissolve is short: the edge grows by at most this many seconds. */
const DISSOLVE_SECONDS = 0.6;
/** While growing an edge, the distance may rise by this much and still count as steady. */
const DISSOLVE_SLACK = 0.5;
/** A run is cut at a hard cut when both parts are at least this many seconds. */
const MIN_SPLIT_SECONDS = 1;
/**
 * What the comparison may cost, in frames × references. Every frame is compared with every
 * reference, and both grow with the video: four references a second of the presenter made an hour
 * of video a few thousand times the work of two minutes, and the program stood still for it (beta,
 * 2026-12-21). Under this many pairs nothing changes — a video of eight minutes does not reach it —
 * and above it the references are taken farther apart, evenly over the same footage.
 */
export const REFINE_MAX_PAIRS = 32_000_000;
/** However long the video, this many references are kept: a presenter has more than one pose. */
export const REFINE_MIN_REFS = 240;
/** The share of the references the model's own shots may take; the rest is left for what is learned. */
const FIRST_REFS_SHARE = 0.6;

/** The side of a block whose sum stands for its pixels, and how many sums a frame has (by colour). */
const SIGN_SIDE = 8;
const SIGNS = (CUT_SIDE / SIGN_SIDE) * Math.ceil(REFINE_ROWS / SIGN_SIDE) * 3;
/** The sum each compared byte goes into. */
const SIGN_OF = (() => {
  const of = new Uint8Array(COMPARE_BYTES);
  for (let i = 0; i < COMPARE_BYTES; i++) {
    const row = Math.floor(i / (CUT_SIDE * 3));
    const pixel = Math.floor(i / 3) % CUT_SIDE;
    of[i] =
      (Math.floor(row / SIGN_SIDE) * (CUT_SIDE / SIGN_SIDE) + Math.floor(pixel / SIGN_SIDE)) * 3 +
      (i % 3);
  }
  return of;
})();

function signOf(frame: Uint8Array | Uint8ClampedArray, into: Int32Array): Int32Array {
  into.fill(0);
  for (let i = 0; i < COMPARE_BYTES; i++) into[SIGN_OF[i]!] += frame[i]!;
  return into;
}

/** `count` of `items`, evenly over the whole list; all of them when there are no more than that. */
function spread<T>(items: readonly T[], count: number): readonly T[] {
  if (items.length <= count) return items;
  const out: T[] = [];
  for (let i = 0; i < count; i++) out.push(items[Math.floor((i * items.length) / count)]!);
  return out;
}

const MAIN = 1;
const INSERT = 2;
const STILL = 3;

export interface RefineInput {
  fps: number;
  /** Number of frames in the video. */
  frames: number;
  /** From `createCutFinder`. */
  segments: readonly Pick<CutSegment, 'i' | 'start' | 'end' | 'frames' | 'tail'>[];
  /** Label of a shot by its index in `segments`. A shot with no label (too short to ask about) is decided by its look. */
  labels: ReadonlyMap<number, SegmentLabel>;
  /** 64×64 RGB frame n (`CUT_FRAME_BYTES` bytes, only the first `REFINE_ROWS` rows are read). */
  frameAt: (n: number) => Uint8Array | Uint8ClampedArray;
  /** What the comparison may cost; `REFINE_MAX_PAIRS` and `REFINE_MIN_REFS` when not given. */
  budget?: { maxPairs: number; minRefs: number };
  /** Every frame against every reference to the last byte: the same result, slowly. For the test that says so. */
  plain?: boolean;
}

export interface RefineResult {
  /** Places to fill: insert runs, split at hard cuts. */
  slots: FoundSlot[];
  /** Insert runs before the split. */
  runs: FoundSlot[];
  /** Thresholds the last round settled on. */
  lo: number;
  hi: number;
  p95: number;
  /** References the frames were compared with. */
  refs: number;
}

/** The whole refinement at once: for a short video, a test, a place where nothing else waits. */
export function refineSlots(input: RefineInput): RefineResult {
  const steps = refineSlotsSteps(input);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * The refinement in steps: it gives way after every frame it has compared, so whoever runs it can
 * let other work through and stop it. The frame from `frameAt` is let go before each step, so
 * the caller may read other frames in between. The result is the same as `refineSlots`.
 */
export function* refineSlotsSteps(input: RefineInput): Generator<void, RefineResult, void> {
  const { fps, frames: N, segments, labels, frameAt } = input;
  if (N <= 0) return { slots: [], runs: [], lo: 0, hi: 0, p95: P95_FALLBACK, refs: 0 };
  const maxRefs = Math.max(
    input.budget?.minRefs ?? REFINE_MIN_REFS,
    Math.floor((input.budget?.maxPairs ?? REFINE_MAX_PAIRS) / N)
  );
  const hard = new Set(segments.map(s => s.start));
  const kindOf = segments.map(s => (s.tail ? 'tail' : (labels.get(s.i) ?? null)));

  // References: frames from the middle of what the model called main, four a second.
  const plain = input.plain === true;
  const refs: Uint8Array[] = [];
  const signs: Int32Array[] = [];
  const addRef = (n: number) => {
    const ref = Uint8Array.from(frameAt(n).subarray(0, COMPARE_BYTES));
    refs.push(ref);
    if (!plain) signs.push(signOf(ref, new Int32Array(SIGNS)));
  };
  const held: number[] = [];
  const first: number[] = [];
  const step = Math.max(1, Math.round(fps / REFS_PER_SECOND));
  segments.forEach((s, idx) => {
    if (kindOf[idx] !== 'main') return;
    const a = s.start + Math.floor(s.frames * REF_FROM);
    const b = s.start + Math.ceil(s.frames * REF_TO);
    for (let n = a; n < b; n += step) first.push(n);
    for (let n = a + Math.floor(step / 2); n < b; n += step) held.push(n);
  });
  for (const n of spread(first, Math.floor(maxRefs * FIRST_REFS_SHARE))) addRef(n);

  // m[n]: distance from frame n to the nearest reference. Float32 like the spike's numbers.
  // Where `whole[n]` is not set, it is that distance or `ceiling`, whichever is less.
  const m = new Float32Array(N).fill(1e9);
  const whole = new Uint8Array(N);
  for (const n of held) whole[n] = 1;
  /** Frames of a card or a tail: never the presenter, never an insert, so never measured. */
  const still = new Uint8Array(N);
  if (!plain)
    segments.forEach((s, idx) => {
      if (kindOf[idx] === 'tail' || kindOf[idx] === 'card') still.fill(1, s.start, s.end);
    });
  let ceiling = Infinity;
  const sign = new Int32Array(SIGNS);
  /** The reference `nearer` found, or -1 when none came under `best`. */
  let nearest = -1;
  /** The distance from the frame to the nearest of the references from `from` on, when under `best`; else `best`. */
  const nearer = (
    f: Uint8Array | Uint8ClampedArray,
    from: number,
    near: number,
    best: number
  ): number => {
    nearest = -1;
    if (!plain) signOf(f, sign);
    // The reference nearest to the frame before is tried first: neighbouring frames are near the
    // same one, so the rest stop sooner. The minimum is the same whatever the order.
    for (let at = near >= from ? -1 : 0; at < refs.length - from; at++) {
      const k = at < 0 ? near : from + at;
      if (at >= 0 && k === near) continue;
      if (!plain) {
        const other = signs[k]!;
        let least = 0;
        for (let j = 0; j < SIGNS; j++) {
          const d = sign[j]! - other[j]!;
          least += d < 0 ? -d : d;
        }
        if (least / COMPARE_BYTES >= best) continue;
      }
      const r = refs[k]!;
      let t = 0;
      let i = 0;
      // Stops as soon as the reference cannot beat the best so far: the same minimum, sooner.
      while (i < COMPARE_BYTES) {
        const end = Math.min(COMPARE_BYTES, i + 512);
        for (; i < end; i++) {
          const d = f[i]! - r[i]!;
          t += d < 0 ? -d : d;
        }
        if (t / COMPARE_BYTES >= best) break;
      }
      if (i >= COMPARE_BYTES) {
        const x = t / COMPARE_BYTES;
        if (x < best) {
          best = x;
          nearest = k;
        }
      }
    }
    return best;
  };
  let seen = 0;
  /** Takes the references not seen yet into `m`: for the frames measured in full, the others, or all. */
  function* measure(which: 'whole' | 'rest' | 'all'): Generator<void, void, void> {
    let near = -1;
    for (let n = 0; n < N; n++) {
      if (still[n]) continue;
      if (which !== 'all' && (whole[n] === 1) !== (which === 'whole')) continue;
      m[n] = nearer(frameAt(n), seen, near, whole[n] ? m[n]! : Math.min(m[n]!, ceiling));
      if (nearest >= 0) near = nearest;
      yield;
    }
  }
  if (plain) {
    whole.fill(1);
    yield* measure('all');
  } else {
    // The thresholds come from the held frames: those first, and the ceiling from what they say.
    yield* measure('whole');
    const base = held.map(n => m[n]!).sort((x, y) => x - y);
    const first95 = base[Math.floor(base.length * 0.95)] ?? P95_FALLBACK;
    ceiling = Math.fround(Math.max(HI_FLOOR, first95 * HI_OF_P95) + 1);
    yield* measure('rest');
  }
  seen = refs.length;

  const kind = new Uint8Array(N);
  let lo = 0;
  let hi = 0;
  let p95 = P95_FALLBACK;
  const reach = Math.round(fps * DISSOLVE_SECONDS);
  for (let round = 0; round < LEARN_ROUNDS; round++) {
    const base = held.map(n => m[n]).sort((x, y) => x - y);
    p95 = base[Math.floor(base.length * 0.95)] ?? P95_FALLBACK;
    lo = Math.max(LO_FLOOR, p95 * LO_OF_P95);
    hi = Math.max(HI_FLOOR, p95 * HI_OF_P95);
    // A shot nobody labelled is decided by its mean distance. Under the ceiling the mean can only
    // come out lower, so it matters where it says «the presenter»: there the frames are measured in full.
    for (let idx = 0; idx < segments.length; idx++) {
      if (kindOf[idx] !== null) continue;
      const s = segments[idx]!;
      let t = 0;
      let cut = false;
      for (let n = s.start; n < s.end; n++) {
        t += m[n]!;
        if (!whole[n] && m[n]! >= ceiling) cut = true;
      }
      if (!cut || t / s.frames >= lo) continue;
      for (let n = s.start; n < s.end; n++) {
        if (whole[n] || m[n]! < ceiling) continue;
        m[n] = nearer(frameAt(n), 0, -1, 1e9);
        whole[n] = 1;
        yield;
      }
    }
    kind.fill(0);
    segments.forEach((s, idx) => {
      const k = kindOf[idx];
      if (k === 'tail' || k === 'card') {
        kind.fill(STILL, s.start, s.end);
      } else if (k === 'main') {
        for (let n = s.start; n < s.end; n++) kind[n] = m[n] > hi ? INSERT : MAIN;
      } else if (k === 'insert') {
        kind.fill(INSERT, s.start, s.end);
        // A calm stretch inside an insert shot is the presenter showing through.
        let a = -1;
        for (let n = s.start; n <= s.end; n++) {
          const calm = n < s.end && m[n] < lo;
          if (calm && a < 0) a = n;
          if (!calm && a >= 0) {
            if (n - a >= fps * MIN_MAIN_SECONDS) kind.fill(MAIN, a, n);
            a = -1;
          }
        }
      } else {
        let t = 0;
        for (let n = s.start; n < s.end; n++) t += m[n];
        kind.fill(t / s.frames < lo ? MAIN : INSERT, s.start, s.end);
      }
    });
    // A gradual edge: grow the insert while the picture is still not back to the baseline.
    // Never across a hard cut: there the boundary is the cut itself.
    for (let n = 1; n < N; n++) {
      if (kind[n] === INSERT && kind[n - 1] === MAIN && !hard.has(n)) {
        let a = n - 1;
        let left = reach;
        while (
          a > 0 &&
          left-- > 0 &&
          kind[a] === MAIN &&
          m[a] > lo &&
          m[a] <= m[a + 1] + DISSOLVE_SLACK &&
          !hard.has(a + 1)
        )
          kind[a--] = INSERT;
      }
    }
    for (let n = N - 2; n >= 0; n--) {
      if (kind[n] === INSERT && kind[n + 1] === MAIN && !hard.has(n + 1)) {
        let a = n + 1;
        let left = reach;
        while (
          a < N &&
          left-- > 0 &&
          kind[a] === MAIN &&
          m[a] > lo &&
          m[a] <= m[a - 1] + DISSOLVE_SLACK &&
          !hard.has(a)
        )
          kind[a++] = INSERT;
      }
    }
    // Main runs shorter than 0.3 s between inserts are not a shot of the presenter.
    {
      let a = -1;
      for (let n = 0; n <= N; n++) {
        const isMain = n < N && kind[n] === MAIN;
        if (isMain && a < 0) a = n;
        if (!isMain && a >= 0) {
          if (n - a < fps * MIN_MAIN_SECONDS && a > 0 && n < N) kind.fill(INSERT, a, n);
          a = -1;
        }
      }
    }
    // Frames found to be main join the references: a pose the model never saw is known next round.
    const learned: number[] = [];
    for (let n = 0; n < N; n += step)
      if (kind[n] === MAIN && m[n] > p95 && m[n] < lo) learned.push(n);
    const room = maxRefs - refs.length;
    if (!learned.length || room <= 0) break;
    for (const n of spread(learned, room)) addRef(n);
    yield* measure('all');
    seen = refs.length;
  }

  // An insert run under 0.3 s is a flash between two shots of the presenter: it stays as it is.
  const runs: FoundSlot[] = [];
  {
    let a = -1;
    for (let n = 0; n <= N; n++) {
      const ins = n < N && kind[n] === INSERT;
      if (ins && a < 0) a = n;
      if (!ins && a >= 0) {
        if (n - a >= fps * MIN_INSERT_SECONDS) runs.push({ start: a, end: n });
        a = -1;
      }
    }
  }
  // Split a run at a detected cut when both parts are at least a second.
  const slots: FoundSlot[] = [];
  for (const { start, end } of runs) {
    let from = start;
    for (let n = start + 1; n < end; n++) {
      if (
        hard.has(n) &&
        n - from >= fps * MIN_SPLIT_SECONDS &&
        end - n >= fps * MIN_SPLIT_SECONDS
      ) {
        slots.push({ start: from, end: n });
        from = n;
      }
    }
    slots.push({ start: from, end });
  }
  return { slots, runs, lo, hi, p95, refs: refs.length };
}

/** Bytes a caller must keep per frame to feed `refineSlots`. */
export const REFINE_FRAME_BYTES = CUT_FRAME_BYTES;
