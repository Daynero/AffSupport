import { describe, expect, it } from 'vitest';
import {
  comboZoomExpression,
  comboZoomScale,
  COMBO_ZOOM_START,
  insertZoomExpression,
  insertZoomScale,
  SLOW_ZOOM_AMOUNT
} from '@video-compressor/shared';

const evalExpression = (expr: string, p: number) =>
  Function('min', 'exp', `return ${expr.replaceAll('PROG', String(p))};`)(Math.min, Math.exp);

describe('every zoom of an insert', () => {
  it('goes between the frame and the close end, and nowhere without a zoom', () => {
    expect([0, 0.5, 1, 2].map(p => insertZoomScale('in', p))).toEqual([
      1,
      1 + SLOW_ZOOM_AMOUNT / 2,
      1 + SLOW_ZOOM_AMOUNT,
      1 + SLOW_ZOOM_AMOUNT
    ]);
    expect(insertZoomScale('out', 0)).toBe(1 + SLOW_ZOOM_AMOUNT);
    expect(insertZoomScale('out', 1)).toBe(1);
    expect(insertZoomScale('none', 0.5)).toBe(1);
  });
  it.each(['in', 'out', 'combo'] as const)('is the same in the preview and the file: %s', zoom => {
    for (const p of [0, 0.05, 0.3, 0.5, 0.9, 1])
      expect(evalExpression(insertZoomExpression(zoom, 'PROG'), p)).toBeCloseTo(
        insertZoomScale(zoom, p),
        9
      );
  });
});

describe('combo zoom', () => {
  it('starts and ends close and is 1.0 in the middle', () => {
    expect(comboZoomScale(0)).toBeCloseTo(COMBO_ZOOM_START, 6);
    expect(comboZoomScale(1)).toBeCloseTo(COMBO_ZOOM_START, 6);
    expect(comboZoomScale(0.5)).toBeCloseTo(1, 6);
    expect((comboZoomScale(0.11) - 1) / (COMBO_ZOOM_START - 1)).toBeLessThan(0.05);
  });
  it('is symmetric and monotonic by halves, with no standstill', () => {
    let previous = Infinity;
    for (let i = 0; i <= 500; i++) {
      const p = i / 1000;
      expect(comboZoomScale(p)).toBeCloseTo(comboZoomScale(1 - p), 9);
      expect(comboZoomScale(p)).toBeLessThan(previous);
      previous = comboZoomScale(p);
    }
  });
  it('the FFmpeg expression gives the same numbers', () => {
    const expr = comboZoomExpression('PROG');
    for (const p of [0, 0.05, 0.1, 0.3, 0.5, 0.7, 0.9, 1]) {
      expect(evalExpression(expr, p)).toBeCloseTo(comboZoomScale(p), 9);
    }
  });
});
