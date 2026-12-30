import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INSERT_APART_SECONDS,
  INSERT_SHOWN_MAX_MS,
  INSERT_SHOWN_MIN_MS,
  seededRandom,
  type InsertTimingSettings,
  type InsertWord
} from '../packages/shared/src/inserts.js';
import {
  cutInserts,
  insertsByRhythm,
  steadyTiming,
  type InsertsAnswer,
  type InsertsCut
} from '../packages/shared/src/inserts-plan.js';

const FOLDERS = ['Гроші', 'Ліки', 'Місто'];
const clips = FOLDERS.flatMap(folder =>
  Array.from({ length: 8 }, (_, at) => ({
    key: `${folder}/${at}`,
    folder,
    durationMs: 7000 + at * 400
  }))
);

/** Even speech: a word every 400 ms, a sentence every ten of them. */
const talk = (seconds: number): InsertWord[] =>
  Array.from({ length: Math.floor(seconds / 0.4) }, (_, at) => ({
    text: `слово${at}`,
    ...(at % 10 === 9 ? { after: '.' } : {}),
    startMs: at * 400,
    endMs: at * 400 + 340
  }));

type Theme = InsertsAnswer['themes'][number];
const theme = (from: number, to: number, folder: string, kind: Theme['kind'] = 'theme'): Theme => ({
  startMs: from * 1000,
  endMs: to * 1000,
  folder,
  kind
});

const timed = (timing: Partial<InsertTimingSettings>): InsertTimingSettings => ({
  mode: 'fixed',
  everySeconds: 6,
  leadInSeconds: 3,
  ...timing
});

function cut(
  timing: Partial<InsertTimingSettings>,
  {
    themes = [],
    seconds = 120,
    ...change
  }: Partial<InsertsCut> & {
    themes?: Theme[];
    seconds?: number;
  } = {}
) {
  return cutInserts(
    {
      answer: { themes, wish: [], without: [] },
      words: talk(seconds),
      durationMs: seconds * 1000,
      clips,
      timing: timed(timing),
      zoom: 'none',
      at: 1,
      history: [],
      ...change
    },
    [null]
  )[0];
}

type Laid = readonly { startMs: number; endMs: number }[];
const gapsOf = (laid: Laid) =>
  laid.slice(1).map((insert, at) => (insert.startMs - laid[at].startMs) / 1000);

/** Nothing blinks: every insert and every sight of the speaker can be seen. */
function steady(laid: Laid, totalMs: number) {
  laid.forEach(({ startMs, endMs }, at) => {
    expect(endMs - startMs).toBeGreaterThanOrEqual(INSERT_SHOWN_MIN_MS);
    expect(endMs - startMs).toBeLessThanOrEqual(INSERT_SHOWN_MAX_MS);
    const speaker = startMs - (laid[at - 1]?.endMs ?? 0);
    if (speaker > 0) expect(speaker).toBeGreaterThanOrEqual(INSERT_SHOWN_MIN_MS);
  });
  const left = totalMs - (laid.at(-1)?.endMs ?? 0);
  if (left > 0) expect(left).toBeGreaterThanOrEqual(INSERT_SHOWN_MIN_MS);
}

/** A talk, folders and an answer as chance has them. */
function chance(seed: number): Omit<InsertsCut, 'timing'> {
  const random = seededRandom(seed * 31);
  const one = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)];
  let at = random() * 3000;
  const words = Array.from({ length: Math.floor(random() * 220) }, (_, index): InsertWord => {
    const startMs = Math.round(at);
    const endMs = Math.round(at + 60 + random() * 600);
    at = endMs + (random() < 0.03 ? random() * 6000 : random() * 200);
    return { text: `w${index}`, ...(random() < 0.15 ? { after: '.' } : {}), startMs, endMs };
  });
  const durationMs = Math.round(Math.max(500, at + random() * 5000));
  const themes: Theme[] = [];
  for (let from = 0; from < durationMs;) {
    const to = Math.min(durationMs, Math.round(from + 800 + random() * 9000));
    const kind = one(['theme', 'theme', 'near', 'placed'] as const);
    if (random() < 0.6) themes.push({ startMs: from, endMs: to, folder: one(FOLDERS), kind });
    from = to;
  }
  const answer = { themes, wish: [], without: [] };
  return { answer, words, durationMs, clips, zoom: 'combo', at: seed, history: [] };
}

describe('a rhythm of one number', () => {
  it('lays what it laid before there were ranges, to the last byte', () => {
    // The hash of what the code before the ranges laid (af65cf2de), moved once since: a place the
    // words leave free takes the folder that was not on screen for longest, never the one beside
    // it again. It moves only with a change to the layout that is meant to reach the montages
    // people have already made.
    const laid = createHash('sha256');
    // Why a clip is where it is (`match`) says nothing of where it is.
    const place = (key: string, value: unknown) =>
      key === 'match' || key === 'about' ? undefined : value;
    for (let seed = 1; seed <= 60; seed += 1) {
      const random = seededRandom(seed);
      const timing = steadyTiming({
        mode: random() < 0.5 ? 'fixed' : 'full',
        everySeconds: random() * 25,
        leadInSeconds: random() * 8
      });
      laid.update(JSON.stringify(cutInserts({ ...chance(seed), timing }, [null, null]), place));
    }
    expect(laid.digest('hex')).toBe(
      '5d055856f33cdb57dd61dc76aafc78b9e174c9e39aec79019aa3f4cf5a280619'
    );
  });

  it('is what a range with no length is, and is saved as it was', () => {
    for (const mode of ['fixed', 'full'] as const) {
      const one = steadyTiming({ mode, everySeconds: 5, leadInSeconds: 3 });
      expect(one).toEqual({ mode, everySeconds: 5, leadInSeconds: 3 });
      expect(steadyTiming({ ...one, untilSeconds: 5 })).toEqual(one);
    }
  });
});

describe('a range', () => {
  it('comes in order and inside the rules', () => {
    expect(steadyTiming(timed({ everySeconds: 6, untilSeconds: 3 }))).toEqual(
      timed({ everySeconds: 3, untilSeconds: 6 })
    );
    expect(steadyTiming(timed({ everySeconds: 1, untilSeconds: 90 }))).toEqual(
      timed({ everySeconds: 3, untilSeconds: 60 })
    );
    expect(steadyTiming(timed({ mode: 'full', everySeconds: 6, untilSeconds: 12 }))).toEqual(
      timed({ mode: 'full', everySeconds: 6, untilSeconds: 7 })
    );
    // Both past what the mode can do: one number again.
    expect(steadyTiming(timed({ mode: 'full', everySeconds: 9, untilSeconds: 12 }))).toEqual(
      timed({ mode: 'full', everySeconds: 7 })
    );
  });

  it('brings every insert within it, near and far alike', () => {
    for (const [mode, from, to] of [
      ['fixed', 6, 12],
      ['fixed', 10, 20],
      ['full', 3, 6]
    ] as const) {
      const gaps = [1, 2, 3, 4].flatMap(at =>
        gapsOf(cut({ mode, everySeconds: from, untilSeconds: to }, { at, seconds: 300 }))
      );
      // A cut is where a word ends, not at any moment.
      for (const gap of gaps) {
        expect(gap).toBeGreaterThanOrEqual(from - 0.4);
        expect(gap).toBeLessThanOrEqual(to + 0.4);
      }
      const third = (to - from) / 3;
      const near = gaps.filter(gap => gap < from + third).length / gaps.length;
      const far = gaps.filter(gap => gap > to - third).length / gaps.length;
      for (const share of [near, far, 1 - near - far]) {
        expect(share).toBeGreaterThan(0.18);
        expect(share).toBeLessThan(0.52);
      }
    }
  });

  it('shows the speaker too when it is quick: 3–6 s with pauses', () => {
    const laid = cut({ everySeconds: 3, untilSeconds: 6 }, { seconds: 300 });
    const gaps = gapsOf(laid);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(3);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(6.4);
    expect(laid.some((insert, at) => at > 0 && insert.startMs === laid[at - 1].endMs)).toBe(true);
    expect(laid.some((insert, at) => at > 0 && insert.startMs > laid[at - 1].endMs)).toBe(true);
  });

  it('is the same for the same montage and another for another variation', () => {
    const timing = timed({ everySeconds: 6, untilSeconds: 12 });
    const input = { ...chance(7), words: talk(120), durationMs: 120_000, timing };
    const places = (laid: Laid) => laid.map(({ startMs, endMs }) => [startMs, endMs]);
    const [first, second] = cutInserts(input, [null, null]);
    expect(cutInserts(input, [null, null])).toEqual([first, second]);
    expect(places(second)).not.toEqual(places(first));
    // A variation added later is the one that would have been made at once.
    expect(places(cutInserts({ ...input, from: 1 }, [null])[0])).toEqual(places(second));
  });
});

describe('«auto»', () => {
  const auto = (apartSeconds?: number): Partial<InsertTimingSettings> => ({
    mode: 'auto',
    ...(apartSeconds === undefined ? {} : { apartSeconds })
  });

  it('asks for the least time alone, and keeps the numbers of the other modes', () => {
    expect(steadyTiming(timed(auto(DEFAULT_INSERT_APART_SECONDS)))).toEqual(timed(auto()));
    expect(steadyTiming(timed(auto(1)))).toEqual(timed(auto()));
    expect(steadyTiming(timed(auto(8)))).toEqual(timed(auto(8)));
    const range = { everySeconds: 10, untilSeconds: 20 };
    expect(steadyTiming(timed({ ...auto(), ...range }))).toEqual(timed({ ...auto(), ...range }));
  });

  it('lays an insert only where the words name what the folders have', () => {
    const themes = [
      theme(10, 14, 'Гроші'),
      theme(30, 34, 'Ліки', 'near'),
      theme(50, 54, 'Нема такої'),
      theme(110, 114, 'Місто')
    ];
    const laid = cut(auto(), { themes });
    expect(laid.map(({ folder }) => folder)).toEqual(['Гроші', 'Місто']);
    for (const [at, [from, to]] of [
      [10, 14],
      [110, 114]
    ].entries()) {
      expect(laid[at].startMs).toBeLessThan(to * 1000);
      expect(laid[at].endMs).toBeGreaterThan(from * 1000);
    }
    steady(laid, 120_000);
  });

  it('lays none at all with no match, and draws none before the words are matched', () => {
    expect(cut(auto())).toEqual([]);
    expect(cut(auto(), { themes: [theme(0, 120, 'Ліки', 'near')] })).toEqual([]);
    expect(
      insertsByRhythm({
        words: talk(60),
        durationMs: 60_000,
        timing: timed(auto()),
        openMs: 0,
        longestFillMs: INSERT_SHOWN_MAX_MS
      })
    ).toEqual([]);
  });

  it('keeps the least time between two things, and the better match when they are closer', () => {
    // The short one is only touched by an insert, the long one fills it.
    const themes = [theme(20, 21.2, 'Гроші'), theme(26, 32, 'Ліки')];
    expect(cut(auto(3), { themes }).map(({ folder }) => folder)).toEqual(['Гроші', 'Ліки']);
    expect(cut(auto(15), { themes }).map(({ folder }) => folder)).toContain('Ліки');
    expect(cut(auto(15), { themes }).map(({ folder }) => folder)).not.toContain('Гроші');
  });

  it('lets several on one thing follow one another, and counts from the last of them', () => {
    const themes = [theme(20, 34, 'Гроші'), theme(36, 41, 'Ліки'), theme(60, 65, 'Місто')];
    const laid = cut(auto(20), { themes });
    const paired = laid.filter(({ folder }) => folder === 'Гроші');
    expect(paired.length).toBeGreaterThan(1);
    paired.slice(1).forEach((insert, at) => expect(insert.startMs).toBe(paired[at].endMs));
    expect(laid.some(({ folder }) => folder === 'Ліки')).toBe(false);
    const next = laid.find(({ folder }) => folder === 'Місто')!;
    expect(next.startMs - paired.at(-1)!.startMs).toBeGreaterThanOrEqual(20_000);
  });
});

it('nothing blinks in any mode, whatever was said', () => {
  for (let seed = 1; seed <= 120; seed += 1) {
    const random = seededRandom(seed * 7);
    const timing = steadyTiming({
      mode: (['fixed', 'full', 'auto'] as const)[seed % 3],
      everySeconds: random() * 15,
      untilSeconds: random() * 25,
      apartSeconds: random() * 20,
      leadInSeconds: random() * 8
    });
    const input = { ...chance(seed), timing };
    const folderAt = new Map(clips.map(({ key, folder }) => [key, folder]));
    for (const laid of cutInserts(input, [null, null])) {
      steady(laid, input.durationMs);
      if (timing.mode !== 'auto') continue;
      const apartMs = (timing.apartSeconds ?? DEFAULT_INSERT_APART_SECONDS) * 1000;
      laid.slice(1).forEach((insert, at) => {
        const before = laid[at];
        const paired =
          insert.startMs === before.endMs &&
          folderAt.get(insert.clipKey) === folderAt.get(before.clipKey);
        if (!paired) expect(insert.startMs - before.startMs).toBeGreaterThanOrEqual(apartMs);
      });
    }
  }
}, 30_000);
