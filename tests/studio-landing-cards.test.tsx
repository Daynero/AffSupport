// @vitest-environment jsdom
import { Blob as NodeBlob } from 'node:buffer';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRecentLandings } from '../apps/web/src/studio/landings';

const mocks = vi.hoisted(() => ({
  recent: vi.fn(),
  card: vi.fn(async (_id: string): Promise<Blob | null> => null)
}));

vi.mock('../apps/web/src/landing-editor/api', () => ({
  recentProjects: () => mocks.recent(),
  readCardPicture: (id: string) => mocks.card(id),
  readThumbnail: async () => null
}));
vi.mock('../apps/web/src/AgentContext', () => ({
  useAgent: () => ({ connection: 'connected', capabilities: ['landing-editor-v1'] })
}));

/** Node's own: its `Response` cannot read the page's `Blob` of this test environment. */
const blob = (text: string) => new NodeBlob([text]) as unknown as Blob;

const entry = (id: string, savedAt?: number) => ({
  id,
  name: id,
  openedAt: '2026-12-24T00:00:00.000Z',
  ...(savedAt ? { savedAt } : {})
});

beforeEach(() => {
  const kept = new Map<string, Response>();
  vi.stubGlobal('caches', {
    open: async () => ({
      match: async (key: string) => kept.get(key)?.clone(),
      put: async (key: string, value: Response) => void kept.set(key, value)
    })
  });
  let made = 0;
  URL.createObjectURL = () => `blob:${(made += 1)}`;
  URL.revokeObjectURL = () => {};
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const home = () => renderHook(() => useRecentLandings());

describe('the pictures of the landing cards', () => {
  it('are asked of Soty one at a time, and again only after a new save', async () => {
    mocks.recent.mockResolvedValue([entry('a', 1), entry('b', 1)]);
    let arrive: (picture: Blob) => void = () => {};
    mocks.card.mockReturnValueOnce(new Promise(resolve => (arrive = resolve)));
    mocks.card.mockResolvedValueOnce(blob('b'));
    const first = home();
    await waitFor(() => expect(mocks.card).toHaveBeenCalledTimes(1));
    arrive(blob('a'));
    await waitFor(() =>
      expect(first.result.current.map(one => Boolean(one.picture))).toEqual([true, true])
    );
    expect(mocks.card.mock.calls).toEqual([['a'], ['b']]);
    const shown = first.result.current.map(one => one.picture);
    first.unmount();

    mocks.card.mockClear();
    mocks.card.mockResolvedValue(blob('new'));
    mocks.recent.mockResolvedValue([entry('a', 2), entry('b', 1)]);
    const again = home();
    await waitFor(() => expect(mocks.card).toHaveBeenCalledWith('a'));
    await waitFor(() => expect(again.result.current[0]!.picture).not.toBeNull());
    expect(mocks.card).toHaveBeenCalledTimes(1);
    expect(shown).toHaveLength(2);
  });

  it('are asked for again when Soty was busy, and not at once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.recent.mockResolvedValue([entry('busy', 1)]);
      mocks.card.mockResolvedValueOnce(null).mockResolvedValueOnce(blob('later'));
      const { result } = home();
      await waitFor(() => expect(mocks.card).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(mocks.card).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(15_000);
      await waitFor(() => expect(result.current[0]!.picture).not.toBeNull());
      expect(mocks.card).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('are not asked of a Soty that does not say when a landing was saved', async () => {
    mocks.recent.mockResolvedValue([entry('c')]);
    const { result } = home();
    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(mocks.card).not.toHaveBeenCalled();
  });
});

describe('the beginning of a landing', () => {
  it('is the earliest moment this browser knows, whatever was saved or opened later', async () => {
    const opened = Date.parse('2026-12-24T00:00:00.000Z');
    mocks.recent.mockResolvedValue([entry('a', opened - 5_000), entry('b', opened + 5_000)]);
    const first = home();
    await waitFor(() =>
      expect(first.result.current.map(one => one.since)).toEqual([opened - 5_000, opened])
    );
    first.unmount();
    mocks.recent.mockResolvedValue([entry('a', opened + 90_000)]);
    const again = home();
    await waitFor(() => expect(again.result.current).toHaveLength(1));
    expect(again.result.current[0]).toMatchObject({
      since: opened - 5_000,
      savedAt: opened + 90_000
    });
  });
});
