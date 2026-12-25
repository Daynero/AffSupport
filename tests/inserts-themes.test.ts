import { describe, expect, it } from 'vitest';
import {
  folderCovers,
  writtenWord,
  type InsertClip,
  type InsertWord,
  type ThemePool
} from '../packages/shared/src/inserts.js';
import {
  cutInserts,
  insertsAnswerOf,
  speechPhrases,
  type InsertsCut
} from '../packages/shared/src/inserts-plan.js';
import { planRequest, themedClips } from '../apps/web/src/inserts/plan';
import { INITIAL_SETUP, INSERTS_JOB_CLIP_LIMIT } from '../apps/web/src/inserts/job';
import { lookBatches } from '../apps/web/src/inserts/useSights';
import { sectionTitles } from '../apps/web/src/studio/montage/ClipsPanel';
import type { FolderSights } from '../packages/shared/src/clip-looks.js';

const CAPSULES = 'Вставки / Ліки / Капсули';
const PILLS = 'Вставки / Ліки / Таблетки';
const SEA = 'Вставки / Море';
const POOLS: ThemePool[] = [
  { name: CAPSULES, family: 'Вставки / Ліки', inside: 'Вставки' },
  { name: PILLS, family: 'Вставки / Ліки', inside: 'Вставки' },
  { name: SEA, inside: 'Вставки' }
];

const clipsOf = (folder: string, count: number, durationMs = 9000): InsertClip[] =>
  Array.from({ length: count }, (_, at) => ({ key: `${folder}/${at}`, folder, durationMs }));

/** A minute of speech, all of it about one thing. */
const words: InsertWord[] = Array.from({ length: 120 }, (_, at) => ({
  ...writtenWord(at % 8 === 7 ? 'щодня.' : 'капсули')!,
  startMs: 300 + at * 500,
  endMs: 300 + at * 500 + (at % 8 === 7 ? 250 : 430)
}));
const durationMs = 61_000;
const phrases = speechPhrases(words);
const said = (folder: string) => ({
  ...insertsAnswerOf(
    {
      parts: [{ first: 0, last: phrases.length - 1, folder, kind: 'theme' }],
      wish: [],
      without: []
    },
    phrases,
    durationMs
  ),
  pools: POOLS
});
const cut = (folder: string, clips: InsertClip[], change: Partial<InsertsCut> = {}) =>
  cutInserts(
    {
      answer: said(folder),
      words,
      durationMs,
      clips,
      timing: { mode: 'fixed', everySeconds: 6, leadInSeconds: 3 },
      zoom: 'none',
      at: 11,
      history: [],
      ...change
    },
    [null]
  )[0]!;

describe('a theme that has nothing to show', () => {
  it('takes the clips of the closest theme, not of any other', () => {
    const shown = cut(CAPSULES, [...clipsOf(PILLS, 12), ...clipsOf(SEA, 12)]);
    expect(shown.length).toBeGreaterThan(3);
    expect(shown.every(insert => insert.clipKey.startsWith(PILLS))).toBe(true);
  });

  it('counts clips too short to be seen as none', () => {
    const shown = cut(CAPSULES, [
      ...clipsOf(CAPSULES, 6, 900),
      ...clipsOf(PILLS, 12),
      ...clipsOf(SEA, 12)
    ]);
    expect(shown.length).toBeGreaterThan(3);
    expect(shown.every(insert => insert.clipKey.startsWith(PILLS))).toBe(true);
  });

  it('turns to its folder when no theme is close, and never leaves the words bare', () => {
    const elsewhere = 'Міста';
    const shown = cut(CAPSULES, [...clipsOf(SEA, 12), ...clipsOf(elsewhere, 12)]);
    expect(shown.length).toBeGreaterThan(3);
    expect(shown.every(insert => insert.clipKey.startsWith(SEA))).toBe(true);
  });

  it('stays kept out when the themes are not known this time', () => {
    const answer = {
      ...said(SEA),
      without: [{ folder: CAPSULES, startMs: 0, endMs: durationMs }]
    };
    // The folder as a whole now, with the capsules somewhere in it.
    const shown = cut(SEA, [...clipsOf('Вставки', 12), ...clipsOf('Міста', 12)], { answer });
    expect(shown.length).toBeGreaterThan(3);
    expect(shown.every(insert => insert.clipKey.startsWith('Міста'))).toBe(true);
    // With nothing else to show, the video is not left without inserts.
    expect(cut(SEA, clipsOf('Вставки', 12), { answer }).length).toBeGreaterThan(3);
    // A theme that only lost its clips keeps nothing else out.
    const emptied = cut(SEA, [...clipsOf(PILLS, 12), ...clipsOf(SEA, 12)], { answer });
    expect(emptied.every(insert => insert.clipKey.startsWith(SEA))).toBe(true);
  });

  it('shows a fresh clip of a close theme before one of its own again', () => {
    const shown = cut(CAPSULES, [
      ...clipsOf(CAPSULES, 2),
      ...clipsOf(PILLS, 12),
      ...clipsOf(SEA, 12)
    ]);
    const keys = shown.map(insert => insert.clipKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.filter(key => key.startsWith(CAPSULES))).toHaveLength(2);
    expect(keys.some(key => key.startsWith(SEA))).toBe(false);
  });
});

describe('the clips that were read, in their themes', () => {
  const clips = ['a', 'b', 'c', 'd'].map(key => ({
    key,
    contentId: key,
    name: `${key}.mp4`,
    folder: 'Вставки',
    durationMs: 5000,
    width: null,
    height: null
  }));
  const folders = [{ id: 'f', name: 'Вставки' }];
  const sights: FolderSights = {
    id: 'f',
    auto: true,
    autoNew: false,
    autoLeft: 9,
    editable: true,
    themes: [
      { id: 't1', name: 'Капсули', family: 'Ліки', about: 'capsules' },
      { id: 't2', name: 'Море', family: 'Море', about: 'waves' }
    ],
    clips: ['t1', 't1', 't2', null].map((theme, at) => ({
      materialId: clips[at]!.key,
      contentId: clips[at]!.key,
      state: theme ? ('seen' as const) : ('waiting' as const),
      theme,
      sorted: theme !== null
    }))
  };

  it('stay as they are until there is a theme', () => {
    const found = themedClips({ clips, folders }, null);
    expect(found.clips).toBe(clips);
    expect(found.pools).toBeNull();
  });

  it('are what the plan is asked about, with what the person said of the folder', () => {
    const found = themedClips({ clips, folders }, new Map([['f', sights]]));
    expect(found.clips.map(clip => clip.folder)).toEqual([
      'Вставки / Ліки / Капсули',
      'Вставки / Ліки / Капсули',
      'Вставки / Море',
      'Вставки / Інше'
    ]);
    const setup = {
      ...INITIAL_SETUP,
      folders: [
        {
          id: 'f',
          name: 'Вставки',
          capped: false,
          groups: [{ id: 'f', path: ['Вставки'], clips: 4, off: false, description: 'для жінок' }]
        }
      ]
    };
    const request = planRequest({
      setup,
      folders: found.folders,
      clips: found.clips,
      phrases,
      language: 'uk'
    });
    expect(request.folders.map(folder => folder.description)).toContain('для жінок. capsules');
    expect(request.folders.every(folder => folderCovers('Вставки', folder.name))).toBe(true);
  });

  it('are asked about in the same few whatever order they were read in', () => {
    const many: FolderSights = {
      ...sights,
      clips: Array.from({ length: 20 }, (_, at) => ({
        materialId: `m${at}`,
        contentId: `c${String(at % 19).padStart(2, '0')}`,
        state: 'waiting' as const,
        theme: null,
        sorted: false
      }))
    };
    const batches = lookBatches([many]);
    expect(batches.map(({ contentIds, price }) => [contentIds.length, price])).toEqual([
      [9, 3],
      [9, 3],
      [1, 1]
    ]);
    expect(lookBatches([{ ...many, clips: [...many.clips].reverse() }])).toEqual(batches);
    // A file of two folders is looked at, and paid for, once.
    expect(lookBatches([many, { ...many, id: 'g' }])).toEqual(batches);
  });

  it('are named in their tab without the folder all of them are in', () => {
    expect(sectionTitles([CAPSULES, PILLS])).toEqual(['Капсули', 'Таблетки']);
    expect(sectionTitles([CAPSULES, SEA])).toEqual(['Ліки / Капсули', 'Море']);
    expect(sectionTitles(['Вставки'])).toEqual(['Вставки']);
    expect(sectionTitles([])).toEqual([]);
  });
});

describe('a library of a thousand clips', () => {
  it('is laid in a moment', () => {
    const clips = Array.from({ length: INSERTS_JOB_CLIP_LIMIT }, (_, at) => ({
      key: `clip ${at}`,
      folder: `Вставки / Тема ${at % 60}`,
      durationMs: 4000 + (at % 9) * 700
    }));
    expect(clips.length).toBeGreaterThanOrEqual(1000);
    const started = performance.now();
    const docs = cutInserts(
      {
        answer: { ...said('Вставки / Тема 7'), pools: [] },
        words,
        durationMs,
        clips,
        timing: { mode: 'full', everySeconds: 5, leadInSeconds: 0 },
        zoom: 'none',
        at: 3,
        history: []
      },
      Array.from({ length: 10 }, () => null)
    );
    expect(docs).toHaveLength(10);
    // Far above what it takes, for a busy machine: it guards against a square of the clips.
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
