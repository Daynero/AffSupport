/**
 * The presenter's first frames, before the first old insert.
 *
 * A video made with the inserts tool often opens with a few frames of the presenter and only then
 * cuts to its first insert. That shot is too short to show a model, and it is the presenter in the
 * scale of the video's first moment, which no reference frame has, so by its look alone it joins the
 * insert after it: the first place then starts at frame 0 and a new insert would cover frames the
 * old one never did.
 *
 * The same few frames can as well be a piece of another old insert, which must go with the rest. So
 * the shot is compared, zoom and shift allowed, with the presenter right after the first place (or
 * the chain of touching places it starts): the same scene is the presenter, and the place starts at
 * the cut. Anything else stays as it was found.
 */
import { KEY_MIN_SECONDS } from './cuts.js';
import type { FoundSlot } from './types.js';
import { isZoomJump, zoomMatch } from './zoom-joins.js';

/** Where the presenter is looked at after the first places, in seconds from their end. */
export const LEAD_LOOK_SECONDS = [0.1, 0.5, 1] as const;

/**
 * Moves the start of the first place to `firstCut` (the end of the video's first shot) when that
 * shot is too short to ask about and shows the presenter. `frameAt(n)` is the 64×64 RGB frame n
 * (valid until the next call), `frames` the number of frames, `fps` the rate of the grid.
 */
export function keepPresenterLead(
  slots: readonly FoundSlot[],
  firstCut: number,
  frameAt: (n: number) => Uint8Array | Uint8ClampedArray,
  frames: number,
  fps: number
): FoundSlot[] {
  const out = slots.map(slot => ({ start: slot.start, end: slot.end }));
  const first = out[0];
  if (!first || first.start !== 0) return out;
  if (firstCut <= 0 || firstCut >= first.end || firstCut >= fps * KEY_MIN_SECONDS) return out;
  // The presenter shows where the places that touch the first one end.
  let chain = 0;
  while (chain + 1 < out.length && out[chain + 1]!.start === out[chain]!.end) chain += 1;
  const from = out[chain]!.end;
  const until = chain + 1 < out.length ? out[chain + 1]!.start : frames;
  const head = Uint8Array.from(frameAt(firstCut - 1));
  for (const seconds of LEAD_LOOK_SECONDS) {
    const n = from + Math.round(seconds * fps);
    if (n >= until) break;
    if (isZoomJump(zoomMatch(head, frameAt(n)))) {
      first.start = firstCut;
      return out;
    }
  }
  return out;
}
