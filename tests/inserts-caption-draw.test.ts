import { describe, expect, it } from 'vitest';
import { CAPTION_STYLES, captionCues, type CaptionCue } from '@video-compressor/shared';
import {
  CAPTION_MAX_LINE_WIDTH,
  CAPTION_ROW_HEIGHT,
  buildCaptionTrack,
  captionRows,
  cuesKey,
  drawCaptionCues,
  type CaptionContext,
  type CaptionSurface
} from '../apps/web/src/studio/preview/captionDraw';

interface Drawn {
  op: 'fill' | 'stroke' | 'clear';
  text: string;
  x: number;
  y: number;
  font: string;
  colour: string;
}

/** A 2D context that records what is drawn; every character is `size * 0.5` wide. */
function fakeContext(): CaptionContext & { drawn: Drawn[] } {
  const drawn: Drawn[] = [];
  const context = {
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter' as CanvasLineJoin,
    textBaseline: 'alphabetic' as CanvasTextBaseline,
    textAlign: 'left' as CanvasTextAlign,
    drawn,
    measureText(text: string) {
      const size = Number(/ (\d+)px /.exec(context.font)?.[1] ?? 10);
      return { width: text.length * size * 0.5 };
    },
    fillText(text: string, x: number, y: number) {
      drawn.push({ op: 'fill', text, x, y, font: context.font, colour: String(context.fillStyle) });
    },
    strokeText(text: string, x: number, y: number) {
      drawn.push({
        op: 'stroke',
        text,
        x,
        y,
        font: context.font,
        colour: String(context.strokeStyle)
      });
    },
    clearRect() {
      drawn.push({ op: 'clear', text: '', x: 0, y: 0, font: '', colour: '' });
    }
  };
  return context;
}

const cue = (words: string[], highlight: number | null, kind: CaptionCue['kind'] = 'caption') => ({
  kind,
  startMs: 0,
  endMs: 1000,
  words,
  highlight
});

describe('caption drawing', () => {
  const options = { style: 'karaoke' as const, width: 1080, height: 1920 };

  it('centres the line, outlines every word and lights the spoken one', () => {
    const context = fakeContext();
    drawCaptionCues(context, [cue(['Я', 'ЗАРОБИВ'], 1)], options);
    expect(context.drawn[0]!.op).toBe('clear');
    const fills = context.drawn.filter(entry => entry.op === 'fill');
    const strokes = context.drawn.filter(entry => entry.op === 'stroke');
    expect(strokes.map(entry => entry.text)).toEqual(['Я', 'ЗАРОБИВ']);
    expect(fills.map(entry => entry.colour)).toEqual([
      CAPTION_STYLES.karaoke.fill,
      CAPTION_STYLES.karaoke.highlight
    ]);
    // 80 px font: "Я" 40, space 40, "ЗАРОБИВ" 280 → 360 wide, centred in 1080.
    expect(fills[0]!.x).toBeCloseTo((1080 - 360) / 2, 0);
    expect(fills[1]!.x).toBeCloseTo((1080 - 360) / 2 + 40 + 40, 0);
    expect(fills[0]!.font).toMatch(/^800 80px /);
    expect(context.lineWidth).toBeCloseTo(80 * 0.1 * 2, 5);
  });

  it('puts a long line into rows, in letters as big as those of a short one', () => {
    const context = fakeContext();
    const long = ['НАЙКРАЩИЙ', 'СПОСІБ', 'ЗАРОБИТИ', 'ВДОМА'];
    drawCaptionCues(context, [cue(long, 1)], options);
    const fills = context.drawn.filter(entry => entry.op === 'fill');
    expect(new Set(fills.map(entry => entry.font)).size).toBe(1);
    expect(fills[0]!.font).toMatch(/^800 80px /);
    // Two rows of two words, the lower one where a line of one row stands.
    const [upper, lower] = [fills[0]!.y, fills[3]!.y];
    expect(fills.map(entry => entry.y)).toEqual([upper, upper, lower, lower]);
    expect(lower - upper).toBeCloseTo(80 * CAPTION_ROW_HEIGHT, 5);
    const short = fakeContext();
    drawCaptionCues(short, [cue(['ВДОМА'], null)], options);
    expect(short.drawn.at(-1)!.y).toBe(lower);
    expect(fills[0]!.x).toBeGreaterThanOrEqual(((1 - CAPTION_MAX_LINE_WIDTH) * 1080) / 2);
    expect(fills[1]!.colour).toBe(CAPTION_STYLES.karaoke.highlight);
  });

  it('makes a line smaller only when three rows do not hold it, and keeps the rows on the frame', () => {
    expect(captionRows([40, 40], 10, 100)).toEqual({ rows: [2], fit: 1 });
    // A little too wide is a little smaller, not one more row.
    expect(captionRows([50, 45], 10, 100)).toEqual({ rows: [2], fit: 100 / 105 });
    expect(captionRows([60, 50, 30], 10, 100)).toEqual({ rows: [1, 3], fit: 1 });
    expect(captionRows([60, 60, 60], 10, 100)).toEqual({ rows: [1, 2, 3], fit: 1 });
    expect(captionRows([200, 10], 10, 100)).toEqual({ rows: [1, 2], fit: 0.5 });
    const context = fakeContext();
    const rows = ['НАЙКРАЩИЙ', 'СПОСІБ', 'ЗАРОБИТИ', 'ВДОМА'];
    drawCaptionCues(context, [cue(rows, null)], { ...options, layout: { y: 0.01, scale: 2 } });
    const top = context.drawn.filter(entry => entry.op === 'fill')[0]!;
    const size = Number(/ (\d+)px /.exec(top.font)![1]);
    expect(top.y - size * 0.8).toBeGreaterThan(0);
  });

  it('draws a hook line in the middle, under the captions, at its own size', () => {
    const context = fakeContext();
    drawCaptionCues(context, [cue(['ВСТУП'], null), cue(['СЕКРЕТ'], null, 'hook')], {
      ...options,
      layout: { y: 0.3, scale: 1 }
    });
    const fills = context.drawn.filter(entry => entry.op === 'fill');
    expect(fills.map(entry => entry.text)).toEqual(['СЕКРЕТ', 'ВСТУП']);
    // The layout moves the captions only: the hook keeps the middle of the frame.
    expect(fills[0]!.y).toBeGreaterThan(1920 * 0.5);
    expect(fills[1]!.y).toBeLessThan(1920 * 0.3);
  });

  it('builds one picture per distinct screen and names a repeat again', () => {
    const words = [
      { text: 'раз', startMs: 0, endMs: 300 },
      { text: 'два', startMs: 400, endMs: 700 }
    ];
    const cues = captionCues(words, 'classic', { hookText: 'хук', hookDurationMs: 200 });
    let reads = 0;
    const surface: CaptionSurface = {
      context: fakeContext(),
      read: (_, rows) => {
        reads += 1;
        return new Uint8ClampedArray(4 * rows * 4).fill(reads);
      }
    };
    const track = buildCaptionTrack(cues, 2000, { style: 'classic', width: 4, height: 4 }, surface);
    expect(track.segments).toEqual([
      { startMs: 0, endMs: 200, frame: 0 },
      { startMs: 200, endMs: 950, frame: 1 },
      { startMs: 950, endMs: 2000, frame: null }
    ]);
    expect(track.frames).toHaveLength(2);
    expect(String.fromCharCode(...track.frames[0]!.subarray(0, 4))).toBe('qoif');

    const repeat = [cue(['А'], null), { ...cue(['А'], null), startMs: 2000, endMs: 3000 }];
    const again = buildCaptionTrack(
      repeat,
      3000,
      { style: 'classic', width: 4, height: 4 },
      surface
    );
    expect(again.frames).toHaveLength(1);
    expect(again.segments.map(segment => segment.frame)).toEqual([0, null, 0]);
    expect(cuesKey(repeat.slice(0, 1))).toBe(cuesKey(repeat.slice(1)));
  });

  it('reads back only the rows it drew on, with room for tall letters and the outline', () => {
    const context = fakeContext();
    const line = [cue(['ЗАРОБИВ'], 0)];
    const low = drawCaptionCues(context, line, options);
    const { y } = context.drawn.at(-1)!;
    const outline = 80 * CAPTION_STYLES.karaoke.outline;
    expect(low.top).toBeLessThanOrEqual(y - 80 - outline);
    expect(low.bottom).toBeGreaterThan(y + outline);
    expect(low.bottom - low.top).toBeLessThan(80 * 2);
    // What the browser says of a letter's height goes before the usual one.
    const tall = fakeContext();
    const measure = tall.measureText;
    tall.measureText = text => ({ ...measure(text), actualBoundingBoxAscent: 200 });
    expect(drawCaptionCues(tall, line, options).top).toBeLessThanOrEqual(y - 200 - outline);
    // With the hook's line above, the rows of both; and never past the frame.
    const both = drawCaptionCues(context, [...line, cue(['СЕКРЕТ'], null, 'hook')], options);
    expect([both.top < low.top, both.bottom]).toEqual([true, low.bottom]);
    const edge = drawCaptionCues(context, line, { ...options, layout: { y: 1, scale: 2 } });
    expect(edge.bottom).toBeLessThanOrEqual(options.height);
    expect(drawCaptionCues(context, [], options)).toEqual({ top: 0, bottom: 0 });

    const reads: [number, number][] = [];
    const read = (top: number, rows: number) => {
      reads.push([top, rows]);
      return new Uint8ClampedArray(options.width * rows * 4);
    };
    buildCaptionTrack(line, 1000, options, { context, read });
    expect(reads).toEqual([[low.top, low.bottom - low.top]]);
  });
});
