/**
 * The arithmetic behind the inserts timeline, kept apart from React so it can be tested alone.
 *
 * The timeline is drawn in the voiceover's time, which is the finished video's time too: the
 * hook is laid over its first seconds like an insert, and never moves it. Nothing here
 * renders anything; edits only move numbers, and Export is where they become a file.
 */

import {
  adjustInsertPlacement,
  clipVolume,
  comboZoomScale,
  INSERT_HOOK_MAX_SECONDS,
  INSERT_HOOK_MIN_MS,
  INSERTS_MIN_SLOT_MS,
  type InsertClip,
  type InsertPlacement
} from '@video-compressor/shared';

/** A key press moves an insert by this much; with Shift, by a second. */
export const TIMELINE_NUDGE_MS = 100;
export const TIMELINE_NUDGE_LARGE_MS = 1000;

/** What a pointer took hold of on an insert. */
export type TimelineGrip = 'move' | 'start' | 'end';

/** A block on the inserts lane: an insert by its slot, or the hook. */
export type TimelineTarget = number | 'hook';

export interface TimelineFrame {
  /** Length of the voiceover video, and so of the finished one. */
  mainMs: number;
}

export function timelineTotalMs(frame: TimelineFrame): number {
  return Math.max(0, frame.mainMs);
}

/** Share of the strip's width at which a moment of the finished video sits (0–1). */
export function shareAt(ms: number, totalMs: number): number {
  if (!(totalMs > 0)) return 0;
  return Math.min(1, Math.max(0, ms / totalMs));
}

/** The moment under a share of the strip's width. */
export function msAtShare(share: number, totalMs: number): number {
  if (!(totalMs > 0) || !Number.isFinite(share)) return 0;
  return Math.round(Math.min(1, Math.max(0, share)) * totalMs);
}

/** Where one insert is drawn, as shares of the strip. */
export function placementBox(
  placement: Pick<InsertPlacement, 'startMs' | 'endMs'>,
  frame: TimelineFrame
): { left: number; width: number } {
  const total = timelineTotalMs(frame);
  const left = shareAt(placement.startMs, total);
  const right = shareAt(placement.endMs, total);
  return { left, width: Math.max(0, right - left) };
}

/** The insert showing at a moment of the finished video, if any. */
export function placementAt(
  placements: readonly InsertPlacement[],
  outputMs: number
): InsertPlacement | null {
  return (
    placements.find(placement => outputMs >= placement.startMs && outputMs < placement.endMs) ??
    null
  );
}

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
    const swapped = swapPlacements(origin, slotIndex, wanted, context);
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

/** What a key does to the selected insert; null when the key is not the timeline's. */
export type TimelineKeyAction =
  | { kind: 'drag'; grip: TimelineGrip; deltaMs: number }
  | { kind: 'remove' }
  | { kind: 'reroll' }
  | { kind: 'deselect' };

export function timelineKeyAction(key: {
  key: string;
  shiftKey?: boolean;
  altKey?: boolean;
}): TimelineKeyAction | null {
  const step = key.shiftKey ? TIMELINE_NUDGE_LARGE_MS : TIMELINE_NUDGE_MS;
  switch (key.key) {
    case 'ArrowLeft':
      return { kind: 'drag', grip: key.altKey ? 'end' : 'move', deltaMs: -step };
    case 'ArrowRight':
      return { kind: 'drag', grip: key.altKey ? 'end' : 'move', deltaMs: step };
    case 'Delete':
    case 'Backspace':
      return { kind: 'remove' };
    case 'r':
    case 'R':
    case 'к':
    case 'К':
      return { kind: 'reroll' };
    case 'Escape':
      return { kind: 'deselect' };
    default:
      return null;
  }
}

/**
 * "1:05", "0:03.5" — minutes and whole seconds that have passed; tenths when asked, to the
 * nearest one, as the fields beside the strip write them, after the locale's mark.
 */
export function formatTimelineMs(ms: number, tenths = false, decimal = '.'): string {
  const safe = Math.max(0, Number.isFinite(ms) ? ms : 0);
  const totalTenths = tenths ? Math.round(safe / 100) : Math.floor(safe / 100);
  const minutes = Math.floor(totalTenths / 600);
  const seconds = Math.floor((totalTenths % 600) / 10);
  const base = `${minutes}:${String(seconds).padStart(2, '0')}`;
  return tenths ? `${base}${decimal}${totalTenths % 10}` : base;
}

/** The language's decimal mark, as Intl writes it: "," in Ukrainian. */
export const decimalMark = (language: string): string => (0.5).toLocaleString(language)[1] ?? '.';

/** A time, a length in seconds and a span, as the timeline writes them in a language. */
export function timelineWords(language: string) {
  const mark = decimalMark(language);
  const at = (ms: number) => formatTimelineMs(ms, true, mark);
  return {
    at,
    length: (p: { startMs: number; endMs: number }) =>
      ((p.endMs - p.startMs) / 1000).toLocaleString(language, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1
      }),
    span: (p: { startMs: number; endMs: number }) => `${at(p.startMs)}–${at(p.endMs)}`
  };
}

/** Two lists that place the same clips at the same times; an edit that changes nothing. */
export function samePlacements(
  a: readonly InsertPlacement[],
  b: readonly InsertPlacement[]
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (p, i) =>
        p.slotIndex === b[i].slotIndex &&
        p.startMs === b[i].startMs &&
        p.endMs === b[i].endMs &&
        p.clipKey === b[i].clipKey &&
        p.clipOffsetMs === b[i].clipOffsetMs &&
        clipVolume(p.volume) === clipVolume(b[i].volume)
    )
  );
}

/** Ruler ticks: whole seconds at a step that keeps them from crowding. */
export function rulerTicks(totalMs: number, maxTicks = 12): number[] {
  if (!(totalMs > 0)) return [0];
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300];
  const seconds = totalMs / 1000;
  const step = steps.find(candidate => seconds / candidate <= maxTicks) ?? 600;
  const ticks: number[] = [];
  for (let s = 0; s * 1000 <= totalMs; s += step) ticks.push(s * 1000);
  return ticks;
}

/**
 * Where an insert's clip should be at a moment, and how far its zoom has gone.
 *
 * The preview plays the clip in a second `<video>` laid over the voiceover; this says what
 * time to seek it to and how big to draw it. The render's zoom runs from 1 to 1.12 (in) or
 * the other way (out) across the insert, linearly.
 */
export const PREVIEW_ZOOM_MAX = 1.12;

export function insertFrameAt(
  placement: InsertPlacement,
  mainMs: number,
  clip: Pick<InsertClip, 'durationMs'> | null
): { clipMs: number; scale: number } | null {
  // A clip shorter than its slot is not looped: the insert ends with the clip, and the
  // zoom runs over that shorter length.
  let length = Math.max(1, placement.endMs - placement.startMs);
  if (clip && clip.durationMs > 0)
    length = Math.min(length, Math.max(0, clip.durationMs - placement.clipOffsetMs));
  const into = Math.min(length, Math.max(0, mainMs - placement.startMs));
  if (length <= 0 || mainMs - placement.startMs > length) return null;
  const clipMs = placement.clipOffsetMs + into;
  const progress = into / length;
  const scale =
    placement.zoom === 'in'
      ? 1 + (PREVIEW_ZOOM_MAX - 1) * progress
      : placement.zoom === 'out'
        ? PREVIEW_ZOOM_MAX - (PREVIEW_ZOOM_MAX - 1) * progress
        : placement.zoom === 'combo'
          ? comboZoomScale(progress)
          : 1;
  return { clipMs, scale };
}

/** The hook as the preview sees it. */
export interface PreviewHook {
  /** How long it is on screen, from the start. */
  durationMs: number;
  /** Where in its clip to start. */
  offsetMs: number;
  /** The hook clip's own sound as plain gain; 1 when absent. */
  volume?: number;
}

/**
 * How long the hook may be made: its clip's piece, the voiceover, the settings' cap, and the
 * video. Never under `INSERT_HOOK_MIN_MS`.
 */
export function hookRoomMs(
  hook: PreviewHook,
  placements: readonly InsertPlacement[],
  frame: TimelineFrame,
  clip: Pick<InsertClip, 'durationMs'> | null
): number {
  // Inserts do not cap the hook: a longer hook pushes them later (`pushPlacementsPastHook`).
  const room = Math.min(
    INSERT_HOOK_MAX_SECONDS * 1000,
    clip ? clip.durationMs - hook.offsetMs : Infinity,
    frame.mainMs
  );
  return Math.max(INSERT_HOOK_MIN_MS, Math.round(room));
}

/**
 * The list with every insert that starts before the hook's end plus the gap moved later, in
 * order and without overlaps; later ones keep their place unless pushed. An insert pushed past
 * the end of the video is shortened to fit, or dropped when too little is left.
 */
export function pushPlacementsPastHook(
  placements: readonly InsertPlacement[],
  hookEndMs: number,
  gapMs: number,
  videoMs: number
): InsertPlacement[] {
  const ordered = [...placements].sort((a, b) => a.startMs - b.startMs);
  let cursor = hookEndMs + Math.max(0, gapMs);
  const out: InsertPlacement[] = [];
  for (const placement of ordered) {
    const startMs = Math.max(placement.startMs, cursor);
    const endMs = Math.min(videoMs, placement.endMs + (startMs - placement.startMs));
    if (endMs - startMs < INSERTS_MIN_SLOT_MS) continue;
    out.push(
      startMs === placement.startMs && endMs === placement.endMs
        ? placement
        : { ...placement, startMs, endMs }
    );
    cursor = endMs;
  }
  return out;
}

/** The hook's length once its end is dragged by `deltaMs`, kept inside its room. */
export function resizeHook(durationMs: number, deltaMs: number, roomMs: number): number {
  const wanted = durationMs + (Number.isFinite(deltaMs) ? deltaMs : 0);
  return Math.round(Math.max(INSERT_HOOK_MIN_MS, Math.min(roomMs, wanted)));
}

/** What every player of the preview should be doing at one moment of the finished video. */
export interface PreviewState {
  /** The voiceover video: its own time, and whether it is the picture on screen. */
  main: { ms: number; visible: boolean };
  /** The hook clip, when the moment falls inside it; the voiceover is heard under it. */
  hook: { ms: number } | null;
  /** The insert over the voiceover, when there is one. */
  insert: { placement: InsertPlacement; ms: number; scale: number } | null;
  /** The music's own time before looping; the player wraps it. */
  musicMs: number;
}

export function previewStateAt(
  outputMs: number,
  frame: TimelineFrame,
  placements: readonly InsertPlacement[],
  options: {
    hook: PreviewHook | null;
    musicOffsetMs: number;
    clipFor: (clipKey: string) => Pick<InsertClip, 'durationMs'> | null;
  }
): PreviewState {
  const total = timelineTotalMs(frame);
  const at = Math.min(total, Math.max(0, outputMs));
  const hook = options.hook;
  const inHook = hook ? at < hook.durationMs : false;
  const active = placementAt(placements, at);
  return {
    main: { ms: at, visible: !inHook },
    hook: hook && inHook ? { ms: hook.offsetMs + at } : null,
    insert:
      active && !inHook
        ? insertState(active, insertFrameAt(active, at, options.clipFor(active.clipKey)))
        : null,
    musicMs: options.musicOffsetMs + at
  };
}

function insertState(
  placement: InsertPlacement,
  frame: { clipMs: number; scale: number } | null
): PreviewState['insert'] {
  return frame ? { placement, ms: frame.clipMs, scale: frame.scale } : null;
}

/** A player is this far off and gets sought; closer than this it is left to play. */
export const PREVIEW_DRIFT_MS = 250;

/** Media time wrapped into a looping track. */
export function loopedMs(ms: number, durationMs: number): number {
  if (!(durationMs > 0)) return Math.max(0, ms);
  return ((ms % durationMs) + durationMs) % durationMs;
}
