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
  measureText(text: string): { width: number };
  fillText(text: string, x: number, y: number): void;
  strokeText(text: string, x: number, y: number): void;
  clearRect(x: number, y: number, width: number, height: number): void;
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

/** Draws one cue's line, centred, its bottom edge where the style and layout put it. */
function drawCue(context: CaptionContext, cue: CaptionCue, options: CaptionDrawOptions): void {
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
  const widths = cue.words.map(measure);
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
}

/** Clears the canvas and draws what is on screen: the hook's line first, captions over it. */
export function drawCaptionCues(
  context: CaptionContext,
  cues: readonly CaptionCue[],
  options: CaptionDrawOptions
): void {
  context.clearRect(0, 0, options.width, options.height);
  const ordered = [...cues].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'hook' ? -1 : 1));
  for (const cue of ordered) drawCue(context, cue, options);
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
  read(): Uint8ClampedArray | Uint8Array;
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
    read: () => context.getImageData(0, 0, width, height).data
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
  surface: CaptionSurface = browserCaptionSurface(options.width, options.height)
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
      drawCaptionCues(surface.context, segment.cues, options);
      const pixels = surface.read();
      frames.push(
        encodeQoi(
          options.width,
          options.height,
          new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength)
        )
      );
      frame = frames.length - 1;
      byKey.set(key, frame);
    }
    segments.push({ startMs: segment.startMs, endMs: segment.endMs, frame });
  }
  return { frames, segments };
}
