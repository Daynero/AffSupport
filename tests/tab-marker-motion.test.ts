import { describe, expect, it } from 'vitest';
import { markerPose } from '../apps/web/src/tools/tab-marker-motion';

const feel = { stretch: 0.4, stretchMax: 96, squash: 0.16, squashOver: 160 };
const from = { mid: 60, width: 100, height: 38 };
const to = { mid: 460, width: 140, height: 38 };
const way = Array.from({ length: 101 }, (_, step) => markerPose(from, to, step / 100, feel));

describe('the marker of the tool tabs on its way', () => {
  it('starts where it stood and ends exactly at its place', () => {
    expect(way[0]).toEqual(from);
    expect(way.at(-1)).toEqual(to);
  });

  it('never runs past its place and never turns back', () => {
    for (let step = 1; step < way.length; step++) {
      expect(way[step]!.mid).toBeGreaterThanOrEqual(way[step - 1]!.mid);
      expect(way[step]!.mid).toBeLessThanOrEqual(to.mid);
    }
  });

  it('is drawn out and flattened by speed, within the limits', () => {
    const widest = Math.max(...way.map(pose => pose.width));
    const lowest = Math.min(...way.map(pose => pose.height));
    expect(widest).toBeGreaterThan(200);
    expect(widest).toBeLessThanOrEqual(140 + 96);
    expect(lowest).toBeCloseTo(38 * 0.84, 1);
  });

  it('barely changes shape between neighbours', () => {
    const near = { ...to, mid: from.mid + 40, width: from.width };
    const middle = markerPose(from, near, 0.25, feel);
    expect(middle.width - from.width).toBeLessThanOrEqual(16.1);
    expect(middle.height).toBeGreaterThan(38 * 0.95);
  });
});
