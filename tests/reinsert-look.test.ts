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
    looker.push(f, s);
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
    expect(found.inks).toEqual([]);
  });

  it('keeps white out when the captions are yellow and white is only in the picture', () => {
    const found = look(9, (f, s) => {
      if (s % 2) rect(f, 0, 560, 540, 700, [250, 250, 250]);
      word(f, 120, 600, 7, [255, 220, 0]);
    });
    expect(found.inks.map(i => near(i.rgb, [255, 220, 0]))).toEqual([true]);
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
