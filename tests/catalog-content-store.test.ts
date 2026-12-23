// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type {
  CatalogContentAction,
  CatalogContentPreview,
  CatalogContentReceipt
} from '@video-compressor/shared';
import { TeamApiError } from '../apps/web/src/api/team';
import type { CatalogContentClient } from '../apps/web/src/api/catalog-content';
import {
  CONTENT_PARALLEL,
  createCatalogContentStore,
  type CatalogContentBatch
} from '../apps/web/src/team/catalog-updater/content/catalogContentStore';

/**
 * 091, wave 5: the client queue of «Change content». One catalog a call, two at a time, the same
 * change id on a repeat, one re-read after SOURCE_CHANGED, and the same queue for the way back.
 */

const TEAM = '23000000-0000-4000-8000-0000000000aa';
const ACTOR = '47000000-0000-4000-8000-000000000001';
const id = (n: number) => `23000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const ACTION: CatalogContentAction = {
  kind: 'link',
  mode: 'replace',
  value: 'https://new.example/a'
};

const receipt = (
  request: { changeId: string; catalogId: string; batchId: string },
  patch: Partial<CatalogContentReceipt> = {}
): CatalogContentReceipt => ({
  changeId: request.changeId,
  catalogId: request.catalogId,
  batchId: request.batchId,
  kind: 'link',
  state: 'applied',
  rows: 3,
  undoUntil: null,
  undoable: true,
  ...patch
});

const preview = (catalogId: string, revision: string, state: 'ready' | 'skipped' = 'ready') =>
  ({
    catalogs: [
      {
        catalogId,
        revision,
        state,
        ...(state === 'skipped' ? { reason: 'updating' as const } : {}),
        rows: 3,
        changedRows: 3,
        problems: 0,
        disablesRefreshTexts: false
      }
    ],
    totals: { catalogs: 1, rows: 3 },
    examples: [],
    problems: [],
    problemCount: 0
  }) satisfies CatalogContentPreview;

function setup(overrides: Partial<CatalogContentClient> = {}) {
  let counter = 0;
  const client: CatalogContentClient = {
    preview: vi.fn(async () => preview(id(1), 'r2')),
    apply: vi.fn(async request => receipt(request)),
    undo: vi.fn(async request =>
      receipt(
        { changeId: request.undoId, catalogId: id(1), batchId: id(99) },
        {
          kind: 'undo',
          state: 'undone',
          undoable: false
        }
      )
    ),
    status: vi.fn(async () => ({ receipts: [] })),
    ...overrides
  };
  const onSettled = vi.fn();
  const store = createCatalogContentStore({
    client,
    teamId: TEAM,
    actorId: () => ACTOR,
    newId: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`,
    wait: async () => undefined,
    onSettled
  });
  return { client, store, onSettled };
}

const catalogs = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    catalogId: id(index + 1),
    name: `catalog ${index + 1}`,
    revision: 'r1'
  }));

const stage = (store: ReturnType<typeof setup>['store'], wanted: CatalogContentBatch['stage']) =>
  vi.waitFor(() => expect(store.getSnapshot().batch?.stage).toBe(wanted));

describe('catalog content queue', () => {
  it('writes one catalog a call, two at a time, and says which rows are changing', async () => {
    let inFlight = 0;
    let peak = 0;
    const release: (() => void)[] = [];
    const { client, store } = setup({
      apply: vi.fn(async request => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise<void>(resolve => release.push(resolve));
        inFlight -= 1;
        return receipt(request);
      })
    });
    expect(store.start({ action: ACTION, catalogs: catalogs(5) })).toBe(true);
    // A second group action waits for the first.
    expect(store.start({ action: ACTION, catalogs: catalogs(1) })).toBe(false);
    await vi.waitFor(() => expect(release).toHaveLength(CONTENT_PARALLEL));
    expect(store.getSnapshot().changing.size).toBe(5);
    await vi.waitFor(() => {
      release.splice(0).forEach(resolve => resolve());
      expect(store.getSnapshot().batch?.stage).toBe('done');
    });
    expect(peak).toBe(CONTENT_PARALLEL);
    expect(client.apply).toHaveBeenCalledTimes(5);
    expect(store.getSnapshot().changing.size).toBe(0);
    const calls = vi.mocked(client.apply).mock.calls.map(([request]) => request);
    // One batch id for the action, one change id for each catalog.
    expect(new Set(calls.map(request => request.batchId)).size).toBe(1);
    expect(new Set(calls.map(request => request.changeId)).size).toBe(5);
  });

  it('repeats a call that broke in transit with the same change id', async () => {
    const apply = vi
      .fn<CatalogContentClient['apply']>()
      .mockRejectedValueOnce(new TeamApiError('DELIVERY_UNAVAILABLE', true))
      .mockImplementation(async request => receipt(request));
    const { store, onSettled } = setup({ apply });
    store.start({ action: ACTION, catalogs: catalogs(1) });
    await stage(store, 'done');
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply.mock.calls[1]![0].changeId).toBe(apply.mock.calls[0]![0].changeId);
    expect(store.getSnapshot().batch?.items[0]?.phase).toBe('changed');
    expect(onSettled).toHaveBeenCalledWith({
      kind: 'apply',
      content: 'link',
      changed: 1,
      skipped: 0,
      codes: []
    });
  });

  it('reads a catalog again once after SOURCE_CHANGED, then leaves it with «Changed»', async () => {
    const apply = vi
      .fn<CatalogContentClient['apply']>()
      .mockRejectedValueOnce(new TeamApiError('SOURCE_CHANGED', false))
      .mockImplementation(async request => receipt(request));
    const { client, store } = setup({ apply });
    store.start({ action: ACTION, catalogs: catalogs(1) });
    await stage(store, 'done');
    expect(client.preview).toHaveBeenCalledTimes(1);
    const [first, second] = apply.mock.calls.map(([request]) => request);
    expect(second!.revision).toBe('r2');
    // The revision differs, so the key is a new one: the server would refuse the old with the new.
    expect(second!.changeId).not.toBe(first!.changeId);
    expect(store.getSnapshot().batch?.items[0]?.phase).toBe('changed');

    const again = vi
      .fn<CatalogContentClient['apply']>()
      .mockRejectedValue(new TeamApiError('SOURCE_CHANGED', false));
    const second2 = setup({ apply: again });
    second2.store.start({ action: ACTION, catalogs: catalogs(1) });
    await stage(second2.store, 'done');
    expect(again).toHaveBeenCalledTimes(2);
    expect(second2.client.preview).toHaveBeenCalledTimes(1);
    expect(second2.store.getSnapshot().batch?.items[0]).toMatchObject({
      phase: 'skipped',
      skip: 'changed'
    });
  });

  it('skips a catalog the server holds with its word, and keeps going', async () => {
    const { store, onSettled } = setup({
      apply: vi.fn(async request =>
        request.catalogId === id(2)
          ? receipt(request, { state: 'skipped', reason: 'updating', undoable: false })
          : receipt(request)
      )
    });
    store.start({ action: ACTION, catalogs: catalogs(3) });
    await stage(store, 'done');
    const items = store.getSnapshot().batch!.items;
    expect(items.map(item => item.phase)).toEqual(['changed', 'skipped', 'changed']);
    expect(items[1]?.skip).toBe('updating');
    expect(onSettled).toHaveBeenCalledWith({
      kind: 'apply',
      content: 'link',
      changed: 2,
      skipped: 1,
      codes: ['updating']
    });
  });

  it('gives back every change of the batch, and says which one was changed later', async () => {
    const { client, store, onSettled } = setup({
      undo: vi.fn(async request => {
        if (request.changeId === store.getSnapshot().batch!.items[1]!.changeId)
          throw new TeamApiError('SOURCE_CHANGED', false);
        return receipt(
          { changeId: request.undoId, catalogId: id(1), batchId: id(99) },
          { kind: 'undo', state: 'undone', undoable: false }
        );
      })
    });
    store.start({ action: ACTION, catalogs: catalogs(3) });
    await stage(store, 'done');
    expect(store.undo()).toBe(true);
    await stage(store, 'undone');
    const items = store.getSnapshot().batch!.items;
    expect(items.map(item => item.phase)).toEqual(['reverted', 'changed', 'reverted']);
    expect(items[1]?.skip).toBe('changed_later');
    expect(client.undo).toHaveBeenCalledTimes(3);
    // The key of each undo is its own and stays the same on a repeat.
    const keys = vi.mocked(client.undo).mock.calls.map(([request]) => request.undoId);
    expect(new Set(keys).size).toBe(3);
    expect(onSettled).toHaveBeenLastCalledWith({
      kind: 'undo',
      content: 'link',
      changed: 2,
      skipped: 1,
      codes: ['SOURCE_CHANGED']
    });
  });

  it('does not say «reverted» for a catalog that was busy: it stays changed, with the word, and can be asked again', async () => {
    let busy = true;
    const { store } = setup({
      undo: vi.fn(async request =>
        receipt(
          { changeId: request.undoId, catalogId: id(1), batchId: id(99) },
          busy
            ? { kind: 'undo', state: 'skipped', reason: 'updating', undoable: false }
            : { kind: 'undo', state: 'undone', undoable: false }
        )
      )
    });
    store.start({ action: ACTION, catalogs: catalogs(1) });
    await stage(store, 'done');
    store.undo();
    await stage(store, 'undone');
    expect(store.getSnapshot().batch!.items[0]).toMatchObject({
      phase: 'changed',
      skip: 'updating',
      undoable: true
    });
    busy = false;
    expect(store.undo()).toBe(true);
    await vi.waitFor(() => expect(store.getSnapshot().batch!.items[0]?.phase).toBe('reverted'));
  });

  it('a revert of a change that is no longer there is «failed», not «gone», and a given-back one has no button', async () => {
    const { store } = setup({
      undo: vi.fn(async () => {
        throw new TeamApiError('NOT_FOUND', false);
      })
    });
    store.start({ action: ACTION, catalogs: catalogs(1) });
    await stage(store, 'done');
    store.undo();
    await stage(store, 'undone');
    expect(store.getSnapshot().batch!.items[0]?.skip).toBe('failed');
    const reverted = setup();
    reverted.store.start({ action: ACTION, catalogs: catalogs(1) });
    await stage(reverted.store, 'done');
    reverted.store.undo();
    await stage(reverted.store, 'undone');
    expect(reverted.store.undo()).toBe(false);
  });

  it('asks the journal before calling a change failed, and a repeat keeps the same key', async () => {
    const calls: string[] = [];
    let lost = true;
    const { client, store } = setup({
      apply: vi.fn(async request => {
        calls.push(request.changeId);
        if (lost) throw new TeamApiError('DELIVERY_UNAVAILABLE', true);
        return receipt(request);
      }),
      status: vi.fn(async () => ({ receipts: [] }))
    });
    store.start({ action: ACTION, catalogs: catalogs(1) });
    await stage(store, 'done');
    expect(client.status).toHaveBeenCalled();
    expect(store.getSnapshot().batch!.items[0]).toMatchObject({ phase: 'skipped', skip: 'failed' });
    lost = false;
    store.retrySkipped();
    await vi.waitFor(() => expect(store.getSnapshot().batch!.items[0]?.phase).toBe('changed'));
    expect(new Set(calls).size).toBe(1);
  });

  it('takes the receipt from the journal when the answer was lost but the change was made', async () => {
    const { store } = setup({
      apply: vi.fn(async () => {
        throw new TeamApiError('DELIVERY_UNAVAILABLE', true);
      }),
      status: vi.fn(async request => ({
        receipts: [
          receipt({
            changeId: request.changeIds![0]!,
            catalogId: id(1),
            batchId: id(99)
          })
        ]
      }))
    });
    store.start({ action: ACTION, catalogs: catalogs(1) });
    await stage(store, 'done');
    expect(store.getSnapshot().batch!.items[0]?.phase).toBe('changed');
  });

  it('retries the skipped ones through a fresh preview and writes only what is ready', async () => {
    let round = 0;
    const apply = vi.fn<CatalogContentClient['apply']>(async request => {
      if (request.catalogId === id(2) && round === 0)
        return receipt(request, { state: 'skipped', reason: 'queued', undoable: false });
      return receipt(request);
    });
    const { client, store } = setup({ apply });
    store.start({ action: ACTION, catalogs: catalogs(2) });
    await stage(store, 'done');
    expect(store.getSnapshot().batch!.items[1]?.skip).toBe('queued');
    round = 1;
    vi.mocked(client.preview).mockResolvedValueOnce(preview(id(2), 'r7'));
    expect(store.retrySkipped()).toBe(true);
    await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(3));
    await stage(store, 'done');
    const last = apply.mock.calls[2]![0];
    expect(last.catalogId).toBe(id(2));
    expect(last.revision).toBe('r7');
    expect(store.getSnapshot().batch!.items.map(item => item.phase)).toEqual([
      'changed',
      'changed'
    ]);
  });

  it('a catalog that had nothing to change says so, not «failed»', async () => {
    const { store } = setup({
      apply: vi.fn(async request =>
        receipt(request, { state: 'skipped', code: 'NO_CHANGE', rows: 0, undoable: false })
      )
    });
    store.start({ action: ACTION, catalogs: catalogs(1) });
    await stage(store, 'done');
    expect(store.getSnapshot().batch!.items[0]).toMatchObject({
      phase: 'skipped',
      skip: 'nothing'
    });
  });

  it.each([
    [{ kind: 'price', price: { from: 10, to: 20 }, discount: 'keep' }, 21, [20, 1]],
    [{ kind: 'text', field: 'title', op: 'prefix', text: 'New ' }, 6, [5, 1]],
    [{ kind: 'find', find: 'a', replace: 'b', in: ['title'] }, 6, [5, 1]],
    [ACTION, 21, [21]]
  ] as [CatalogContentAction, number, number[]][])(
    'reads the skipped ones again in packs its kind may ask for: %o',
    async (action, count, packs) => {
      let busy = true;
      const { client, store } = setup({
        apply: vi.fn(async request =>
          busy
            ? receipt(request, { state: 'skipped', reason: 'queued', undoable: false })
            : receipt(request)
        ),
        preview: vi.fn(async request => ({
          ...preview(id(1), 'r2'),
          catalogs: request.catalogIds.map(
            (catalogId: string) => preview(catalogId, 'r2').catalogs[0]!
          )
        }))
      });
      store.start({ action, catalogs: catalogs(count) });
      await stage(store, 'done');
      busy = false;
      expect(store.retrySkipped()).toBe(true);
      await stage(store, 'done');
      expect(
        vi.mocked(client.preview).mock.calls.map(([request]) => request.catalogIds.length)
      ).toEqual(packs);
      expect(store.getSnapshot().batch!.items.every(item => item.phase === 'changed')).toBe(true);
    }
  );

  it('forgets everything when another person signs in', async () => {
    const { store } = setup();
    store.start({ action: ACTION, catalogs: catalogs(1) });
    await stage(store, 'done');
    store.reset();
    expect(store.getSnapshot().batch).toBeNull();
  });
});
