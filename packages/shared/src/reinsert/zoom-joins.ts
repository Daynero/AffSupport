/**
 * One old insert that the search cut into several places.
 *
 * A clip with a "combo zoom" move jumps to a closer picture every second or so: the same clip, in
 * another scale. The shot finder sees each jump as a cut, so one insert comes back as four or five
 * places of a second. New clips laid there would blink once a second. This puts such places back
 * together: two NEIGHBOURING places (one ends where the next starts) are joined when the last frame
 * of the first and the first frame of the second show the same scene, zoomed or shifted.
 *
 * The test is geometric. The first frame is cropped around its centre, stretched back and compared
 * with the second one (and the other way round), for zooms from 1 to `ZOOM_MAX`, with a small shift
 * on top. A real zoom jump matches almost perfectly at some zoom; a different scene matches at none.
 * Only the picture above the caption band is compared: the text there changes at every jump.
 *
 * Wrongly joining two similar clips is the lesser evil next to cutting one clip in pieces, but it is
 * a flaw too, so the limits below are set from the gap between real zoom jumps and real cuts.
 */
import { CUT_FRAME_BYTES, CUT_SIDE, frameDifference } from './cuts.js';
import { REFINE_ROWS } from './refine.js';
import type { FoundSlot } from './types.js';

/** The strongest zoom of one jump that is looked for (a jump is a step of 1.03 to 1.5 at most). */
export const ZOOM_MAX = 1.6;
/** Step of the zoom search. */
export const ZOOM_STEP = 0.025;
/** The picture may also have moved: shifts up to this many pixels of the 64 px frame are tried. */
export const ZOOM_SHIFT = 3;
/** Mean difference (0..255 per channel) of the best zoom, up to which two frames are the same scene. */
export const ZOOM_MATCH_MAX = 30;
/** Colour overlap (0..1) of the two frames, from which they may be the same scene. */
export const ZOOM_COLOR_MIN = 0.6;
/** Bins per channel of the coarse colour histogram. */
const HIST_BINS = 4;

/** What a pair of frames looks like to the zoom test. */
export interface ZoomMatch {
  /** Mean absolute difference of the best fit, per channel value, 0..255. */
  diff: number;
  /** The zoom of the best fit (1 = none); above 1 the first frame is the closer one's source. */
  zoom: number;
  /** Overlap of the colour histograms, 0..1. */
  color: number;
}

type Frame = Uint8Array | Uint8ClampedArray;

const centre = (CUT_SIDE - 1) / 2;
const rows = REFINE_ROWS;

/** Bilinear read of channel `c` at a fractional position; the edges repeat. */
function sample(frame: Frame, x: number, y: number, c: number): number {
  const max = CUT_SIDE - 1;
  const px = x < 0 ? 0 : x > max ? max : x;
  const py = y < 0 ? 0 : y > max ? max : y;
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = Math.min(max, x0 + 1);
  const y1 = Math.min(max, y0 + 1);
  const fx = px - x0;
  const fy = py - y0;
  const at = (xx: number, yy: number) => frame[(yy * CUT_SIDE + xx) * 3 + c]!;
  const top = at(x0, y0) * (1 - fx) + at(x1, y0) * fx;
  const bottom = at(x0, y1) * (1 - fx) + at(x1, y1) * fx;
  return top * (1 - fy) + bottom * fy;
}

/**
 * Mean difference between `target` and the middle of `source` seen `zoom` times closer and moved
 * by (dx, dy). Stops early once it cannot beat `best`.
 */
function cropDifference(
  source: Frame,
  target: Frame,
  zoom: number,
  dx: number,
  dy: number,
  best: number
): number {
  const inverse = 1 / zoom;
  const limit = best * rows * CUT_SIDE * 3;
  let sum = 0;
  for (let y = 0; y < rows; y += 1) {
    const sy = centre + (y - centre) * inverse + dy;
    for (let x = 0; x < CUT_SIDE; x += 1) {
      const sx = centre + (x - centre) * inverse + dx;
      const base = (y * CUT_SIDE + x) * 3;
      for (let c = 0; c < 3; c += 1) sum += Math.abs(sample(source, sx, sy, c) - target[base + c]!);
    }
    if (sum > limit) return Infinity;
  }
  return sum / (rows * CUT_SIDE * 3);
}

/** Coarse colour histogram of the compared rows, as shares. */
function histogram(frame: Frame): Float64Array {
  const bins = HIST_BINS * HIST_BINS * HIST_BINS;
  const out = new Float64Array(bins);
  const shift = 256 / HIST_BINS;
  const count = rows * CUT_SIDE;
  for (let i = 0; i < count; i += 1) {
    const r = Math.floor(frame[i * 3]! / shift);
    const g = Math.floor(frame[i * 3 + 1]! / shift);
    const b = Math.floor(frame[i * 3 + 2]! / shift);
    out[(r * HIST_BINS + g) * HIST_BINS + b]! += 1 / count;
  }
  return out;
}

/** How much of the colour two frames share: 1 for the same colours in the same shares. */
export function colorOverlap(a: Frame, b: Frame): number {
  const ha = histogram(a);
  const hb = histogram(b);
  let sum = 0;
  for (let i = 0; i < ha.length; i += 1) sum += Math.min(ha[i]!, hb[i]!);
  return sum;
}

/** How many of the best zooms (found without a shift) get the shift search. */
const ZOOM_REFINED = 4;

/**
 * The best fit of the two frames over zooms in both directions and small shifts. The zooms are
 * tried on their own first; only the best few are then tried with every shift, which finds the same
 * fit as trying everything with a tenth of the work.
 */
export function zoomMatch(a: Frame, b: Frame): ZoomMatch {
  // Zoom above 1: the second frame is the first one seen closer; below 1: farther.
  const tried: { diff: number; zoom: number; source: Frame; target: Frame }[] = [];
  for (let zoom = 1; zoom <= ZOOM_MAX + 1e-9; zoom += ZOOM_STEP) {
    tried.push({ diff: cropDifference(a, b, zoom, 0, 0, Infinity), zoom, source: a, target: b });
    if (zoom === 1) continue;
    tried.push({
      diff: cropDifference(b, a, zoom, 0, 0, Infinity),
      zoom: 1 / zoom,
      source: b,
      target: a
    });
  }
  tried.sort((p, q) => p.diff - q.diff);
  const refined = tried.slice(0, ZOOM_REFINED);
  // A plain shift (no zoom) is a case of its own: never leave it out.
  const plain = tried.find(t => t.zoom === 1);
  if (plain && !refined.includes(plain)) refined.push(plain);
  let best = tried[0]!.diff;
  let bestZoom = tried[0]!.zoom;
  for (const t of refined) {
    const zoom = t.zoom < 1 ? 1 / t.zoom : t.zoom;
    for (let dy = -ZOOM_SHIFT; dy <= ZOOM_SHIFT; dy += 1) {
      for (let dx = -ZOOM_SHIFT; dx <= ZOOM_SHIFT; dx += 1) {
        const diff = cropDifference(t.source, t.target, zoom, dx, dy, best);
        if (diff < best) {
          best = diff;
          bestZoom = t.zoom;
        }
      }
    }
  }
  return { diff: best, zoom: bestZoom, color: colorOverlap(a, b) };
}

/** True when the two frames are one scene in another scale or place. */
export const isZoomJump = (match: ZoomMatch): boolean =>
  match.diff <= ZOOM_MATCH_MAX && match.color >= ZOOM_COLOR_MIN;

/** How far from a seam the places are checked for another scene hiding next to it, in seconds. */
export const JOIN_LOOK_SECONDS = 1;
/**
 * A jump near a seam is another scene only when it is clear: a colour overlap under `ZOOM_COLOR_MIN`,
 * or a difference above this. A whip-blur transition inside one clip fits no zoom, but it keeps the
 * colours and stays well under this (31.8 at most on the real videos; real cuts: 35 and up, and all of
 * them with little shared colour).
 */
export const JOIN_OTHER_SCENE_DIFF = 45;
/** A step between neighbouring frames above this (top rows, 0..255) is a cut-like jump worth a look. */
export const JOIN_JUMP_MIN = 10;

const compared = CUT_SIDE * REFINE_ROWS * 3;

/**
 * The frame of a cut-like jump near the seam that is no zoom jump, or null: a few frames of another clip sit next
 * to the seam, so the seam's own match would say nothing about the rest of the place.
 */
function* hidesOtherScene(
  frameAt: (n: number) => Frame,
  from: number,
  to: number,
  copy: Uint8Array
): Generator<void, number | null, void> {
  for (let n = from + 1; n < to; n += 1) {
    copy.set(frameAt(n - 1));
    const now = frameAt(n);
    if (frameDifference(copy, now, compared) <= JOIN_JUMP_MIN) continue;
    // The same picture a moment later (fast motion, not a cut) needs no search.
    if (
      frameDifference(copy, now, compared) <= ZOOM_MATCH_MAX &&
      colorOverlap(copy, now) >= ZOOM_COLOR_MIN
    )
      continue;
    const match = zoomMatch(copy, now);
    if (match.diff > JOIN_OTHER_SCENE_DIFF || match.color < ZOOM_COLOR_MIN) return n;
    // A search over zooms is the dear part: give way after each.
    yield;
  }
  return null;
}

export interface ZoomJoinResult {
  slots: FoundSlot[];
  /** For each place, the numbers of the input places it was made of. */
  from: number[][];
  /** The seams that were closed, with how well the two sides matched. */
  joins: { at: number; match: ZoomMatch }[];
  /** The seams between touching places that stayed open, and why: another scene, or one hiding by the seam. */
  kept: { at: number; match: ZoomMatch; why: 'scene' | 'hidden'; cutAt?: number }[];
}

/**
 * Joins neighbouring places across zoom jumps. `frameAt(n)` is the 64×64 RGB frame n of the
 * video (valid until the next call), `fps` the frame rate of the grid. Places that do not touch,
 * or whose frames at the seam are different scenes, stay as they are. A seam is also left open when
 * another scene shows within a second of it on either side. A chain of any length becomes one place.
 */
export function joinZoomJumps(
  slots: readonly FoundSlot[],
  frameAt: (n: number) => Frame,
  fps: number
): ZoomJoinResult {
  const steps = joinZoomJumpsSteps(slots, frameAt, fps);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * `joinZoomJumps` in steps: it gives way after every search over zooms, so whoever runs it can let
 * other work through and stop it. No frame from `frameAt` is held across a step. The result is the same.
 */
export function* joinZoomJumpsSteps(
  slots: readonly FoundSlot[],
  frameAt: (n: number) => Frame,
  fps: number
): Generator<void, ZoomJoinResult, void> {
  const out: FoundSlot[] = [];
  const from: number[][] = [];
  const joins: ZoomJoinResult['joins'] = [];
  const kept: ZoomJoinResult['kept'] = [];
  const look = Math.max(1, Math.round(JOIN_LOOK_SECONDS * fps));
  const copy = new Uint8Array(CUT_FRAME_BYTES);
  for (let index = 0; index < slots.length; index += 1) {
    const slot = slots[index]!;
    const last = out[out.length - 1];
    if (last && last.end === slot.start) {
      const before = Uint8Array.from(frameAt(slot.start - 1));
      const match = zoomMatch(before, frameAt(slot.start));
      yield;
      const same = isZoomJump(match);
      const hidden = same
        ? ((yield* hidesOtherScene(
            frameAt,
            slot.start,
            Math.min(slot.end, slot.start + look),
            copy
          )) ??
          (yield* hidesOtherScene(
            frameAt,
            Math.max(last.start, slot.start - look),
            slot.start - 1,
            copy
          )))
        : null;
      if (same && hidden === null) {
        last.end = slot.end;
        from[from.length - 1]!.push(index);
        joins.push({ at: slot.start, match });
        continue;
      }
      kept.push({
        at: slot.start,
        match,
        why: same ? 'hidden' : 'scene',
        ...(hidden === null ? {} : { cutAt: hidden })
      });
    }
    out.push({ start: slot.start, end: slot.end });
    from.push([index]);
  }
  return { slots: out, from, joins, kept };
}
