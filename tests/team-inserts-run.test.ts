/** @vitest-environment jsdom */
/**
 * The run that looks at the clips a space gives its team (100): what it asks, what it pays, and how
 * it ends; and the store the screens read the space from.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({
  work: [] as { id: string; contents: string[] }[],
  asked: [] as { price: number; body: { folderId: string; contentIds: string[] } }[],
  words: [] as string[],
  jobs: [] as string[],
  sorts: 0,
  /** Every call finds the server away. */
  away: false,
  /** Whose run it is, as the server answers. */
  owner: null as string | null,
  fail: null as null | ((price: number) => unknown),
  gate: null as null | Promise<void>,
  refreshed: 0,
  reviews: 0
}));

const gone = vi.hoisted(() => () => {
  if (server.away)
    throw Object.assign(new Error('away'), { code: 'TEAM_TRANSPORT_UNAVAILABLE', retryable: true });
});

vi.mock('../apps/web/src/api/team-inserts', () => ({
  readGivenInserts: vi.fn(async () => null),
  readCrew: vi.fn(async () => null),
  readInsertsReview: vi.fn(async () => {
    server.reviews += 1;
    return null;
  }),
  readInsertsWork: vi.fn(async () => {
    gone();
    return server.work;
  }),
  refreshInserts: vi.fn(async () => {
    gone();
    server.refreshed += 1;
  }),
  holdInserts: vi.fn(async (_team: string, job: string, state: string) => {
    gone();
    server.words.push(state);
    server.jobs.push(job);
    return { job: server.owner ?? job };
  })
}));
vi.mock('../apps/web/src/api/clip-looks', () => ({
  sortClips: vi.fn(async () => {
    gone();
    server.sorts += 1;
    return { state: 'done', sorted: 1, themes: 1 };
  })
}));
vi.mock('../apps/web/src/credits/store', () => ({ refreshCredits: vi.fn(async () => undefined) }));
vi.mock('../apps/web/src/studio/diagnostics', () => ({ studioAttempt: () => () => undefined }));
vi.mock('../apps/web/src/studio/ai/paidStep', async original => ({
  ...(await original<object>()),
  askPaid: vi.fn(async (job: (typeof server.asked)[number]) => {
    server.asked.push(job);
    gone();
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
    jobs: [],
    sorts: 0,
    away: false,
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
    await waitFor(() =>
      expect(result.current.run).toEqual({
        done: 0,
        total: 21,
        sorting: false,
        waiting: false
      })
    );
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

describe('a run the connection breaks', () => {
  const AWAY = 'TEAM_TRANSPORT_UNAVAILABLE';
  const bodies = () => server.asked.map(({ body }) => body.contentIds.join());
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const begin = (team: string, over = {}) => {
    const { result } = renderHook(() => useInsertsRun(team));
    let run!: Promise<void>;
    act(() => void (run = startInserts(team, { left: 100, ...over })));
    return { result, run };
  };
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('loses one batch to a cold start, asks the very same again, and does all the rest', async () => {
    let cold = 2;
    server.fail = () => (cold-- > 0 ? refusal(AWAY) : null);
    const { result, run } = begin('break-a');
    await pass(1_000);
    await run;
    await pass(0);
    expect(server.asked).toHaveLength(5);
    expect(new Set(bodies()).size).toBe(3);
    expect(server.asked.every(({ body }) => !('salt' in body))).toBe(true);
    expect(server.words).toEqual(['start', 'stop']);
    expect(result.current).toEqual({ run: null, error: null });
  });

  it('says that it waits while nobody answers, and goes on from the same place', async () => {
    const { result, run } = begin('break-b');
    server.away = true;
    await pass(5_000);
    expect(result.current).toMatchObject({ run: { waiting: true }, error: null });
    server.away = false;
    await pass(15_000);
    await run;
    await pass(0);
    expect(result.current).toEqual({ run: null, error: null });
    expect(new Set(bodies()).size).toBe(3);
    expect(server.refreshed).toBe(1);
  });

  it('waits for its own request when only the answer to it was lost', async () => {
    const answers = [refusal(AWAY), refusal('IDEMPOTENCY_CONFLICT')];
    server.work = [{ id: 'cats', contents: ids('cat', 3) }];
    server.fail = () => answers.shift() ?? null;
    const { result, run } = begin('break-c');
    await pass(3_000);
    await run;
    await pass(0);
    expect(server.asked).toHaveLength(3);
    expect(result.current.error).toBeNull();
  });

  it('passes by at once what somebody else has in the Studio', async () => {
    server.fail = () => refusal('IDEMPOTENCY_CONFLICT');
    const { result, run } = begin('break-d');
    await pass(0);
    await run;
    expect(server.asked).toHaveLength(3);
    await pass(0);
    expect(result.current.error).toBeNull();
  });

  it('ends after about forty seconds, and goes on under the same name with what is left', async () => {
    server.work = Array.from({ length: 6 }, (_, n) => ({ id: `f${n}`, contents: ids(`f${n}`, 9) }));
    let answered = 0;
    server.fail = () => {
      if (answered < 2) return ((answered += 1), null);
      server.away = true;
      return refusal(AWAY);
    };
    const { result, run } = begin('break-e');
    await pass(45_000);
    await run;
    await pass(0);
    expect(result.current.run).toBeNull();
    expect(result.current.error).toMatchObject({ cause: { code: AWAY }, job: server.jobs[0] });
    // The rest is not asked for one after another, forty seconds each.
    expect(new Set(bodies()).size).toBeLessThanOrEqual(4);

    server.away = false;
    server.fail = null;
    server.asked = [];
    server.work = server.work.slice(2);
    const again = begin('break-e');
    await pass(0);
    await again.run;
    await pass(0);
    expect(new Set(server.jobs).size).toBe(1);
    expect(server.asked).toHaveLength(4);
    expect(again.result.current).toEqual({ run: null, error: null });
  });

  it('is stopped by hand while it waits, and nothing is said to be wrong', async () => {
    server.fail = () => refusal(AWAY);
    const { result, run } = begin('break-f');
    await pass(2_000);
    await act(() => stopInserts('break-f'));
    await pass(0);
    await run;
    await pass(0);
    expect(result.current).toEqual({ run: null, error: null });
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
