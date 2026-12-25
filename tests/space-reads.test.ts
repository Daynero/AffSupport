// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  SPACE_READ_FRESH_MS,
  invalidateSpaceReads,
  spaceRead,
  spaceWriteSeen
} from '../apps/web/src/api/space-reads';
import { installFetchActivity } from '../apps/web/src/lib/fetch-activity';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';

const SITE = 'https://project.supabase.co';
let visibility: DocumentVisibilityState = 'visible';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** A read of the folder tree that counts its requests and answers with their number. */
function counter() {
  let calls = 0;
  const signals: AbortSignal[] = [];
  const run = vi.fn(async (signal: AbortSignal) => {
    signals.push(signal);
    calls += 1;
    return calls;
  });
  const read = (options: { signal?: AbortSignal; fresh?: number } = {}) =>
    spaceRead('team', 'list_team_folder_tree', null, ['files'], run, options);
  return { run, read, signals };
}

beforeEach(() => {
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  setPrivateCacheScope('person-a', 'access');
  invalidateSpaceReads(null);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('asks once for callers asking together, and keeps the answer fresh for 30 s', async () => {
  vi.useFakeTimers();
  const { run, read } = counter();
  const [a, b, c] = await Promise.all([read(), read(), read()]);
  expect([a, b, c]).toEqual([1, 1, 1]);
  vi.advanceTimersByTime(SPACE_READ_FRESH_MS - 1);
  expect(await read()).toBe(1);
  vi.advanceTimersByTime(1);
  expect(await read()).toBe(2);
  expect(run).toHaveBeenCalledTimes(2);
});

it('only joins callers asking together when the read is polled (fresh: 0)', async () => {
  const { run, read } = counter();
  expect(await Promise.all([read({ fresh: 0 }), read({ fresh: 0 })])).toEqual([1, 1]);
  expect(await read({ fresh: 0 })).toBe(2);
  expect(run).toHaveBeenCalledTimes(2);
});

it('never keeps a failure', async () => {
  const run = vi
    .fn<(signal: AbortSignal) => Promise<string>>()
    .mockRejectedValueOnce(Object.assign(new Error('TEAM_TRANSPORT_UNAVAILABLE'), { code: 'X' }))
    .mockResolvedValue('tree');
  const read = () => spaceRead('team', 'list_team_folder_tree', null, ['files'], run);
  await expect(read()).rejects.toThrow('TEAM_TRANSPORT_UNAVAILABLE');
  expect(await read()).toBe('tree');
  expect(run).toHaveBeenCalledTimes(2);
});

it('keys by the arguments in any key order, and by the space', async () => {
  const run = vi.fn(async () => 'page');
  await spaceRead('team', 'list_team_labels', { a: 1, b: 2 }, ['labels'], run);
  await spaceRead('team', 'list_team_labels', { b: 2, a: 1 }, ['labels'], run);
  expect(run).toHaveBeenCalledTimes(1);
  await spaceRead('team', 'list_team_labels', { a: 1, b: 3 }, ['labels'], run);
  await spaceRead('other', 'list_team_labels', { a: 1, b: 2 }, ['labels'], run);
  expect(run).toHaveBeenCalledTimes(3);
});

it('a write of this space makes its reads fresh, even one under way when it was sent', async () => {
  const first = deferred<string>();
  const run = vi
    .fn<(signal: AbortSignal) => Promise<string>>()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue('after');
  const read = () => spaceRead('team', 'list_team_folder_tree', null, ['files'], run);
  const before = read();
  // The folder is created while the first read is still on its way.
  spaceWriteSeen('POST', `${SITE}/rest/v1/rpc/create_team_folder`, '{"p_team":"team"}');
  first.resolve('before');
  expect(await before).toBe('before');
  // The read asked after the write never gets the answer older than it (US2.4).
  expect(await read()).toBe('after');
  expect(await read()).toBe('after');
  expect(run).toHaveBeenCalledTimes(2);
});

it('a write drops only what it can change, and a write it cannot place drops the space', async () => {
  const tree = counter();
  const accounts = vi.fn(async () => 'accounts');
  const readAccounts = () => spaceRead('team', 'list_team_accounts', null, ['accounts'], accounts);
  await tree.read();
  await readAccounts();
  // A read sent as POST is not a write; another space's write is not this space's.
  spaceWriteSeen('POST', `${SITE}/rest/v1/rpc/list_team_members`, '{"p_team":"team"}');
  spaceWriteSeen('POST', `${SITE}/rest/v1/rpc/rename_team_folder`, '{"p_team":"other"}');
  spaceWriteSeen('POST', `${SITE}/rest/v1/rpc/ingest_analytics_events`, '{}');
  spaceWriteSeen('POST', `${SITE}/rest/v1/rpc/create_team_task`, '{"p_team":"team"}');
  await tree.read();
  await readAccounts();
  expect(tree.run).toHaveBeenCalledTimes(1);
  expect(accounts).toHaveBeenCalledTimes(1);
  // A name that says nothing known: every set of the space is read again.
  spaceWriteSeen('POST', `${SITE}/rest/v1/rpc/assistant_card_confirmed`, '{"p_card":"c"}');
  await tree.read();
  await readAccounts();
  expect(tree.run).toHaveBeenCalledTimes(2);
  expect(accounts).toHaveBeenCalledTimes(2);
});

it('sees writes where every request passes: when sent and again when answered', async () => {
  const answers: Array<(response: Response) => void> = [];
  window.fetch = vi.fn(
    () => new Promise<Response>(resolve => answers.push(resolve))
  ) as unknown as typeof fetch;
  installFetchActivity();
  const { run, read } = counter();
  await read();
  const write = window.fetch(`${SITE}/rest/v1/rpc/move_team_material`, {
    method: 'POST',
    body: '{"p_team":"team"}'
  });
  expect(await read()).toBe(2);
  answers[0]!(new Response('{}'));
  await write;
  expect(await read()).toBe(3);
  expect(run).toHaveBeenCalledTimes(3);
});

it('a Realtime signal drops the sets of its domain', async () => {
  const { run, read } = counter();
  await read();
  invalidateSpaceReads('team', ['accounts']);
  await read();
  expect(run).toHaveBeenCalledTimes(1);
  invalidateSpaceReads('team', ['files']);
  await read();
  expect(run).toHaveBeenCalledTimes(2);
});

it('another person, or a new access scope, never sees the answer read for the last one', async () => {
  const { run, read } = counter();
  await read();
  setPrivateCacheScope('person-b', 'access');
  expect(await read()).toBe(2);
  setPrivateCacheScope('person-b', 'access-2');
  expect(await read()).toBe(3);
  expect(run).toHaveBeenCalledTimes(3);
});

it("one caller's abort leaves the shared request to the others; the last one ends it", async () => {
  const answer = deferred<number>();
  const signals: AbortSignal[] = [];
  const run = vi.fn((signal: AbortSignal) => {
    signals.push(signal);
    return answer.promise;
  });
  const a = new AbortController();
  const b = new AbortController();
  const read = (signal: AbortSignal) =>
    spaceRead('team', 'list_team_accounts', null, ['accounts'], run, { signal });
  const first = read(a.signal);
  const second = read(b.signal);
  await Promise.resolve();
  a.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  expect(signals[0]!.aborted).toBe(false);
  answer.resolve(7);
  expect(await second).toBe(7);
  expect(run).toHaveBeenCalledTimes(1);

  const late = deferred<number>();
  run.mockImplementationOnce((signal: AbortSignal) => {
    signals.push(signal);
    return late.promise;
  });
  invalidateSpaceReads('team');
  const c = new AbortController();
  const third = read(c.signal);
  await Promise.resolve();
  c.abort();
  await expect(third).rejects.toMatchObject({ name: 'AbortError' });
  expect(signals[1]!.aborted).toBe(true);
});

it('a read asked in a hidden tab waits for the tab to come back, then asks once', async () => {
  visibility = 'hidden';
  const { run, read } = counter();
  const a = read();
  const b = read();
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
  expect(run).not.toHaveBeenCalled();
  visibility = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  expect(await Promise.all([a, b])).toEqual([1, 1]);
  expect(run).toHaveBeenCalledTimes(1);
});

it('a read older than the join limit is not joined: a retry asks again while the first hangs', async () => {
  vi.useFakeTimers();
  const hung = deferred<string>();
  const run = vi
    .fn<(signal: AbortSignal) => Promise<string>>()
    .mockReturnValueOnce(hung.promise)
    .mockResolvedValue('fresh');
  const read = () => spaceRead('team', 'list_team_accounts', null, ['accounts'], run);
  void read().catch(() => undefined);
  vi.advanceTimersByTime(10_000);
  expect(await read()).toBe('fresh');
  // The old answer arrives late: it neither replaces nor is kept.
  hung.resolve('old');
  await Promise.resolve();
  expect(await read()).toBe('fresh');
  expect(run).toHaveBeenCalledTimes(2);
});

it('a write that only queues work leaves its domains uncached for a moment after it answers', async () => {
  vi.useFakeTimers();
  const { run, read } = counter();
  spaceWriteSeen('POST', `${SITE}/rest/v1/rpc/start_team_bulk_trash_as_actor`, '{"p_team":"team"}');
  expect(await read()).toBe(1);
  expect(await read()).toBe(2);
  vi.advanceTimersByTime(10_001);
  expect(await read()).toBe(3);
  expect(await read()).toBe(3);
  expect(run).toHaveBeenCalledTimes(3);
});

it('get_my_space_access claims tariffs, so the tariff reads are dropped; a launch drops the tree', async () => {
  const tariff = vi.fn(async () => 'tariff');
  const readTariff = () =>
    spaceRead('team', 'get_team_tariff', null, ['storage', 'members'], tariff);
  await readTariff();
  spaceWriteSeen('POST', `${SITE}/rest/v1/rpc/get_my_space_access`, '{}');
  await readTariff();
  expect(tariff).toHaveBeenCalledTimes(2);
  const tree = counter();
  await tree.read();
  spaceWriteSeen('POST', `${SITE}/rest/v1/rpc/create_launch`, '{"p_team":"team"}');
  await tree.read();
  expect(tree.run).toHaveBeenCalledTimes(2);
});

it('a read that waited in a hidden tab is dropped when the person changed meanwhile', async () => {
  visibility = 'hidden';
  const { run, read } = counter();
  const pending = read();
  const outcome = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  setPrivateCacheScope('person-b', 'access');
  visibility = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  await outcome;
  expect(run).not.toHaveBeenCalled();
});
