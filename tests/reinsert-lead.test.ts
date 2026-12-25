import { describe, expect, it } from 'vitest';
import { CUT_FRAME_BYTES, keepPresenterLead } from '../packages/shared/src/reinsert/index.js';

/** A tiny seeded random generator: the scenes must be the same on every run. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** A 64×64 picture of soft blobs in the hue of `seed`, seen `zoom` times closer. */
function scene(seed: number, zoom = 1): Uint8Array {
  const next = random(seed);
  const hue = (seed * 0.381966) % 1;
  const tint = (light: number) => {
    const channel = (n: number) => {
      const k = (n + hue * 6) % 6;
      return Math.round(255 * (light - 0.5 * light * Math.max(0, Math.min(k, 4 - k, 1))));
    };
    return [channel(5), channel(3), channel(1)];
  };
  const blobs = Array.from({ length: 14 }, () => ({
    x: next() * 64,
    y: next() * 40,
    r: 4 + next() * 9,
    color: tint(0.35 + next() * 0.65)
  }));
  const base = tint(0.3 + next() * 0.3);
  const frame = new Uint8Array(CUT_FRAME_BYTES);
  for (let y = 0; y < 64; y += 1) {
    for (let x = 0; x < 64; x += 1) {
      const u = (x - 31.5) / zoom + 31.5;
      const v = (y - 31.5) / zoom + 31.5;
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

/** Frame n of a video given as [first frame, picture] pieces. */
function video(pieces: [number, Uint8Array][]) {
  return (n: number) => {
    let picture = pieces[0]![1];
    for (const [from, p] of pieces) if (n >= from) picture = p;
    return picture;
  };
}

const PRESENTER = 1;
const FPS = 60;
const FRAMES = 600;

describe('the presenter before the first insert', () => {
  it('is not a part of the first place: five frames in another scale, then the insert', () => {
    const frameAt = video([
      [0, scene(PRESENTER)],
      [5, scene(40)],
      [183, scene(PRESENTER, 1.2)]
    ]);
    const slots = [
      { start: 0, end: 183 },
      { start: 305, end: 487 }
    ];
    expect(keepPresenterLead(slots, 5, frameAt, FRAMES, FPS)).toEqual([
      { start: 5, end: 183 },
      { start: 305, end: 487 }
    ]);
    expect(slots[0]).toEqual({ start: 0, end: 183 });
  });

  it('is found past the places that touch the first one', () => {
    const frameAt = video([
      [0, scene(PRESENTER)],
      [5, scene(40)],
      [120, scene(41)],
      [240, scene(PRESENTER, 1.15)]
    ]);
    const slots = [
      { start: 0, end: 120 },
      { start: 120, end: 240 }
    ];
    expect(keepPresenterLead(slots, 5, frameAt, FRAMES, FPS)[0]).toEqual({ start: 5, end: 120 });
  });

  it('leaves a piece of another old insert in the place', () => {
    const frameAt = video([
      [0, scene(50)],
      [2, scene(40)],
      [183, scene(PRESENTER)]
    ]);
    const slots = [{ start: 0, end: 183 }];
    expect(keepPresenterLead(slots, 2, frameAt, FRAMES, FPS)).toEqual(slots);
  });

  it('leaves a first shot long enough to have been asked about', () => {
    const frameAt = video([
      [0, scene(PRESENTER)],
      [30, scene(40)],
      [183, scene(PRESENTER)]
    ]);
    const slots = [{ start: 0, end: 183 }];
    expect(keepPresenterLead(slots, 30, frameAt, FRAMES, FPS)).toEqual(slots);
  });

  it('leaves places that do not start the video, a first place of one shot, and no places', () => {
    const frameAt = video([[0, scene(PRESENTER)]]);
    expect(keepPresenterLead([{ start: 40, end: 183 }], 5, frameAt, FRAMES, FPS)).toEqual([
      { start: 40, end: 183 }
    ]);
    expect(keepPresenterLead([{ start: 0, end: 183 }], 183, frameAt, FRAMES, FPS)).toEqual([
      { start: 0, end: 183 }
    ]);
    expect(keepPresenterLead([], 5, frameAt, FRAMES, FPS)).toEqual([]);
  });

  it('leaves a video that is inserts to its end', () => {
    const frameAt = video([
      [0, scene(PRESENTER)],
      [5, scene(40)]
    ]);
    const slots = [{ start: 0, end: FRAMES }];
    expect(keepPresenterLead(slots, 5, frameAt, FRAMES, FPS)).toEqual(slots);
  });
});
