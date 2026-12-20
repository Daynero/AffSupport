import { describe, expect, it } from 'vitest';
import {
  CUT_FRAME_BYTES,
  createCutFinder,
  refineSlots,
  type SegmentLabel
} from '../packages/shared/src/reinsert/index.js';

/** A deterministic picture: every id gives a different random-looking frame. */
function picture(id: number): Uint8Array {
  const out = new Uint8Array(CUT_FRAME_BYTES);
  let s = (id + 1) * 2654435761;
  for (let i = 0; i < out.length; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    out[i] = (s >>> 16) & 255;
  }
  return out;
}
const MAIN = picture(0);

/** The presenter, with a little noise that changes from frame to frame. */
function main(n: number): Uint8Array {
  const f = Uint8Array.from(MAIN);
  for (let i = n % 7; i < f.length; i += 7) f[i] = Math.min(255, f[i] + 1);
  return f;
}
const insert = (id: number) => picture(id);
const blend = (a: Uint8Array, b: Uint8Array, t: number) =>
  a.map((v, i) => Math.round(v * (1 - t) + b[i] * t));

type Shot = { label: SegmentLabel | null; frames: Uint8Array[] };
const shot = (label: Shot['label'], length: number, make: (i: number) => Uint8Array): Shot => ({
  label,
  frames: Array.from({ length }, (_, i) => make(i))
});

function analyse(shots: Shot[], fps: number) {
  const all = shots.flatMap(s => s.frames);
  const finder = createCutFinder(fps);
  for (const f of all) finder.push(f);
  const cut = finder.finish();
  // Every shot must come out as one segment: the test video is built that way.
  expect(cut.segments).toHaveLength(shots.length);
  const labels = new Map<number, SegmentLabel>();
  shots.forEach((s, i) => s.label && labels.set(i, s.label));
  return refineSlots({
    fps,
    frames: all.length,
    segments: cut.segments,
    labels,
    frameAt: n => all[n]
  });
}

describe('refineSlots', () => {
  it('finds the inserts between shots of the presenter, to the frame', () => {
    const r = analyse(
      [
        shot('main', 60, main),
        shot('insert', 40, () => insert(1)),
        shot('main', 60, i => main(60 + i)),
        shot('insert', 30, () => insert(2)),
        shot('main', 40, i => main(200 + i))
      ],
      30
    );
    expect(r.slots).toEqual([
      { start: 60, end: 100 },
      { start: 160, end: 190 }
    ]);
  });

  it('splits an insert run at a hard cut when both parts last a second, and not when one is short', () => {
    const base = (second: number) => [
      shot('main', 60, main),
      shot('insert', 40, () => insert(1)),
      shot('insert', second, () => insert(2)),
      shot('main', 60, i => main(100 + i))
    ];
    expect(analyse(base(40), 30).slots).toEqual([
      { start: 60, end: 100 },
      { start: 100, end: 140 }
    ]);
    expect(analyse(base(20), 30).slots).toEqual([{ start: 60, end: 120 }]);
  });

  it('drops an insert shorter than 0.3 s', () => {
    const r = analyse(
      [
        shot('main', 60, main),
        shot('insert', 8, () => insert(1)),
        shot('main', 60, i => main(60 + i))
      ],
      30
    );
    expect(r.slots).toEqual([]);
    const keeps = analyse(
      [
        shot('main', 60, main),
        shot('insert', 9, () => insert(1)),
        shot('main', 60, i => main(60 + i))
      ],
      30
    );
    expect(keeps.slots).toEqual([{ start: 60, end: 69 }]);
  });

  it('ends a place where a dissolve back to the presenter ends, not at the shot edge', () => {
    // The insert shot holds the dissolve and the presenter after it; the model called it an insert.
    const q = insert(1);
    const r = analyse(
      [
        shot('main', 60, main),
        {
          label: 'insert',
          frames: [
            ...Array.from({ length: 40 }, () => q),
            ...Array.from({ length: 11 }, (_, i) => blend(q, main(i), (i + 1) / 12)),
            ...Array.from({ length: 40 }, (_, i) => main(i))
          ]
        }
      ],
      30
    );
    // 40 insert frames and 11 blended ones: the picture is the presenter again from frame 60 + 51.
    expect(r.slots).toEqual([{ start: 60, end: 111 }]);
  });

  it('grows a place back over a dissolve that starts inside a main shot, by the frame that still looks like the presenter', () => {
    const q = insert(1);
    // Presenter for 200 frames, then a 12-frame dissolve into the insert, the insert for 10 frames, then a hard cut.
    const all = [
      ...Array.from({ length: 200 }, (_, i) => main(i)),
      ...Array.from({ length: 12 }, (_, i) => blend(main(200 + i), q, (i + 1) / 12)),
      ...Array.from({ length: 10 }, () => q),
      ...Array.from({ length: 50 }, (_, i) => main(300 + i))
    ];
    const finder = createCutFinder(30);
    for (const f of all) finder.push(f);
    const cut = finder.finish();
    expect(cut.segments).toHaveLength(2);
    const labels = new Map<number, SegmentLabel>([
      [0, 'main'],
      [1, 'main']
    ]);
    const r = refineSlots({
      fps: 30,
      frames: all.length,
      segments: cut.segments,
      labels,
      frameAt: n => all[n]
    });
    // Frame 200 is 1/12 of the way: a little off the presenter (inside the margin the edge grows over).
    // The picture has left the presenter for good from frame 201.
    expect(r.slots).toEqual([{ start: 200, end: 222 }]);
  });

  it('does not touch a card or a tail, and never counts them as the presenter', () => {
    const shots = [
      shot('main', 60, main),
      shot('insert', 40, () => insert(1)),
      shot('main', 60, i => main(60 + i)),
      shot('card', 40, () => insert(9))
    ];
    expect(analyse(shots, 30).slots).toEqual([{ start: 60, end: 100 }]);
    // A long still last shot is a tail by itself, even if a model never saw it.
    const finder = createCutFinder(10);
    const all = [
      ...Array.from({ length: 60 }, (_, i) => main(i)),
      ...Array.from({ length: 30 }, () => insert(1)),
      ...Array.from({ length: 100 }, () => insert(5))
    ];
    for (const f of all) finder.push(f);
    const cut = finder.finish();
    expect(cut.segments.at(-1)?.tail).toBe(true);
    const r = refineSlots({
      fps: 10,
      frames: all.length,
      segments: cut.segments,
      labels: new Map<number, SegmentLabel>([
        [0, 'main'],
        [1, 'insert']
      ]),
      frameAt: n => all[n]
    });
    expect(r.slots).toEqual([{ start: 60, end: 90 }]);
  });

  it('finds an insert hiding inside a shot the model called the presenter', () => {
    // A cut the first pass missed: the shot is labelled main, but frames 250..279 are something else.
    const all = [
      ...Array.from({ length: 250 }, (_, i) => main(i)),
      ...Array.from({ length: 30 }, () => insert(3)),
      ...Array.from({ length: 20 }, (_, i) => main(300 + i))
    ];
    const segments = [{ i: 0, start: 0, end: all.length, frames: all.length, tail: false }];
    const r = refineSlots({
      fps: 30,
      frames: all.length,
      segments,
      labels: new Map<number, SegmentLabel>([[0, 'main']]),
      frameAt: n => all[n]
    });
    expect(r.slots).toEqual([{ start: 250, end: 280 }]);
  });

  it('learns a pose of the presenter it was not shown', () => {
    // The model's only "main" shot shows the presenter in one pose; a later shot, unlabelled, shows another.
    const pose2 = (i: number) =>
      blend(MAIN, picture(7), 0.02).map((v, k) => (k % 11 === i % 11 ? Math.min(255, v + 1) : v));
    const shots = [
      shot('main', 60, main),
      shot('insert', 40, () => insert(1)),
      shot(null, 60, pose2)
    ];
    expect(analyse(shots, 30).slots).toEqual([{ start: 60, end: 100 }]);
  });

  it('answers nothing for no frames', () => {
    expect(
      refineSlots({
        fps: 30,
        frames: 0,
        segments: [],
        labels: new Map(),
        frameAt: () => new Uint8Array(0)
      }).slots
    ).toEqual([]);
  });
});
