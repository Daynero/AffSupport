/**
 * The places of a replaced video's inserts: the old inserts, found in the finished video, as the
 * places the new ones go to. They are cut on frames, so a render that starts and ends on these
 * milliseconds changes the picture exactly where the old insert was and nowhere else.
 */

import { frameMs, type FoundInserts } from './types.js';

/** A place shorter than this is a flash, not an insert: it is left as it is. */
export const REINSERT_PLACE_MIN_MS = 300;
/** A long place is cut into pieces, and no piece is shorter than this. */
export const REINSERT_PIECE_MIN_MS = 1000;

export interface FixedPlace {
  startMs: number;
  endMs: number;
}

/**
 * The found places in milliseconds. A place longer than `longestClipMs` (the longest insert the
 * folders can show) is cut into the fewest equal pieces, on frame boundaries, that each fit,
 * unless that would make a piece shorter than a second. Zero says the clips are not known yet:
 * nothing is cut.
 */
export function fixedPlaces(found: FoundInserts, longestClipMs: number): FixedPlace[] {
  const { grid } = found;
  const places: FixedPlace[] = [];
  const slots = [...found.slots].sort((a, b) => a.start - b.start);
  for (const slot of slots) {
    const startMs = frameMs(grid, slot.start);
    const endMs = frameMs(grid, slot.end);
    const length = endMs - startMs;
    if (length < REINSERT_PLACE_MIN_MS) continue;
    let pieces = longestClipMs > 0 ? Math.ceil(length / longestClipMs) : 1;
    while (pieces > 1 && length / pieces < REINSERT_PIECE_MIN_MS) pieces -= 1;
    const frames = slot.end - slot.start;
    pieces = Math.max(1, Math.min(pieces, frames));
    let from = startMs;
    for (let piece = 1; piece <= pieces; piece += 1) {
      const to =
        piece === pieces
          ? endMs
          : frameMs(grid, slot.start + Math.round((frames * piece) / pieces));
      places.push({ startMs: from, endMs: to });
      from = to;
    }
  }
  return places;
}
