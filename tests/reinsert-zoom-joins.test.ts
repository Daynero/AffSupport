import { describe, expect, it } from 'vitest';
import {
  CUT_FRAME_BYTES,
  joinZoomJumps,
  zoomMatch,
  isZoomJump
} from '../packages/shared/src/reinsert/index.js';

/** A tiny seeded random generator: the scenes must be the same on every run. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** A colour of the family of `seed`: every scene has its own hue, as real clips mostly do. */
function tint(seed: number, shift: number, light: number): number[] {
  const hue = (((seed * 0.381966 + shift) % 1) + 1) % 1;
  const channel = (n: number) => {
    const k = (n + hue * 6) % 6;
    return Math.round(255 * (light - 0.5 * light * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return [channel(5), channel(3), channel(1)];
}

/**
 * A 64×64 picture made of soft coloured blobs, seen `zoom` times closer and moved by (dx, dy)
 * pixels. The same seed is the same scene; another seed is another scene.
 */
function scene(seed: number, zoom = 1, dx = 0, dy = 0): Uint8Array {
  const next = random(seed);
  const blobs = Array.from({ length: 14 }, () => ({
    x: next() * 64,
    y: next() * 40,
    r: 4 + next() * 9,
    color: tint(seed, next() * 0.16 - 0.08, 0.35 + next() * 0.65)
  }));
  const base = tint(seed, 0, 0.3 + next() * 0.3);
  const frame = new Uint8Array(CUT_FRAME_BYTES);
  for (let y = 0; y < 64; y += 1) {
    for (let x = 0; x < 64; x += 1) {
      const u = (x - 31.5) / zoom + 31.5 + dx;
      const v = (y - 31.5) / zoom + 31.5 + dy;
      const px = [...base];
      for (const b of blobs) {
        const w = Math.exp(-((u - b.x) ** 2 + (v - b.y) ** 2) / (2 * (b.r / 3) ** 2));
        for (let c = 0; c < 3; c += 1) px[c] = px[c]! * (1 - w) + b.color[c]! * w;
      }
      for (let c = 0; c < 3; c += 1) frame[(y * 64 + x) * 3 + c] = Math.round(px[c]!);
    }
  }
  return frame;
}

/** A two-colour checkerboard seen `zoom` times closer: hard edges, the same colours at any zoom. */
function checks(zoom: number): Uint8Array {
  const frame = new Uint8Array(CUT_FRAME_BYTES);
  for (let y = 0; y < 64; y += 1) {
    for (let x = 0; x < 64; x += 1) {
      const u = Math.floor(((x - 31.5) / zoom + 31.5) / 11);
      const v = Math.floor(((y - 31.5) / zoom + 31.5) / 11);
      frame.set((u + v) % 2 === 0 ? [230, 200, 40] : [30, 60, 120], (y * 64 + x) * 3);
    }
  }
  return frame;
}

describe('zoom match', () => {
  it('sees a 1.15× zoom of the same scene', () => {
    const match = zoomMatch(scene(1), scene(1, 1.15));
    expect(isZoomJump(match)).toBe(true);
    expect(match.zoom).toBeGreaterThan(1.1);
  });

  it('sees a 1.3× zoom in either direction', () => {
    expect(isZoomJump(zoomMatch(scene(2), scene(2, 1.3)))).toBe(true);
    expect(isZoomJump(zoomMatch(scene(2, 1.3), scene(2)))).toBe(true);
  });

  it('sees a shifted scene', () => {
    expect(isZoomJump(zoomMatch(scene(3), scene(3, 1, 2, -2)))).toBe(true);
  });

  it('does not take another scene for the same one', () => {
    for (let seed = 10; seed < 16; seed += 1)
      expect(isZoomJump(zoomMatch(scene(seed), scene(seed + 100, 1.2)))).toBe(false);
  });
});

describe('joining zoom jumps', () => {
  /** Frame n of a video built from pieces of [scene seed, zoom] of 60 frames each. */
  function video(pieces: [number, number][], length = 60) {
    const cache = new Map<string, Uint8Array>();
    return (n: number) => {
      const [seed, zoom] = pieces[Math.min(pieces.length - 1, Math.floor(n / length))]!;
      const key = `${seed}:${zoom}`;
      if (!cache.has(key)) cache.set(key, scene(seed, zoom));
      return cache.get(key)!;
    };
  }

  it('turns a chain of five pieces into one place', () => {
    const frameAt = video([
      [1, 1],
      [1, 1.15],
      [1, 1.3],
      [1, 1.15],
      [1, 1]
    ]);
    const slots = [0, 1, 2, 3, 4].map(i => ({ start: i * 60, end: i * 60 + 60 }));
    const joined = joinZoomJumps(slots, frameAt, 60);
    expect(joined.slots).toEqual([{ start: 0, end: 300 }]);
    expect(joined.from).toEqual([[0, 1, 2, 3, 4]]);
    expect(joined.joins).toHaveLength(4);
  });

  it('keeps different scenes apart and joins only the zoom between them', () => {
    const frameAt = video([
      [1, 1],
      [1, 1.2],
      [2, 1],
      [2, 1.3]
    ]);
    const slots = [0, 1, 2, 3].map(i => ({ start: i * 60, end: i * 60 + 60 }));
    expect(joinZoomJumps(slots, frameAt, 60).slots).toEqual([
      { start: 0, end: 120 },
      { start: 120, end: 240 }
    ]);
  });

  it('does not join places that do not touch', () => {
    const frameAt = video([
      [1, 1],
      [1, 1.2],
      [1, 1.3]
    ]);
    const slots = [
      { start: 0, end: 60 },
      { start: 61, end: 120 }
    ];
    expect(joinZoomJumps(slots, frameAt, 60).slots).toEqual(slots);
  });

  it('does not join when another clip hides right after the seam', () => {
    // Frames 60..69 are the same scene zoomed, then another scene starts inside the second place.
    const frameAt = (n: number) => (n < 70 ? scene(1, n < 60 ? 1 : 1.2) : scene(9));
    const slots = [
      { start: 0, end: 60 },
      { start: 60, end: 200 }
    ];
    expect(joinZoomJumps(slots, frameAt, 60).slots).toEqual(slots);
  });

  it('joins across a seam when the picture moves fast right after it', () => {
    // Frame 80 is the same scene a little further on: a step worth a look, but no other clip.
    const frameAt = video([
      [2, 1],
      [2, 1.2],
      [2, 1.6]
    ]);
    const slots = [
      { start: 0, end: 60 },
      { start: 60, end: 200 }
    ];
    const joined = joinZoomJumps(slots, n => frameAt(n < 80 ? n : 120), 60);
    expect(joined.slots).toEqual([{ start: 0, end: 200 }]);
    expect(joined.kept).toEqual([]);
  });

  it('joins across a seam when the next zoom jump comes within a second of it', () => {
    // A sharp pattern: at each jump the pixels change too much to pass for motion, so only the
    // search over zooms can tell that frame 80 is still the same clip.
    const near = checks(1);
    const closer = checks(1.2);
    const closest = checks(1.5);
    const frameAt = (n: number) => (n < 60 ? near : n < 80 ? closer : closest);
    const slots = [
      { start: 0, end: 60 },
      { start: 60, end: 200 }
    ];
    const joined = joinZoomJumps(slots, frameAt, 60);
    expect(joined.slots).toEqual([{ start: 0, end: 200 }]);
    expect(joined.joins.map(join => join.at)).toEqual([60]);
  });

  it('leaves a single place and an empty list alone', () => {
    expect(joinZoomJumps([], () => scene(1), 30).slots).toEqual([]);
    expect(joinZoomJumps([{ start: 3, end: 9 }], () => scene(1), 30).slots).toEqual([
      { start: 3, end: 9 }
    ]);
  });
});
