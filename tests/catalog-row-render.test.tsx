// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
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

const { useCatalogQueuedRows } =
  await import('../apps/web/src/team/catalog-updater/useCatalogQueuedRows');
const { copyCatalogAddress } =
  await import('../apps/web/src/team/product-catalog/copyCatalogAddress');
const { CatalogIconControls } =
  await import('../apps/web/src/team/catalog-updater/CatalogIconControls');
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
  // Held, not disabled: a disabled button would drop the focus of the person who just pressed it.
  const stop = within(tableRow).getByRole('button', { name: /^Stop/ });
  expect(stop.getAttribute('aria-disabled')).toBe('true');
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

it('keeps the focus on the row’s main button after «Update» is pressed from the keyboard', async () => {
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
  const main = within(tableRow).getByRole('button', { name: 'Update: polo' });
  main.focus();
  await userEvent.keyboard('{Enter}');
  await waitFor(() =>
    expect(tableRow.querySelector('[data-word]')?.getAttribute('data-word')).toBe('queued')
  );
  expect(document.activeElement).toBe(main);
  await act(async () => release());
  expect(document.activeElement).toBe(main);
});

it('shows a failed round at once instead of «Queued» when the first snapshot after the answer says so', async () => {
  const quick = row('1', 'polo', { lastUpdateError: 'DRIVE_UNAVAILABLE' });
  const list = vi
    .fn()
    .mockResolvedValueOnce([row('1', 'polo')])
    .mockResolvedValue([quick]);
  renderDialog(client([row('1', 'polo')], { listTeamProductCatalogs: list }));
  const tableRow = await rowOf('polo');
  await userEvent.click(within(tableRow).getByRole('button', { name: 'Update: polo' }));
  await waitFor(() =>
    expect(tableRow.querySelector('[data-word]')?.getAttribute('data-word')).toBe('failed')
  );
});

it('drops «Queued» for the rows the server left out, and for the rest with its next snapshot', () => {
  let version: unknown = { n: 1 };
  const { result, rerender } = renderHook(() =>
    useCatalogQueuedRows({ version, isActive: () => false })
  );
  act(() => result.current.mark(['a', 'b', 'c']));
  expect([...result.current.queued].sort()).toEqual(['a', 'b', 'c']);
  act(() => {
    result.current.clear(['c']);
    result.current.confirm(['a', 'b']);
  });
  expect([...result.current.queued].sort()).toEqual(['a', 'b']);
  // The same snapshot read again is not a new one…
  rerender();
  expect([...result.current.queued].sort()).toEqual(['a', 'b']);
  // …the next one takes the mark off, active or not.
  version = { n: 2 };
  rerender();
  expect([...result.current.queued]).toEqual([]);
});

it('keeps the reason of a word in a described, hidden sentence, and makes the word text without history', async () => {
  renderDialog(client([row('1', 'polo', { lastUpdateError: 'DRIVE_UNAVAILABLE' })]));
  const tableRow = await rowOf('polo');
  const word = within(tableRow).getByRole('button', { name: /^Failed: polo/ });
  const reason = tableRow.ownerDocument.getElementById(word.getAttribute('aria-describedby')!);
  expect(reason?.classList.contains('sr-only')).toBe(true);
  expect(reason?.textContent?.length).toBeGreaterThan(0);
});

it('says the word as text when the manager has no history to open', async () => {
  renderDialog(client([row('1', 'polo')], { listCatalogUpdateAttempts: undefined }));
  const tableRow = await rowOf('polo');
  expect(tableRow.querySelector('.catalog-word-text')?.textContent).toBe('New');
  expect(within(tableRow).queryByRole('button', { name: /^New: polo/ })).toBeNull();
});

it('sends a refused re-stitch to the settings, from the main button and from the word', async () => {
  const id = '91000000-0000-4000-8000-000000000001';
  const api = client([
    row('1', 'polo', {
      profile: profileFor(id, {
        restitch: true,
        restitchStatus: 'blocked'
      }) as CatalogRegistryRow['profile']
    })
  ]);
  renderDialog(api);
  const tableRow = await rowOf('polo');
  expect(within(tableRow).queryByRole('button', { name: 'Retry: polo' })).toBeNull();
  expect(within(tableRow).getByRole('button', { name: 'Configure: polo' })).toBeTruthy();
  await userEvent.click(within(tableRow).getByRole('button', { name: /^Failed: polo/ }));
  expect(api.listCatalogUpdateAttempts).not.toHaveBeenCalled();
});

it('has nothing to copy for a catalog with no address, and says so instead of «copied»', async () => {
  renderDialog(client([row('1', 'polo', { sheetUrl: '' })]));
  const tableRow = await rowOf('polo');
  expect(
    (within(tableRow).getByRole('button', { name: 'Copy address: polo' }) as HTMLButtonElement)
      .disabled
  ).toBe(true);
  const push = vi.fn();
  const t = ((key: string) => key) as never;
  expect(await copyCatalogAddress({ url: '', feed: true }, { push, t })).toBe(false);
  expect(push).toHaveBeenCalledWith({ tone: 'error', text: 'teamToastLinkCopyFailed' });
});

it('thanks for the copied address in the words of its storage', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const push = vi.fn();
  const t = ((key: string) => key) as never;
  await copyCatalogAddress({ url: 'https://feed.example/c.csv', feed: true }, { push, t });
  await copyCatalogAddress({ url: 'https://docs.example/s', feed: false }, { push, t });
  expect(push).toHaveBeenNthCalledWith(1, { tone: 'success', text: 'catalogFeedCopied' });
  expect(push).toHaveBeenNthCalledWith(2, { tone: 'success', text: 'productCatalogLinkCopied' });
});

it('leaves the arrow keys of the growth field to its input', async () => {
  const id = '91000000-0000-4000-8000-000000000001';
  render(
    <TeamProvider initialTeams={[owned]} realtime={false}>
      <CatalogIconControls
        profile={
          profileFor(id, { growProducts: true, growCount: 3 }) as unknown as Parameters<
            typeof CatalogIconControls
          >[0]['profile']
        }
        name="polo"
        onChange={vi.fn()}
        onGrowCount={vi.fn(async () => {})}
      />
    </TeamProvider>
  );
  await userEvent.click(screen.getByRole('button', { name: /^How many products to add: 3/ }));
  const field = screen.getByRole('textbox', { name: 'Number of products' });
  field.focus();
  for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End'])
    expect(fireEvent.keyDown(field, { key })).toBe(true);
  expect(document.activeElement).toBe(field);
});
