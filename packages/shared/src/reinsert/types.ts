/**
 * The data of "replace the inserts in a finished video" (088): where the old inserts stood and how
 * the captions burned into the picture look. Pure types and a strict parser, so the agent, the
 * page and the server read the same record the same way.
 *
 * Frames are counted on the grid of the finished video: its own frame rate, not a rounded one.
 * A saved record comes back from storage and can be anything, so `parseFoundInserts` checks every
 * field against a limit and returns a fresh object, or null.
 */

/** Frames of the finished video at its exact rate: frame n stands from n / fps seconds. */
export interface ReinsertGrid {
  fps: number;
  frames: number;
  width: number;
  height: number;
}

/** The place of one old insert, in grid frames; `end` is not part of it. */
export interface FoundSlot {
  start: number;
  end: number;
}

/** Captions burned into the video: where they are and what they are made of. Learned from the video. */
export interface BurnedCaptions {
  /** Rows of the full frame where the captions live: [top, bottom). */
  top: number;
  bottom: number;
  /** `over`: letters on the picture. `bar`: a strip of its own outside the picture, kept whole. */
  kind: 'over' | 'bar';
  /** Colours of the text fill and of plates, up to MAX_BURNED_INKS. */
  inks: [number, number, number][];
  /** Opacity of the shadow by distance from the fill, from 1 px on; 0..1; up to MAX_BURNED_SHADOW values. */
  shadow: number[];
  /** Darker than this around a letter means it is the letter's outline. */
  ringLuma: number;
}

export interface FoundInserts {
  version: 1;
  grid: ReinsertGrid;
  slots: FoundSlot[];
  /** null: no burned-in captions found. */
  captions: BurnedCaptions | null;
  /** Indexes into `slots` where the captions may not carry over whole. */
  doubtful: number[];
}

/** The most places one video may have. */
export const MAX_FOUND_SLOTS = 2000;
/** The longest video, in hours. */
export const MAX_REINSERT_HOURS = 6;
/** The most ink colours a caption style keeps. */
export const MAX_BURNED_INKS = 4;
/** The most shadow steps (pixels from the fill) a caption style keeps. */
export const MAX_BURNED_SHADOW = 14;

const MIN_FPS = 1;
const MAX_FPS = 240;
const MAX_SIDE = 16384;

/** The millisecond from which a render lands exactly on the frame: rounded down. */
export const frameMs = (grid: Pick<ReinsertGrid, 'fps'>, frame: number): number =>
  Math.floor((frame * 1000) / grid.fps);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const intIn = (value: unknown, min: number, max: number): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : null;

const numIn = (value: unknown, min: number, max: number): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? value
    : null;

function parseGrid(value: unknown): ReinsertGrid | null {
  if (!isObject(value)) return null;
  const fps = numIn(value.fps, MIN_FPS, MAX_FPS);
  const width = intIn(value.width, 1, MAX_SIDE);
  const height = intIn(value.height, 1, MAX_SIDE);
  if (fps === null || width === null || height === null) return null;
  const frames = intIn(value.frames, 1, Math.ceil(MAX_REINSERT_HOURS * 3600 * fps));
  if (frames === null) return null;
  return { fps, frames, width, height };
}

function parseCaptions(value: unknown, grid: ReinsertGrid): BurnedCaptions | null | undefined {
  if (value === null) return null;
  if (!isObject(value)) return undefined;
  const top = intIn(value.top, 0, grid.height - 1);
  const bottom = intIn(value.bottom, 1, grid.height);
  const ringLuma = numIn(value.ringLuma, 0, 255);
  if (top === null || bottom === null || ringLuma === null || bottom <= top) return undefined;
  if (value.kind !== 'over' && value.kind !== 'bar') return undefined;
  if (!Array.isArray(value.inks) || value.inks.length > MAX_BURNED_INKS) return undefined;
  const inks: [number, number, number][] = [];
  for (const ink of value.inks as unknown[]) {
    if (!Array.isArray(ink) || ink.length !== 3) return undefined;
    const r = intIn(ink[0], 0, 255);
    const g = intIn(ink[1], 0, 255);
    const b = intIn(ink[2], 0, 255);
    if (r === null || g === null || b === null) return undefined;
    inks.push([r, g, b]);
  }
  if (!Array.isArray(value.shadow) || value.shadow.length > MAX_BURNED_SHADOW) return undefined;
  const shadow: number[] = [];
  for (const step of value.shadow as unknown[]) {
    const alpha = numIn(step, 0, 1);
    if (alpha === null) return undefined;
    shadow.push(alpha);
  }
  return { top, bottom, kind: value.kind, inks, shadow, ringLuma };
}

/**
 * Reads a saved record. Anything that does not fit is refused as a whole: a half-trusted list of
 * places would cut the wrong frames out of a video.
 */
export function parseFoundInserts(value: unknown): FoundInserts | null {
  if (!isObject(value) || value.version !== 1) return null;
  const grid = parseGrid(value.grid);
  if (!grid) return null;
  if (!Array.isArray(value.slots) || value.slots.length > MAX_FOUND_SLOTS) return null;
  const slots: FoundSlot[] = [];
  let previousEnd = 0;
  for (const raw of value.slots as unknown[]) {
    if (!isObject(raw)) return null;
    const start = intIn(raw.start, 0, grid.frames - 1);
    const end = intIn(raw.end, 1, grid.frames);
    // Places follow each other and never overlap: the editor lays clips in this order.
    if (start === null || end === null || end <= start || start < previousEnd) return null;
    slots.push({ start, end });
    previousEnd = end;
  }
  const captions = parseCaptions(value.captions, grid);
  if (captions === undefined) return null;
  if (!Array.isArray(value.doubtful) || value.doubtful.length > slots.length) return null;
  const doubtful: number[] = [];
  for (const raw of value.doubtful as unknown[]) {
    const index = intIn(raw, 0, slots.length - 1);
    if (index === null) return null;
    if (!doubtful.includes(index)) doubtful.push(index);
  }
  doubtful.sort((a, b) => a - b);
  return { version: 1, grid, slots, captions, doubtful };
}
