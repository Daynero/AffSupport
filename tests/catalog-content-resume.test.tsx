// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogContentAction, CatalogContentReceipt } from '@video-compressor/shared';
import { TeamApiError } from '../apps/web/src/api/team';
import type { CatalogContentClient } from '../apps/web/src/api/catalog-content';
import {
  createCatalogContentStore,
  type CatalogContentBatch,
  type CatalogContentStoreDeps
} from '../apps/web/src/team/catalog-updater/content/catalogContentStore';
import { catalogContentRecordFor } from '../apps/web/src/team/catalog-updater/content/catalogContentRecord';
import {
  catalogContentProgressLine,
  catalogContentSummary
} from '../apps/web/src/team/catalog-updater/content/catalogContentSummary';
import { CatalogUpdaterFooter } from '../apps/web/src/team/catalog-updater/CatalogUpdaterToolbar';

/**
 * A1 (2026-12): a content change outlives its page. The batch is kept in this browser with the ids
 * it was asked with, the journal says what was made, and «Continue» never makes a change twice.
 */

const TEAM = '23000000-0000-4000-8000-0000000000aa';
const ACTOR = '47000000-0000-4000-8000-000000000001';
const id = (n: number) => `23000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const REVISION = 'a'.repeat(64);
const ACTION: CatalogContentAction = {
  kind: 'text',
  field: 'title',
  op: 'prefix',
  text: 'New '
};
const catalogs = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    catalogId: id(index + 1),
    name: `catalog ${index + 1}`,
    revision: REVISION
  }));

/** The server: one change a key, whatever number of times it is asked. */
function server() {
  const made = new Map<string, CatalogContentReceipt>();
  const writes = new Map<string, number>();
  const client: CatalogContentClient = {
    preview: vi.fn(async () => {
      throw new TeamApiError('NOT_FOUND', false);
    }),
    apply: vi.fn(async request => {
      const known = made.get(request.changeId);
      if (known) return known;
      writes.set(request.catalogId, (writes.get(request.catalogId) ?? 0) + 1);
      const receipt: CatalogContentReceipt = {
        changeId: request.changeId,
        catalogId: request.catalogId,
        batchId: request.batchId,
        kind: 'text',
        state: 'applied',
        rows: 3,
        undoUntil: null,
        undoable: true
      };
      made.set(request.changeId, receipt);
      return receipt;
    }),
    undo: vi.fn(async request => {
      const change = made.get(request.changeId);
      if (!change) throw new TeamApiError('NOT_FOUND', false);
      const receipt = { ...change, state: 'undone' as const, undoable: false };
      made.set(request.changeId, receipt);
      return receipt;
    }),
    status: vi.fn(async request => ({
      receipts: (request.changeIds ?? []).flatMap((changeId: string) => made.get(changeId) ?? [])
    }))
  };
  return { client, made, writes };
}

const page = (client: CatalogContentClient, deps: Partial<CatalogContentStoreDeps> = {}) => {
  const store = createCatalogContentStore({
    client,
    teamId: TEAM,
    actorId: () => ACTOR,
    wait: async () => undefined,
    record: catalogContentRecordFor(ACTOR, TEAM, localStorage),
    ...deps
  });
  store.subscribe(() => undefined);
  return store;
};
const stage = (store: ReturnType<typeof page>, wanted: CatalogContentBatch['stage']) =>
  vi.waitFor(() => expect(store.getSnapshot().batch?.stage).toBe(wanted));
const line = (batch: CatalogContentBatch) =>
  catalogContentProgressLine(batch, catalogContentSummary(batch), (key, values) =>
    key === 'catalogContentProgress' ? `Changed ${values!.done} of ${values!.total}` : key
  );

/** Runs five catalogs until the third call, whose answer never reaches the page. */
async function closedInTheMiddle(world: ReturnType<typeof server>, arrived: boolean) {
  const answer = world.client.apply;
  const lost = vi.fn<CatalogContentClient['apply']>(async request => {
    if (request.catalogId === id(1) || request.catalogId === id(2)) return answer(request);
    if (arrived && request.catalogId === id(3)) await answer(request);
    return new Promise<never>(() => undefined);
  });
  const store = page({ ...world.client, apply: lost });
  store.start({ action: ACTION, catalogs: catalogs(5) });
  await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(4));
  // The page is gone: nothing it still holds may speak again.
  store.reset();
  return lost;
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'en');
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('a content change after its page was closed', () => {
  it('comes back paused with what the server made, and «Continue» makes nothing twice', async () => {
    const world = server();
    const before = await closedInTheMiddle(world, true);
    const store = page(world.client);
    await vi.waitFor(() => expect(line(store.getSnapshot().batch!)).toBe('Changed 3 of 5'));
    expect(store.getSnapshot().batch?.stage).toBe('paused');
    // Nothing is on its way while it waits for a word.
    expect(store.getSnapshot().changing.size).toBe(0);
    expect(store.busy()).toBe(false);
    expect(store.start({ action: ACTION, catalogs: catalogs(1) })).toBe(false);

    vi.mocked(world.client.apply).mockClear();
    expect(store.resume()).toBe(true);
    await stage(store, 'done');
    expect(vi.mocked(world.client.apply).mock.calls.map(([r]) => r.catalogId)).toEqual([
      id(4),
      id(5)
    ]);
    // The fourth was asked for before the page closed: the same change, the same id.
    expect(vi.mocked(world.client.apply).mock.calls[0]![0].changeId).toBe(
      before.mock.calls.find(([r]) => r.catalogId === id(4))![0].changeId
    );
    expect([...world.writes.values()]).toEqual([1, 1, 1, 1, 1]);
  });

  it('without an answer from the journal «Continue» repeats the same id, and it is still one change', async () => {
    const world = server();
    await closedInTheMiddle(world, true);
    const store = page({
      ...world.client,
      status: vi.fn(async () => {
        throw new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true);
      })
    });
    await stage(store, 'paused');
    store.resume();
    await stage(store, 'done');
    expect(store.getSnapshot().batch!.items.every(item => item.phase === 'changed')).toBe(true);
    expect(world.writes.get(id(3))).toBe(1);
  });

  it('gives back what was made, and leaves the catalogs it never reached alone', async () => {
    const world = server();
    await closedInTheMiddle(world, true);
    const store = page(world.client);
    await vi.waitFor(() => expect(line(store.getSnapshot().batch!)).toBe('Changed 3 of 5'));
    vi.mocked(world.client.apply).mockClear();
    expect(store.undo()).toBe(true);
    await stage(store, 'undone');
    expect(world.client.apply).not.toHaveBeenCalled();
    const summary = catalogContentSummary(store.getSnapshot().batch!);
    expect(summary).toMatchObject({ reverted: 3, notReverted: 0 });
  });

  it('a revert cut in the middle goes on as a revert', async () => {
    const world = server();
    let answered = 0;
    const first = page({
      ...world.client,
      undo: vi.fn(async request =>
        answered++ === 0 ? world.client.undo(request) : new Promise<never>(() => undefined)
      )
    });
    first.start({ action: ACTION, catalogs: catalogs(3) });
    await stage(first, 'done');
    first.undo();
    await vi.waitFor(() => expect(first.getSnapshot().batch!.items[0]!.phase).toBe('reverted'));
    first.reset();
    const store = page(world.client);
    await stage(store, 'paused');
    expect(store.getSnapshot().batch?.resume).toBe('undo');
    store.resume();
    await stage(store, 'undone');
    expect(store.getSnapshot().batch!.items.every(item => item.phase === 'reverted')).toBe(true);
  });

  it('writes the id down before the server is asked', async () => {
    const world = server();
    const stored: boolean[] = [];
    const store = page({
      ...world.client,
      apply: vi.fn(async request => {
        const raw = localStorage.getItem(catalogContentRecordFor(ACTOR, TEAM, localStorage).key)!;
        stored.push(raw.includes(request.changeId));
        // The names stay on the page.
        expect(raw).not.toContain('catalog 1');
        return world.client.apply(request);
      })
    });
    store.start({ action: ACTION, catalogs: catalogs(2) });
    await stage(store, 'done');
    expect(stored).toEqual([true, true]);
  });

  it('asks before the page is left while it runs, and not after', async () => {
    const world = server();
    let answer!: () => void;
    const store = page({
      ...world.client,
      apply: vi.fn(async request => {
        await new Promise<void>(resolve => (answer = resolve));
        return world.client.apply(request);
      })
    });
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    store.start({ action: ACTION, catalogs: catalogs(1) });
    expect(leave()).toBe(true);
    answer();
    await stage(store, 'done');
    await vi.waitFor(() => expect(leave()).toBe(false));
  });

  it('a finished change keeps its way back after a reload, and «Hide» forgets it', async () => {
    const world = server();
    const first = page(world.client);
    first.start({ action: ACTION, catalogs: catalogs(2) });
    await stage(first, 'done');
    const store = page(world.client);
    expect(catalogContentSummary(store.getSnapshot().batch!).undoable).toBe(2);
    store.dismiss();
    expect(page(world.client).getSnapshot().batch).toBeNull();
  });

  it.each([
    ['not JSON', () => '{'],
    ['another version', (raw: string) => raw.replace('"v":1', '"v":9')],
    ['a damaged id', (raw: string) => raw.replace(id(1), 'x')],
    ['an action it does not know', (raw: string) => raw.replace('"prefix"', '"shout"')],
    [
      'an old one',
      (raw: string) => raw.replace(/"savedAt":\d+/u, `"savedAt":${Date.now() - 31 * 86_400_000}`)
    ]
  ])('drops a record it cannot use without a word: %s', async (_, damage) => {
    const world = server();
    await closedInTheMiddle(world, false);
    const { key } = catalogContentRecordFor(ACTOR, TEAM, localStorage);
    localStorage.setItem(key, damage(localStorage.getItem(key)!));
    expect(page(world.client).getSnapshot().batch).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('keeps an unfinished change for less than the server does, from its start', async () => {
    const world = server();
    await closedInTheMiddle(world, false);
    const { key } = catalogContentRecordFor(ACTOR, TEAM, localStorage);
    localStorage.setItem(
      key,
      localStorage
        .getItem(key)!
        .replace(/"savedAt":\d+/u, `"savedAt":${Date.now() - 27 * 86_400_000}`)
        .replace(/"startedAt":\d+/u, `"startedAt":${Date.now() - 27 * 86_400_000}`)
    );
    expect(page(world.client).getSnapshot().batch).not.toBeNull();
    // Written again yesterday, but begun when the server's journal is about to forget it.
    localStorage.setItem(
      key,
      localStorage
        .getItem(key)!
        .replace(/"savedAt":\d+/u, `"savedAt":${Date.now() - 86_400_000}`)
        .replace(/"startedAt":\d+/u, `"startedAt":${Date.now() - 29 * 86_400_000}`)
    );
    expect(page(world.client).getSnapshot().batch).toBeNull();
  });

  it('another person on the same browser does not see it', async () => {
    await closedInTheMiddle(server(), false);
    const other = '47000000-0000-4000-8000-000000000002';
    const store = page(server().client, {
      actorId: () => other,
      record: catalogContentRecordFor(other, TEAM, localStorage)
    });
    expect(store.getSnapshot().batch).toBeNull();
  });
});

/** `navigator.locks` as two tabs of one browser see it: one holder, the rest wait their turn. */
function lockManager() {
  let held = false;
  const waiting: (() => void)[] = [];
  const release = () => {
    held = false;
    waiting.shift()?.();
  };
  const request = async (
    _name: string,
    second: LockOptions | ((lock: unknown) => unknown),
    third?: (lock: unknown) => unknown
  ) => {
    const run = (typeof second === 'function' ? second : third)!;
    if (held) {
      if (typeof second !== 'function' && second.ifAvailable) return run(null);
      await new Promise<void>(resolve => waiting.push(resolve));
    }
    held = true;
    try {
      return await run({});
    } finally {
      release();
    }
  };
  return { request } as unknown as Pick<LockManager, 'request'>;
}
const tellTabs = () =>
  window.dispatchEvent(
    new StorageEvent('storage', { key: catalogContentRecordFor(ACTOR, TEAM, localStorage).key })
  );

describe('two tabs', () => {
  it('only one runs the batch; the other shows it and does not start its own', async () => {
    const world = server();
    const locks = lockManager();
    const answers: (() => void)[] = [];
    const slow = vi.fn<CatalogContentClient['apply']>(async request => {
      await new Promise<void>(resolve => answers.push(resolve));
      return world.client.apply(request);
    });
    const first = page({ ...world.client, apply: slow }, { locks });
    first.start({ action: ACTION, catalogs: catalogs(3) });
    await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(2));

    const apply = vi.fn(world.client.apply);
    const second = page({ ...world.client, apply }, { locks });
    await stage(second, 'applying');
    expect(second.busy()).toBe(true);
    expect(second.resume()).toBe(false);
    expect(second.start({ action: ACTION, catalogs: catalogs(1) })).toBe(false);

    answers.splice(0).forEach(answer => answer());
    await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(3));
    tellTabs();
    expect(catalogContentSummary(second.getSnapshot().batch!).changed).toBe(2);
    answers.splice(0).forEach(answer => answer());
    await stage(first, 'done');
    await stage(second, 'done');
    expect(apply).not.toHaveBeenCalled();
  });
});

it('the strip says how far it came, with «Continue» and «Revert»', () => {
  const onResume = vi.fn();
  const onRevert = vi.fn();
  render(
    <CatalogUpdaterFooter
      selected={0}
      hidden={0}
      mayRun
      canConfigure
      pending={false}
      onConfigure={vi.fn()}
      onRunNow={vi.fn()}
      onClear={vi.fn()}
      content={{
        line: 'Changed 12 of 30',
        working: false,
        onResume,
        onRevert,
        onDismiss: vi.fn()
      }}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  fireEvent.click(screen.getByRole('button', { name: 'Revert' }));
  expect(onResume).toHaveBeenCalledOnce();
  expect(onRevert).toHaveBeenCalledOnce();
});
