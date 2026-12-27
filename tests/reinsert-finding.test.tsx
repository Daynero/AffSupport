// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reinsertFindPrice, type FoundInserts } from '@video-compressor/shared';
import type { ReinsertAsking, ReinsertScanHandlers } from '../apps/web/src/inserts/api';
import { reportAgentLinked } from '../apps/web/src/api/agent-link';
import { reinsertLabelsOf } from '../apps/web/src/inserts/finding';
import { useFinding, type FindingOptions } from '../apps/web/src/inserts/useFinding';
import {
  foundKnown,
  rememberFound,
  resetFoundMemory
} from '../apps/web/src/inserts/reinsert/foundMemory';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { primeCellsVisible } from '../apps/web/src/credits/access';

/*
 * The search for the old inserts as a machine of states, with the Soty app and the paid step
 * played by stand-ins: the press, what the program is asked, what the model is asked, and what
 * the project is given at the end.
 */

const mocks = vi.hoisted(() => ({
  scan: vi.fn(),
  invoke: vi.fn(),
  download: vi.fn(),
  attempts: [] as string[]
}));

vi.mock('../apps/web/src/i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, language: 'uk' }),
  creditsCountKey: () => 'x'
}));
vi.mock('../apps/web/src/studio/diagnostics', () => ({
  studioAttempt: () => (step: string) => mocks.attempts.push(step)
}));
vi.mock('../apps/web/src/credits/store', () => ({
  useCredits: () => ({ status: { available: 100 } }),
  refreshCredits: vi.fn(async () => undefined)
}));
vi.mock('../apps/web/src/api/space-storage', () => ({
  spaceMaterialUrl: async () => ({ url: 'https://files/x', facts: { contentId: 'c1' } })
}));
vi.mock('../apps/web/src/api/team', () => ({
  TeamApiError: class extends Error {
    constructor(
      readonly code: string,
      readonly retryable: boolean,
      readonly details?: object
    ) {
      super(code);
    }
  },
  invokeTeamFunction: (...args: unknown[]) => mocks.invoke(...args),
  teamApi: { requestDownload: (...args: unknown[]) => mocks.download(...args) }
}));
vi.mock('../apps/web/src/inserts/api', () => ({
  scanReinsert: (...args: unknown[]) => mocks.scan(...args)
}));

const FOUND: FoundInserts = {
  version: 2,
  grid: { fps: 30, frames: 3000, width: 1080, height: 1920 },
  slots: [
    { start: 30, end: 120 },
    { start: 300, end: 420 },
    { start: 600, end: 700 }
  ],
  captions: null,
  carry: 'none',
  doubtful: []
};
const ASKING: ReinsertAsking = {
  grid: FOUND.grid,
  durationMs: 100_000,
  frames: [
    { n: 0, jpeg: 'AAAA' },
    { n: 1, jpeg: 'BBBB' }
  ],
  captions: 'none'
};
const LABELS = [
  { n: 0, kind: 'main' },
  { n: 1, kind: 'insert' }
];

const options = (over: Partial<FindingOptions> = {}): FindingOptions => ({
  teamId: 'space',
  video: { id: 'video', name: 'video.mp4' },
  durationMs: 100_000,
  found: null,
  agentReady: true,
  onFound: vi.fn(),
  ...over
});

/** A program that reports, asks once, and answers with the places. */
const program = (afterLabels: () => Promise<unknown>) =>
  mocks.scan.mockImplementation(
    async (_input: unknown, handlers: ReinsertScanHandlers, signal: AbortSignal) => {
      handlers.onProgress('looking', 40);
      await handlers.ask(ASKING, () => Promise.resolve()).then(afterLabels);
      signal.throwIfAborted();
      return FOUND;
    }
  );

beforeEach(() => {
  localStorage.clear();
  resetFoundMemory();
  mocks.attempts.length = 0;
  mocks.download.mockResolvedValue({ kind: 'agent', transferUrl: 'http://t', grant: { g: 1 } });
  mocks.invoke.mockResolvedValue({ labels: LABELS, presenter: 'a woman', price: 3, reused: false });
});
afterEach(() => {
  cleanup();
  setPrivateCacheScope(null, 'owner');
  resetFoundMemory();
  for (const mock of [mocks.scan, mocks.invoke, mocks.download]) mock.mockReset();
});

// A person with a paid space, who is shown чарунки.
beforeEach(() => primeCellsVisible(true));

describe('finding the old inserts', () => {
  it('says what the button costs once the video and the app are there', () => {
    const { result, rerender } = renderHook((props: FindingOptions) => useFinding(props), {
      initialProps: options({ agentReady: false })
    });
    expect(result.current).toMatchObject({ state: 'idle', needsAgent: true });
    rerender(options({ durationMs: null }));
    expect(result.current.state).toBe('idle');
    rerender(options());
    expect(result.current).toMatchObject({
      state: 'ready',
      price: reinsertFindPrice(100_000),
      needsAgent: false
    });
  });

  it('reads the video, asks the model about the shots, and gives the places to the project', async () => {
    program(async () => undefined);
    const onFound = vi.fn();
    const { result } = renderHook(() => useFinding(options({ onFound })));
    act(() => result.current.run());
    expect(result.current.state).toBe('running');
    await waitFor(() => expect(onFound).toHaveBeenCalled());
    expect(onFound).toHaveBeenCalledWith({ videoId: 'video', contentId: 'c1', found: FOUND });
    expect(mocks.scan.mock.calls[0][0]).toEqual({
      contentKey: 'c1',
      transfer: { transferUrl: 'http://t', grant: { g: 1 } }
    });
    const [fn, body] = mocks.invoke.mock.calls[0];
    expect(fn).toBe('reinsert-find');
    expect(body).toMatchObject({
      durationMs: 100_000,
      frames: ASKING.frames,
      expectedPrice: reinsertFindPrice(100_000)
    });
    expect(String(body.jobKey)).toMatch(/^job_/u);
    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect(mocks.attempts).toContain('analysis_ready');
  });

  it('shows the stage the program reports', async () => {
    let release = () => {};
    mocks.scan.mockImplementation(async (_input: unknown, handlers: ReinsertScanHandlers) => {
      handlers.onProgress('looking', 40);
      await new Promise<void>(resolve => (release = resolve));
      return FOUND;
    });
    const { result } = renderHook(() => useFinding(options()));
    act(() => result.current.run());
    await waitFor(() =>
      expect(result.current).toMatchObject({ state: 'running', stage: 'looking', fraction: 0.4 })
    );
    release();
    await waitFor(() => expect(result.current.state).not.toBe('running'));
  });

  it('is done, with the number of places, when the project has them', () => {
    const { result } = renderHook(() => useFinding(options({ found: FOUND })));
    expect(result.current).toMatchObject({ state: 'done', count: 3, needsAgent: false });
  });

  it('stops the program when it is cancelled, and gives nothing to the project', async () => {
    let seen: AbortSignal | null = null;
    mocks.scan.mockImplementation(
      (_input: unknown, _handlers: unknown, signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          seen = signal;
          signal.addEventListener('abort', () => reject(signal.reason ?? new Error('ABORTED')));
        })
    );
    const onFound = vi.fn();
    const { result } = renderHook(() => useFinding(options({ onFound })));
    act(() => result.current.run());
    await waitFor(() => expect(mocks.scan).toHaveBeenCalled());
    act(() => result.current.cancel());
    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect((seen as AbortSignal | null)?.aborted).toBe(true);
    expect(onFound).not.toHaveBeenCalled();
    expect(result.current.error).toBeNull();
    expect(mocks.attempts).toContain('cancelled');
  });

  it('says so in words when the program fails, and can be pressed again', async () => {
    mocks.scan.mockRejectedValue(new Error('REINSERT_READ_FAILED'));
    const onFound = vi.fn();
    const { result } = renderHook(() => useFinding(options({ onFound })));
    act(() => result.current.run());
    await waitFor(() => expect(result.current.error).toBe('reinsertErrorFind'));
    expect(result.current.state).toBe('ready');
    expect(onFound).not.toHaveBeenCalled();
  });

  it('names a full disk, and not a video it could not read', async () => {
    mocks.scan.mockRejectedValue(new Error('INSERTS_DISK_FULL'));
    const { result } = renderHook(() => useFinding(options()));
    act(() => result.current.run());
    await waitFor(() => expect(result.current.error).toBe('errorDiskFull'));
    expect(result.current.state).toBe('ready');
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('goes on by itself after a break in the link to the app', async () => {
    mocks.scan.mockRejectedValueOnce(new Error('CONNECTION_FAILED')).mockResolvedValue(FOUND);
    const onFound = vi.fn();
    const { result } = renderHook(() => useFinding(options({ onFound })));
    act(() => result.current.run());
    await waitFor(() => expect(mocks.scan).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(result.current.state).toBe('running');
      reportAgentLinked();
    });
    await waitFor(() => expect(onFound).toHaveBeenCalledTimes(1));
    expect(mocks.scan).toHaveBeenCalledTimes(2);
    expect(result.current.error).toBeNull();
  });

  it('ends the search when the paid step fails, and leaves its words to the step', async () => {
    mocks.invoke.mockRejectedValue(Object.assign(new Error('NETWORK'), { code: 'NETWORK' }));
    program(async () => undefined);
    const onFound = vi.fn();
    const { result } = renderHook(() => useFinding(options({ onFound })));
    act(() => result.current.run());
    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect(onFound).not.toHaveBeenCalled();
    expect(result.current.error).not.toBeNull();
  });

  it('does not keep a search for a video that is no longer the project’s', async () => {
    let release = () => {};
    mocks.scan.mockImplementation(async () => {
      await new Promise<void>(resolve => (release = resolve));
      return FOUND;
    });
    const onFound = vi.fn();
    const { result, rerender } = renderHook((props: FindingOptions) => useFinding(props), {
      initialProps: options({ onFound })
    });
    act(() => result.current.run());
    await waitFor(() => expect(mocks.scan).toHaveBeenCalled());
    rerender(options({ onFound, video: { id: 'other', name: 'other.mp4' } }));
    release();
    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect(onFound).not.toHaveBeenCalled();
  });

  it('charges nothing when the program measured another length, and shows the true price', async () => {
    // The button was drawn from an estimate of 100 s; the program measured 160 s.
    mocks.scan.mockImplementation(async (_input: unknown, handlers: ReinsertScanHandlers) => {
      await handlers.ask({ ...ASKING, durationMs: 160_000 }, () => Promise.resolve());
      return FOUND;
    });
    const onFound = vi.fn();
    const { result } = renderHook(() => useFinding(options({ onFound })));
    act(() => result.current.run());
    await waitFor(() => expect(result.current.error).toBe('reinsertPriceMoved'));
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(onFound).not.toHaveBeenCalled();
    expect(result.current.state).toBe('ready');
    // The button now says what will be charged, and the next press agrees to it.
    expect(result.current.price).toBe(reinsertFindPrice(160_000));
    act(() => result.current.run());
    await waitFor(() => expect(onFound).toHaveBeenCalled());
    const body = mocks.invoke.mock.calls[0][1];
    expect(body).toMatchObject({ durationMs: 160_000 });
  });

  describe('captions that will not carry over whole', () => {
    const unsure = (durationMs = ASKING.durationMs) =>
      mocks.scan.mockImplementation(async (_input: unknown, handlers: ReinsertScanHandlers) => {
        await handlers.ask({ ...ASKING, durationMs, captions: 'unsure' }, async () => undefined);
        return { ...FOUND, carry: 'unsure' };
      });

    it('are not paid for when the program stopped waiting: the search starts again', async () => {
      unsure();
      mocks.scan.mockImplementationOnce(async (_input: unknown, handlers: ReinsertScanHandlers) => {
        await handlers.ask({ ...ASKING, captions: 'unsure' }, () =>
          Promise.reject(new Error('CONNECTION_FAILED'))
        );
        throw new Error('nobody takes this answer');
      });
      const onFound = vi.fn();
      const { result } = renderHook(() => useFinding(options({ onFound })));
      act(() => result.current.run());
      await waitFor(() => expect(result.current.state).toBe('confirm'));
      act(() => result.current.confirm());
      await act(async () => {
        await Promise.resolve();
        reportAgentLinked();
      });
      await waitFor(() => expect(onFound).toHaveBeenCalled(), { timeout: 5_000 });
      expect(mocks.scan).toHaveBeenCalledTimes(2);
      expect(mocks.invoke).toHaveBeenCalledTimes(1);
      expect(mocks.invoke.mock.invocationCallOrder[0]).toBeGreaterThan(
        mocks.scan.mock.invocationCallOrder[1]
      );
    });

    it('are told about before anything is paid, and paid for after the person goes on', async () => {
      unsure();
      const onFound = vi.fn();
      const { result } = renderHook(() => useFinding(options({ onFound })));
      act(() => result.current.run());
      await waitFor(() => expect(result.current.state).toBe('confirm'));
      expect(mocks.invoke).not.toHaveBeenCalled();
      act(() => result.current.confirm());
      expect(result.current.state).toBe('running');
      await waitFor(() => expect(onFound).toHaveBeenCalled());
      expect(mocks.invoke).toHaveBeenCalledTimes(1);
    });

    it('cost nothing when the person stops there', async () => {
      unsure();
      const onFound = vi.fn();
      const { result } = renderHook(() => useFinding(options({ onFound })));
      act(() => result.current.run());
      await waitFor(() => expect(result.current.state).toBe('confirm'));
      act(() => result.current.cancel());
      await waitFor(() => expect(result.current.state).toBe('ready'));
      expect(result.current.error).toBeNull();
      expect(mocks.invoke).not.toHaveBeenCalled();
      expect(onFound).not.toHaveBeenCalled();
    });

    it('are gone on with at the price of the length the program measured', async () => {
      unsure(160_000);
      const { result } = renderHook(() => useFinding(options()));
      act(() => result.current.run());
      await waitFor(() => expect(result.current.state).toBe('confirm'));
      expect(result.current.price).toBe(reinsertFindPrice(160_000));
      act(() => result.current.confirm());
      await waitFor(() => expect(mocks.invoke).toHaveBeenCalled());
      expect(mocks.invoke.mock.calls[0][1]).toMatchObject({
        expectedPrice: reinsertFindPrice(160_000)
      });
    });

    it('stay said once the places are there', () => {
      const { result } = renderHook(() =>
        useFinding(options({ found: { ...FOUND, carry: 'unsure' } }))
      );
      expect(result.current).toMatchObject({ state: 'done', captionsUnsure: true });
    });
  });

  it('cannot be pressed twice', async () => {
    program(async () => undefined);
    const { result } = renderHook(() => useFinding(options()));
    act(() => {
      result.current.run();
      result.current.run();
    });
    await waitFor(() => expect(result.current.state).not.toBe('running'));
    expect(mocks.scan).toHaveBeenCalledTimes(1);
  });
});

describe('a search kept on this device', () => {
  beforeEach(() => setPrivateCacheScope('88000000-0000-4000-8000-0000000000a1', 'owner'));

  it('shows no price for a kept video, and a press gives the places without a paid step', async () => {
    rememberFound('space', 'video', 'c1', FOUND);
    const onFound = vi.fn();
    const { result } = renderHook(() => useFinding(options({ onFound })));
    expect(result.current).toMatchObject({ state: 'ready', price: 0, missing: 0 });
    act(() => result.current.run());
    await waitFor(() =>
      expect(onFound).toHaveBeenCalledWith({ videoId: 'video', contentId: 'c1', found: FOUND })
    );
    expect(mocks.scan).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(result.current.error).toBeNull();
  });

  it('keeps what it found, and the button shows no price afterwards', async () => {
    program(async () => undefined);
    const { result } = renderHook(() => useFinding(options()));
    expect(result.current.price).toBe(reinsertFindPrice(100_000));
    act(() => result.current.run());
    await waitFor(() => expect(result.current.price).toBe(0));
    expect(foundKnown('space', 'video')).toBe(true);
  });

  it('pays nothing when the kept search is of another content: the true price is shown instead', async () => {
    // The button showed no price; the video was replaced, so the search has to be paid for.
    rememberFound('space', 'video', 'c0', FOUND);
    program(async () => undefined);
    const price = reinsertFindPrice(100_000);
    const onFound = vi.fn();
    const { result } = renderHook(() => useFinding(options({ onFound })));
    expect(result.current.price).toBe(0);
    act(() => result.current.run());
    await waitFor(() => expect(result.current.error).toBe('aiPriceChanged'));
    // Said before anything is read: nothing is asked of the server.
    expect(mocks.scan).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(onFound).not.toHaveBeenCalled();
    expect(result.current.state).toBe('ready');
    expect(result.current.price).toBe(price);
    // The next press agrees to the price now on the button.
    act(() => result.current.run());
    await waitFor(() => expect(onFound).toHaveBeenCalled());
    expect(mocks.invoke.mock.calls.map(([, body]) => body.expectedPrice)).toEqual([price]);
  });
});

describe('the labels the function answers with', () => {
  it('takes one label for every shot asked about', () => {
    expect(reinsertLabelsOf({ labels: LABELS }, [0, 1])).toEqual(LABELS);
    expect(reinsertLabelsOf({ labels: [LABELS[1], LABELS[0]] }, [0, 1])).toEqual(LABELS);
  });

  it('refuses a missing, an extra, a repeated or an unknown label', () => {
    expect(() => reinsertLabelsOf({ labels: [LABELS[0]] }, [0, 1])).toThrow();
    expect(() =>
      reinsertLabelsOf({ labels: [...LABELS, { n: 2, kind: 'main' }] }, [0, 1])
    ).toThrow();
    expect(() => reinsertLabelsOf({ labels: [LABELS[0], LABELS[0]] }, [0, 1])).toThrow();
    expect(() =>
      reinsertLabelsOf({ labels: [LABELS[0], { n: 1, kind: 'logo' }] }, [0, 1])
    ).toThrow();
    expect(() => reinsertLabelsOf({}, [0])).toThrow();
  });
});
