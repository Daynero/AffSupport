/** @vitest-environment jsdom */
/**
 * The run that looks at the clips a space gives its team (100): what it asks, what it pays, and how
 * it ends; and the store the screens read the space from.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({
  work: [] as { id: string; contents: string[] }[],
  asked: [] as { price: number; body: { folderId: string; contentIds: string[] } }[],
  words: [] as string[],
  /** Whose run it is, as the server answers. */
  owner: null as string | null,
  fail: null as null | ((price: number) => unknown),
  gate: null as null | Promise<void>,
  refreshed: 0,
  reviews: 0
}));

vi.mock('../apps/web/src/api/team-inserts', () => ({
  readGivenInserts: vi.fn(async () => null),
  readCrew: vi.fn(async () => null),
  readInsertsReview: vi.fn(async () => {
    server.reviews += 1;
    return null;
  }),
  readInsertsWork: vi.fn(async () => server.work),
  refreshInserts: vi.fn(async () => {
    server.refreshed += 1;
  }),
  holdInserts: vi.fn(async (_team: string, job: string, state: string) => {
    server.words.push(state);
    return { job: server.owner ?? job };
  })
}));
vi.mock('../apps/web/src/api/clip-looks', () => ({
  sortClips: vi.fn(async () => ({ state: 'done', sorted: 1, themes: 1 }))
}));
vi.mock('../apps/web/src/credits/store', () => ({ refreshCredits: vi.fn(async () => undefined) }));
vi.mock('../apps/web/src/studio/diagnostics', () => ({ studioAttempt: () => () => undefined }));
vi.mock('../apps/web/src/studio/ai/paidStep', async original => ({
  ...(await original<object>()),
  askPaid: vi.fn(async (job: (typeof server.asked)[number]) => {
    server.asked.push(job);
    await server.gate;
    const failure = server.fail?.(job.price);
    if (failure) throw failure;
    return { price: job.price, reused: false };
  })
}));

import {
  clipsOf,
  insertBatches,
  priceOf,
  startInserts,
  stopInserts,
  useInsertsRun,
  withinCells
} from '../apps/web/src/team/inserts/insertsRun';
import { createSpaceStore } from '../apps/web/src/team/inserts/spaceStore';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';

const ids = (name: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${name}-${index}`);
const refusal = (code: string, details = {}) => Object.assign(new Error(code), { code, details });

beforeEach(() => {
  Object.assign(server, {
    work: [
      { id: 'cats', contents: ids('cat', 12) },
      { id: 'dogs', contents: ids('dog', 9) }
    ],
    asked: [],
    words: [],
    owner: null,
    fail: null,
    gate: null,
    refreshed: 0,
    reviews: 0
  });
});

describe('the batches', () => {
  it('are the month’s first, and paid for past it', () => {
    const batches = insertBatches(server.work, 14);
    expect(batches.map(({ contentIds, price }) => [contentIds.length, price > 0])).toEqual([
      [9, false],
      [3, false],
      [9, true]
    ]);
    expect(priceOf(insertBatches(server.work, 21))).toBe(0);
    expect(clipsOf(withinCells(batches, 0))).toBe(12);
    expect(clipsOf(withinCells(batches, 100))).toBe(21);
  });

  it('have a file that lies in two of the folders once', () => {
    const work = [
      { id: 'one', contents: ['same', 'a'] },
      { id: 'two', contents: ['same'] }
    ];
    expect(clipsOf(insertBatches(work, 0))).toBe(2);
  });
});

describe('a run', () => {
  it('within the month takes no чарунки, and gives the team what is ready', async () => {
    await startInserts('team-a', { left: 100 });
    expect(server.asked.map(({ price }) => price)).toEqual([0, 0, 0]);
    expect(server.words).toEqual(['start', 'stop']);
    expect([server.refreshed, server.reviews]).toEqual([1, 1]);
  });

  it('never pays for what no price was shown of', async () => {
    await startInserts('team-a', { left: 12 });
    expect(server.asked.map(({ body }) => body.folderId)).toEqual(['cats', 'cats']);
    expect(server.words.at(-1)).toBe('stop');
  });

  it('pays for the clips of the press alone, and leaves the rest for tomorrow', async () => {
    const [first] = insertBatches(server.work, 0);
    await startInserts('team-a', { left: 0 }, { cells: first!.price, of: new Set(ids('cat', 12)) });
    expect(server.asked.map(({ body }) => body.contentIds)).toEqual([ids('cat', 9)]);
    expect(server.words.at(-1)).toBe('later');
  });

  it('waits for another day again when this one has nothing for it', async () => {
    await startInserts('team-a', { left: 0 }, { cells: 0 });
    expect(server.asked).toEqual([]);
    expect(server.words).toEqual(['start', 'later']);
  });

  it('goes on tomorrow when the чарунки ran out on the way', async () => {
    server.fail = () => refusal('INSUFFICIENT_CREDITS');
    const { result } = renderHook(() => useInsertsRun('team-a'));
    await act(() => startInserts('team-a', { left: 0 }, { cells: 100 }));
    expect(server.words.at(-1)).toBe('later');
    expect(result.current).toEqual({ run: null, error: null });
  });

  it('passes one batch by, stops at a limit, and says why', async () => {
    let first = true;
    server.fail = () => {
      if (!first) return null;
      first = false;
      return refusal('MODEL_UNAVAILABLE');
    };
    const { result } = renderHook(() => useInsertsRun('team-a'));
    await act(() => startInserts('team-a', { left: 100 }));
    expect(server.asked).toHaveLength(3);
    expect(result.current.error?.copy).toBe('aiUnavailableRetry');
    expect(server.refreshed).toBe(1);
  });

  it('that somebody else has already asks for nothing and does not end theirs', async () => {
    server.owner = 'job-of-another';
    await startInserts('team-a', { left: 100 });
    expect(server.asked).toEqual([]);
    expect(server.words).toEqual(['start']);
    expect(server.refreshed).toBe(0);
  });

  it('is one a space, tells how far it is, and gives what is done when it is stopped', async () => {
    let open = () => undefined as void;
    server.gate = new Promise(resolve => (open = resolve));
    const { result } = renderHook(() => useInsertsRun('team-a'));
    let run!: Promise<void>;
    act(() => void (run = startInserts('team-a', { left: 100 })));
    await waitFor(() => expect(result.current.run).toEqual({ done: 0, total: 21, sorting: false }));
    await startInserts('team-a', { left: 100 });
    expect(server.words).toEqual(['start']);
    await stopInserts('team-a');
    await act(async () => {
      open();
      await run;
    });
    expect(server.words).toEqual(['start', 'stop']);
    expect([server.refreshed, result.current.run]).toEqual([1, null]);
  });

  it('goes on when the rights of the person are read again', async () => {
    setPrivateCacheScope('person', 'one');
    let open = () => undefined as void;
    server.gate = new Promise(resolve => (open = resolve));
    const run = startInserts('team-a', { left: 100 });
    await waitFor(() => expect(server.asked.length).toBeGreaterThan(0));
    setPrivateCacheScope('person', 'two');
    open();
    await run;
    expect(server.asked).toHaveLength(3);
    expect(server.words.at(-1)).toBe('stop');
  });
});

describe('the store of a space', () => {
  it('keeps the last answer through other rights and an error, and drops it with the person', async () => {
    setPrivateCacheScope('anna', 'one');
    let answer: () => Promise<{ n: number }> = async () => ({ n: 1 });
    const store = createSpaceStore(() => answer());
    const { result } = renderHook(() => store.use('team-a'));
    await waitFor(() => expect(result.current.value).toEqual({ n: 1 }));

    answer = async () => ({ n: 2 });
    act(() => setPrivateCacheScope('anna', 'two'));
    expect(result.current.value).toEqual({ n: 1 });
    await waitFor(() => expect(result.current.value).toEqual({ n: 2 }));

    answer = async () => Promise.reject(new Error('NETWORK'));
    await act(() => store.refresh('team-a'));
    expect(result.current).toMatchObject({ value: { n: 2 }, error: expect.any(Error) });

    let open = (_: { n: number }) => undefined as void;
    answer = () => new Promise(resolve => (open = resolve));
    await act(async () => setPrivateCacheScope('bohdan', 'one'));
    expect(result.current.value).toBeUndefined();
    await act(async () => open({ n: 3 }));
    expect(result.current).toEqual({ value: { n: 3 }, error: null });
  });
});
