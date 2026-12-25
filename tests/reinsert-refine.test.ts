import { describe, expect, it } from 'vitest';
import {
  CUT_FRAME_BYTES,
  REFINE_MAX_PAIRS,
  REFINE_MIN_REFS,
  createCutFinder,
  refineSlots,
  refineSlotsSteps,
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

describe('a long video (2026-12-21: the program stood still for minutes)', () => {
  /** A flat frame of one shade: cheap to make, and any two shades are told apart at once. */
  const flat = new Uint8Array(CUT_FRAME_BYTES);
  const shade = (value: number) => flat.fill(value);

  /** The presenter for `main` frames, then an insert of two seconds, five times over. */
  function video(main: number) {
    const insert = 60;
    const segments = Array.from({ length: 10 }, (_, i) => {
      const start = Math.floor(i / 2) * (main + insert) + (i % 2) * main;
      const frames = i % 2 === 0 ? main : insert;
      return { i, start, end: start + frames, frames, tail: false };
    });
    const labels = new Map<number, SegmentLabel>(
      segments.map(s => [s.i, s.i % 2 === 0 ? 'main' : 'insert'])
    );
    // The presenter's shade drifts a little from frame to frame; every insert has its own.
    const frameAt = (n: number) => {
      const at = n % (main + insert);
      return shade(at < main ? 100 + (n % 3) : 200 + Math.floor(n / (main + insert)));
    };
    return { fps: 30, frames: 5 * (main + insert), segments, labels, frameAt };
  }

  it('compares with no more references than the cost allows, and still finds the places', () => {
    // One minute: each presenter shot gives 23 references, 115 in all.
    const input = video(300);
    expect(refineSlots(input).refs).toBe(115);
    // Allowed 50 for the whole video, the model's shots take three fifths of that.
    const result = refineSlots({ ...input, budget: { maxPairs: input.frames * 50, minRefs: 10 } });
    expect(result.refs).toBe(30);
    expect(result.slots).toEqual([
      { start: 300, end: 360 },
      { start: 660, end: 720 },
      { start: 1020, end: 1080 },
      { start: 1380, end: 1440 },
      { start: 1740, end: 1800 }
    ]);
    // However small the allowance, a floor of references stays.
    expect(
      refineSlots({ ...input, budget: { maxPairs: 1, minRefs: 20 } }).refs
    ).toBeLessThanOrEqual(20);
  });

  it('leaves a video of eight minutes as it was, and bounds the longest', () => {
    // Eight minutes at 30 fps with the presenter all the way: 1 080 references, fewer than allowed.
    expect(0.6 * Math.floor(REFINE_MAX_PAIRS / 14_400)).toBeGreaterThan((14_400 * 0.6) / 8);
    // Six hours, the longest video taken: the floor of references, whatever the length.
    expect(Math.max(REFINE_MIN_REFS, Math.floor(REFINE_MAX_PAIRS / 648_000))).toBe(REFINE_MIN_REFS);
  });

  it('in steps gives the same result as at once, and gives way after every frame', () => {
    const input = video(300);
    const whole = refineSlots(input);
    const steps = refineSlotsSteps(input);
    let gaveWay = 0;
    let step = steps.next();
    while (!step.done) {
      gaveWay += 1;
      step = steps.next();
    }
    expect(step.value).toEqual(whole);
    expect(whole.slots).toHaveLength(5);
    expect(gaveWay).toBeGreaterThanOrEqual(input.frames);
  });
});

describe('the shortcuts of the comparison', () => {
  /** A small generator of the same numbers every run. */
  function numbers(seed: number) {
    let s = (seed * 2654435761) >>> 0 || 1;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  /** A video of everything the rules look at, different for every seed. */
  function mixed(seed: number) {
    const next = numbers(seed);
    const whole = (to: number) => Math.floor(next() * to);
    const presenter = picture(1000 + seed);
    /** The presenter in a pose: a patch of the picture is shifted in brightness, plus noise. */
    const pose = (p: number, noise: number, n: number) => {
      const f = Uint8Array.from(presenter);
      for (let i = (p * 389) % 2000; i < f.length; i += 5 + (p % 7))
        f[i] = Math.min(255, f[i] + p * 3);
      if (noise)
        for (let i = n % 3; i < f.length; i += 3) f[i] = Math.min(255, f[i] + whole(noise));
      return f;
    };
    const shots: Shot[] = [];
    const count = 8 + whole(6);
    for (let i = 0; i < count; i++) {
      const what = i === 0 ? 0 : whole(8);
      const length = 12 + whole(40);
      const p = whole(6);
      const noise = [0, 2, 6, 14, 30][whole(5)];
      if (what <= 1) {
        shots.push(shot('main', length, n => pose(p, noise, n)));
      } else if (what === 2) {
        // An insert hides in the middle of a shot the model called the presenter.
        const other = insert(seed * 50 + i);
        shots.push(shot('main', length + 24, n => (n >= 14 && n < 30 ? other : pose(p, noise, n))));
      } else if (what === 3) {
        // An insert that dissolves into the presenter at its end.
        const other = insert(seed * 50 + i);
        const back = pose(p, 0, 0);
        shots.push(
          shot('insert', length + 10, n =>
            n < length ? other : blend(other, back, (n - length + 1) / 11)
          )
        );
      } else if (what === 4) {
        // Nobody labelled it: the presenter, with a flash of something else.
        const other = insert(seed * 50 + i);
        const flashes = whole(4);
        shots.push(shot(null, length, n => (n < flashes ? other : pose(p, noise, n))));
      } else if (what === 5) {
        // Nobody labelled it: an insert, or the presenter in a pose nobody saw.
        const other = insert(seed * 50 + i);
        const mine = whole(2) === 0;
        shots.push(shot(null, length, n => (mine ? pose(p + 9, noise, n) : other)));
      } else if (what === 6) {
        shots.push(shot('card', length, () => insert(seed * 50 + i)));
      } else {
        const other = insert(seed * 50 + i);
        // The presenter shows through for a while inside an insert.
        shots.push(shot('insert', length + 16, n => (n >= 8 && n < 22 ? pose(p, 0, n) : other)));
      }
    }
    return shots;
  }

  it('give the result of comparing everything with everything, on twenty different videos', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const shots = mixed(seed);
      const all = shots.flatMap(s => s.frames);
      let at = 0;
      // Every third video ends with a held tail, the way a catalog video does.
      const tailed = seed % 3 === 0;
      const segments = shots.map((s, i) => {
        const start = at;
        at += s.frames.length;
        const tail = tailed && i === shots.length - 1;
        return { i, start, end: at, frames: s.frames.length, tail };
      });
      const labels = new Map<number, SegmentLabel>();
      shots.forEach((s, i) => {
        if (s.label) labels.set(i, s.label);
      });
      const input = {
        fps: 24,
        frames: all.length,
        segments,
        labels,
        frameAt: (n: number) => all[n]
      };
      const quick = refineSlots(input);
      const slow = refineSlots({ ...input, plain: true });
      expect(quick, `seed ${seed}`).toEqual(slow);
    }
  }, 60_000);
});
