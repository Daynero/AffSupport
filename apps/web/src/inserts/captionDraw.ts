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

/** A line is shrunk to fit inside this share of the frame's width. */
export const CAPTION_MAX_LINE_WIDTH = 0.88;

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

/** Draws one cue's line, centred, its bottom edge where the style and layout put it. */
function drawCue(context: CaptionContext, cue: CaptionCue, options: CaptionDrawOptions): void {
  const spec = cue.kind === 'hook' ? HOOK_TEXT_STYLE : CAPTION_STYLES[options.style];
  const placement = captionPlacement(
    spec,
    options.height,
    cue.kind === 'hook' ? undefined : options.layout
  );
  let size = placement.fontSize;
  context.font = fontFor(spec, size);
  const space = context.measureText(' ').width;
  let widths = cue.words.map(word => context.measureText(word).width);
  let total = widths.reduce((sum, width) => sum + width, 0) + space * (cue.words.length - 1);
  const room = options.width * CAPTION_MAX_LINE_WIDTH;
  if (total > room) {
    // One line, always: a long line gets smaller rather than wrapping over the picture.
    size *= room / total;
    context.font = fontFor(spec, size);
    widths = cue.words.map(word => context.measureText(word).width);
    total = room;
  }
  const gap = context.measureText(' ').width;
  context.textBaseline = 'alphabetic';
  context.textAlign = 'left';
  context.lineJoin = 'round';
  // The stroke is centred on the glyph's edge, so twice the outline shows it outside.
  context.lineWidth = Math.max(1, size * spec.outline * 2);
  context.strokeStyle = spec.stroke;
  // The baseline sits a little above the line's bottom edge, leaving room for descenders.
  const baseline = placement.bottom - size * 0.22;
  let x = (options.width - total) / 2;
  const positions = widths.map(width => {
    const at = x;
    x += width + gap;
    return at;
  });
  cue.words.forEach((word, index) => context.strokeText(word, positions[index]!, baseline));
  cue.words.forEach((word, index) => {
    context.fillStyle = index === cue.highlight ? spec.highlight : spec.fill;
    context.fillText(word, positions[index]!, baseline);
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
