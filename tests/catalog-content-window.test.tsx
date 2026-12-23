// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CatalogContentPreview, CatalogContentReceipt } from '@video-compressor/shared';
import type { CatalogRegistryRow } from '../apps/web/src/api/team';
import type { CatalogContentClient } from '../apps/web/src/api/catalog-content';

const { setPrivateCacheScope } = await import('../apps/web/src/team/private-cache-scope');
const { ToastProvider } = await import('../apps/web/src/components/toast');
const { CatalogContentWindow, CONTENT_PREVIEW_DELAY_MS } =
  await import('../apps/web/src/team/catalog-updater/content/CatalogContentWindow');
const { createCatalogContentStore } =
  await import('../apps/web/src/team/catalog-updater/content/catalogContentStore');

/**
 * 091, wave 5: the «Catalog content» window — the preview that waits for the person to stop typing,
 * the one primary, the queue's progress and the way back, and the tab of the video only where the
 * space can swap it.
 */

const TEAM = '23000000-0000-4000-8000-0000000000aa';
const ACTOR = '47000000-0000-4000-8000-000000000001';
const id = (n: number) => `23000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const row = (n: number) =>
  ({
    catalogId: id(n),
    name: `catalog ${n}`,
    videoId: `23000000-0000-4000-8000-0000000002${String(n).padStart(2, '0')}`,
    videoName: `video ${n}.mp4`
  }) as CatalogRegistryRow;

const entry = (n: number, patch: Record<string, unknown> = {}) => ({
  catalogId: id(n),
  revision: `r${n}`,
  state: 'ready' as const,
  rows: 4,
  changedRows: 4,
  problems: 0,
  disablesRefreshTexts: false,
  ...patch
});
const previewOf = (
  catalogs: ReturnType<typeof entry>[],
  extra: Partial<CatalogContentPreview> = {}
): CatalogContentPreview => ({
  catalogs: catalogs as CatalogContentPreview['catalogs'],
  totals: {
    catalogs: catalogs.filter(c => c.state === 'ready' && c.problems === 0).length,
    rows: catalogs.filter(c => c.state === 'ready' && c.problems === 0).length * 4
  },
  examples: [],
  problems: [],
  problemCount: 0,
  ...extra
});
const receipt = (
  request: { changeId: string; catalogId: string; batchId: string },
  patch: Partial<CatalogContentReceipt> = {}
): CatalogContentReceipt => ({
  changeId: request.changeId,
  catalogId: request.catalogId,
  batchId: request.batchId,
  kind: 'link',
  state: 'applied',
  rows: 4,
  undoUntil: null,
  undoable: true,
  ...patch
});

function setup(
  rows: CatalogRegistryRow[],
  overrides: Partial<CatalogContentClient> = {},
  props: Partial<React.ComponentProps<typeof CatalogContentWindow>> = {}
) {
  const client: CatalogContentClient = {
    preview: vi.fn(async request =>
      previewOf(
        request.catalogIds.map((c: string) => entry(rows.findIndex(r => r.catalogId === c) + 1))
      )
    ),
    apply: vi.fn(async request => receipt(request)),
    undo: vi.fn(async request =>
      receipt(
        { changeId: request.undoId, catalogId: id(1), batchId: id(90) },
        { kind: 'undo', state: 'undone', undoable: false }
      )
    ),
    status: vi.fn(async () => ({ receipts: [] })),
    ...overrides
  };
  const store = createCatalogContentStore({
    client,
    teamId: TEAM,
    actorId: () => ACTOR,
    wait: async () => undefined,
    onSettled: vi.fn()
  });
  const onClose = vi.fn();
  render(
    <ToastProvider>
      <CatalogContentWindow
        teamId={TEAM}
        rows={rows}
        store={store}
        source="menu"
        client={client}
        readLinks={async () =>
          new Map(rows.map((r, index) => [r.catalogId, `https://old.example/${index % 2}?utm=a`]))
        }
        onClose={onClose}
        {...props}
      />
    </ToastProvider>
  );
  return { client, store, onClose };
}

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const settle = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  setPrivateCacheScope(ACTOR, 'owner');
  localStorage.setItem('language', 'en');
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

describe('catalog content window', () => {
  it('previews only after the typing stops, and asks again for the last text', async () => {
    const { client } = setup([row(1)]);
    type('New link', 'https://a.example/');
    await settle(CONTENT_PREVIEW_DELAY_MS - 100);
    expect(client.preview).not.toHaveBeenCalled();
    type('New link', ' https://b.example/x ');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    expect(client.preview).toHaveBeenCalledTimes(1);
    // The pasted value is trimmed before it is asked about.
    expect(vi.mocked(client.preview).mock.calls[0]![0].action).toEqual({
      kind: 'link',
      mode: 'replace',
      value: 'https://b.example/x'
    });
    expect(await screen.findByText(/Will change: 1 catalog · 4 rows/)).toBeTruthy();
  });

  it('leaves out a catalog the manager already knows to be updating, and says so', async () => {
    setup(
      [row(1), row(2)],
      {},
      { busyOf: (r: { catalogId: string }) => (r.catalogId === id(2) ? 'updating' : null) }
    );
    type('New link', 'https://a.example/');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    expect(await screen.findByText(/Will change: 1 catalog/)).toBeTruthy();
    expect(screen.getByText('Skipped 1')).toBeTruthy();
  });

  it('cancels the call in the air when the text changes', async () => {
    const signals: AbortSignal[] = [];
    const { client } = setup([row(1)], {
      preview: vi.fn((_request, signal) => {
        signals.push(signal!);
        return new Promise<CatalogContentPreview>(() => undefined);
      })
    });
    type('New link', 'https://a.example/');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    expect(client.preview).toHaveBeenCalledTimes(1);
    type('New link', 'https://c.example/');
    expect(signals[0]!.aborted).toBe(true);
  });

  it('answers a link that will not pass with one word under the field, and asks nothing', async () => {
    const { client } = setup([row(1)]);
    type('New link', 'http://a.example/');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    expect(await screen.findByText('Not https')).toBeTruthy();
    type('New link', 'https://a.example/a b');
    expect(await screen.findByText('Space')).toBeTruthy();
    expect(client.preview).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Replace' }).hasAttribute('disabled')).toBe(true);
  });

  it('says nothing will change and keeps the primary off', async () => {
    setup([row(1)], {
      preview: vi.fn(async () => previewOf([entry(1, { state: 'nothing', changedRows: 0 })]))
    });
    type('New link', 'https://a.example/');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    expect(await screen.findByText('Nothing will change')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Replace' }).hasAttribute('disabled')).toBe(true);
  });

  it('marks what changes in an example by a line, not by colour alone', async () => {
    setup([row(1)], {
      preview: vi.fn(async () =>
        previewOf([entry(1)], {
          examples: [
            {
              catalogId: id(1),
              row: 0,
              field: 'link',
              before: 'https://old.example/p?utm=a',
              after: 'https://new.example/p?utm=a'
            }
          ]
        })
      )
    });
    type('New link', 'https://new.example/p?utm=a');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    await screen.findByText(/Will change/);
    expect(document.querySelector('del')?.textContent).toBe('old');
    expect(document.querySelector('ins')?.textContent).toBe('new');
  });

  it('lists the skipped catalogs with their word and counts only the ready ones', async () => {
    setup([row(1), row(2), row(3)], {
      preview: vi.fn(async () =>
        previewOf([entry(1), entry(2, { state: 'skipped', reason: 'updating' }), entry(3)])
      )
    });
    type('New link', 'https://a.example/');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    expect(await screen.findByText(/Will change: 2 catalogs · 8 rows/)).toBeTruthy();
    expect(screen.getByText('Skipped 1')).toBeTruthy();
    expect(screen.getByText('catalog 2')).toBeTruthy();
    expect(screen.getByText('Updating')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Replace in 2 catalogs' })).toBeTruthy();
  });

  it('replaces, closes itself on a full success, and the batch can still be given back', async () => {
    const { client, store, onClose } = setup([row(1), row(2)]);
    type('New link', 'https://a.example/');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    fireEvent.click(await screen.findByRole('button', { name: 'Replace in 2 catalogs' }));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(client.apply).toHaveBeenCalledTimes(2);
    expect(vi.mocked(client.apply).mock.calls[0]![0]).toMatchObject({
      action: { kind: 'link', mode: 'replace', value: 'https://a.example/' },
      revision: 'r1'
    });
    expect(store.undo()).toBe(true);
    await vi.waitFor(() => expect(store.getSnapshot().batch?.stage).toBe('undone'));
    expect(client.undo).toHaveBeenCalledTimes(2);
    expect(store.undo()).toBe(false);
  });

  it('reads «Now» again when a queue has ended', async () => {
    const readLinks = vi.fn(async () => new Map<string, string>());
    const { store } = setup([row(1)], {}, { readLinks });
    await vi.waitFor(() => expect(readLinks).toHaveBeenCalledTimes(1));
    store.start({
      action: { kind: 'link', mode: 'replace', value: 'https://c.example/' },
      catalogs: [{ catalogId: id(1), name: 'one', revision: 'r1' }]
    });
    await vi.waitFor(() => expect(readLinks.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it('applies on Enter in the field, as the primary button does', async () => {
    const { client } = setup([row(1)]);
    type('New link', 'https://a.example/');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: 'Replace' }).hasAttribute('disabled')).toBe(false)
    );
    fireEvent.keyDown(screen.getByLabelText('New link'), { key: 'Enter' });
    await vi.waitFor(() => expect(client.apply).toHaveBeenCalledTimes(1));
  });

  it('a window opened in the middle of a batch shows its progress, not the form', async () => {
    const release: (() => void)[] = [];
    const { store } = setup([row(1), row(2)], {
      apply: vi.fn(
        request =>
          new Promise<CatalogContentReceipt>(resolve =>
            release.push(() => resolve(receipt(request)))
          )
      )
    });
    store.start({
      action: { kind: 'link', mode: 'replace', value: 'https://b.example/' },
      catalogs: [
        { catalogId: id(1), name: 'one', revision: 'r1' },
        { catalogId: id(2), name: 'two', revision: 'r1' }
      ]
    });
    expect(await screen.findByRole('status')).toBeTruthy();
    expect(screen.queryByLabelText('New link')).toBeNull();
    release.forEach(done => done());
  });

  it('names what was skipped in a result, and offers to retry them', async () => {
    const { client } = setup([row(1), row(2)], {
      apply: vi.fn(async request =>
        request.catalogId === id(2)
          ? receipt(request, { state: 'skipped', reason: 'queued', undoable: false })
          : receipt(request)
      )
    });
    type('New link', 'https://a.example/');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    fireEvent.click(await screen.findByRole('button', { name: 'Replace in 2 catalogs' }));
    expect(await screen.findByText('Link replaced · 1 catalog, skipped 1')).toBeTruthy();
    expect(screen.getByText('Queued')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry skipped' })).toBeTruthy();
    expect(client.apply).toHaveBeenCalledTimes(2);
  });

  it('shows the link in full for one catalog and the summary for several', async () => {
    setup([row(1)]);
    expect(await screen.findByText('https://old.example/0?utm=a')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy();
    cleanup();
    setup([row(1), row(2), row(3)]);
    expect(await screen.findByText('3 catalogs · 2 different links')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Content of 3 catalogs' })).toBeTruthy();
  });

  it('finds everywhere, says where, and leaves out a place switched off', async () => {
    const { client } = setup([row(1)], {
      preview: vi.fn(async () =>
        previewOf([entry(1)], {
          found: { link: 4, title: 2, description: 0, price: 0 },
          examples: [
            { catalogId: id(1), row: 0, field: 'title', before: 'Polo a', after: 'Polo b' }
          ]
        })
      )
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Find → replace' }));
    type('Find', 'a');
    type('Replace with', 'b');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    const action = { kind: 'find', find: 'a', replace: 'b' };
    expect(vi.mocked(client.preview).mock.calls[0]![0].action).toEqual({
      ...action,
      in: ['link', 'title', 'description', 'price']
    });
    await screen.findByText(/Will change/);
    const places = within(screen.getByRole('list', { name: 'Where' })).getAllByRole('listitem');
    expect(places.map(place => place.textContent)).toEqual([
      'Link4',
      'Title2',
      'Description0',
      'Price0'
    ]);
    fireEvent.click(within(places[0]!).getByRole('checkbox'));
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    expect(vi.mocked(client.preview).mock.calls.at(-1)![0].action).toEqual({
      ...action,
      in: ['title', 'description', 'price']
    });
    expect(screen.getByRole('button', { name: 'Replace' })).toBeTruthy();
  });

  it('says so when it is found nowhere', async () => {
    setup([row(1)], {
      preview: vi.fn(async () =>
        previewOf([entry(1, { state: 'nothing', changedRows: 0 })], {
          found: { link: 0, title: 0, description: 0, price: 0 }
        })
      )
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Find → replace' }));
    type('Find', 'zzz');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    expect(await screen.findByText('No match')).toBeTruthy();
  });

  it('has a tab of the video only where the space can swap it', async () => {
    setup([row(1)]);
    expect(screen.queryByRole('tab', { name: 'Video' })).toBeNull();
    cleanup();
    const openSwap = vi.fn();
    setup(
      [row(1)],
      {},
      {
        reinsert: {
          offers: () => false,
          blockerOf: () => null,
          stateOf: () => null,
          open: vi.fn(),
          swapAvailable: true,
          swapOffers: () => true,
          previousVideoOf: () => null,
          openSwap
        }
      }
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Video' }));
    expect(await screen.findByRole('button', { name: 'Swap video' })).toBeTruthy();
    expect(within(screen.getByRole('dialog')).getByText('video 1.mp4')).toBeTruthy();
  });
});

describe('the price and text tabs (wave 5b)', () => {
  it('has the tabs in order: link, price, text, find', () => {
    setup([row(1)]);
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
      'Link',
      'Price',
      'Text',
      'Find → replace'
    ]);
  });

  it('previews a price range after the typing stops, and says the refresh turns off', async () => {
    const { client } = setup([row(1)], {
      preview: vi.fn(async () =>
        previewOf([entry(1, { disablesRefreshTexts: true })], {
          examples: [
            { catalogId: id(1), row: 0, field: 'price', before: '10,00 USD', after: '25,00 USD' }
          ]
        })
      )
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Price' }));
    type('Price from, $', '20');
    type('Price to, $', '30');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    expect(vi.mocked(client.preview).mock.calls[0]![0].action).toEqual({
      kind: 'price',
      price: { from: 20, to: 30 },
      discount: 'keep'
    });
    expect(await screen.findByText(/Will change: 1 catalog · 4 rows/)).toBeTruthy();
    expect(screen.getByText('25,00 USD')).toBeTruthy();
    expect(screen.getByText('Names, texts and prices: turns off')).toBeTruthy();
  });

  it('asks nothing for a range that is the wrong way round', async () => {
    const { client } = setup([row(1)]);
    fireEvent.click(screen.getByRole('tab', { name: 'Price' }));
    type('Price from, $', '30');
    type('Price to, $', '20');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    expect(client.preview).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Price to, $').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Less than «from»')).toBeTruthy();
  });

  it('keeps a price as typed: «12,5» is a word under the field, never 125', async () => {
    const { client } = setup([row(1)]);
    fireEvent.click(screen.getByRole('tab', { name: 'Price' }));
    type('Price to, $', '200');
    for (const typed of ['12,5', '12.99']) {
      type('Price from, $', typed);
      await settle(CONTENT_PREVIEW_DELAY_MS + 10);
      expect((screen.getByLabelText('Price from, $') as HTMLInputElement).value).toBe(typed);
      expect(screen.getByText('Whole number only')).toBeTruthy();
    }
    expect(client.preview).not.toHaveBeenCalled();
    type('Price from, $', '$10');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    expect(screen.queryByText('Whole number only')).toBeNull();
    expect(vi.mocked(client.preview).mock.calls[0]![0].action).toMatchObject({
      price: { from: 10, to: 200 }
    });
  });

  it('takes a discount range and applies the price with the primary', async () => {
    const { client, onClose } = setup([row(1), row(2)]);
    fireEvent.click(screen.getByRole('tab', { name: 'Price' }));
    type('Price from, $', '10');
    type('Price to, $', '10');
    fireEvent.click(screen.getByRole('radio', { name: 'From – to %' }));
    type('Discount from, %', '10');
    type('Discount to, %', '20');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    fireEvent.click(await screen.findByRole('button', { name: 'Change in 2 catalogs' }));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(vi.mocked(client.apply).mock.calls[0]![0].action).toEqual({
      kind: 'price',
      price: { from: 10, to: 10 },
      discount: { from: 10, to: 20 }
    });
  });

  it('previews a prefix and a suffix of the text', async () => {
    const { client } = setup([row(1)]);
    fireEvent.click(screen.getByRole('tab', { name: 'Text' }));
    type('Text', 'New ');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    expect(vi.mocked(client.preview).mock.calls[0]![0].action).toEqual({
      kind: 'text',
      field: 'title',
      op: 'prefix',
      text: 'New '
    });
    fireEvent.click(screen.getByRole('radio', { name: 'Description' }));
    fireEvent.click(screen.getByRole('radio', { name: 'At the end' }));
    type('Text', '!');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    expect(vi.mocked(client.preview).mock.calls.at(-1)![0].action).toEqual({
      kind: 'text',
      field: 'description',
      op: 'suffix',
      text: '!'
    });
  });

  it('names a price change in the result line', async () => {
    const { store } = setup([row(1)], {
      apply: vi.fn(async request => receipt(request, { kind: 'price' }))
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Price' }));
    type('Price from, $', '10');
    type('Price to, $', '20');
    await settle(CONTENT_PREVIEW_DELAY_MS + 10);
    fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
    await vi.waitFor(() => expect(store.getSnapshot().batch?.stage).toBe('done'));
    expect(store.noteOf(store.getSnapshot().batch!.items[0]!.changeId)).toBe('$10–20');
  });
});

describe('the cell editor is not in the manager', () => {
  it('is imported by nothing in the manager any more', () => {
    const dir = join(__dirname, '../apps/web/src/team/catalog-updater');
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(
      name => /\.tsx?$/u.test(name) && !name.endsWith('CatalogSheetEditor.tsx')
    );
    for (const name of files)
      expect(readFileSync(join(dir, name), 'utf8'), name).not.toMatch(/CatalogSheetEditor/u);
  });
});
