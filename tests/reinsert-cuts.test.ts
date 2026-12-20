import { describe, expect, it } from 'vitest';
import {
  CUT_FRAME_BYTES,
  createCutFinder,
  pickKeyFrames,
  type CutSegment
} from '../packages/shared/src/reinsert/index.js';

const solid = (v: number) => new Uint8Array(CUT_FRAME_BYTES).fill(v);

function run(levels: number[], fps = 30) {
  const finder = createCutFinder(fps);
  for (const v of levels) finder.push(solid(v));
  return finder.finish();
}
const repeat = (v: number, n: number) => Array.from({ length: n }, () => v);

describe('cuts', () => {
  it('finds a hard cut and describes the shots around it', () => {
    const r = run([...repeat(40, 20), ...repeat(200, 30)]);
    expect(r.frames).toBe(50);
    expect(r.cuts).toEqual([20]);
    expect(r.segments.map(s => [s.i, s.start, s.end])).toEqual([
      [0, 0, 20],
      [1, 20, 50]
    ]);
    expect(r.segments[1]).toMatchObject({
      jump: 160,
      motion: 0,
      maxInner: 0,
      frames: 30,
      seconds: 1,
      tail: false
    });
    expect(r.segments[0].jump).toBe(0);
    expect(r.segments[0].span).toBe(0);
  });

  it('does not take the doubled frames of a 30 fps picture in a 60 fps file for cuts', () => {
    // Each picture stands for two frames: the differences alternate 0, 20, 0, 20...
    // (the first and last frames have fewer neighbours to compare with, as in the spike: not looked at here)
    const levels: number[] = [];
    for (let i = 0; i < 40; i++) levels.push(50 + (i % 2) * 20, 50 + (i % 2) * 20);
    const inside = (cuts: number[], length: number) => cuts.filter(n => n > 8 && n < length - 8);
    expect(inside(run(levels, 60).cuts, 80)).toEqual([]);
    // A real cut inside the same rhythm is found, and only it.
    const withCut = [...levels, ...levels.map(v => v + 120)];
    expect(inside(run(withCut, 60).cuts, 160)).toEqual([80]);
  });

  it('does not take a slow change or a small jump for a cut', () => {
    const slow = Array.from({ length: 100 }, (_, i) => i * 2);
    expect(run(slow).cuts).toEqual([]);
    expect(run([...repeat(10, 20), ...repeat(20, 20)]).cuts).toEqual([]);
  });

  it('is the same whether it sees the frames at once or one by one with a reused buffer', () => {
    const levels = [...repeat(10, 15), ...repeat(120, 12), ...repeat(30, 9), ...repeat(250, 20)];
    const finder = createCutFinder(30);
    const buffer = new Uint8Array(CUT_FRAME_BYTES);
    for (const v of levels) {
      buffer.fill(v);
      finder.push(buffer);
    }
    expect(finder.finish().cuts).toEqual([15, 27, 36]);
  });

  it('finds a cut in the last frames of the video', () => {
    expect(run([...repeat(10, 30), ...repeat(250, 3)]).cuts).toEqual([30]);
  });

  it('marks a long still last shot as the tail, and only that', () => {
    const tail = run([...repeat(10, 30), ...repeat(240, 100)], 10);
    expect(tail.segments.map(s => s.tail)).toEqual([false, true]);
    // too short to be a tail
    expect(run([...repeat(10, 30), ...repeat(240, 70)], 10).segments[1].tail).toBe(false);
    // long but moving
    const moving = [...repeat(10, 30), ...Array.from({ length: 100 }, (_, i) => 200 + (i % 2) * 6)];
    expect(run(moving, 10).segments[1].tail).toBe(false);
  });

  it('handles empty and one-frame videos', () => {
    expect(run([]).segments).toEqual([]);
    expect(run([5]).segments).toHaveLength(1);
  });

  it('refuses a frame of the wrong size', () => {
    expect(() => createCutFinder(30).push(new Uint8Array(10))).toThrow();
  });
});

describe('key frames', () => {
  const seg = (i: number, start: number, frames: number, tail = false) =>
    ({ i, start, frames, tail }) satisfies Pick<CutSegment, 'i' | 'start' | 'frames' | 'tail'>;

  it('takes 40 % into each shot of at least 0.4 s and skips the tail', () => {
    const frames = pickKeyFrames(
      [seg(0, 0, 100), seg(1, 100, 11), seg(2, 111, 12), seg(3, 123, 500, true)],
      30
    );
    expect(frames).toEqual([
      { segment: 0, frame: 40 },
      { segment: 2, frame: 111 + 4 }
    ]);
  });

  it('keeps the longest shots, in video order, when there are too many', () => {
    const segments = Array.from({ length: 10 }, (_, i) => seg(i, i * 100, 30 + i));
    const frames = pickKeyFrames(segments, 30, 4);
    expect(frames.map(f => f.segment)).toEqual([6, 7, 8, 9]);
  });
});
