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
  /** The caption lines themselves, without the margins: top <= lineTop < lineBottom <= bottom. */
  lineTop: number;
  lineBottom: number;
  /** `over`: letters on the picture. `bar`: a strip of its own outside the picture, kept whole. */
  kind: 'over' | 'bar';
  /** Colours of the text fill and of plates, up to MAX_BURNED_INKS. */
  inks: [number, number, number][];
  /** Colours of the box behind the active word ("karaoke"), up to MAX_BURNED_INKS; may be empty. */
  boxes: [number, number, number][];
  /** Opacity of the shadow by distance from the fill, from 1 px on; 0..1; up to MAX_BURNED_SHADOW values. */
  shadow: number[];
  /** Darker than this around a letter means it is the letter's outline. */
  ringLuma: number;
  /** `light`: dark letters with a light outline; left out: any letters with a dark one. */
  rim?: 'light';
}

/**
 * Whether the burned-in captions carry over to a new picture: `sure`; `unsure` when they were
 * seen and what they are made of was not learned well enough; `none` when there are none.
 */
export type CaptionsCarry = 'sure' | 'unsure' | 'none';
export const CAPTIONS_CARRY: readonly CaptionsCarry[] = ['sure', 'unsure', 'none'];

/**
 * Version 1 lost the white words of a caption and said nothing: a record of it is refused, and
 * the video is looked at again.
 */
export const FOUND_VERSION = 2;

export interface FoundInserts {
  version: typeof FOUND_VERSION;
  grid: ReinsertGrid;
  slots: FoundSlot[];
  /** null: no burned-in captions found. */
  captions: BurnedCaptions | null;
  carry: CaptionsCarry;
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

function parseColors(value: unknown): [number, number, number][] | null {
  if (!Array.isArray(value) || value.length > MAX_BURNED_INKS) return null;
  const out: [number, number, number][] = [];
  for (const c of value as unknown[]) {
    if (!Array.isArray(c) || c.length !== 3) return null;
    const r = intIn(c[0], 0, 255);
    const g = intIn(c[1], 0, 255);
    const b = intIn(c[2], 0, 255);
    if (r === null || g === null || b === null) return null;
    out.push([r, g, b]);
  }
  return out;
}

/**
 * Reads the caption style of a render's parameters or a saved record. `height` is the frame's
 * height when known: the strip may not leave the frame.
 */
export function parseBurnedCaptions(value: unknown, height = MAX_SIDE): BurnedCaptions | null {
  if (!isObject(value)) return null;
  const top = intIn(value.top, 0, height - 1);
  const bottom = intIn(value.bottom, 1, height);
  const lineTop = intIn(value.lineTop, 0, height - 1);
  const lineBottom = intIn(value.lineBottom, 1, height);
  const ringLuma = numIn(value.ringLuma, 0, 255);
  if (
    top === null ||
    bottom === null ||
    lineTop === null ||
    lineBottom === null ||
    ringLuma === null
  )
    return null;
  if (!(top <= lineTop && lineTop < lineBottom && lineBottom <= bottom)) return null;
  if (value.kind !== 'over' && value.kind !== 'bar') return null;
  const inks = parseColors(value.inks);
  const boxes = parseColors(value.boxes);
  if (!inks || !boxes) return null;
  if (!Array.isArray(value.shadow) || value.shadow.length > MAX_BURNED_SHADOW) return null;
  const shadow: number[] = [];
  for (const step of value.shadow as unknown[]) {
    const alpha = numIn(step, 0, 1);
    if (alpha === null) return null;
    shadow.push(alpha);
  }
  if (value.rim !== undefined && value.rim !== 'light') return null;
  return {
    top,
    bottom,
    lineTop,
    lineBottom,
    kind: value.kind,
    inks,
    boxes,
    shadow,
    ringLuma,
    ...(value.rim ? { rim: value.rim } : {})
  };
}

/**
 * Reads a saved record. Anything that does not fit is refused as a whole: a half-trusted list of
 * places would cut the wrong frames out of a video.
 */
export function parseFoundInserts(value: unknown): FoundInserts | null {
  if (!isObject(value) || value.version !== FOUND_VERSION) return null;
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
  const captions =
    value.captions === null ? null : parseBurnedCaptions(value.captions, grid.height);
  if (value.captions !== null && captions === null) return null;
  const carry = CAPTIONS_CARRY.find(known => known === value.carry);
  // Captions that are not there cannot be sure to carry over.
  if (!carry || (carry === 'sure' && !captions)) return null;
  if (!Array.isArray(value.doubtful) || value.doubtful.length > slots.length) return null;
  const doubtful: number[] = [];
  for (const raw of value.doubtful as unknown[]) {
    const index = intIn(raw, 0, slots.length - 1);
    if (index === null) return null;
    if (!doubtful.includes(index)) doubtful.push(index);
  }
  doubtful.sort((a, b) => a - b);
  return { version: FOUND_VERSION, grid, slots, captions, carry, doubtful };
}
