import { describe, expect, it } from 'vitest';
import {
  createCaptionLooker,
  LOOK_FRAMES,
  lookFrames
} from '../packages/shared/src/reinsert/look.js';

const W = 540;
const H = 960;
type Rgb = readonly [number, number, number];

/** A picture that is different in every shot: a slope of two colours. */
function picture(shot: number, light = false): Uint8Array {
  const out = new Uint8Array(W * H * 3);
  for (let y = 0, q = 0; y < H; y++)
    for (let x = 0; x < W; x++, q += 3) {
      const at = (x + y * ((shot % 3) + 1)) % 200;
      out[q] = (light ? 150 : 60) + (at >> 2);
      out[q + 1] = (light ? 160 : 70) + ((shot * 13) % 40);
      out[q + 2] = (light ? 150 : 80) + (at >> 3);
    }
  return out;
}
function rect(f: Uint8Array, x0: number, y0: number, x1: number, y1: number, c: Rgb) {
  for (let y = Math.max(0, y0); y < Math.min(H, y1); y++)
    for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) f.set(c, (y * W + x) * 3);
}
/** An "H" with an outline all the way round. */
function letter(f: Uint8Array, x: number, y: number, ink: Rgb, rim: Rgb) {
  const parts = [
    [0, 0, 5, 22],
    [13, 0, 18, 22],
    [5, 9, 13, 14]
  ];
  for (const [a, b, c, d] of parts) rect(f, x + a - 4, y + b - 4, x + c + 4, y + d + 4, rim);
  for (const [a, b, c, d] of parts) rect(f, x + a, y + b, x + c, y + d, ink);
}
function word(f: Uint8Array, x: number, y: number, n: number, ink: Rgb, rim: Rgb = [0, 0, 0]) {
  for (let i = 0; i < n; i++) letter(f, x + i * 28, y, ink, rim);
}
function look(shots: number, draw: (f: Uint8Array, shot: number) => void, light = false) {
  const looker = createCaptionLooker(W, H);
  for (let s = 0; s < shots; s++) {
    const f = picture(s, light);
    draw(f, s);
    looker.push(f, s, s);
  }
  return looker.finish();
}
const near = (a: readonly number[], b: Rgb) =>
  a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) < 30;

describe('captions told by their form', () => {
  it('finds white words beside the active yellow one when no caption crosses a cut', () => {
    const found = look(8, (f, s) => {
      word(f, 80, 600, 5, [255, 255, 255]);
      word(f, 240 + (s % 2) * 8, 600, 4, [255, 220, 0]);
    });
    expect(found.rows!.top).toBeLessThanOrEqual(600);
    expect(found.rows!.bottom).toBeGreaterThanOrEqual(622);
    expect(found.inks.some(i => near(i.rgb, [255, 255, 255]) && i.rim === 'dark')).toBe(true);
    expect(found.inks.some(i => near(i.rgb, [255, 220, 0]) && i.rim === 'dark')).toBe(true);
    expect(found.inks).toHaveLength(2);
  });

  it('finds black words with a light outline on a light picture', () => {
    const found = look(6, f => word(f, 100, 600, 6, [0, 0, 0], [255, 255, 255]), true);
    expect(found.inks.some(i => near(i.rgb, [0, 0, 0]) && i.rim === 'light')).toBe(true);
  });

  it('takes a white shirt, clouds and a logo on one bottle for no ink', () => {
    const found = look(9, (f, s) => {
      if (s % 3 === 0) rect(f, 90, 300, 450, 960, [250, 250, 250]);
      if (s % 3 === 1)
        for (let i = 0; i < 40; i++)
          rect(
            f,
            (i * 97) % 500,
            (i * 61) % 900,
            ((i * 97) % 500) + 40,
            ((i * 61) % 900) + 18,
            [245, 248, 255]
          );
      if (s === 2) word(f, 180, 600, 5, [255, 255, 255]);
    });
    expect(found.rows).toBeNull();
    expect(found.hint).toBe(false);
    expect(found.inks).toEqual([]);
  });

  it('keeps white out when the captions are yellow and white is only in the picture', () => {
    const found = look(9, (f, s) => {
      if (s % 2) rect(f, 0, 560, 540, 700, [250, 250, 250]);
      word(f, 120, 600, 7, [255, 220, 0]);
    });
    expect(found.inks.map(i => near(i.rgb, [255, 220, 0]))).toEqual([true]);
  });

  it('takes both lines of a caption when only a few have two', () => {
    const found = look(16, (f, s) => {
      word(f, 100, 600, 6, [255, 255, 255]);
      if (s === 3 || s === 9) word(f, 130, 636, 5, [255, 255, 255]);
    });
    expect(found.rows!.top).toBeLessThanOrEqual(600);
    expect(found.rows!.bottom).toBeGreaterThanOrEqual(658);
    expect(found.letters.filter(l => l.y0 > 630)).toHaveLength(10);
  });

  it('is not led down a page of text that stands beside a caption in one shot', () => {
    const found = look(16, (f, s) => {
      word(f, 100, 600, 6, [255, 255, 255]);
      if (s === 5) for (let i = 1; i < 8; i++) word(f, 100, 600 + i * 40, 6, [255, 255, 255]);
    });
    expect(found.rows!.bottom).toBeLessThan(636);
  });

  it.each([
    ['grey', [185, 185, 185]],
    ['cream', [240, 215, 180]]
  ] as [string, Rgb][])('finds %s words beside the active yellow one', (_, ink) => {
    const found = look(8, (f, s) => {
      word(f, 80, 600, 5, ink);
      word(f, 240 + (s % 2) * 8, 600, 4, [255, 220, 0]);
    });
    expect(found.inks.some(i => near(i.rgb, ink) && i.rim === 'dark')).toBe(true);
    expect(found.letters).toHaveLength(8 * 9);
    expect(found.elsewhere).toBe(false);
  });

  it('counts the letters whose outline does not show in a light shot', () => {
    const found = look(8, (f, s) => {
      // What is around the letters there is the picture: too light to be an outline.
      word(f, 100, 600, 6, [255, 255, 255], s % 2 ? [0, 0, 0] : [140, 140, 140]);
    });
    expect(found.share).toBe(0.5);
    expect(found.letters).toHaveLength(8 * 6);
  });

  it('says that captions move when a few shots have them in other rows', () => {
    const at = (moved: number) =>
      look(12, (f, s) => word(f, 100 + s * 3, s < moved ? 300 : 600, 6, [255, 255, 255]));
    expect(at(0).elsewhere).toBe(false);
    expect(at(2).elsewhere).toBe(true);
    // A sign on the wall of one place stands there in every shot of it, and is no caption.
    const sign = look(12, (f, s) => {
      word(f, 100 + s * 3, 600, 6, [255, 255, 255]);
      if (s < 3) word(f, 200, 200, 6, [255, 255, 255]);
    });
    expect(sign.elsewhere).toBe(false);
  });

  it('hints at words that no outline tells, and not at a picture or a sign', () => {
    const bare = look(8, (f, s) => word(f, 60 + s * 5, 600, 7, [255, 255, 255], [150, 140, 145]));
    expect(bare.rows).toBeNull();
    expect(bare.hint).toBe(true);
    const grey = look(8, (f, s) => word(f, 60 + s * 5, 600, 7, [170, 170, 170]));
    expect(grey.rows).toBeNull();
    expect(grey.hint).toBe(true);
    expect(look(8, () => undefined).hint).toBe(false);
    const sign = look(8, f => word(f, 60, 600, 7, [255, 255, 255], [150, 140, 145]));
    expect(sign.hint).toBe(false);
  });

  it('finds black words with smoothed edges on a plate of a bright colour', () => {
    const found = look(6, f => {
      rect(f, 80, 580, 300, 650, [255, 204, 17]);
      for (let i = 0; i < 6; i++)
        for (const [at, ink] of [
          [2, [130, 104, 9]],
          [1, [70, 56, 5]],
          [0, [0, 0, 0]]
        ] as const)
          for (const [a, b, c, d] of [
            [0, 0, 5, 22],
            [13, 0, 18, 22],
            [5, 9, 13, 14]
          ])
            rect(f, 100 + i * 28 + a - at, 600 + b - at, 100 + i * 28 + c + at, 600 + d + at, ink);
    });
    expect(found.inks.some(i => near(i.rgb, [0, 0, 0]) && i.rim === 'light')).toBe(true);
    expect(near(found.plate!.rgb, [255, 204, 17])).toBe(true);
    expect(found.plate).toMatchObject({ top: 580, bottom: 650 });
  });

  it('takes a dark picture under the letters for no plate', () => {
    const found = look(8, (f, s) => {
      rect(f, 0, 0, W, H, [20 + s * 3, 24, 30]);
      word(f, 100, 600, 6, [255, 255, 255]);
    });
    expect(found.inks).toHaveLength(1);
    expect(found.plate).toBeNull();
  });

  it('looks at few long shots more than once and at many short ones once', () => {
    const shots = (n: number, long: number) =>
      Array.from({ length: n }, (_, i) => ({
        i,
        start: i * long,
        end: (i + 1) * long,
        tail: false
      }));
    expect(lookFrames(shots(3, 90))).toHaveLength(9);
    expect(lookFrames(shots(200, 10))).toHaveLength(LOOK_FRAMES);
    expect(lookFrames(shots(2, 2))).toEqual([]);
  });
});
