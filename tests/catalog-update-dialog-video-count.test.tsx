// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS, type CatalogUpdateProfile } from '@video-compressor/shared';
import type {
  CatalogRegistryRow,
  CatalogUpdaterState,
  TeamContextSnapshot
} from '../apps/web/src/api/team';

/**
 * Prod 2026-12-08 (ID_4+42_v_catalog): a «Video variations» draft out of range showed its error
 * in the settings window and on the catalog's row, and the row kept it after the window closed
 * though the saved value was valid. The draft belongs to the window until it is saved.
 */

vi.mock('../apps/web/src/team/explorer/WorkspaceOperationsProvider', () => ({
  useOptionalWorkspaceOperations: () => null
}));
vi.mock('../apps/web/src/auth/AuthContext', () => ({
  useOptionalAuth: () => ({ user: { id: '47000000-0000-4000-8000-000000000001' } })
}));

const { setPrivateCacheScope } = await import('../apps/web/src/team/private-cache-scope');
const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage');
const { TeamProvider } = await import('../apps/web/src/team/TeamContext');
const { ToastProvider } = await import('../apps/web/src/components/toast');
const { TeamApiError } = await import('../apps/web/src/api/team');
const { CatalogUpdaterDialog } =
  await import('../apps/web/src/team/catalog-updater/CatalogUpdaterDialog');
type DialogClient = NonNullable<Parameters<typeof CatalogUpdaterDialog>[0]['client']>;

const TEAM_ID = '23000000-0000-4000-8000-0000000000aa';
const CATALOG_ID = '23000000-0000-4000-8000-000000000001';
const CATALOG_NAME = 'ID_4+42_v_catalog';
const RANGE = 'Variations must be at least the number of videos and at most the number of products';

const team: TeamContextSnapshot = {
  id: TEAM_ID,
  name: 'Creatives',
  role: 'owner',
  permissions: DEFAULT_ROLE_PERMISSIONS.owner,
  connectionState: 'connected'
};

const row: CatalogRegistryRow = {
  catalogId: CATALOG_ID,
  name: CATALOG_NAME,
  sheetUrl: 'https://docs.google.com/spreadsheets/d/1/edit',
  videoId: '23000000-0000-4000-8000-000000000101',
  videoName: 'polo.mp4',
  folderName: 'Polo',
  productCount: 42,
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
  folderDriveId: 'folder-polo'
};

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

function setup(videos: number) {
  let stored: CatalogUpdateProfile = {
    catalogId: CATALOG_ID,
    refreshImages: false,
    refreshTexts: true,
    growProducts: false,
    randomLinkVariation: false,
    restitch: true,
    version: 1,
    updatedAt: '2026-09-15T10:00:00.000Z',
    videoVariantCount: 4,
    creativeKind: 'video',
    creatives: Array.from({ length: videos }, (_, index) => ({
      alias: `V${index + 1}`,
      kind: 'video' as const
    }))
  };
  const patch = vi.fn(
    async (_team: string, _id: string, version: number, change: Partial<CatalogUpdateProfile>) => {
      // The server's own floor: one variation per video at least.
      if ((change.videoVariantCount ?? Infinity) < 3)
        throw new TeamApiError('VARIATIONS_RANGE', false);
      stored = { ...stored, ...change, version: version + 1 };
      return stored;
    }
  );
  const api: DialogClient = {
    getCatalogUpdater: vi.fn().mockResolvedValue(stopped),
    listTeamProductCatalogs: vi.fn().mockResolvedValue([row]),
    setCatalogUpdateInterval: vi.fn().mockResolvedValue(stopped),
    listCatalogUpdateProfiles: vi.fn(async () => [stored]),
    patchCatalogUpdateProfile: patch,
    runCatalogUpdateNow: vi.fn().mockResolvedValue(1),
    cancelCatalogUpdate: vi.fn().mockResolvedValue(true),
    setCatalogUpdaterRestitch: vi.fn().mockResolvedValue(stopped),
    getCatalogUpdateCommand: async () => null
  };
  render(
    <TeamProvider initialTeams={[team]} realtime={false}>
      <ToastProvider>
        <CatalogUpdaterDialog
          teamId={TEAM_ID}
          client={api}
          onClose={vi.fn()}
          onChanged={vi.fn()}
          onReveal={vi.fn()}
        />
      </ToastProvider>
    </TeamProvider>
  );
  return { patch, stored: () => stored };
}

async function openSettings() {
  // 091: the settings open from the row's name; the «…» menu no longer repeats that.
  await userEvent.click(await screen.findByRole('button', { name: CATALOG_NAME }));
  const detail = screen.getAllByRole('dialog').at(-1)!;
  return {
    detail,
    field: within(detail).getByRole('textbox', { name: 'Video variations' }) as HTMLInputElement
  };
}

async function closeSettings(detail: HTMLElement) {
  await userEvent.click(within(detail).getAllByRole('button', { name: 'Close' }).at(-1)!);
  // A draft of the number is asked about before it is dropped (2b review).
  const ask = screen.queryByRole('button', { name: 'Discard changes' });
  if (ask) await userEvent.click(ask);
  await waitFor(() => expect(detail.isConnected).toBe(false));
}

function rowErrors() {
  return [...document.querySelectorAll('.catalog-row-error')].map(node => node.textContent);
}

beforeEach(() => {
  setPrivateCacheScope('47000000-0000-4000-8000-000000000001', 'owner');
  localStorage.setItem('wishly.active-team.v1', TEAM_ID);
  localStorage.setItem('language', 'en');
  localStorage.setItem('catalog-icon-legend-seen', '1');
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  rememberSpaceBackend(TEAM_ID, 'drive');
  vi.restoreAllMocks();
});

it('keeps an out-of-range draft inside the window and drops it on close', async () => {
  const { patch } = setup(3);
  const { detail, field } = await openSettings();
  fireEvent.change(field, { target: { value: '2' } });
  expect(within(detail).getByText(RANGE)).toBeTruthy();
  expect((within(detail).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(
    true
  );
  expect(rowErrors()).toEqual([]);
  await closeSettings(detail);
  expect(patch).not.toHaveBeenCalled();
  expect(rowErrors()).toEqual([]);
  expect(screen.queryByText(RANGE)).toBeNull();
  const reopened = await openSettings();
  expect(reopened.field.value).toBe('4');
  expect(within(reopened.detail).queryByText(RANGE)).toBeNull();
});

it('cancel puts the saved value back and clears the error', async () => {
  setup(3);
  const { detail, field } = await openSettings();
  fireEvent.change(field, { target: { value: '99' } });
  expect(
    within(detail).getByText('Enter 1 to 42 variations, up to the number of products.')
  ).toBeTruthy();
  await userEvent.click(within(detail).getByRole('button', { name: 'Cancel' }));
  expect(field.value).toBe('4');
  expect(within(detail).queryByRole('button', { name: 'Save' })).toBeNull();
  expect(rowErrors()).toEqual([]);
});

it('shows a server refusal only in the window, never on the row after it closes', async () => {
  // One video: the field lets 2 through, the server refuses it.
  const { patch, stored } = setup(1);
  const { detail, field } = await openSettings();
  fireEvent.change(field, { target: { value: '2' } });
  await userEvent.click(within(detail).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  expect(await within(detail).findByText(RANGE)).toBeTruthy();
  expect(rowErrors()).toEqual([]);
  await closeSettings(detail);
  expect(rowErrors()).toEqual([]);
  expect(screen.queryByText(RANGE)).toBeNull();
  expect(stored().videoVariantCount).toBe(4);
  expect((await openSettings()).field.value).toBe('4');
});

it('applies a valid value on save', async () => {
  const { patch, stored } = setup(3);
  const { detail, field } = await openSettings();
  fireEvent.change(field, { target: { value: '6' } });
  await userEvent.click(within(detail).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(stored().videoVariantCount).toBe(6));
  expect(patch.mock.calls[0]?.[3]).toEqual({ videoVariantCount: 6 });
  await waitFor(() => expect(within(detail).queryByRole('button', { name: 'Save' })).toBeNull());
  expect(field.value).toBe('6');
  expect(rowErrors()).toEqual([]);
});

// Owner, 2026-12-10: «Варіації відео» in the row's «…» menu was superfluous (in an R2 space it
// failed on every catalog with «Файл змінився…»). The number of variations lives in the update
// settings alone, in every space.
it.each(['drive', 'r2'] as const)(
  'offers the number of variations in the update settings only, never in the row menu (%s)',
  async backend => {
    rememberSpaceBackend(TEAM_ID, backend);
    setup(1);
    await userEvent.click(await screen.findByRole('button', { name: /^Actions (for|on) ID_4/ }));
    const items = (await screen.findAllByRole('menuitem')).map(item => item.textContent ?? '');
    expect(items).toContain('Copy address');
    expect(items.filter(name => name.includes('Video variations'))).toEqual([]);
    await userEvent.keyboard('{Escape}');
    expect((await openSettings()).field).toBeTruthy();
  }
);
