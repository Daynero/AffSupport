import { describe, expect, it } from 'vitest';
import {
  pickInsertClips,
  type InsertClip,
  type InsertPlace,
  type InsertTimingSettings
} from '../packages/shared/src/inserts.js';
import {
  cutInserts,
  insertsByRhythm,
  steadyTiming,
  type InsertsCut
} from '../packages/shared/src/inserts-plan.js';
import { fixedPlaces, type FoundInserts } from '../packages/shared/src/reinsert/index.js';

const found = (slots: [number, number][], fps = 30): FoundInserts => ({
  version: 2,
  grid: { fps, frames: 3000, width: 1080, height: 1920 },
  slots: slots.map(([start, end]) => ({ start, end })),
  captions: null,
  carry: 'none',
  doubtful: []
});

describe('fixed places', () => {
  it('turns frames into the milliseconds a render lands on', () => {
    expect(fixedPlaces(found([[30, 120]]), 7000)).toEqual([{ startMs: 1000, endMs: 4000 }]);
    // 29.97 fps: the start is rounded down, as the render does.
    expect(fixedPlaces(found([[30, 90]], 30000 / 1001), 7000)).toEqual([
      { startMs: 1001, endMs: 3003 }
    ]);
  });

  it('leaves out a flash shorter than 300 ms', () => {
    expect(
      fixedPlaces(
        found([
          [0, 8],
          [30, 60]
        ]),
        7000
      )
    ).toEqual([{ startMs: 1000, endMs: 2000 }]);
  });

  it('cuts a long place into the fewest equal pieces on frame boundaries', () => {
    const places = fixedPlaces(found([[0, 450]]), 7000); // 15 s
    expect(places).toEqual([
      { startMs: 0, endMs: 5000 },
      { startMs: 5000, endMs: 10000 },
      { startMs: 10000, endMs: 15000 }
    ]);
  });

  it('never makes a piece shorter than a second', () => {
    // 2.4 s with clips of 0.8 s at most: two pieces of 1.2 s, not three of 0.8 s.
    const places = fixedPlaces(found([[0, 72]]), 800);
    expect(places.map(p => p.endMs - p.startMs)).toEqual([1200, 1200]);
  });

  it('keeps the whole place when the clips are not known', () => {
    expect(fixedPlaces(found([[0, 900]]), 0)).toHaveLength(1);
  });

  it('keeps each place whole when the pieces would touch', () => {
    const places = fixedPlaces(
      found([
        [0, 450],
        [600, 660]
      ]),
      7000
    );
    for (let i = 1; i < places.length; i += 1)
      expect(places[i].startMs).toBeGreaterThanOrEqual(places[i - 1].endMs);
  });
});

const clip = (key: string, durationMs: number, folder = 'A'): InsertClip => ({
  key,
  folder,
  durationMs
});
const place = (index: number, startMs: number, endMs: number): InsertPlace => ({
  index,
  startMs,
  endMs,
  folder: 'A',
  kind: 'fill'
});
const OPTIONS = { seed: 1, zoom: 'none' as const, history: [], now: 1 };

describe('keepLength', () => {
  it('makes the insert exactly as long as the place', () => {
    const { placements } = pickInsertClips([place(0, 1000, 3700)], [clip('a', 9000)], {
      ...OPTIONS,
      keepLength: true
    });
    expect(placements[0]).toMatchObject({ startMs: 1000, endMs: 3700, loop: false });
  });

  it('prefers a clip that covers the place', () => {
    const { placements } = pickInsertClips(
      [place(0, 0, 4000)],
      [clip('short', 2500), clip('long', 5000)],
      { ...OPTIONS, keepLength: true }
    );
    expect(placements[0].clipKey).toBe('long');
    expect(placements[0].clipOffsetMs + 4000).toBeLessThanOrEqual(5000);
  });

  it('takes the longest clip when none covers, and still fills the place', () => {
    const { placements } = pickInsertClips(
      [place(0, 0, 6000)],
      [clip('a', 2000), clip('b', 3500), clip('c', 3000)],
      { ...OPTIONS, keepLength: true }
    );
    expect(placements[0]).toMatchObject({ clipKey: 'b', startMs: 0, endMs: 6000, loop: false });
  });

  it('does not change a pick without the flag', () => {
    const { placements } = pickInsertClips([place(0, 0, 6000)], [clip('a', 2000)], OPTIONS);
    expect(placements[0]).toMatchObject({ endMs: 2000 });
  });
});

const TIMING: InsertTimingSettings = steadyTiming(null);
const CUT: InsertsCut = {
  answer: { themes: [], wish: [], without: [] },
  words: [],
  durationMs: 60000,
  clips: [clip('a1', 5000, 'A'), clip('b1', 5000, 'B')],
  timing: TIMING,
  zoom: 'none',
  at: 1000,
  history: []
};

describe('cutInserts on fixed places', () => {
  const fixed = [
    { startMs: 1000, endMs: 4000 },
    { startMs: 9000, endMs: 12500 }
  ];

  it('stands exactly on the places, in every variation', () => {
    const made = cutInserts({ ...CUT, fixed }, [null, null]);
    for (const variation of made)
      expect(variation.map(p => [p.startMs, p.endMs])).toEqual([
        [1000, 4000],
        [9000, 12500]
      ]);
  });

  it('takes the folders of the theme said most under the place', () => {
    const made = cutInserts(
      {
        ...CUT,
        fixed,
        answer: {
          themes: [
            { startMs: 0, endMs: 3000, folder: 'A', kind: 'theme' },
            { startMs: 3000, endMs: 4000, folder: 'B', kind: 'theme' },
            { startMs: 8000, endMs: 13000, folder: 'B', kind: 'placed' }
          ],
          wish: [],
          without: []
        }
      },
      [null]
    );
    expect(made[0].map(p => p.folder)).toEqual(['A', 'B']);
  });

  it('keeps a place when no folder has a clip as long', () => {
    const made = cutInserts({ ...CUT, fixed: [{ startMs: 0, endMs: 20000 }] }, [null]);
    expect(made[0]).toHaveLength(1);
    expect(made[0][0].endMs).toBe(20000);
  });

  it('insertsByRhythm hands the fixed places back', () => {
    const laid = insertsByRhythm({
      words: [],
      durationMs: 60000,
      timing: TIMING,
      openMs: 0,
      longestFillMs: 5000,
      fixed
    });
    expect(laid.map(l => [l.startMs, l.endMs])).toEqual([
      [1000, 4000],
      [9000, 12500]
    ]);
  });
});
