// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseTeamPool, type TeamPool } from '@video-compressor/shared';
import { rememberSpaceBackend, clearSpaceStorageCaches } from '../apps/web/src/api/space-storage';
import { teamPoolApi, type TeamPoolClient } from '../apps/web/src/api/team-pool';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { publishSpaceStorageSignal } from '../apps/web/src/team/storage/spaceSignals';
import { clearTeamPoolReads, useTeamPool } from '../apps/web/src/team/pool/useTeamPool';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/lib/supabase', () => ({
  requireSupabaseClient: () => ({ rpc }),
  withFreshSession: (call: () => unknown) => call()
}));

const TEAM = '05791360-0000-4000-8000-0000000000aa';
const DRIVE = '05791360-0000-4000-8000-0000000000bb';
const id = (n: number) => `05791360-0000-4000-8000-${String(n).padStart(12, '0')}`;

const poolAnswer = (freeGb = 3) => ({
  pool: true,
  scope: 'pool',
  teamId: TEAM,
  ownerId: id(1),
  managerId: null,
  pays: true,
  paidGb: 100,
  commonGb: 2,
  commonBytes: '1500000000',
  freeGb,
  overGb: 0,
  seats: 4,
  freeSeats: 1,
  buy: { gb: 50, by: id(2) },
  people: [
    {
      id: id(1),
      place: 0,
      name: null,
      takenBytes: '9007199254740993',
      gb: 40,
      seatsTaken: 1,
      seats: 2,
      wantsGb: 5,
      wantsSeats: 0,
      helpers: [{ id: id(3), name: 'Helper', takenBytes: '0' }],
      invited: [{ id: id(4), email: 'a@b.test' }]
    }
  ]
});

const categories = ['materials', 'catalogs', 'process', 'attachments', 'versions', 'trash'];
const shareAnswer = () => ({
  pool: true,
  scope: 'share',
  teamId: TEAM,
  buyerId: id(2),
  place: 1,
  gb: 20,
  usedBytes: '700',
  reservedBytes: '0',
  freeBytes: '19999999300',
  segments: categories.map((category, index) => ({
    category,
    bytes: index === 0 ? '700' : '0',
    objects: index === 0 ? 1 : 0,
    sharedBytes: '0'
  })),
  largest: [{ id: id(5), name: 'video.mp4', bytes: '700', category: 'materials' }],
  seatsTaken: 0,
  seats: 1,
  helpers: [{ id: id(3), name: null }],
  wantsGb: 0,
  wantsSeats: 1
});

const view = (freeGb: number): TeamPool => {
  const result = parseTeamPool(poolAnswer(freeGb));
  if (!result.ok) throw new Error('fixture');
  return result.value;
};
const freeOf = (pool: TeamPool | null) =>
  pool?.pool && pool.scope === 'pool' ? pool.freeGb : null;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => (resolve = done));
  return { promise, resolve };
}

function client(read: TeamPoolClient['read']): TeamPoolClient {
  return { ...teamPoolApi, read };
}

const usage = () =>
  act(() =>
    publishSpaceStorageSignal({ teamId: TEAM, kind: 'usage', folderId: null, revision: 2 })
  );

beforeEach(() => {
  clearSpaceStorageCaches();
  rememberSpaceBackend(TEAM, 'r2');
  rememberSpaceBackend(DRIVE, 'drive');
  clearTeamPoolReads();
  rpc.mockReset();
});
afterEach(cleanup);

describe('the answer of the pool', () => {
  it('reads the three views', () => {
    expect(parseTeamPool({ pool: false })).toEqual({ ok: true, value: { pool: false } });
    const pool = parseTeamPool(poolAnswer());
    expect(pool.ok && pool.value).toMatchObject({
      scope: 'pool',
      commonBytes: 1_500_000_000n,
      people: [{ takenBytes: 9_007_199_254_740_993n, helpers: [{ takenBytes: 0n }] }]
    });
    const share = parseTeamPool(shareAnswer());
    expect(share.ok && share.value).toMatchObject({
      scope: 'share',
      usedBytes: 700n,
      freeBytes: 19_999_999_300n,
      largest: [{ bytes: 700n, category: 'materials' }]
    });
  });

  it('refuses a damaged answer', () => {
    const person = poolAnswer().people[0]!;
    for (const broken of [
      null,
      {},
      { pool: true, scope: 'other' },
      { ...poolAnswer(), commonBytes: 5 },
      { ...poolAnswer(), freeGb: -1 },
      { ...poolAnswer(), managerId: 'x' },
      { ...poolAnswer(), buy: {} },
      { ...poolAnswer(), people: null },
      { ...poolAnswer(), people: [{ ...person, takenBytes: '1.5' }] },
      { ...poolAnswer(), people: [{ ...person, helpers: [{ id: id(3) }] }] },
      { ...shareAnswer(), usedBytes: '701' },
      { ...shareAnswer(), segments: [{ category: 'other', bytes: '700' }] },
      { ...shareAnswer(), largest: [{ id: id(5), name: 'x', bytes: '1', category: 'nope' }] }
    ])
      expect(parseTeamPool(broken)).toEqual({ ok: false });
  });
});

describe('teamPoolApi', () => {
  it('a database without the pool has none', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'no function' } });
    await expect(teamPoolApi.read(TEAM)).resolves.toEqual({ pool: false });
  });

  it('hands the refusals of the server up by their codes', async () => {
    for (const code of [
      'POOL_CHANGED',
      'SHARE_IN_USE',
      'POOL_EMPTY',
      'HELPER_SEATS_FULL',
      'PERMISSION_DENIED',
      'WRONG_STATE',
      'NOT_FOUND',
      'INVALID_INPUT'
    ]) {
      rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: code } });
      await expect(teamPoolApi.move(TEAM, id(2), 'storage', 5, 4)).rejects.toMatchObject({ code });
    }
    rpc.mockResolvedValue({ data: { pool: true }, error: null });
    await expect(teamPoolApi.read(TEAM)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('calls each function with its arguments', async () => {
    rpc.mockResolvedValue({ data: { pool: false }, error: null });
    await teamPoolApi.move(TEAM, id(2), 'seats', 2, 1);
    await teamPoolApi.setManager(TEAM, null);
    await teamPoolApi.moveHelper(TEAM, id(2), { invitation: id(4) });
    await teamPoolApi.ask(TEAM, 'buy', 50);
    await teamPoolApi.decline(TEAM, id(2), 'storage');
    expect(rpc.mock.calls).toEqual([
      [
        'move_pool_share',
        { p_team: TEAM, p_buyer: id(2), p_kind: 'seats', p_value: 2, p_from: 1, p_undo: false }
      ],
      ['set_pool_manager', { p_team: TEAM, p_user: null }],
      ['set_pool_helper', { p_team: TEAM, p_buyer: id(2), p_user: null, p_invitation: id(4) }],
      ['ask_team_pool', { p_team: TEAM, p_kind: 'buy', p_amount: 50 }],
      ['decline_pool_ask', { p_team: TEAM, p_person: id(2), p_kind: 'storage' }]
    ]);
  });
});

describe('useTeamPool', () => {
  it('asks once however many places show it, and again on each usage signal', async () => {
    let free = 3;
    const read = vi.fn(async () => view(free));
    const source = client(read);
    const hook = renderHook(() => [
      useTeamPool(TEAM, { client: source }),
      useTeamPool(TEAM, { client: source })
    ]);
    await waitFor(() => expect(freeOf(hook.result.current[1]!.view)).toBe(3));
    expect(read).toHaveBeenCalledTimes(1);
    free = 7;
    await usage();
    await waitFor(() => expect(freeOf(hook.result.current[0]!.view)).toBe(7));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('asks nothing for a Drive space', () => {
    const read = vi.fn(async () => view(1));
    const hook = renderHook(() => useTeamPool(DRIVE, { client: client(read) }));
    expect(hook.result.current.view).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('keeps the last view when a read fails', async () => {
    const read = vi.fn<TeamPoolClient['read']>().mockResolvedValueOnce(view(3));
    read.mockRejectedValue(new Error('offline'));
    const source = client(read);
    const hook = renderHook(() => useTeamPool(TEAM, { client: source }));
    await waitFor(() => expect(freeOf(hook.result.current.view)).toBe(3));
    await usage();
    await waitFor(() => expect(hook.result.current.failed).toBe(true));
    expect(freeOf(hook.result.current.view)).toBe(3);
  });

  it('a late answer never covers a newer one', async () => {
    let free = 3;
    const source = client(async () => view(free));
    const hook = renderHook(() => useTeamPool(TEAM, { client: source }));
    await waitFor(() => expect(freeOf(hook.result.current.view)).toBe(3));
    const first = deferred<TeamPool>();
    const second = deferred<TeamPool>();
    let one!: Promise<TeamPool>;
    let two!: Promise<TeamPool>;
    act(() => {
      one = hook.result.current.act(() => first.promise);
      two = hook.result.current.act(() => second.promise);
    });
    free = 9;
    await act(async () => {
      second.resolve(view(9));
      await two;
    });
    expect(freeOf(hook.result.current.view)).toBe(9);
    await act(async () => {
      first.resolve(view(5));
      await one;
    });
    expect(freeOf(hook.result.current.view)).toBe(9);
  });

  it('an action drops a read that left before it was answered, and reads once more', async () => {
    const early = deferred<TeamPool>();
    const read = vi
      .fn<TeamPoolClient['read']>()
      .mockResolvedValueOnce(view(3))
      .mockReturnValueOnce(early.promise)
      .mockResolvedValue(view(8));
    const source = client(read);
    const hook = renderHook(() => useTeamPool(TEAM, { client: source }));
    await waitFor(() => expect(freeOf(hook.result.current.view)).toBe(3));
    const answer = deferred<TeamPool>();
    let done!: Promise<TeamPool>;
    act(() => {
      done = hook.result.current.act(() => answer.promise);
    });
    await usage();
    await act(async () => {
      answer.resolve(view(8));
      await done;
    });
    await act(async () => early.resolve(view(3)));
    expect(freeOf(hook.result.current.view)).toBe(8);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('reads again on POOL_CHANGED and hands the code up', async () => {
    let free = 3;
    const source = client(async () => view(free));
    const hook = renderHook(() => useTeamPool(TEAM, { client: source }));
    await waitFor(() => expect(freeOf(hook.result.current.view)).toBe(3));
    free = 6;
    rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'POOL_CHANGED' } });
    await act(async () => {
      await expect(
        hook.result.current.act(api => api.move(TEAM, id(1), 'storage', 41, 40))
      ).rejects.toMatchObject({ code: 'POOL_CHANGED' });
    });
    await waitFor(() => expect(freeOf(hook.result.current.view)).toBe(6));
  });

  it('reads again after every refusal: it was made of newer numbers', async () => {
    let free = 3;
    const read = vi.fn(async () => view(free));
    const source = client(read);
    const hook = renderHook(() => useTeamPool(TEAM, { client: source }));
    await waitFor(() => expect(freeOf(hook.result.current.view)).toBe(3));
    for (const code of ['POOL_EMPTY', 'SHARE_IN_USE', 'PERMISSION_DENIED']) {
      free += 1;
      rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: code } });
      await act(async () => {
        await expect(
          hook.result.current.act(api => api.move(TEAM, id(1), 'storage', 41, 40))
        ).rejects.toMatchObject({ code });
      });
      await waitFor(() => expect(freeOf(hook.result.current.view)).toBe(free));
    }
    expect(read).toHaveBeenCalledTimes(4);
  });

  it('reads a crowd of signals together: the first at once, the rest in one', async () => {
    let free = 3;
    const read = vi.fn(async () => view(free));
    const source = client(read);
    const hook = renderHook(() => useTeamPool(TEAM, { client: source }));
    await waitFor(() => expect(freeOf(hook.result.current.view)).toBe(3));
    vi.useFakeTimers();
    try {
      for (let file = 0; file < 100; file += 1) await usage();
      expect(read).toHaveBeenCalledTimes(2);
      free = 9;
      await act(async () => vi.advanceTimersByTimeAsync(2_000));
      expect(read).toHaveBeenCalledTimes(3);
      expect(freeOf(hook.result.current.view)).toBe(9);
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opened again asks anew, though an action had overtaken the read before', async () => {
    const early = deferred<TeamPool>();
    const read = vi
      .fn<TeamPoolClient['read']>()
      .mockResolvedValueOnce(view(3))
      .mockReturnValueOnce(early.promise)
      .mockResolvedValue(view(8));
    const source = client(read);
    const first = renderHook(() => useTeamPool(TEAM, { client: source }));
    await waitFor(() => expect(freeOf(first.result.current.view)).toBe(3));
    first.unmount();
    const second = renderHook(() => useTeamPool(TEAM, { client: source }));
    await act(async () => {
      await second.result.current.act(async () => view(5));
    });
    second.unmount();
    await act(async () => early.resolve(view(3)));
    const third = renderHook(() => useTeamPool(TEAM, { client: source }));
    await waitFor(() => expect(freeOf(third.result.current.view)).toBe(8));
  });

  it('forgets everything with the private cache', async () => {
    let free = 3;
    const source = client(async () => view(free));
    const hook = renderHook(() => useTeamPool(TEAM, { client: source }));
    await waitFor(() => expect(freeOf(hook.result.current.view)).toBe(3));
    free = 4;
    await act(async () => setPrivateCacheScope(id(9), 'other'));
    await waitFor(() => expect(freeOf(hook.result.current.view)).toBe(4));
  });
});
