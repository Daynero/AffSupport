// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TeamApiError, teamApi } from '../apps/web/src/api/team';
import { analytics } from '../apps/web/src/analytics/service';
import { teamPoolApi } from '../apps/web/src/api/team-pool';
import { catalogManagerRoute } from '../apps/web/src/team/routes';
import { calmShare, shareSummary, shareView } from './fixtures/team-share';

/*
 * 079 quick catalogs: a remembered attempt the server never received must not wait for ever,
 * a refused submit goes back to the form, and a refused cancel is not retried every 2 s.
 */

const api = vi.hoisted(() => ({
  submit: vi.fn(),
  cancel: vi.fn(),
  cancelUnfinished: vi.fn(),
  read: vi.fn(),
  cancelRow: vi.fn(),
  retryRow: vi.fn(),
  list: vi.fn()
}));
const nav = vi.hoisted(() => ({ navigateTo: vi.fn() }));
vi.mock('../apps/web/src/lib/navigation', async importOriginal => {
  const real = await importOriginal<typeof import('../apps/web/src/lib/navigation')>();
  nav.navigateTo.mockImplementation(real.navigateTo);
  return { ...real, navigateTo: nav.navigateTo };
});
vi.mock('../apps/web/src/api/quick-catalogs', () => ({ quickCatalogApi: api }));
/** The member's rights; null is no team context, which hides nothing. */
const rights = vi.hoisted(() => ({ can: null as null | ((permission: string) => boolean) }));
vi.mock('../apps/web/src/team/TeamContext', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/team/TeamContext')>();
  return { ...actual, useOptionalTeam: () => (rights.can ? { can: rights.can, teams: [] } : null) };
});
const names = vi.hoisted(() => ({ nameTemplates: vi.fn(), restitch: vi.fn() }));
vi.mock('../apps/web/src/api/team', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/api/team')>();
  return {
    ...actual,
    launchApi: { ...actual.launchApi, nameTemplates: names.nameTemplates },
    teamApi: Object.assign(Object.create(actual.teamApi), {
      getRestitchDefaults: names.restitch
    })
  };
});
vi.mock('../apps/web/src/team/launches/LaunchCreativePicker', () => ({
  LaunchCreativePicker: ({ onChange }: { onChange: (patch: object) => void }) => (
    <>
      <button
        type="button"
        onClick={() =>
          onChange({ materialId: 'c0790000-0000-4000-8000-0000000000aa', creativeAlias: 'A' })
        }
      >
        pick creative
      </button>
      <button
        type="button"
        onClick={() =>
          onChange({
            materialId: 'c0790000-0000-4000-8000-0000000000aa',
            creativeAlias: 'A',
            creativeKind: 'video',
            creatives: ['aa', 'bb'].map((id, index) => ({
              materialId: `c0790000-0000-4000-8000-0000000000${id}`,
              alias: index ? 'B' : 'A',
              copies: 50,
              pinned: null
            }))
          })
        }
      >
        pick two videos
      </button>
    </>
  )
}));

const USER = 'c0790000-0000-4000-8000-000000000009';
vi.mock('../apps/web/src/auth/AuthContext', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/auth/AuthContext')>();
  return { ...actual, useOptionalAuth: () => ({ user: { id: USER } }) };
});

const runner = vi.hoisted(() => ({
  calls: [] as { active: boolean; sets: unknown[] }[],
  /** What the runner answers: this page's passes found no Soty on this computer. */
  away: false
}));
vi.mock('../apps/web/src/team/product-catalog/spaceCatalogVariants', async importOriginal => {
  const actual =
    await importOriginal<
      typeof import('../apps/web/src/team/product-catalog/spaceCatalogVariants')
    >();
  return {
    ...actual,
    useSpaceCatalogVariantRunner: (input: { active: boolean; sets: unknown[] }) => {
      runner.calls.push({ active: input.active, sets: input.sets });
      return runner.away;
    }
  };
});

const { QuickCatalogs, quickRowProgress, quickRowStatus, quickRowTrouble } =
  await import('../apps/web/src/team/launches/QuickCatalogs');
const { useQuickCatalogCancellation } =
  await import('../apps/web/src/team/launches/quickCatalogCancel');
const { QuickCatalogList } = await import('../apps/web/src/team/launches/QuickCatalogList');
const { rememberSpaceBackend, spaceStorageApi } = await import('../apps/web/src/api/space-storage');

const TEAM = 'c0790000-0000-4000-8000-000000000001';
const ACTOR = 'c0790000-0000-4000-8000-000000000002';
const KEY = 'c0790000-0000-4000-8000-000000000003';
const storageKey = `soty.quick-catalogs.${TEAM}.${ACTOR}`;

const renderCatalogs = () =>
  render(
    <QuickCatalogs
      teamId={TEAM}
      actorId={ACTOR}
      defaults={undefined}
      canRename={false}
      onClose={vi.fn()}
    />
  );

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('language', 'en');
  api.submit.mockReset();
  api.cancel.mockReset();
  api.cancelUnfinished.mockReset();
  rights.can = null;
  api.read.mockReset();
  api.cancelRow.mockReset();
  api.retryRow.mockReset();
  api.list.mockReset();
  names.nameTemplates.mockReset();
  names.nameTemplates.mockResolvedValue(null);
  names.restitch.mockReset();
  names.restitch.mockRejectedValue(new Error('offline'));
  runner.away = false;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('offers to start over when the server has nothing under the remembered key', async () => {
  localStorage.setItem(storageKey, KEY);
  api.read.mockResolvedValue(null);
  renderCatalogs();
  fireEvent.click(await screen.findByRole('button', { name: 'Start over' }));
  expect(localStorage.getItem(storageKey)).toBeNull();
  expect(screen.getByRole('button', { name: 'Create' })).toBeTruthy();
});

it('returns a refused submit to the form instead of a pending that never ends', async () => {
  api.submit.mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false));
  api.read.mockResolvedValue(null);
  renderCatalogs();
  fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
    target: { value: 'https://example.invalid/offer' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
  await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Create 1 catalog' })).toBeTruthy();
  expect(localStorage.getItem(storageKey)).toBeNull();
  expect((screen.getByRole('textbox', { name: 'Tracking link 1' }) as HTMLInputElement).value).toBe(
    'https://example.invalid/offer'
  );
});

it('a submit refused for room comes back filled, with the shortage to ask for', async () => {
  rememberSpaceBackend(TEAM, 'r2');
  vi.spyOn(spaceStorageApi, 'storageSummary').mockResolvedValue(shareSummary(calmShare(), 'share'));
  const read = vi.spyOn(teamPoolApi, 'read').mockResolvedValue(shareView(calmShare()));
  const ask = vi.spyOn(teamPoolApi, 'ask').mockResolvedValue(shareView(calmShare()));
  api.submit.mockRejectedValue(
    new TeamApiError('STORAGE_QUOTA_EXCEEDED', false, {
      needBytes: '84000000000',
      freeBytes: '14000000000',
      share: true
    } as never)
  );
  api.read.mockResolvedValue(null);
  try {
    renderCatalogs();
    const link = () => screen.getByRole('textbox', { name: 'Tracking link 1' }) as HTMLInputElement;
    fireEvent.change(link(), { target: { value: 'https://example.invalid/offer' } });
    fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Ask for 70 GB more' }));
    expect(ask).toHaveBeenCalledWith(TEAM, 'storage', 70);
    expect(screen.getByRole('alert').textContent).toContain('Needs 84 GB, 14 GB left.');
    expect(link().value).toBe('https://example.invalid/offer');
  } finally {
    read.mockRestore();
    ask.mockRestore();
    vi.mocked(spaceStorageApi.storageSummary).mockRestore();
    rememberSpaceBackend(TEAM, 'drive');
  }
});

it('counts the window: opened, sent, refused, and closed with nothing sent (091)', async () => {
  const track = vi.spyOn(analytics, 'track');
  const steps = () =>
    track.mock.calls.flatMap(([event, properties]) =>
      (properties as { flow_step?: string } | undefined)?.flow_step === 'catalog_manager_create'
        ? [
            `${event}:${(properties as { action_identifier?: string }).action_identifier}:${
              (properties as { item_count?: number }).item_count ?? ''
            }`
          ]
        : []
    );
  api.submit.mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false));
  api.read.mockResolvedValue(null);
  const view = renderCatalogs();
  expect(steps()).toEqual(['operation_started:opened:']);
  fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
    target: { value: 'https://example.invalid/offer' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  view.unmount();
  expect(steps()).toEqual([
    'operation_started:opened:',
    'operation_stage_completed:save_requested:1',
    'operation_stage_completed:conflict:',
    'operation_cancelled:opened:'
  ]);
  expect(JSON.stringify(track.mock.calls)).not.toContain('example.invalid');
  track.mockRestore();
});

it('counts a batch sent again under its key once, and a clean form as a new opening (091)', async () => {
  const track = vi.spyOn(analytics, 'track');
  const steps = () =>
    track.mock.calls.flatMap(([event, properties]) =>
      (properties as { flow_step?: string } | undefined)?.flow_step === 'catalog_manager_create'
        ? [`${event}:${(properties as { action_identifier?: string }).action_identifier}`]
        : []
    );
  api.submit.mockRejectedValueOnce(new TypeError('network'));
  api.submit.mockImplementation(async (_team: string, _actor: string, key: string) => ({
    id: key,
    attemptKey: key,
    canceled: false,
    rows: [{ ordinal: 1, catalogId: null, state: 'failed', name: null, url: null, errorCode: null }]
  }));
  api.read.mockResolvedValue(null);
  const view = renderCatalogs();
  fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
    target: { value: 'https://example.invalid/offer' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Repeat' }));
  const sent = [
    'operation_started:opened',
    'operation_stage_completed:save_requested',
    'operation_stage_completed:save_confirmed',
    'operation_completed:result_visible'
  ];
  await waitFor(() => expect(steps()).toEqual(sent));
  fireEvent.click(await screen.findByRole('button', { name: 'New batch' }));
  view.unmount();
  expect(steps()).toEqual([...sent, 'operation_started:opened', 'operation_cancelled:opened']);
  track.mockRestore();
});

it('names each row the way the server will, and counts what it will make', async () => {
  names.nameTemplates.mockResolvedValue({
    version: '1',
    campaign: null,
    catalog: [
      { kind: 'field', field: 'creative' },
      { kind: 'text', text: '_n' },
      { kind: 'field', field: 'ordinal' }
    ]
  });
  renderCatalogs();
  expect(screen.getByText('Catalog 1')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  expect(await screen.findByText('A_n1')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
  expect(screen.getByText('Catalog 2')).toBeTruthy();
  expect(screen.getByText('A_n2')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Create 2 catalogs' })).toBeTruthy();
});

it('names the rows by the member’s own template and sends it with the batch (1.8.2)', async () => {
  const { catalogPreferenceKey } =
    await import('../apps/web/src/team/product-catalog/catalogPreferences');
  const own = [
    { kind: 'text', text: 'MY_' },
    { kind: 'field', field: 'creative' }
  ];
  localStorage.setItem(catalogPreferenceKey('name', ACTOR, TEAM)!, JSON.stringify(own));
  names.nameTemplates.mockResolvedValue({
    version: '1',
    campaign: null,
    catalog: [{ kind: 'text', text: 'SPACE_' }]
  });
  api.submit.mockReturnValue(new Promise(() => undefined));
  api.read.mockResolvedValue(null);
  renderCatalogs();
  fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
    target: { value: 'https://example.invalid/offer' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  expect(await screen.findByText('MY_A')).toBeTruthy();
  expect(screen.queryByText('SPACE_')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
  await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
  expect(api.submit.mock.calls[0]![4]).toEqual(own);
});

it('without a space template the row shows the standing catalog name', async () => {
  renderCatalogs();
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  expect(await screen.findByText('A_vN_catalog')).toBeTruthy();
});

it('the variant is not promised before the catalog exists (beta 2026-12-02)', async () => {
  renderCatalogs();
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  expect(await screen.findByText('A_vN_catalog')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
  expect(screen.getAllByText('A_vN_catalog')).toHaveLength(2);
});

it('says on the row what a started row still lacks, and skips empty rows', async () => {
  renderCatalogs();
  fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
    target: { value: 'https://example.invalid/offer' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
  expect(screen.getByRole('alert').textContent).toBe('Add a creative');
  expect(api.submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByRole('button', { name: 'pick creative' })[0]!);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('shows each row in place: ready with its link, the rest still working, and copies all links', async () => {
  localStorage.setItem(storageKey, KEY);
  api.read.mockResolvedValue({
    id: KEY,
    attemptKey: KEY,
    canceled: false,
    rows: [
      {
        ordinal: 1,
        catalogId: 'c0790000-0000-4000-8000-0000000000c1',
        state: 'ready',
        name: 'A_v1_catalog',
        url: 'https://catalog.example.invalid/a.xlsx',
        errorCode: null
      },
      { ordinal: 2, catalogId: null, state: 'running', name: null, url: null, errorCode: null }
    ]
  });
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  renderCatalogs();
  expect(await screen.findByText('A_v1_catalog')).toBeTruthy();
  expect(screen.getByText('Catalog 2')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Copy all links' }));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith('A_v1_catalog — https://catalog.example.invalid/a.xlsx')
  );
});

it('a ready row copies the address and opens the catalog in the manager (096)', async () => {
  localStorage.setItem(storageKey, KEY);
  api.read.mockResolvedValue({
    id: KEY,
    attemptKey: KEY,
    canceled: false,
    rows: [
      {
        ordinal: 1,
        catalogId: 'c0790000-0000-4000-8000-0000000000c1',
        state: 'ready',
        name: 'A_v1_catalog',
        url: 'https://catalog.example.invalid/a.xlsx',
        errorCode: null
      }
    ]
  });
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  renderCatalogs();
  await screen.findByText('A_v1_catalog');
  fireEvent.click(screen.getByRole('button', { name: 'Copy address' }));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith('https://catalog.example.invalid/a.xlsx')
  );
  fireEvent.click(screen.getByRole('button', { name: 'Open in manager' }));
  expect(nav.navigateTo).toHaveBeenCalledWith(
    catalogManagerRoute(TEAM, 'c0790000-0000-4000-8000-0000000000c1')
  );
});

const twoRows = (second: 'running' | 'canceled') => ({
  id: KEY,
  attemptKey: KEY,
  canceled: false,
  rows: [
    {
      ordinal: 1,
      catalogId: 'c0790000-0000-4000-8000-0000000000c1',
      state: 'ready',
      name: 'A_v1_catalog',
      url: 'https://catalog.example.invalid/a.xlsx',
      errorCode: null
    },
    { ordinal: 2, catalogId: null, state: second, name: null, url: null, errorCode: null }
  ]
});

it('forgets a finished batch, so the next open is a new form; the list keeps it', async () => {
  localStorage.setItem(storageKey, KEY);
  api.read.mockResolvedValue(twoRows('canceled'));
  renderCatalogs();
  expect(await screen.findByText('A_v1_catalog')).toBeTruthy();
  await waitFor(() => expect(localStorage.getItem(storageKey)).toBeNull());
  cleanup();
  renderCatalogs();
  expect(screen.getByRole('button', { name: 'Create' })).toBeTruthy();
});

it('removes one row at once, before the server answers (US2.6)', async () => {
  rememberSpaceBackend(TEAM, 'r2');
  localStorage.setItem(storageKey, KEY);
  api.read.mockResolvedValue(twoRows('running'));
  let answer!: (value: unknown) => void;
  api.cancelRow.mockReturnValue(new Promise(resolve => (answer = resolve)));
  renderCatalogs();
  expect(await screen.findByText('A_v1_catalog')).toBeTruthy();
  // The footer stops what is not made: it promises nothing about the ready catalog.
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  const deleteButton = screen.getByRole('button', { name: 'Delete catalog 2' });
  // Deleting, not dismissing: a trash can, never a cross.
  expect(deleteButton.querySelector('svg.lucide-trash-2')).toBeTruthy();
  fireEvent.click(deleteButton);
  expect(screen.getByText('Canceled')).toBeTruthy();
  expect(api.cancelRow).toHaveBeenCalledWith(TEAM, ACTOR, KEY, 2);
  // Every row is now settled: the batch is done and offers a new one, or just closing.
  expect(screen.getByRole('button', { name: 'New batch' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  await act(async () => answer(twoRows('canceled')));
  expect(screen.queryByRole('button', { name: 'Delete catalog 2' })).toBeNull();
  rememberSpaceBackend(TEAM, 'drive');
});

it('without the right to delete there is no bin on a ready catalog; an unmade row keeps it', async () => {
  rememberSpaceBackend(TEAM, 'r2');
  rights.can = permission => permission !== 'delete';
  localStorage.setItem(storageKey, KEY);
  api.read.mockResolvedValue(twoRows('running'));
  renderCatalogs();
  expect(await screen.findByText('A_v1_catalog')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Delete catalog 1' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Delete catalog 2' })).toBeTruthy();
  rememberSpaceBackend(TEAM, 'drive');
});

it('a ready catalog’s bin asks by its name and trashes the material, not the row', async () => {
  rememberSpaceBackend(TEAM, 'r2');
  rights.can = () => true;
  localStorage.setItem(storageKey, KEY);
  api.read.mockResolvedValue(twoRows('running'));
  const effect = vi
    .spyOn(spaceStorageApi, 'deletionEffect')
    .mockResolvedValue({ leaving: [], standing: [] });
  const trash = vi.spyOn(teamApi, 'trashMaterial').mockResolvedValue({
    operationId: 'op-1',
    state: 'succeeded',
    materialId: 'c0790000-0000-4000-8000-0000000000c1',
    reused: false
  });
  renderCatalogs();
  fireEvent.click(await screen.findByRole('button', { name: 'Delete catalog 1' }));
  expect(await screen.findByText(/A_v1_catalog.*\?/)).toBeTruthy();
  expect(trash).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  await waitFor(() =>
    expect(trash).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: TEAM,
        materialId: 'c0790000-0000-4000-8000-0000000000c1'
      })
    )
  );
  expect(api.cancelRow).not.toHaveBeenCalled();
  trash.mockRestore();
  effect.mockRestore();
  rememberSpaceBackend(TEAM, 'drive');
});

it('keeps the batch with ready catalogs from someone who may not delete', async () => {
  rememberSpaceBackend(TEAM, 'r2');
  rights.can = permission => permission !== 'delete';
  const batch = (id: string, total: number, ready: number) => ({
    id,
    attemptKey: id,
    createdAt: '2026-12-02T09:00:00Z',
    total,
    ready,
    failed: 0,
    active: 0,
    names: []
  });
  api.list.mockResolvedValue({
    items: [batch('c0790000-0000-4000-8000-0000000000d2', 8, 4)],
    next: null
  });
  render(<QuickCatalogList teamId={TEAM} actorId={ACTOR} epoch={0} onOpen={vi.fn()} />);
  expect(await screen.findByRole('button', { name: /Quick catalogs · 8/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Launch actions' })).toBeNull();
  rememberSpaceBackend(TEAM, 'drive');
});

it('lists past batches and opens one by its key (US1.9)', async () => {
  const open = vi.fn();
  api.list.mockResolvedValue({
    items: [
      {
        id: 'c0790000-0000-4000-8000-0000000000d1',
        attemptKey: KEY,
        createdAt: '2026-12-02T10:00:00Z',
        total: 10,
        ready: 8,
        failed: 2,
        active: 0,
        names: []
      },
      {
        id: 'c0790000-0000-4000-8000-0000000000d2',
        attemptKey: 'c0790000-0000-4000-8000-0000000000d3',
        createdAt: '2026-12-02T09:00:00Z',
        total: 2,
        ready: 2,
        failed: 0,
        active: 0,
        names: ['TR 84_v1_catalog', 'TR 85_v1_catalog']
      }
    ],
    next: null
  });
  render(<QuickCatalogList teamId={TEAM} actorId={ACTOR} epoch={0} onOpen={open} />);
  fireEvent.click(await screen.findByRole('button', { name: /Quick catalogs · 10/ }));
  expect(open).toHaveBeenCalledWith(KEY);
  expect(screen.getByText('8 of 10 ready · 2 failed')).toBeTruthy();
  // A batch with ready catalogs is named by them, so two batches can be told apart.
  expect(screen.getByText('TR 84_v1_catalog and 1 more')).toBeTruthy();
});

it('deletes a whole batch from its card menu, after asking', async () => {
  api.cancel.mockResolvedValue(undefined);
  api.list.mockResolvedValue({
    items: [
      {
        id: 'c0790000-0000-4000-8000-0000000000d2',
        attemptKey: KEY,
        createdAt: '2026-12-02T09:00:00Z',
        total: 8,
        ready: 4,
        failed: 4,
        active: 0,
        names: []
      }
    ],
    next: null
  });
  render(<QuickCatalogList teamId={TEAM} actorId={ACTOR} epoch={0} onOpen={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Launch actions' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: /Delete/ }));
  expect(await screen.findByText('Delete quick catalogs (8)?')).toBeTruthy();
  expect(api.cancel).not.toHaveBeenCalled();
  const confirm = screen.getAllByRole('button', { name: 'Delete' }).at(-1)!;
  fireEvent.click(confirm);
  await waitFor(() => expect(api.cancel).toHaveBeenCalledWith(TEAM, ACTOR, KEY));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: /Quick catalogs · 8/ })).toBeNull()
  );
});

it('a batch canceled in its window stays out of the list while its cancel is on the way (096)', async () => {
  const batch = (attemptKey: string, id: string, total: number) => ({
    id,
    attemptKey,
    createdAt: '2026-12-02T09:00:00Z',
    total,
    ready: 0,
    failed: 0,
    active: total,
    names: []
  });
  api.list.mockResolvedValue({
    items: [
      batch(KEY, 'c0790000-0000-4000-8000-0000000000d2', 12),
      batch('c0790000-0000-4000-8000-0000000000d3', 'c0790000-0000-4000-8000-0000000000d4', 5)
    ],
    next: null
  });
  // The window's cancel writes its fence before the server has heard of it.
  localStorage.setItem(`soty.quick-catalog-cancel.${TEAM}.${ACTOR}.${KEY}`, '1');
  const view = render(
    <QuickCatalogList teamId={TEAM} actorId={ACTOR} epoch={0} onOpen={vi.fn()} />
  );
  expect(await screen.findByRole('button', { name: /Quick catalogs · 5/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Quick catalogs · 12/ })).toBeNull();
  // The fence is gone once the server took the cancel; a read before it drops the batch still
  // does not bring it back.
  localStorage.clear();
  view.rerender(<QuickCatalogList teamId={TEAM} actorId={ACTOR} epoch={1} onOpen={vi.fn()} />);
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('button', { name: /Quick catalogs · 12/ })).toBeNull();
  expect(screen.getByRole('button', { name: /Quick catalogs · 5/ })).toBeTruthy();
});

it('a batch opened from the list does not replace the one this browser remembers', async () => {
  const remembered = 'c0790000-0000-4000-8000-0000000000e1';
  localStorage.setItem(storageKey, remembered);
  api.read.mockResolvedValue({ ...twoRows('canceled'), rows: twoRows('canceled').rows });
  render(
    <QuickCatalogs
      teamId={TEAM}
      actorId={ACTOR}
      defaults={undefined}
      canRename={false}
      openAttempt={KEY}
      onClose={vi.fn()}
    />
  );
  fireEvent.click(await screen.findByRole('button', { name: 'New batch' }));
  expect(api.read).toHaveBeenCalledWith(TEAM, KEY);
  expect(localStorage.getItem(storageKey)).toBe(remembered);
});

function Cancellation() {
  useQuickCatalogCancellation(TEAM, ACTOR);
  return null;
}

it('drops a cancel fence the server refuses for good, keeps one that may still succeed', async () => {
  vi.useFakeTimers();
  const prefix = `soty.quick-catalog-cancel.${TEAM}.${ACTOR}.`;
  localStorage.setItem(prefix + 'refused', '1');
  localStorage.setItem(prefix + 'offline', '1');
  api.cancelUnfinished.mockImplementation(async (_team: string, _actor: string, key: string) => {
    throw new TeamApiError(
      key === 'refused' ? 'PERMISSION_DENIED' : 'TEAM_TRANSPORT_UNAVAILABLE',
      key !== 'refused'
    );
  });
  render(<Cancellation />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4100);
  });
  expect(localStorage.getItem(prefix + 'refused')).toBeNull();
  expect(localStorage.getItem(prefix + 'offline')).toBe('1');
  const refusedCalls = api.cancelUnfinished.mock.calls.filter(call => call[2] === 'refused').length;
  expect(refusedCalls).toBe(1);
});

it('re-stitch shows the way to the space re-stitch settings (US1.5)', async () => {
  window.history.replaceState(null, '', `/team/${TEAM}/launches`);
  renderCatalogs();
  expect(screen.queryByRole('button', { name: 'Re-stitching settings' })).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Re-stitching settings' }));
  const query = new URLSearchParams(window.location.search);
  expect(window.location.pathname).toBe(`/team/${TEAM}/launches`);
  expect(query.get('settings')).toBe('1');
  expect(query.get('tab')).toBe('restitch');
});

it('a row that waits for its re-stitched videos says how many are ready', async () => {
  localStorage.setItem(storageKey, KEY);
  api.read.mockResolvedValue({
    id: KEY,
    attemptKey: KEY,
    canceled: false,
    rows: [
      {
        ordinal: 1,
        catalogId: null,
        state: 'pending',
        name: null,
        url: null,
        errorCode: null,
        videoProgress: { done: 1, total: 3 }
      }
    ]
  });
  renderCatalogs();
  expect(await screen.findByText('Re-stitching 1 of 3')).toBeTruthy();
});

it('says why a row stands while the server goes on trying (beta 1.8.9)', async () => {
  localStorage.setItem(storageKey, KEY);
  const row = { ordinal: 1, catalogId: null, state: 'pending', name: null, url: null };
  const batch = (sentMsAgo: number, over: Record<string, unknown>) => ({
    id: KEY,
    attemptKey: KEY,
    canceled: false,
    createdAt: new Date(Date.now() - sentMsAgo).toISOString(),
    rows: [{ ...row, errorCode: 'GLOBAL_IMAGE_READINESS_UNKNOWN', ...over }]
  });
  const pictures = 'The catalog pictures are not ready yet. Trying again…';
  api.read.mockResolvedValue(batch(180_000, {}));
  const view = renderCatalogs();
  expect(await screen.findByText(pictures)).toBeTruthy();
  view.unmount();

  // Another refusal the server repeats by itself.
  api.read.mockResolvedValue(batch(180_000, { errorCode: 'INVALID_RESPONSE' }));
  const other = renderCatalogs();
  expect(
    await screen.findByText('The server is not answering right now. Trying again…')
  ).toBeTruthy();
  other.unmount();

  // The passes are over: the row is an error, the reason stays, and the clock stands.
  const over = batch(4_000_000, { state: 'failed' });
  const finishedAt = new Date(Date.parse(over.createdAt) + 3_728_000).toISOString();
  api.read.mockResolvedValue({ ...over, finishedAt });
  renderCatalogs();
  expect(await screen.findByText('The catalog pictures are not ready yet')).toBeTruthy();
  expect(screen.queryByText(pictures)).toBeNull();
  expect(screen.getByRole('timer').textContent).toBe('in 1:02:08');
  await new Promise(done => setTimeout(done, 1_200));
  expect(screen.getByRole('timer').textContent).toBe('in 1:02:08');
});

it('says nothing of a first refusal, nor over videos still being made', () => {
  const row = { errorCode: 'GLOBAL_IMAGE_READINESS_UNKNOWN', videoProgress: null, videoSets: [] };
  const now = Date.now();
  const ago = (ms: number) => new Date(now - ms).toISOString();
  expect(quickRowTrouble(row, 'pending', ago(10_000), now)).toBeNull();
  expect(quickRowTrouble(row, 'pending', ago(60_000), now)).toBe('quickCatalogPicturesNotReady');
  expect(quickRowTrouble(row, 'running', ago(60_000), now)).toBe('quickCatalogPicturesNotReady');
  expect(
    quickRowTrouble({ ...row, videoProgress: { done: 1, total: 3 } }, 'pending', ago(60_000), now)
  ).toBeNull();
  expect(quickRowTrouble({ ...row, errorCode: null }, 'pending', ago(60_000), now)).toBeNull();
});

it('says a row was stopped by a week of silence, not cancelled by the person', async () => {
  localStorage.setItem(storageKey, KEY);
  const row = { catalogId: null, state: 'canceled', name: null, url: null, errorCode: null };
  api.read.mockResolvedValue({
    id: KEY,
    attemptKey: KEY,
    canceled: false,
    rows: [
      { ...row, ordinal: 1, stoppedFor: { code: 'AGENT_STALLED', silentDays: 7 } },
      { ...row, ordinal: 2 }
    ]
  });
  renderCatalogs();
  expect(await screen.findByText('Stopped: 7 days without your computer')).toBeTruthy();
  expect(screen.getAllByText('Canceled')).toHaveLength(1);
});

it('a row stopped for a silent computer says so and is taken up again by Retry', async () => {
  localStorage.setItem(storageKey, KEY);
  const row = { catalogId: null, name: null, url: null };
  const receipt = {
    id: KEY,
    attemptKey: KEY,
    canceled: false,
    rows: [
      { ...row, ordinal: 1, state: 'failed', errorCode: 'AGENT_REQUIRED', retry: true },
      { ...row, ordinal: 2, state: 'failed', errorCode: 'AGENT_REQUIRED' }
    ]
  };
  const retried = {
    ...receipt,
    rows: [{ ...row, ordinal: 1, state: 'pending', errorCode: null }, receipt.rows[1]]
  };
  api.read.mockResolvedValue(receipt);
  api.retryRow.mockResolvedValue(retried);
  renderCatalogs();
  expect(await screen.findByText('Failed — your computer is not answering.')).toBeTruthy();
  // Only the row the server offers it for: the other failed for a reason Retry does not mend.
  const retry = screen.getAllByRole('button', { name: 'Repeat' });
  expect(retry).toHaveLength(1);
  // The row is being made again, so the page reads the batch again.
  api.read.mockResolvedValue(retried);
  fireEvent.click(retry[0]!);
  await waitFor(() => expect(api.retryRow).toHaveBeenCalledWith(TEAM, ACTOR, KEY, 1));
  await waitFor(() =>
    expect(screen.queryByText('Failed — your computer is not answering.')).toBeNull()
  );
  expect(screen.queryByRole('button', { name: 'Repeat' })).toBeNull();
});

it('a row without product pictures says so, opens their settings and is taken up by Retry', async () => {
  localStorage.setItem(storageKey, KEY);
  const row = { catalogId: null, name: null, url: null, state: 'failed' };
  const receipt = {
    id: KEY,
    attemptKey: KEY,
    canceled: false,
    rows: [
      { ...row, ordinal: 1, errorCode: 'CATALOG_IMAGE_POOL_EMPTY', retryPictures: true },
      { ...row, ordinal: 2, errorCode: 'NOT_FOUND', retryPictures: false }
    ]
  };
  api.read.mockResolvedValue(receipt);
  api.retryRow.mockResolvedValue({
    ...receipt,
    rows: [{ ...receipt.rows[0], state: 'pending', errorCode: null }, receipt.rows[1]]
  });
  renderCatalogs();
  expect(
    await screen.findByText('There are no product pictures. Add some and try again.')
  ).toBeTruthy();
  expect(screen.queryByText(/server is not answering/iu)).toBeNull();
  expect(screen.getAllByRole('link', { name: 'Add pictures' })).toHaveLength(1);
  const retry = screen.getAllByRole('button', { name: 'Repeat' });
  expect(retry).toHaveLength(1);
  fireEvent.click(retry[0]!);
  await waitFor(() => expect(api.retryRow).toHaveBeenCalledWith(TEAM, ACTOR, KEY, 1));
});

it('a row says the stage the server names, and reads as before without one', () => {
  const sets = [{ setId: KEY, requestedCount: 3, registeredCount: 1 }];
  const say = (row: Parameters<typeof quickRowStatus>[0], state = 'running') =>
    quickRowStatus(row, state, false, false).key;
  expect(say({ stage: 'copying', videoProgress: null })).toBe('quickCatalogCopying');
  expect(say({ stage: 'copying', videoProgress: { done: 1, total: 3 } })).toBe(
    'quickCatalogCopyingOf'
  );
  expect(say({ stage: 'registering', videoProgress: { done: 3, total: 3 } }, 'pending')).toBe(
    'quickCatalogRegistering'
  );
  // Before the first report the sets say how many there are.
  expect(
    quickRowStatus({ stage: 'restitching', videoSets: sets }, 'pending', false, false)
  ).toEqual({ key: 'quickCatalogRestitching', count: { done: 1, total: 3 } });
  expect(say({ stage: 'later', videoSets: sets }, 'pending')).toBe('quickCatalogQueued');
  expect(say({ videoProgress: null })).toBe('quickCatalogPending');
});

it('in an R2 space a row of several videos is re-stitched, a variation each at least', async () => {
  rememberSpaceBackend(TEAM, 'r2');
  api.submit.mockReturnValue(new Promise(() => undefined));
  renderCatalogs();
  fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
    target: { value: 'https://example.invalid/offer' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'pick two videos' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
  await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
  const rows = JSON.stringify(api.submit.mock.calls[0]);
  expect(rows).toContain('"restitchEnabled":true');
  expect(rows).toContain('"videoVariationCount":2');
});

it('re-stitch shows at least one variation per video of a row (062 US3.3)', () => {
  renderCatalogs();
  fireEvent.click(screen.getByRole('button', { name: 'pick two videos' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
  expect(
    (screen.getByRole('spinbutton', { name: /^Video variations/ }) as HTMLInputElement).value
  ).toBe('2');
});

it('a selection brought from Explorer opens a new batch with its videos in the first row', async () => {
  // «Створити запуск» → «Швидкий» (owner, 2026-12-04): the remembered batch stays in the list.
  const remembered = 'c0790000-0000-4000-8000-0000000000e2';
  localStorage.setItem(storageKey, remembered);
  render(
    <QuickCatalogs
      teamId={TEAM}
      actorId={ACTOR}
      defaults={undefined}
      canRename={false}
      seed={{
        mode: 'quick',
        kind: 'video',
        materials: [
          { id: 'c0790000-0000-4000-8000-0000000000aa', name: 'Alpha.mp4' },
          { id: 'c0790000-0000-4000-8000-0000000000bb', name: 'Beta.mp4' }
        ]
      }}
      onClose={vi.fn()}
    />
  );
  expect(screen.getByText('Catalog 1')).toBeTruthy();
  expect(await screen.findByRole('button', { name: 'Create 1 catalog' })).toBeTruthy();
  expect(api.read).not.toHaveBeenCalled();
  expect(localStorage.getItem(storageKey)).toBe(remembered);
});

it('splits every row of several creatives into one row per creative, its link kept', async () => {
  // Owner, 2026-12-05: two links of two videos each are four catalogs, one video in each.
  api.submit.mockReturnValue(new Promise(() => undefined));
  renderCatalogs();
  expect(screen.queryByRole('button', { name: 'One per creative' })).toBeNull();
  fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
    target: { value: 'https://example.invalid/one' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'pick two videos' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add row' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 2' }), {
    target: { value: 'https://example.invalid/two' }
  });
  fireEvent.click(screen.getAllByRole('button', { name: 'pick two videos' })[1]!);
  fireEvent.click(screen.getByRole('button', { name: 'One per creative' }));
  const links = [1, 2, 3, 4].map(
    number =>
      (screen.getByRole('textbox', { name: `Tracking link ${number}` }) as HTMLInputElement).value
  );
  expect(links).toEqual([
    'https://example.invalid/one',
    'https://example.invalid/one',
    'https://example.invalid/two',
    'https://example.invalid/two'
  ]);
  // Nothing left to split: the button goes.
  expect(screen.queryByRole('button', { name: 'One per creative' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Create 4 catalogs' }));
  await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
  const submitted = JSON.stringify(api.submit.mock.calls[0]);
  const rows = (submitted.match(/"sourceLink"/gu) ?? []).length;
  expect(rows).toBe(4);
  for (const id of ['aa', 'bb'])
    expect(submitted.split(`c0790000-0000-4000-8000-0000000000${id}`).length - 1).toBeGreaterThan(
      1
    );
});

/* Owner, 2026-12-05: low rows, the shared settings once at the foot, a green fill per row. */

it('sends the product count and the deferred link set once for every row', async () => {
  api.submit.mockReturnValue(new Promise(() => undefined));
  renderCatalogs();
  fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
    target: { value: 'https://example.invalid/offer' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Products in catalog' }), {
    target: { value: '40' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
  await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
  const [, , , rows] = api.submit.mock.calls[0] as [
    string,
    string,
    string,
    Record<string, unknown>[]
  ];
  expect(rows[0]).toMatchObject({ productCount: 40, videoPublication: { mode: 'immediate' } });
});

it('names a row of a sent batch while it is being made, as the form did (beta 2026-12-05)', async () => {
  api.submit.mockImplementation(async (_team: string, _actor: string, key: string) => ({
    id: key,
    attemptKey: key,
    canceled: false,
    rows: [
      { ordinal: 1, catalogId: null, state: 'running', name: null, url: null, errorCode: null },
      { ordinal: 2, catalogId: null, state: 'pending', name: null, url: null, errorCode: null }
    ]
  }));
  api.read.mockReturnValue(new Promise(() => undefined));
  renderCatalogs();
  fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
    target: { value: 'https://example.invalid/offer' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  expect(await screen.findByText('A_vN_catalog')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create 2 catalogs' }));
  expect(await screen.findByText('Creating')).toBeTruthy();
  const results = screen.getAllByText('A_vN_catalog').map(name => name.closest('li')!);
  expect(results).toHaveLength(2);
  expect(results.every(row => row.classList.contains('quick-catalog-result'))).toBe(true);
});

it('refuses a product count out of range and says so', async () => {
  rememberSpaceBackend(TEAM, 'drive');
  renderCatalogs();
  fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
    target: { value: 'https://example.invalid/offer' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Products in catalog' }), {
    target: { value: '0' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
  expect(api.submit).not.toHaveBeenCalled();
  expect(screen.getByText('Enter a whole number from 1 to 400 products.')).toBeTruthy();
});

it('keeps a Google Drive space at 400 products as typed, with no error (owner, 2026-12-05)', () => {
  rememberSpaceBackend(TEAM, 'drive');
  renderCatalogs();
  const count = screen.getByRole('textbox', { name: 'Products in catalog' }) as HTMLInputElement;
  fireEvent.change(count, { target: { value: '900' } });
  expect(count.value).toBe('400');
  expect(screen.queryByText(/whole number from 1 to/)).toBeNull();
});

it('takes a count above 400 in an R2 space and holds the batch to 50 000 products together', () => {
  // Owner, 2026-12-05: 900 products were refused as «1 to 400». An R2 space's catalog holds
  // 2 500; a batch of many such catalogs is held as a whole, and says so before anything is sent.
  rememberSpaceBackend(TEAM, 'r2');
  renderCatalogs();
  const count = screen.getByRole('textbox', { name: 'Products in catalog' }) as HTMLInputElement;
  fireEvent.change(count, { target: { value: '900' } });
  expect(screen.queryByText(/whole number from 1 to/)).toBeNull();
  fireEvent.change(count, { target: { value: '987654' } });
  expect(count.value).toBe('2500');
  expect(screen.queryByText(/whole number from 1 to/)).toBeNull();
  for (let row = 1; row <= 21; row += 1) {
    if (row > 1) fireEvent.click(screen.getByRole('button', { name: 'Add row' }));
    fireEvent.change(screen.getByRole('textbox', { name: `Tracking link ${row}` }), {
      target: { value: `https://example.invalid/${row}` }
    });
  }
  fireEvent.change(count, { target: { value: '2500' } });
  expect(screen.getByText('No more than 50,000 products in one batch.')).toBeTruthy();
  fireEvent.change(count, { target: { value: '2380' } });
  expect(screen.queryByText('No more than 50,000 products in one batch.')).toBeNull();
  rememberSpaceBackend(TEAM, 'drive');
});

it('fills each working row green by how far it has come, and stops when it is settled', () => {
  expect(quickRowProgress({ state: 'pending', videoProgress: null })).toEqual({
    value: 0.04,
    motion: 'waiting'
  });
  expect(quickRowProgress({ state: 'running', videoProgress: { done: 1, total: 2 } })).toEqual({
    value: 0.44,
    motion: 'live'
  });
  expect(quickRowProgress({ state: 'running', videoProgress: null })?.value).toBe(0.6);
  // A re-stitching row is measured by its sets before it reports its own videos: no half bar
  // that later falls back to a sliver.
  expect(
    quickRowProgress({
      state: 'running',
      videoProgress: null,
      videoSets: [
        { setId: 'c0790000-0000-4000-8000-000000000101', requestedCount: 1, registeredCount: 0 }
      ]
    })?.value
  ).toBe(0.08);
  expect(quickRowProgress({ state: 'ready', videoProgress: null })).toBeNull();
  expect(quickRowProgress({ state: 'running', videoProgress: null }, 'canceled')).toBeNull();
});

it('a working row of a sent batch carries its fill on the row itself', async () => {
  localStorage.setItem(storageKey, KEY);
  api.read.mockResolvedValue({
    id: KEY,
    attemptKey: KEY,
    canceled: false,
    rows: [
      { ordinal: 1, catalogId: null, state: 'running', name: null, url: null, errorCode: null },
      { ordinal: 2, catalogId: null, state: 'pending', name: null, url: null, errorCode: null }
    ]
  });
  renderCatalogs();
  expect(await screen.findByText('Creating')).toBeTruthy();
  const working = screen.getByText('Creating').closest('li')!;
  expect(working.getAttribute('aria-busy')).toBe('true');
  expect(working.getAttribute('data-work-motion')).toBe('live');
  expect(working.style.getPropertyValue('--catalog-row-progress')).toBe('0.6');
  expect(screen.getByText('Queued').closest('li')!.getAttribute('data-work-motion')).toBe(
    'waiting'
  );
});

it('in an R2 space hands the rows still re-stitching to this computer’s Soty', async () => {
  rememberSpaceBackend(TEAM, 'r2');
  runner.calls.length = 0;
  localStorage.setItem(storageKey, KEY);
  const set = (id: string, registeredCount: number) => ({
    setId: `c0790000-0000-4000-8000-0000000001${id}`,
    requestedCount: 2,
    registeredCount
  });
  api.read.mockResolvedValue({
    id: KEY,
    attemptKey: KEY,
    canceled: false,
    rows: [
      {
        ordinal: 1,
        catalogId: null,
        state: 'pending',
        name: null,
        url: null,
        errorCode: null,
        videoProgress: { done: 1, total: 2 },
        videoSets: [set('01', 1)]
      },
      {
        ordinal: 2,
        catalogId: null,
        state: 'running',
        name: null,
        url: null,
        errorCode: null,
        videoSets: [set('02', 2)]
      }
    ]
  });
  renderCatalogs();
  await screen.findByText('Re-stitching 1 of 2');
  expect(runner.calls.at(-1)).toEqual({
    active: true,
    sets: [{ setId: 'c0790000-0000-4000-8000-000000000101', count: 2 }]
  });
});

it('says a row waits for the computer when this page’s passes find no Soty, not «0 of 1»', async () => {
  // perf-bench, 2026-12-07: the agent was killed while a batch was being made, and every row
  // went on reading «Re-stitching 0 of 1» as if somebody were re-stitching them.
  rememberSpaceBackend(TEAM, 'r2');
  localStorage.setItem(storageKey, KEY);
  api.read.mockResolvedValue({
    id: KEY,
    attemptKey: KEY,
    canceled: false,
    rows: [
      {
        ordinal: 1,
        catalogId: null,
        state: 'pending',
        name: null,
        url: null,
        errorCode: null,
        videoProgress: { done: 0, total: 1 },
        videoSets: [
          { setId: 'c0790000-0000-4000-8000-000000000101', requestedCount: 1, registeredCount: 0 }
        ]
      },
      // Its videos are made: nothing of it waits for a computer.
      { ordinal: 2, catalogId: null, state: 'running', name: null, url: null, errorCode: null }
    ]
  });
  // A new element each time: React skips a render it is handed the same element for.
  const page = () => (
    <QuickCatalogs
      teamId={TEAM}
      actorId={ACTOR}
      defaults={undefined}
      canRename={false}
      onClose={vi.fn()}
    />
  );
  const view = render(page());
  // Soty is there: the row counts its videos.
  await screen.findByText('Re-stitching 0 of 1');
  expect(screen.queryByText(/Waiting for your computer/)).toBeNull();

  // A pass ended without an answer from Soty. No word from the server yet, and none needed.
  runner.away = true;
  view.rerender(page());
  const waiting = screen.getByText('Waiting for your computer · video 0 of 1');
  expect(waiting.closest('li')!.getAttribute('data-work-motion')).toBe('waiting');
  expect(screen.queryByText('Re-stitching 0 of 1')).toBeNull();
  expect(screen.getByText('Open Soty on your computer — we carry on by ourselves.')).toBeTruthy();
  expect(screen.getByText('Creating')).toBeTruthy();

  // A pass reached Soty again: the row is being made, and says so.
  runner.away = false;
  view.rerender(page());
  expect(screen.getByText('Re-stitching 0 of 1')).toBeTruthy();
  expect(screen.queryByText(/Waiting for your computer/)).toBeNull();
  // Folded away: the words stay in it while it closes.
  expect(
    screen
      .getByText('Open Soty on your computer — we carry on by ourselves.')
      .closest('[inert], [aria-hidden="true"]')
  ).toBeTruthy();
  rememberSpaceBackend(TEAM, 'drive');
});

it('says whether a closed quick form had sent anything, so Explorer can take the user back', async () => {
  const onClose = vi.fn();
  render(
    <QuickCatalogs
      teamId={TEAM}
      actorId={ACTOR}
      defaults={undefined}
      canRename={false}
      onClose={onClose}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(onClose).toHaveBeenCalledExactlyOnceWith({ unsent: true });
  onClose.mockClear();
  localStorage.setItem(storageKey, KEY);
  api.read.mockResolvedValue({ id: KEY, attemptKey: KEY, canceled: false, rows: [] });
  cleanup();
  render(
    <QuickCatalogs
      teamId={TEAM}
      actorId={ACTOR}
      defaults={undefined}
      canRename={false}
      onClose={onClose}
    />
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
  expect(onClose).toHaveBeenCalledExactlyOnceWith({ unsent: false });
});

it('keeps the batch settings the moment they change: «Cancel» only closes (1.8.2 QA)', () => {
  renderCatalogs();
  fireEvent.change(screen.getByRole('textbox', { name: 'Products in catalog' }), {
    target: { value: '40' }
  });
  fireEvent.click(screen.getByRole('radio', { name: 'Re-stitch with a picture' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  cleanup();
  renderCatalogs();
  expect(
    (screen.getByRole('textbox', { name: 'Products in catalog' }) as HTMLInputElement).value
  ).toBe('40');
  expect(
    screen.getByRole('radio', { name: 'Re-stitch with a picture' }).getAttribute('aria-checked')
  ).toBe('true');
});

it('«New batch» opens a clean form, the settings kept (1.8.2 QA)', async () => {
  const finished = {
    id: KEY,
    attemptKey: KEY,
    canceled: false,
    rows: [
      {
        ordinal: 1,
        catalogId: 'c0790000-0000-4000-8000-0000000000c1',
        state: 'ready',
        name: 'A_v1_catalog',
        url: 'https://catalog.example.invalid/a.xlsx',
        errorCode: null
      }
    ]
  };
  api.submit.mockResolvedValue(finished);
  api.read.mockResolvedValue(finished);
  renderCatalogs();
  fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
    target: { value: 'https://example.invalid/offer' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Products in catalog' }), {
    target: { value: '40' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
  fireEvent.click(await screen.findByRole('button', { name: 'New batch' }));
  expect((screen.getByRole('textbox', { name: 'Tracking link 1' }) as HTMLInputElement).value).toBe(
    ''
  );
  expect(screen.getByRole('button', { name: 'Create' })).toBeTruthy();
  expect(
    (screen.getByRole('textbox', { name: 'Products in catalog' }) as HTMLInputElement).value
  ).toBe('40');
});

it('a ready row whose catalog was deleted for good says so, with no name, feed or rename', async () => {
  rememberSpaceBackend(TEAM, 'r2');
  localStorage.setItem(storageKey, KEY);
  api.read.mockResolvedValue({
    id: KEY,
    attemptKey: KEY,
    canceled: false,
    rows: [
      {
        ordinal: 1,
        catalogId: 'c0790000-0000-4000-8000-0000000000c1',
        state: 'ready',
        name: null,
        url: null,
        errorCode: null
      }
    ]
  });
  render(
    <QuickCatalogs teamId={TEAM} actorId={ACTOR} defaults={undefined} canRename onClose={vi.fn()} />
  );
  expect(await screen.findByText('Catalog deleted')).toBeTruthy();
  expect(screen.getByText('Catalog 1')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Rename/ })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Copy address' })).toBeNull();
  rememberSpaceBackend(TEAM, 'drive');
});

it('a batch whose ready catalogs were all deleted says so in the list (1.8.2 QA)', async () => {
  const batch = (id: string, names: string[], total: number, ready: number) => ({
    id: `c0790000-0000-4000-8000-0000000000${id}`,
    attemptKey: `c0790000-0000-4000-8000-0000000001${id}`,
    createdAt: '2026-12-02T10:00:00Z',
    total,
    ready,
    failed: total - ready,
    active: 0,
    names
  });
  api.list.mockResolvedValue({
    items: [
      batch('d1', [], 1, 1),
      batch('d2', [], 3, 3),
      batch('d3', [], 1, 0),
      batch('d4', ['TR 84_v1_catalog'], 2, 2)
    ],
    next: null
  });
  render(<QuickCatalogList teamId={TEAM} actorId={ACTOR} epoch={0} onOpen={vi.fn()} />);
  expect(await screen.findByText('Quick catalogs · 1 · catalog deleted')).toBeTruthy();
  expect(screen.getByText('Quick catalogs · 3 · catalogs deleted')).toBeTruthy();
  // Nothing was made, so nothing was deleted (it failed); a batch still holding one is named by it.
  expect(screen.getByText('Quick catalogs · 1 · failed')).toBeTruthy();
  expect(screen.getByText('TR 84_v1_catalog and 1 more')).toBeTruthy();
});

it('a batch whose catalogs were all deleted offers no «Copy all links»; a row still goes', async () => {
  rememberSpaceBackend(TEAM, 'r2');
  localStorage.setItem(storageKey, KEY);
  const gone = {
    ordinal: 1,
    catalogId: 'c0790000-0000-4000-8000-0000000000c1',
    state: 'ready',
    name: null,
    url: null,
    errorCode: null
  };
  api.read.mockResolvedValue({ id: KEY, attemptKey: KEY, canceled: false, rows: [gone] });
  api.cancelRow.mockResolvedValue({
    id: KEY,
    attemptKey: KEY,
    canceled: false,
    rows: [{ ...gone, state: 'canceled' }]
  });
  renderCatalogs();
  expect(await screen.findByText('Catalog deleted')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Copy all links' })).toBeNull();
  // The row's trash only takes the row out of the batch: the server marks it canceled.
  fireEvent.click(screen.getByRole('button', { name: 'Delete catalog 1' }));
  expect(await screen.findByText('Canceled')).toBeTruthy();
  expect(api.cancelRow).toHaveBeenCalledWith(TEAM, ACTOR, KEY, 1);
  rememberSpaceBackend(TEAM, 'drive');
});

it('a batch that failed says so in the list, next to its fallback title (1.8.2 QA)', async () => {
  const batch = (id: string, ready: number, failed: number, active = 0) => ({
    id: `c0790000-0000-4000-8000-0000000002${id}`,
    attemptKey: `c0790000-0000-4000-8000-0000000003${id}`,
    createdAt: '2026-12-02T10:00:00Z',
    total: ready + failed + active,
    ready,
    failed,
    active,
    names: []
  });
  api.list.mockResolvedValue({
    items: [batch('f1', 0, 1), batch('f2', 0, 1, 1)],
    next: null
  });
  render(<QuickCatalogList teamId={TEAM} actorId={ACTOR} epoch={0} onOpen={vi.fn()} />);
  expect(await screen.findByText('Quick catalogs · 1 · failed')).toBeTruthy();
  // Still at work: not called failed before it has settled.
  expect(screen.getByText('Quick catalogs · 2')).toBeTruthy();
});

const PUBLICATION_KEY = `soty.catalog-preference.v1:publication:${USER}:${TEAM}`;

it('starts the «add video later» time from the one the person used last, as the launch editor does', async () => {
  localStorage.setItem(
    PUBLICATION_KEY,
    JSON.stringify({ delayed: true, time: '23:30', zone: 'Europe/Kyiv' })
  );
  api.read.mockResolvedValue(null);
  renderCatalogs();
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  fireEvent.click(await screen.findByRole('switch', { name: 'Schedule the video link' }));
  const time = (await screen.findByLabelText('Time')) as HTMLInputElement;
  expect(time.value).toBe('23:30');
});

it('remembers the time chosen in the quick catalogs for the next form', async () => {
  api.read.mockResolvedValue(null);
  renderCatalogs();
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  fireEvent.click(await screen.findByRole('switch', { name: 'Schedule the video link' }));
  const time = (await screen.findByLabelText('Time')) as HTMLInputElement;
  fireEvent.change(time, { target: { value: '22:15' } });
  await waitFor(() =>
    expect(JSON.parse(localStorage.getItem(PUBLICATION_KEY) ?? 'null')).toMatchObject({
      delayed: true,
      time: '22:15'
    })
  );
});

it('a Drive space offers no video tail, an R2 space does (086)', () => {
  rememberSpaceBackend(TEAM, 'drive');
  renderCatalogs();
  expect(screen.getByRole('radio', { name: 'No re-stitch' })).toBeTruthy();
  expect(screen.getByRole('radio', { name: 'Re-stitch with a picture' })).toBeTruthy();
  expect(screen.queryByRole('radio', { name: 'Re-stitch with a video' })).toBeNull();
  cleanup();
  rememberSpaceBackend(TEAM, 'r2');
  renderCatalogs();
  expect(screen.getByRole('radio', { name: 'Re-stitch with a video' })).toBeTruthy();
});

it.each([
  ['picture', 'image'],
  ['video', 'video']
])('an R2 space says which tail it wants: a %s (086)', async (label, tail) => {
  rememberSpaceBackend(TEAM, 'r2');
  api.submit.mockReturnValue(new Promise(() => undefined));
  renderCatalogs();
  fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
    target: { value: 'https://example.invalid/offer' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'pick two videos' }));
  fireEvent.click(screen.getByRole('radio', { name: `Re-stitch with a ${label}` }));
  fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
  await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
  const rows = JSON.stringify(api.submit.mock.calls[0]);
  expect(rows).toContain('"restitchEnabled":true');
  expect(rows).toContain(`"restitchTail":"${tail}"`);
});

it('finds a batch by the names it made, and says when its first read answered (096)', async () => {
  api.list.mockResolvedValue({
    items: [
      {
        id: 'c0790000-0000-4000-8000-0000000000e1',
        attemptKey: 'c0790000-0000-4000-8000-0000000000e2',
        createdAt: '2026-12-02T09:00:00Z',
        total: 1,
        ready: 1,
        failed: 0,
        active: 0,
        names: ['bc-clip-b_v5_catalog']
      },
      {
        id: 'c0790000-0000-4000-8000-0000000000e3',
        attemptKey: 'c0790000-0000-4000-8000-0000000000e4',
        createdAt: '2026-12-02T09:00:00Z',
        total: 1,
        ready: 1,
        failed: 0,
        active: 0,
        names: ['TR 84_v1_catalog']
      }
    ],
    next: null
  });
  const read = vi.fn();
  const view = render(
    <QuickCatalogList
      teamId={TEAM}
      actorId={ACTOR}
      epoch={0}
      search="BC-CLIP-B_V5"
      onOpen={vi.fn()}
      onRead={read}
    />
  );
  expect(await screen.findByText('bc-clip-b_v5_catalog')).toBeTruthy();
  expect(screen.queryByText('TR 84_v1_catalog')).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
  view.rerender(
    <QuickCatalogList teamId={TEAM} actorId={ACTOR} epoch={0} search="" onOpen={vi.fn()} />
  );
  expect(screen.getByText('TR 84_v1_catalog')).toBeTruthy();
});

it.each([
  ['its own settings cannot be read', undefined, null, null],
  ['the space ends on a video', undefined, 'video', 'video'],
  ['the saved defaults name a picture', 'image', 'video', 'image']
] as const)(
  'sends the end it knows, and none it does not: %s',
  async (_when, saved, space, sent) => {
    const team = `c0790000-0000-4000-8000-0000000001${saved ? 'a' : space ? 'b' : 'c'}0`;
    rememberSpaceBackend(team, 'r2');
    if (space) names.restitch.mockResolvedValue({ endKind: space });
    api.submit.mockReturnValue(new Promise(() => undefined));
    render(
      <QuickCatalogs
        teamId={team}
        actorId={ACTOR}
        defaults={{
          productCount: 5,
          restitchEnabled: true,
          finalDurationMode: 'random-30-40',
          customFinalDurationSeconds: null,
          ...(saved ? { restitchTail: saved } : {})
        }}
        canRename={false}
        onClose={vi.fn()}
      />
    );
    await waitFor(() => expect(names.restitch).toHaveBeenCalled());
    await act(async () => undefined);
    fireEvent.change(screen.getByRole('textbox', { name: 'Tracking link 1' }), {
      target: { value: 'https://example.invalid/offer' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'pick two videos' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
    await waitFor(() => expect(api.submit).toHaveBeenCalledOnce());
    const rows = JSON.stringify(api.submit.mock.calls[0]);
    expect(rows).toContain('"restitchEnabled":true');
    if (sent) expect(rows).toContain(`"restitchTail":"${sent}"`);
    else expect(rows).not.toContain('restitchTail');
  }
);
