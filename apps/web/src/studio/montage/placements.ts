/**
 * Where inserts may stand: the arithmetic of a drag, of trading places with a neighbour, and of
 * the hook that takes their time. Plain numbers in the finished video's time, kept apart from
 * the document and from React so it can be tested alone.
 */

import {
  adjustInsertPlacement,
  INSERT_HOOK_MAX_SECONDS,
  INSERT_HOOK_MIN_MS,
  INSERT_SHOWN_MIN_MS,
  INSERTS_MIN_SLOT_MS,
  type InsertClip,
  type InsertPlacement
} from '@video-compressor/shared';

/** What a pointer took hold of on an insert. */
export type TimelineGrip = 'move' | 'start' | 'end';

/**
 * The range a grip asks for once dragged by `deltaMs`, before the neighbours have their say.
 *
 * A move keeps the length; an edge moves alone and never crosses the other edge.
 */
export function grippedRange(
  origin: { startMs: number; endMs: number },
  grip: TimelineGrip,
  deltaMs: number
): { startMs: number; endMs: number } {
  const delta = Math.round(Number.isFinite(deltaMs) ? deltaMs : 0);
  if (grip === 'move') return { startMs: origin.startMs + delta, endMs: origin.endMs + delta };
  if (grip === 'start')
    return {
      startMs: Math.min(origin.startMs + delta, origin.endMs - INSERTS_MIN_SLOT_MS),
      endMs: origin.endMs
    };
  return {
    startMs: origin.startMs,
    endMs: Math.max(origin.endMs + delta, origin.startMs + INSERTS_MIN_SLOT_MS)
  };
}

/**
 * A move that runs into a neighbour and has room behind it: the two trade places.
 *
 * Once the dragged block's middle is past the neighbour's middle, the neighbour slides into
 * the place the dragged one left and the dragged one lands where the pointer is, kept clear of
 * the neighbour and of whatever follows. Null while there is no such room (or no crossing).
 */
export function swapPlacements(
  origin: readonly InsertPlacement[],
  slotIndex: number,
  wanted: { startMs: number; endMs: number },
  context: { videoMs: number; floorMs?: number }
): InsertPlacement[] | null {
  const ordered = [...origin].sort((a, b) => a.startMs - b.startMs);
  const position = ordered.findIndex(placement => placement.slotIndex === slotIndex);
  const current = ordered[position];
  if (!current) return null;
  const length = current.endMs - current.startMs;
  const middle = wanted.startMs + length / 2;
  const forward = wanted.startMs > current.startMs;
  const neighbour = ordered[position + (forward ? 1 : -1)];
  if (!neighbour) return null;
  const neighbourLength = neighbour.endMs - neighbour.startMs;
  const crossed = forward
    ? middle > neighbour.startMs + neighbourLength / 2
    : middle < neighbour.endMs - neighbourLength / 2;
  if (!crossed) return null;
  let start: number;
  let neighbourStart: number;
  if (forward) {
    neighbourStart = current.startMs;
    const ceiling = Math.min(ordered[position + 2]?.startMs ?? Infinity, context.videoMs);
    start = Math.min(Math.max(wanted.startMs, neighbourStart + neighbourLength), ceiling - length);
    if (start < neighbourStart + neighbourLength) return null;
  } else {
    const floor = Math.max(context.floorMs ?? 0, ordered[position - 2]?.endMs ?? 0);
    neighbourStart = current.endMs - neighbourLength;
    start = Math.min(Math.max(floor, wanted.startMs), neighbourStart - length);
    if (start < floor) return null;
  }
  start = Math.round(start);
  neighbourStart = Math.round(neighbourStart);
  return origin.map(placement =>
    placement.slotIndex === slotIndex
      ? { ...placement, startMs: start, endMs: start + length }
      : placement.slotIndex === neighbour.slotIndex
        ? { ...placement, startMs: neighbourStart, endMs: neighbourStart + neighbourLength }
        : placement
  );
}

/**
 * One drag step: the list with the gripped insert moved or stretched as far as it may go.
 *
 * Starts from the list as it was when the pointer went down, so a drag that runs into a
 * neighbour and comes back lands exactly where the pointer is, not where it got stuck.
 */
export function dragPlacement(
  origin: readonly InsertPlacement[],
  slotIndex: number,
  grip: TimelineGrip,
  deltaMs: number,
  context: { videoMs: number; clip: InsertClip | null; floorMs?: number }
): InsertPlacement[] {
  const current = origin.find(placement => placement.slotIndex === slotIndex);
  if (!current) return [...origin];
  const wanted = grippedRange(current, grip, deltaMs);
  if (grip === 'move') {
    // One neighbour after another: a long drag carries the insert past as many as it crosses.
    let swapped: InsertPlacement[] | null = null;
    for (let pass = 1; pass < origin.length; pass += 1) {
      const next = swapPlacements(swapped ?? origin, slotIndex, wanted, context);
      if (!next) break;
      swapped = next;
    }
    if (swapped) return swapped;
  }
  const next = adjustInsertPlacement(origin, slotIndex, wanted, context);
  if (grip !== 'move' || next.some((p, i) => p !== origin[i])) return next;
  // Blocked outright (the move would overlap): slide as far as the gap allows instead.
  const ordered = [...origin].sort((a, b) => a.startMs - b.startMs);
  const position = ordered.findIndex(placement => placement.slotIndex === slotIndex);
  const floor = Math.max(context.floorMs ?? 0, ordered[position - 1]?.endMs ?? 0);
  const ceiling = Math.min(ordered[position + 1]?.startMs ?? Infinity, context.videoMs);
  const length = current.endMs - current.startMs;
  const start = Math.max(floor, Math.min(wanted.startMs, ceiling - length));
  return adjustInsertPlacement(
    origin,
    slotIndex,
    { startMs: start, endMs: start + length },
    context
  );
}

/**
 * How long the hook may be made: its clip's piece, the voiceover, the settings' cap, and the
 * video. Never under `INSERT_HOOK_MIN_MS`.
 */
export function hookRoomMs(
  hook: { offsetMs: number },
  videoMs: number,
  clip: Pick<InsertClip, 'durationMs'> | null
): number {
  // Inserts do not cap the hook: a longer one takes their time (`clearOfHook`).
  const room = Math.min(
    INSERT_HOOK_MAX_SECONDS * 1000,
    clip ? clip.durationMs - hook.offsetMs : Infinity,
    videoMs
  );
  return Math.max(INSERT_HOOK_MIN_MS, Math.round(room));
}

/**
 * The inserts once a hook ends at `hookEndMs`: its time, and the gap after it, are free. What
 * stood there begins later, further on in its clip, so it stays under the words it was put to;
 * what would be left too short to be seen goes, and so would a blink of the video between the
 * hook and the first insert.
 */
export function clearOfHook(
  placements: readonly InsertPlacement[],
  hookEndMs: number,
  gapMs: number
): InsertPlacement[] {
  return placements.flatMap(placement => {
    const free = Math.max(placement.startMs, hookEndMs + Math.max(0, gapMs));
    const startMs = free > hookEndMs ? Math.max(free, hookEndMs + INSERT_SHOWN_MIN_MS) : free;
    const cut = startMs - placement.startMs;
    if (cut === 0) return [placement];
    return placement.endMs - startMs < INSERT_SHOWN_MIN_MS
      ? []
      : [{ ...placement, startMs, clipOffsetMs: placement.clipOffsetMs + cut }];
  });
}

/** The hook's length once its end is dragged by `deltaMs`, kept inside its room. */
export function resizeHook(durationMs: number, deltaMs: number, roomMs: number): number {
  const wanted = durationMs + (Number.isFinite(deltaMs) ? deltaMs : 0);
  return Math.round(Math.max(INSERT_HOOK_MIN_MS, Math.min(roomMs, wanted)));
}
