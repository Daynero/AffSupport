import { describe, expect, it } from 'vitest';
import { CAPTION_STYLES, captionCues, type CaptionCue } from '@video-compressor/shared';
import {
  CAPTION_MAX_LINE_WIDTH,
  buildCaptionTrack,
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
    // 106 px font: "Я" 53, space 53, "ЗАРОБИВ" 371 → 477 wide, centred in 1080.
    expect(fills[0]!.x).toBeCloseTo((1080 - 477) / 2, 0);
    expect(fills[1]!.x).toBeCloseTo((1080 - 477) / 2 + 53 + 53, 0);
    expect(fills[0]!.font).toMatch(/^800 106px /);
    expect(context.lineWidth).toBeCloseTo(106 * 0.1 * 2, 5);
  });

  it('shrinks a line that is too wide instead of wrapping it', () => {
    const context = fakeContext();
    const long = ['НАЙКРАЩИЙ', 'СПОСІБ', 'ЗАРОБИТИ', 'ВДОМА', 'БЕЗ', 'ВКЛАДЕНЬ'];
    drawCaptionCues(context, [cue(long, null)], options);
    const fills = context.drawn.filter(entry => entry.op === 'fill');
    const size = Number(/ (\d+)px /.exec(fills[0]!.font)![1]);
    expect(size).toBeLessThan(106);
    expect(fills[0]!.x).toBeGreaterThanOrEqual(((1 - CAPTION_MAX_LINE_WIDTH) * 1080) / 2 - 1);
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
      read: () => {
        reads += 1;
        return new Uint8ClampedArray(4 * 4 * 4).fill(reads);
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
});
