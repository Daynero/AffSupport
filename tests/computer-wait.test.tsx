// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const seams = vi.hoisted(() => ({ executor: 'background' as string, runsHere: false }));
vi.mock('../apps/web/src/team/launches/useRestitchExecutor', () => ({
  useRestitchExecutor: () => seams.executor
}));
vi.mock('../apps/web/src/team/product-catalog/spaceCatalogVariants', () => ({
  variantRunsHere: () => seams.runsHere
}));

import {
  mergeComputerPresence,
  parseComputerPresence,
  serverWait,
  stoppedForSilence,
  unchangedWait,
  useComputerWait
} from '../apps/web/src/team/launches/computerWait';

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 7, 10, minutes)).toISOString();

beforeEach(() => {
  seams.executor = 'background';
  seams.runsHere = false;
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('waiting for a person’s computer', () => {
  it('reads the quiet on the server’s clock', () => {
    const read = (waitingSince: number, seenAt: number | null, elapsedMs = 0) =>
      serverWait(
        {
          waitingSince: at(waitingSince),
          seenAt: seenAt === null ? null : at(seenAt),
          now: at(40)
        },
        elapsedMs
      );
    // Just queued, or heard from a moment ago: nothing to say yet.
    expect(read(39, null)).toBeNull();
    expect(read(0, 38)).toBeNull();
    expect(read(0, 38, 1)).toBe('waiting');
    expect(read(38, null)).toBe('waiting');
    // Silent only once both the work and the computer have been quiet for half an hour.
    expect(read(0, 5)).toBe('silent');
    expect(read(35, 0)).toBe('waiting');
    expect(read(0, null)).toBe('silent');
    expect(serverWait({ waitingSince: null, seenAt: null, now: at(40) }, 0)).toBeNull();
    expect(parseComputerPresence({ waitingSince: at(0), seenAt: null })).toBeNull();
    expect([unchangedWait(180_000), unchangedWait(180_001)]).toEqual([null, 'waiting']);
  });

  it('hears one computer through all the rows that wait for it', () => {
    expect(
      mergeComputerPresence([
        { computer: { waitingSince: at(5), seenAt: null, now: at(40) } },
        { computer: null },
        { computer: { waitingSince: at(2), seenAt: at(39), now: at(40) } }
      ])
    ).toEqual({ waitingSince: at(2), seenAt: at(39), now: at(40) });
    expect(mergeComputerPresence([{}])).toBeNull();
  });

  it('knows a week’s silence from a person’s own cancel', () => {
    const stoppedFor = { code: 'AGENT_STALLED', silentDays: 7, at: at(0) };
    expect(stoppedForSilence({ state: 'canceled', stoppedFor })).toBe(true);
    expect([{ state: 'canceled' }, { stoppedFor: null }, undefined].map(stoppedForSilence)).toEqual(
      [false, false, false]
    );
  });

  it('says it waits after three quiet minutes, and that it is silent after thirty', () => {
    const view = renderHook(({ made }) => useComputerWait({ teamId: 't', pending: true, made }), {
      initialProps: { made: '0' }
    });
    expect(view.result.current).toBeNull();
    act(() => vi.advanceTimersByTime(4 * 60_000));
    expect(view.result.current).toBe('waiting');
    // A variation made is a sign of life.
    view.rerender({ made: '1' });
    expect(view.result.current).toBeNull();
    act(() => vi.advanceTimersByTime(31 * 60_000));
    expect(view.result.current).toBe('silent');
  });

  it('says it at once with no computer at all, and never while Soty works here', () => {
    seams.executor = 'none';
    expect(
      renderHook(() => useComputerWait({ teamId: 't', pending: true, made: '0' })).result.current
    ).toBe('waiting');
    seams.executor = 'agent';
    const here = renderHook(() => useComputerWait({ teamId: 't', pending: true, made: '0' }));
    act(() => vi.advanceTimersByTime(60 * 60_000));
    expect(here.result.current).toBeNull();
  });

  it('does not ask to open Soty while this page is making the set with it, whatever the server heard', () => {
    // Production 2026-12-21: a two-minute stitch on a busy Mac; the server heard nothing of it.
    const presence = { waitingSince: at(0), seenAt: at(0), now: at(5) };
    const view = renderHook(() =>
      useComputerWait({ teamId: 't', pending: true, made: '0', presence, setIds: ['set'] })
    );
    expect(view.result.current).toBe('waiting');
    seams.runsHere = true;
    view.rerender();
    expect(view.result.current).toBeNull();
  });

  it('says nothing when nothing is left to make', () => {
    seams.executor = 'none';
    expect(
      renderHook(() => useComputerWait({ teamId: 't', pending: false, made: '' })).result.current
    ).toBeNull();
  });
});
