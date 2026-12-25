// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* 094: which seconds count as played, and how they reach the database when the network does not. */

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/lib/supabase', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/lib/supabase')>()),
  requireSupabaseClient: () => ({ rpc }),
  withFreshSession: (run: () => unknown) => run()
}));

import { publishKnowledgeSnapshot } from '../apps/web/src/knowledge/knowledge-store';
import {
  notePlayed,
  resetPlayed,
  sendOwed,
  sendPlayed
} from '../apps/web/src/knowledge/watch-report';
import { WatchSpans, mergeSpans } from '../apps/web/src/knowledge/watch-spans';

describe('seconds that were played', () => {
  /** Plays from `from` to `to`, a word of the player every quarter of a second. */
  function run(spans: WatchSpans, clock: { at: number }, from: number, to: number, speed = 1) {
    for (let time = from; time <= to; time += 0.25 * speed) {
      spans.add({ time, duration: 60, state: 1 }, clock.at);
      clock.at += 250;
    }
  }

  it('counts what was played, at up to twice the speed', () => {
    const spans = new WatchSpans(60);
    run(spans, { at: 0 }, 0, 20);
    expect(spans.take()).toEqual([0, 20]);
    const quick = new WatchSpans(60);
    run(quick, { at: 0 }, 0, 40, 2);
    expect(quick.take()).toEqual([0, 40]);
    expect(quick.some()).toBe(false);
  });

  it('leaves out what was jumped over, also when the jump was made on pause', () => {
    const clock = { at: 0 };
    const spans = new WatchSpans(60);
    run(spans, clock, 0, 10);
    run(spans, clock, 40, 45);
    spans.add({ time: 45, duration: 60, state: 2 }, clock.at);
    clock.at += 60_000;
    run(spans, clock, 55, 58);
    expect(spans.take()).toEqual([0, 10, 40, 45, 55, 58]);
  });

  it('a jump back counts nothing twice', () => {
    const clock = { at: 0 };
    const spans = new WatchSpans(60);
    run(spans, clock, 0, 10);
    run(spans, clock, 5, 12);
    expect(spans.take()).toEqual([0, 12]);
  });

  it('measures by the length the atlas knows', () => {
    const spans = new WatchSpans(120);
    run(spans, { at: 0 }, 0, 60);
    expect(spans.take()).toEqual([0, 120]);
  });

  it('joins pieces in any order', () => {
    expect(mergeSpans([10, 20, 0, 5], [5, 10], [30, 30], [40, 50])).toEqual([0, 20, 40, 50]);
  });
});

describe('on the way to the database', () => {
  const clip = { id: 5, version: 2, place: 'members' as const };
  const ok = (over: object = {}) =>
    Promise.resolve({ data: { left: 3, wait: 0, ...over }, error: null });
  const no = () => Promise.resolve({ data: null, error: { message: 'offline' } });
  const spansSent = () => rpc.mock.calls.map(([, args]) => args.p_spans);
  const kept = () => window.localStorage.getItem('soty.atlas-played.user-1');

  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    resetPlayed();
    rpc.mockReset();
    publishKnowledgeSnapshot({
      userId: 'user-1',
      status: 'ready',
      enabled: true,
      videos: new Map(),
      progress: new Map()
    });
  });
  afterEach(() => {
    resetPlayed();
    vi.useRealTimers();
  });

  it('is written down first and crossed out by the answer', async () => {
    rpc.mockImplementation(() => ok());
    const hear = vi.fn();
    notePlayed('user-1', clip, [0, 5]);
    expect(kept()).toContain('[0,5]');
    await sendPlayed('user-1', 5, hear);
    expect(kept()).toBeNull();
    expect(hear).toHaveBeenCalledWith('user-1', clip, expect.objectContaining({ left: 3 }));
  });

  it('is sent again by itself, together with what was played since', async () => {
    rpc.mockImplementation(no);
    notePlayed('user-1', clip, [0, 5]);
    await expect(sendPlayed('user-1', 5, vi.fn())).rejects.toThrow('offline');
    rpc.mockImplementation(() => ok());
    notePlayed('user-1', clip, [5, 9], true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(spansSent()).toEqual([
      [0, 5],
      [0, 9]
    ]);
    expect(rpc.mock.calls[1]![1].p_ended).toBe(true);
    expect(kept()).toBeNull();
  });

  it('asks again when the database says it is too soon', async () => {
    rpc.mockImplementationOnce(() => ok({ left: 0, wait: 10 })).mockImplementation(() => ok());
    notePlayed('user-1', clip, [0, 60], true);
    await sendPlayed('user-1', 5, vi.fn());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(rpc).toHaveBeenCalledTimes(1);
    // Closed now, the page would still owe it at the next opening.
    expect(kept()).toContain('[0,60]');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[1]![1]).toMatchObject({ p_spans: [0, 60], p_ended: true });
    expect(kept()).toBeNull();
  });

  it('does not give up on a long break, and goes at once when the network is back', async () => {
    rpc.mockImplementation(no);
    notePlayed('user-1', clip, [0, 5]);
    await expect(sendPlayed('user-1', 5, vi.fn())).rejects.toThrow('offline');
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    const tries = rpc.mock.calls.length;
    expect(tries).toBeGreaterThan(25);
    rpc.mockImplementation(() => ok());
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(rpc).toHaveBeenCalledTimes(tries + 1);
    expect(kept()).toBeNull();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(rpc).toHaveBeenCalledTimes(tries + 1);
  });

  it('what one video owes does not hold the others, and another person owes nothing', async () => {
    notePlayed('user-1', clip, [0, 5]);
    notePlayed('user-1', { ...clip, id: 6 }, [0, 7]);
    rpc.mockImplementation((_name, args) => (args.p_video === 5 ? no() : ok()));
    await sendOwed('user-1', vi.fn());
    expect(kept()).toContain('"5"');
    expect(kept()).not.toContain('"6"');
    rpc.mockClear();
    await sendOwed('user-2', vi.fn());
    expect(rpc).not.toHaveBeenCalled();
  });
});
