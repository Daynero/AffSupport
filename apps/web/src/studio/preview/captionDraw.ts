/**
 * Draws auto-insert captions on a canvas: over the timeline's preview, and into the pictures
 * the export sends to the agent (the shipped FFmpeg cannot draw text). One function for both,
 * so the file shows exactly what the timeline showed.
 */

import {
  CAPTION_STYLES,
  HOOK_TEXT_STYLE,
  captionPlacement,
  captionSegments,
  encodeQoi,
  packCaptionPicture,
  type CaptionCue,
  type CaptionFrameRef,
  type CaptionStyleSpec,
  type DrawnCaptionStyle,
  type InsertCaptionLayout
} from '@video-compressor/shared';

/** System fonts with Cyrillic on both platforms; the export uses the browser that previewed. */
export const CAPTION_FONT_FAMILY =
  '"Montserrat", "Arial Black", "Helvetica Neue", "Segoe UI", Arial, sans-serif';

/** A row of a line takes up to this share of the frame's width. */
export const CAPTION_MAX_LINE_WIDTH = 0.88;
/** How far apart the rows stand, in heights of the letters. */
export const CAPTION_ROW_HEIGHT = 1.16;
/** A line takes one more row before it gets smaller than this; three rows are the most. */
const CAPTION_LEAST_FIT = 0.9;
const CAPTION_MAX_ROWS = 3;

/** What the drawing needs of a 2D context; a canvas's own context and the tests' fake both fit. */
export interface CaptionContext {
  font: string;
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  lineJoin: CanvasLineJoin;
  textBaseline: CanvasTextBaseline;
  textAlign: CanvasTextAlign;
  measureText(text: string): {
    width: number;
    actualBoundingBoxAscent?: number;
    actualBoundingBoxDescent?: number;
  };
  fillText(text: string, x: number, y: number): void;
  strokeText(text: string, x: number, y: number): void;
  clearRect(x: number, y: number, width: number, height: number): void;
}

/** The rows of a picture that something is drawn on: the first, and the one after the last. */
export interface DrawnRows {
  top: number;
  bottom: number;
}

export interface CaptionDrawOptions {
  style: DrawnCaptionStyle;
  layout?: InsertCaptionLayout;
  width: number;
  height: number;
}

function fontFor(spec: CaptionStyleSpec, size: number): string {
  return `${spec.bold ? 800 : 600} ${Math.max(1, Math.round(size))}px ${CAPTION_FONT_FAMILY}`;
}

/**
 * The words of a line in rows, and what is left of its size (1 is all of it). The letters are
 * as big in one line as in the next: a long one goes on in another row, and gets smaller only
 * when three rows do not hold it.
 */
export function captionRows(
  widths: readonly number[],
  space: number,
  room: number
): { rows: number[]; fit: number } {
  const wide = (from: number, to: number) =>
    widths.slice(from, to).reduce((sum, width) => sum + width, space * (to - from - 1));
  /** Where each row ends, so that the widest of `count` rows is as narrow as it can be. */
  const cut = (from: number, count: number): { rows: number[]; widest: number } => {
    if (count === 1) return { rows: [widths.length], widest: wide(from, widths.length) };
    let best: { rows: number[]; widest: number } | null = null;
    for (let to = from + 1; to <= widths.length - count + 1; to += 1) {
      const rest = cut(to, count - 1);
      const widest = Math.max(wide(from, to), rest.widest);
      if (!best || widest < best.widest) best = { rows: [to, ...rest.rows], widest };
    }
    return best!;
  };
  let chosen = { rows: [widths.length], fit: 0 };
  for (let count = 1; count <= Math.min(CAPTION_MAX_ROWS, widths.length); count += 1) {
    const { rows, widest } = cut(0, count);
    const fit = widest > room ? room / widest : 1;
    if (fit > chosen.fit) chosen = { rows, fit };
    if (fit >= CAPTION_LEAST_FIT) break;
  }
  return chosen;
}

/**
 * Draws one cue's line, centred, its bottom edge where the style and layout put it. Answers how
 * far up and down the frame its letters reach.
 */
function drawCue(context: CaptionContext, cue: CaptionCue, options: CaptionDrawOptions): DrawnRows {
  const spec = cue.kind === 'hook' ? HOOK_TEXT_STYLE : CAPTION_STYLES[options.style];
  const placement = captionPlacement(
    spec,
    options.width,
    options.height,
    cue.kind === 'hook' ? undefined : options.layout
  );
  const measure = (text: string) => context.measureText(text).width;
  context.font = fontFor(spec, placement.fontSize);
  const { rows, fit } = captionRows(
    cue.words.map(measure),
    measure(' '),
    options.width * CAPTION_MAX_LINE_WIDTH
  );
  const size = placement.fontSize * fit;
  context.font = fontFor(spec, size);
  const drawn = cue.words.map(word => context.measureText(word));
  const widths = drawn.map(({ width }) => width);
  const gap = measure(' ');
  context.textBaseline = 'alphabetic';
  context.textAlign = 'left';
  context.lineJoin = 'round';
  // The stroke is centred on the glyph's edge, so twice the outline shows it outside.
  context.lineWidth = Math.max(1, size * spec.outline * 2);
  context.strokeStyle = spec.stroke;
  // The rows grow upwards from the line's bottom edge, and all of them stay on the frame.
  const tall = size * CAPTION_ROW_HEIGHT;
  const bottom = Math.max(placement.bottom, rows.length * tall + options.height * 0.02);
  const places: { x: number; y: number }[] = [];
  rows.forEach((end, row) => {
    const start = places.length;
    const total = widths.slice(start, end).reduce((sum, width) => sum + width, 0);
    let x = (options.width - total - gap * (end - start - 1)) / 2;
    // The baseline sits a little above the row's bottom edge, leaving room for descenders.
    const y = bottom - (rows.length - 1 - row) * tall - size * 0.22;
    for (let at = start; at < end; at += 1) {
      places.push({ x, y });
      x += widths[at]! + gap;
    }
  });
  cue.words.forEach((word, at) => context.strokeText(word, places[at]!.x, places[at]!.y));
  cue.words.forEach((word, at) => {
    context.fillStyle = at === cue.highlight ? spec.highlight : spec.fill;
    context.fillText(word, places[at]!.x, places[at]!.y);
  });
  // A letter's own height where the browser tells it, and never less than letters usually take;
  // the outline stands out by half of its width, and an edge is smoothed over one more row.
  const reach = (side: 'Ascent' | 'Descent', least: number) =>
    Math.max(least, ...drawn.map(word => word[`actualBoundingBox${side}`] ?? 0)) +
    context.lineWidth / 2 +
    1;
  return {
    top: places[0]!.y - reach('Ascent', size),
    bottom: places.at(-1)!.y + reach('Descent', size * 0.4)
  };
}

/**
 * Clears the canvas and draws what is on screen: the hook's line first, captions over it.
 * Answers the rows of the frame it drew on.
 */
export function drawCaptionCues(
  context: CaptionContext,
  cues: readonly CaptionCue[],
  options: CaptionDrawOptions
): DrawnRows {
  context.clearRect(0, 0, options.width, options.height);
  const ordered = [...cues].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'hook' ? -1 : 1));
  let top = options.height;
  let bottom = 0;
  for (const cue of ordered) {
    if (!cue.words.length) continue;
    const rows = drawCue(context, cue, options);
    top = Math.min(top, Math.max(0, Math.floor(rows.top)));
    bottom = Math.max(bottom, Math.min(options.height, Math.ceil(rows.bottom)));
  }
  return top < bottom ? { top, bottom } : { top: 0, bottom: 0 };
}

/** What `drawCaptionCues` would draw, as a key: equal keys draw equal pictures. */
export function cuesKey(cues: readonly CaptionCue[]): string {
  return JSON.stringify(cues.map(cue => [cue.kind, cue.words, cue.highlight]));
}

export interface CaptionTrack {
  frames: Uint8Array[];
  segments: CaptionFrameRef[];
}

/** A canvas to draw on and read back; the browser's, or a test's. */
export interface CaptionSurface {
  context: CaptionContext;
  /** The pixels of `rows` rows from row `top` on; there is at least one. */
  read(top: number, rows: number): Uint8ClampedArray | Uint8Array;
}

export function browserCaptionSurface(width: number, height: number): CaptionSurface {
  const canvas =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(width, height)
      : Object.assign(document.createElement('canvas'), { width, height });
  const context = canvas.getContext('2d', { willReadFrequently: true }) as
    CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!context) throw new Error('CANVAS_UNAVAILABLE');
  return {
    context: context as unknown as CaptionContext,
    read: (top, rows) => context.getImageData(0, top, width, rows).data
  };
}

/**
 * Every picture the export needs, with when each is on screen.
 *
 * Pictures are full-frame (the agent lays them at 0:0) and QOI-encoded; a picture that repeats
 * (the same line coming back, a karaoke word lit twice) is drawn once and named again.
 */
export function buildCaptionTrack(
  cues: readonly CaptionCue[],
  totalMs: number,
  options: CaptionDrawOptions,
  surface: CaptionSurface = browserCaptionSurface(options.width, options.height),
  /** What is kept of a picture: hundreds of whole ones do not fit in a page's memory. */
  kept: (picture: Uint8Array) => Uint8Array = picture => picture
): CaptionTrack {
  const frames: Uint8Array[] = [];
  const byKey = new Map<string, number>();
  const segments: CaptionFrameRef[] = [];
  for (const segment of captionSegments(cues, totalMs)) {
    if (!segment.cues.length) {
      segments.push({ startMs: segment.startMs, endMs: segment.endMs, frame: null });
      continue;
    }
    const key = cuesKey(segment.cues);
    let frame = byKey.get(key);
    if (frame === undefined) {
      const { top, bottom } = drawCaptionCues(surface.context, segment.cues, options);
      const pixels = top < bottom ? surface.read(top, bottom - top) : new Uint8Array(0);
      frames.push(
        kept(
          encodeQoi(
            options.width,
            options.height,
            new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength),
            top
          )
        )
      );
      frame = frames.length - 1;
      byKey.set(key, frame);
    }
    segments.push({ startMs: segment.startMs, endMs: segment.endMs, frame });
  }
  return { frames, segments };
}

/** What a track is made of, as it is handed to a worker. */
export interface CaptionTrackRequest {
  cues: readonly CaptionCue[];
  totalMs: number;
  options: CaptionDrawOptions;
}

/** A track in one piece: its pictures one after another, and how many bytes each of them is. */
export interface PackedCaptionTrack {
  pictures: ArrayBuffer;
  sizes: number[];
  segments: CaptionFrameRef[];
}

export function packCaptionTrack({
  cues,
  totalMs,
  options
}: CaptionTrackRequest): PackedCaptionTrack {
  const { frames, segments } = buildCaptionTrack(
    cues,
    totalMs,
    options,
    undefined,
    packCaptionPicture
  );
  const sizes = frames.map(frame => frame.length);
  const pictures = new Uint8Array(sizes.reduce((sum, size) => sum + size, 0));
  let at = 0;
  for (const frame of frames) {
    pictures.set(frame, at);
    at += frame.length;
  }
  return { pictures: pictures.buffer, sizes, segments };
}
