// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import type {
  CatalogRegistryRow,
  CatalogUpdaterState,
  TeamContextSnapshot
} from '../apps/web/src/api/team';
import type { WorkspaceOperationsValue } from '../apps/web/src/team/explorer/WorkspaceOperationsProvider';

const hostedWorkspace = vi.hoisted(() => ({ value: null as WorkspaceOperationsValue | null }));
vi.mock('../apps/web/src/team/explorer/WorkspaceOperationsProvider', () => ({
  useOptionalWorkspaceOperations: () => hostedWorkspace.value
}));
vi.mock('../apps/web/src/auth/AuthContext', () => ({
  useOptionalAuth: () => ({ user: { id: '91000000-0000-4000-8000-000000000001' } })
}));

/**
 * 091: the manager's row says one word for its state, answers «Оновити» at once, copies the
 * catalog's address from the row, and keeps the toggles on fixed places.
 */

const { setPrivateCacheScope } = await import('../apps/web/src/team/private-cache-scope');
const { TeamProvider } = await import('../apps/web/src/team/TeamContext');
const { ToastProvider } = await import('../apps/web/src/components/toast');
const { CatalogUpdaterDialog } =
  await import('../apps/web/src/team/catalog-updater/CatalogUpdaterDialog');
type DialogClient = NonNullable<Parameters<typeof CatalogUpdaterDialog>[0]['client']>;

const TEAM_ID = '91000000-0000-4000-8000-0000000000aa';
const owned: TeamContextSnapshot = {
  id: TEAM_ID,
  name: 'Creatives',
  role: 'owner',
  permissions: DEFAULT_ROLE_PERMISSIONS.owner,
  connectionState: 'connected'
};

function row(id: string, name: string, patch: Partial<CatalogRegistryRow> = {}) {
  return {
    catalogId: `91000000-0000-4000-8000-00000000000${id}`,
    name,
    sheetUrl: `https://docs.google.com/spreadsheets/d/${id}/edit`,
    videoId: `91000000-0000-4000-8000-00000000010${id}`,
    videoName: `${name}.mp4`,
    folderName: 'Polo',
    productCount: 100,
    createdAt: '2026-09-15T10:00:00.000Z',
    lastUpdatedAt: null,
    updateCount: 0,
    inUpdater: false,
    lastUpdateError: null,
    updateInterval: null,
    nextRunAt: null,
    updatePending: false,
    updateStage: null,
    restitchProgress: null,
    restitchStage: null,
    folderDriveId: 'folder-polo',
    ...patch
  } satisfies CatalogRegistryRow;
}

function profileFor(catalogId: string, patch: Record<string, unknown> = {}) {
  return {
    catalogId,
    refreshImages: true,
    refreshTexts: true,
    growProducts: false,
    randomLinkVariation: true,
    restitch: false,
    version: 1,
    updatedAt: '2026-09-15T10:00:00.000Z',
    ...patch
  };
}

const stopped: CatalogUpdaterState = {
  restitchBlockedCode: null,
  state: 'stopped',
  interval: '1h',
  restitch: false,
  nextRunAt: null,
  startedAt: null,
  catalogCount: 0,
  failingCount: 0,
  spareReadyCount: null,
  serverNow: new Date().toISOString()
};

beforeEach(() => {
  hostedWorkspace.value = null;
  setPrivateCacheScope('91000000-0000-4000-8000-000000000001', 'owner');
  localStorage.setItem('wishly.active-team.v1', TEAM_ID);
  localStorage.setItem('language', 'en');
  localStorage.setItem('catalog-icon-legend-seen', '1');
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

function client(rows: CatalogRegistryRow[], overrides: Partial<DialogClient> = {}): DialogClient {
  const api: DialogClient = {
    getCatalogUpdater: vi.fn().mockResolvedValue(stopped),
    listTeamProductCatalogs: vi.fn().mockResolvedValue(rows),
    listCatalogUpdateProfiles: vi
      .fn()
      .mockResolvedValue(rows.map(item => item.profile ?? profileFor(item.catalogId))),
    patchCatalogUpdateProfile: vi.fn(),
    runCatalogUpdateNow: vi.fn().mockResolvedValue(1),
    cancelCatalogUpdate: vi.fn().mockResolvedValue(true),
    listCatalogUpdateAttempts: vi.fn().mockResolvedValue([]),
    ...overrides
  } as unknown as DialogClient;
  api.requestCatalogUpdateCommand ??= async (_team, _actor, intent) => {
    const count = await api.runCatalogUpdateNow(_team, intent.catalogIds);
    return {
      commandId: intent.commandId,
      kind: 'run',
      status: 'accepted',
      sourceAttemptId: null,
      requestedCount: intent.catalogIds.length,
      acceptedCount: Math.min(count, intent.catalogIds.length),
      items: intent.catalogIds.map((catalogId, index) => ({
        catalogId,
        accepted: index < count,
        attemptId: index < count ? crypto.randomUUID() : null,
        reason: index < count ? 'accepted' : 'already_pending'
      }))
    };
  };
  api.getCatalogUpdateCommand ??= async () => null;
  return api;
}

function renderDialog(api: DialogClient) {
  render(
    <TeamProvider initialTeams={[owned]} realtime={false}>
      <ToastProvider>
        <CatalogUpdaterDialog teamId={TEAM_ID} client={api} onClose={vi.fn()} />
      </ToastProvider>
    </TeamProvider>
  );
}

const rowOf = async (name: string) =>
  (await screen.findByRole('button', { name })).closest('tr') as HTMLTableRowElement;

it('says one word per row, from the row’s own state', async () => {
  const never = row('1', 'never');
  const done = row('2', 'done', {
    lastUpdatedAt: '2026-12-19T10:00:00.000Z',
    updateCount: 2
  });
  const failed = row('3', 'failed', { lastUpdateError: 'DRIVE_UNAVAILABLE' });
  const partial = row('4', 'partial', {
    profile: profileFor('91000000-0000-4000-8000-000000000004', {
      lastResult: 'partial'
    }) as CatalogRegistryRow['profile']
  });
  renderDialog(client([never, done, failed, partial]));
  const words = async (name: string) =>
    (await rowOf(name)).querySelector('[data-word]')?.getAttribute('data-word');
  expect(await words('never')).toBe('new');
  expect(await words('done')).toBe('updated');
  expect(await words('failed')).toBe('failed');
  expect(await words('partial')).toBe('partial');
  // The old column and the sentences under the name are gone.
  expect(screen.queryByText('Last success')).toBeNull();
  expect(screen.getAllByRole('columnheader').map(cell => cell.textContent)).toEqual([
    '',
    'CatalogCreated',
    'State',
    'What to update',
    'Schedule',
    ''
  ]);
  // A failed catalog is retried, not «updated now».
  expect(within(await rowOf('failed')).getByRole('button', { name: 'Retry: failed' })).toBeTruthy();
  expect(within(await rowOf('never')).getByRole('button', { name: 'Update: never' })).toBeTruthy();
});

it('opens the history from the word', async () => {
  const api = client([row('1', 'polo', { lastUpdateError: 'DRIVE_UNAVAILABLE' })]);
  renderDialog(api);
  await userEvent.click(within(await rowOf('polo')).getByRole('button', { name: /^Failed: polo/ }));
  await waitFor(() => expect(api.listCatalogUpdateAttempts).toHaveBeenCalled());
});

it('answers «Update» at once with «Queued» and a stop that cannot act yet', async () => {
  let release: () => void = () => undefined;
  const api = client([row('1', 'polo')], {
    runCatalogUpdateNow: vi.fn().mockImplementation(
      () =>
        new Promise<number>(resolve => {
          release = () => resolve(1);
        })
    )
  });
  renderDialog(api);
  const tableRow = await rowOf('polo');
  await userEvent.click(within(tableRow).getByRole('button', { name: 'Update: polo' }));
  await waitFor(() =>
    expect(tableRow.querySelector('[data-word]')?.getAttribute('data-word')).toBe('queued')
  );
  const stop = within(tableRow).getByRole('button', { name: /^Stop/ });
  expect((stop as HTMLButtonElement).disabled).toBe(true);
  await act(async () => release());
});

it('takes «Queued» back when the server refuses', async () => {
  const api = client([row('1', 'polo')], {
    runCatalogUpdateNow: vi.fn().mockResolvedValue(0)
  });
  renderDialog(api);
  const tableRow = await rowOf('polo');
  await userEvent.click(within(tableRow).getByRole('button', { name: 'Update: polo' }));
  await waitFor(() =>
    expect(tableRow.querySelector('[data-word]')?.getAttribute('data-word')).toBe('new')
  );
});

it('copies the catalog’s address from the row and ticks for a moment', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  renderDialog(client([row('1', 'polo')]));
  const tableRow = await rowOf('polo');
  await userEvent.click(within(tableRow).getByRole('button', { name: 'Copy address: polo' }));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith('https://docs.google.com/spreadsheets/d/1/edit')
  );
  expect(await within(tableRow).findByRole('button', { name: 'Address copied' })).toBeTruthy();
});

it('keeps every toggle on its own place, empty where a catalog has none', async () => {
  const full = row('1', 'full');
  const bare = row('2', 'bare', {
    profile: profileFor('91000000-0000-4000-8000-000000000002', {
      refreshImages: false,
      growProducts: true,
      growCount: 3
    }) as CatalogRegistryRow['profile']
  });
  renderDialog(client([full, bare]));
  const places = async (name: string) => {
    const toolbar = within(await rowOf(name)).getByRole('toolbar');
    return [...toolbar.children].map(child =>
      child.classList.contains('catalog-icon-slot')
        ? ''
        : (child.querySelector('[data-catalog-field]')?.getAttribute('data-catalog-field') ??
          'count')
    );
  };
  const a = await places('full');
  const b = await places('bare');
  expect(a).toHaveLength(b.length);
  // The same toggle on the same place in both rows.
  a.forEach((field, index) => {
    if (field && b[index]) expect(b[index]).toBe(field);
  });
  expect(a.indexOf('refreshTexts')).toBe(b.indexOf('refreshTexts'));
  expect(a.indexOf('restitch')).toBe(0);
  expect(b.indexOf('restitch')).toBe(0);
});
