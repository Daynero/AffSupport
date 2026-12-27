// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_TOOL_CONTRACTS, DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import type { CatalogReinsertVideo } from '../apps/web/src/api/space-storage';
import type {
  CatalogRegistryRow,
  CatalogUpdaterState,
  TeamContextSnapshot
} from '../apps/web/src/api/team';
import { primeCellsVisible } from '../apps/web/src/credits/access';

/**
 * 088 «Replace inserts» in the catalog manager: the action on a row and on a selection, where
 * it is offered and where it is not, a held catalog that says why, a row that shows the state of
 * its video and opens the window on it — and «Change video», which in a space on Soty storage
 * went to a Drive-only route and always failed, is no longer offered there.
 */

const agent = vi.hoisted(() => ({ reinsert: 0 }));
vi.mock('../apps/web/src/AgentContext', async original => ({
  ...(await original<typeof import('../apps/web/src/AgentContext')>()),
  useOptionalAgentStatus: () => ({
    connection: 'connected',
    toolContracts: { reinsert: agent.reinsert }
  })
}));
vi.mock('../apps/web/src/auth/AuthContext', () => ({
  useOptionalAuth: () => ({ user: { id: ACTOR } })
}));
vi.mock('../apps/web/src/team/catalog-updater/reinsert/LazyCatalogReinsertWindow', () => ({
  LazyCatalogReinsertWindow: ({
    targets,
    focus
  }: {
    targets: { videoId: string; catalogId: string }[];
    focus: string | null;
  }) => (
    <div role="dialog" aria-label="Replace inserts window">
      {targets.map(target => `${target.videoId}@${target.catalogId}`).join(' ')} · {focus}
    </div>
  )
}));

const { catalogReinsertApi, rememberCatalogVideoSwap, rememberSpaceBackend } =
  await import('../apps/web/src/api/space-storage');
const { setPrivateCacheScope } = await import('../apps/web/src/team/private-cache-scope');
const { TeamProvider } = await import('../apps/web/src/team/TeamContext');
const { ToastProvider } = await import('../apps/web/src/components/toast');
const { CatalogUpdaterDialog } =
  await import('../apps/web/src/team/catalog-updater/CatalogUpdaterDialog');
const { clearReinsertQueues } =
  await import('../apps/web/src/team/catalog-updater/reinsert/reinsertQueue');
type DialogClient = NonNullable<Parameters<typeof CatalogUpdaterDialog>[0]['client']>;

const ACTOR = '88200000-0000-4000-8000-0000000000ac';
const TEAM = '88200000-0000-4000-8000-000000000001';
const VIDEO = '88200000-0000-4000-8000-00000000000a';
const PICTURES = '88200000-0000-4000-8000-00000000000b';
const C1 = '88200000-0000-4000-8000-0000000000c1';
const C2 = '88200000-0000-4000-8000-0000000000c2';
const C3 = '88200000-0000-4000-8000-0000000000c3';

const space = (backend: 'r2' | 'drive'): TeamContextSnapshot =>
  ({
    id: TEAM,
    name: 'Creatives',
    role: 'owner',
    permissions: DEFAULT_ROLE_PERMISSIONS.owner,
    connectionState: 'connected',
    storageBackend: backend
  }) as TeamContextSnapshot;

const profileFor = (catalogId: string, creativeKind: 'video' | 'image' = 'video') => ({
  catalogId,
  refreshImages: true,
  refreshTexts: true,
  growProducts: false,
  randomLinkVariation: true,
  restitch: false,
  creativeKind,
  version: 1,
  updatedAt: '2026-09-15T10:00:00.000Z'
});

function row(catalogId: string, name: string, videoId = VIDEO, kind: 'video' | 'image' = 'video') {
  return {
    catalogId,
    name,
    sheetUrl: `https://feeds.test/${catalogId}.csv`,
    videoId,
    videoName: 'TR 7.mp4',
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
    profile: profileFor(catalogId, kind)
  } as unknown as CatalogRegistryRow;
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

function client(rows: CatalogRegistryRow[]): DialogClient {
  return {
    getCatalogUpdater: vi.fn().mockResolvedValue(stopped),
    listTeamProductCatalogs: vi.fn().mockResolvedValue(rows),
    setCatalogUpdateInterval: vi.fn().mockResolvedValue(stopped),
    listCatalogUpdateProfiles: vi.fn().mockResolvedValue(rows.map(item => item.profile)),
    patchCatalogUpdateProfile: vi.fn(),
    runCatalogUpdateNow: vi.fn().mockResolvedValue(1),
    setCatalogUpdaterRestitch: vi.fn().mockResolvedValue(stopped),
    getCatalogUpdateCommand: async () => null
  } as unknown as DialogClient;
}

const rows = [
  row(C1, 'TR 7 catalog'),
  row(C2, 'TR 7 copy'),
  row(C3, 'Pictures catalog', PICTURES, 'image')
];

function serverSays(
  catalog2Blocker: CatalogReinsertVideo['catalogs'][number]['blocker'],
  candidate = true
) {
  return vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async (_team, ids) =>
    ids
      .filter(id => id === VIDEO)
      .map(id => ({
        videoMaterialId: id,
        blocker: null,
        catalogs: [
          { catalogId: C1, lane: 'round' as const, blocker: null },
          { catalogId: C2, lane: 'round' as const, blocker: catalog2Blocker }
        ],
        candidate: !candidate
          ? null
          : {
              id: '88200000-0000-4000-8000-0000000000d1',
              state: 'ready' as const,
              resultMaterialId: '88200000-0000-4000-8000-0000000000e1',
              operationId: '88200000-0000-4000-8000-0000000000a1',
              originCatalogId: C1,
              createdAt: '2026-12-20T10:00:00.000Z',
              copyReady: false
            }
      }))
  );
}

function renderManager(backend: 'r2' | 'drive') {
  rememberSpaceBackend(TEAM, backend);
  render(
    <TeamProvider initialTeams={[space(backend)]} realtime={false}>
      <ToastProvider>
        <CatalogUpdaterDialog teamId={TEAM} client={client(rows)} onClose={vi.fn()} />
      </ToastProvider>
    </TeamProvider>
  );
}

const menuOf = async (name: string) => {
  await userEvent.click(
    await screen.findByRole('button', { name: new RegExp(`^Actions (for|on) ${name}`) })
  );
  return (await screen.findAllByRole('menuitem')).map(item => item.textContent ?? '');
};

beforeEach(() => {
  agent.reinsert = AGENT_TOOL_CONTRACTS.reinsert;
  setPrivateCacheScope(ACTOR, 'owner');
  localStorage.setItem('wishly.active-team.v1', TEAM);
  localStorage.setItem('language', 'en');
  localStorage.setItem('catalog-icon-legend-seen', '1');
});
afterEach(() => {
  cleanup();
  clearReinsertQueues();
  localStorage.clear();
  vi.restoreAllMocks();
  rememberSpaceBackend(TEAM, 'drive');
});

// A person with a paid space, who is shown чарунки.
beforeEach(() => primeCellsVisible(true, ACTOR));

describe('the action on a row', () => {
  it('is offered on a catalog of videos in an R2 space, and held with its word', async () => {
    serverSays('updating', false);
    renderManager('r2');
    await waitFor(() => expect(catalogReinsertApi.read).toHaveBeenCalled());
    // The videos of the list are asked once each; a catalog of pictures is not asked about.
    expect(vi.mocked(catalogReinsertApi.read).mock.calls[0]![1]).toEqual([VIDEO]);
    const free = await menuOf('TR 7 catalog');
    expect(free.some(label => label.startsWith('Replace inserts'))).toBe(true);
    await userEvent.keyboard('{Escape}');

    await menuOf('TR 7 copy');
    const held = screen.getByRole('menuitem', { name: /^Replace inserts/ });
    expect(held.getAttribute('aria-disabled')).toBe('true');
    expect(held.textContent).toContain('Updating');
    // Like the catalog's other actions in its group: a name, no icon.
    expect(held.querySelector('svg')).toBeNull();
    expect(screen.getByRole('menuitem', { name: /^Catalog card/ }).querySelector('svg')).toBeNull();
  });

  it('a video under review keeps the way to its window, whatever holds a catalog', async () => {
    serverSays('updating');
    renderManager('r2');
    await screen.findAllByRole('button', { name: 'Inserts: review' });
    await menuOf('TR 7 copy');
    const item = screen.getByRole('menuitem', { name: /^Replace inserts/ });
    expect(item.getAttribute('aria-disabled')).not.toBe('true');
  });

  it('is not offered on a catalog of pictures, in a Drive space, or by an older Soty', async () => {
    serverSays(null);
    renderManager('r2');
    const pictures = await menuOf('Pictures catalog');
    expect(pictures.some(label => label.startsWith('Replace inserts'))).toBe(false);
    cleanup();

    renderManager('drive');
    const drive = await menuOf('TR 7 catalog');
    expect(drive.some(label => label.startsWith('Replace inserts'))).toBe(false);
    cleanup();

    agent.reinsert = 0;
    renderManager('r2');
    const old = await menuOf('TR 7 catalog');
    expect(old.some(label => label.startsWith('Replace inserts'))).toBe(false);
  });

  it('a row shows its video under review and opens the window on it', async () => {
    serverSays(null);
    renderManager('r2');
    const states = await screen.findAllByRole('button', { name: 'Inserts: review' });
    // Both catalogs show the one video.
    expect(states).toHaveLength(2);
    await userEvent.click(states[0]!);
    const window = await screen.findByRole('dialog', { name: 'Replace inserts window' });
    expect(window.textContent).toContain(`${VIDEO}@`);
    expect(window.textContent).toContain(`· ${VIDEO}`);
  });

  it('a selection opens one window with each video once', async () => {
    serverSays(null);
    renderManager('r2');
    for (const name of ['TR 7 catalog', 'TR 7 copy', 'Pictures catalog'])
      await userEvent.click(await screen.findByRole('checkbox', { name: new RegExp(name) }));
    const bar = screen.getByRole('group', { name: /selected|selection/i });
    await userEvent.click(within(bar).getByRole('button', { name: 'Replace inserts' }));
    const window = await screen.findByRole('dialog', { name: 'Replace inserts window' });
    expect(window.textContent?.match(new RegExp(VIDEO, 'g'))).toHaveLength(2); // target + focus
    expect(window.textContent).not.toContain(PICTURES);
  });
});

describe('a catalog whose video is being swapped (088 / 091)', () => {
  const BEFORE = '88200000-0000-4000-8000-00000000000f';

  it('says so on its row without the app on this computer, and opens the window on the swap', async () => {
    // No app that can replace inserts: the swap needs none, and its state is the server's.
    agent.reinsert = 0;
    rememberCatalogVideoSwap(true);
    vi.spyOn(catalogReinsertApi, 'read').mockImplementation(async (_team, ids) =>
      ids
        .filter(id => id === VIDEO)
        .map(id => ({
          videoMaterialId: id,
          blocker: null,
          catalogs: [
            {
              catalogId: C1,
              lane: 'round' as const,
              blocker: 'updating' as const,
              swap: {
                id: '88200000-0000-4000-8000-0000000000f1',
                state: 'accepted' as const,
                fromMaterialId: BEFORE,
                fromName: 'TR 6.mp4',
                toMaterialId: VIDEO,
                acceptedAt: '2026-12-20T10:00:00.000Z'
              }
            },
            { catalogId: C2, lane: 'round' as const, blocker: null, swap: null }
          ],
          candidate: null
        }))
    );
    try {
      renderManager('r2');
      const states = await screen.findAllByRole('button', { name: 'Video: replacing' });
      // Only the catalog that is leaving its video says so.
      expect(states).toHaveLength(1);
      await userEvent.click(states[0]!);
      const window = await screen.findByRole('dialog', { name: 'Replace inserts window' });
      expect(window.textContent).toContain(`${BEFORE}@${C1}`);
      expect(window.textContent).toContain(`· ${C1}`);
      // «Replace inserts» itself stays off without the app.
      const menu = await menuOf('TR 7 copy');
      expect(menu.some(label => label.startsWith('Replace inserts'))).toBe(false);
    } finally {
      rememberCatalogVideoSwap(false);
    }
  });
});

describe('«Change video» in a catalog’s settings', () => {
  const settings = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'TR 7 catalog' }));
    return screen.getAllByRole('dialog').at(-1)!;
  };

  it('is not offered in a space on Soty storage', async () => {
    serverSays(null);
    renderManager('r2');
    const detail = await settings();
    expect(within(detail).queryByRole('button', { name: 'Change video' })).toBeNull();
  });

  it('stays in a Drive space', async () => {
    renderManager('drive');
    const detail = await settings();
    expect(within(detail).getByRole('button', { name: 'Change video' })).toBeTruthy();
  });
});
