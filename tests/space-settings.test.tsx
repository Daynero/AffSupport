// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TeamSpace } from '../apps/web/src/team/TeamSpace';
import { makeClient, makeTeam } from './team-space-fixtures';
import './support/preload-workspace';
import { analytics } from '../apps/web/src/analytics/service';

// Drive sync is switched off in the product (DRIVE_SYNC_ENABLED=false); the resync logic is kept,
// so these suites turn the switch on to keep covering it, and one test pins the switched-off view.
const driveSync = vi.hoisted(() => ({ on: true }));
vi.mock('../apps/web/src/api/space-storage', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/api/space-storage')>();
  return Object.defineProperty({ ...actual }, 'DRIVE_SYNC_ENABLED', {
    get: () => driveSync.on,
    enumerable: true
  });
});

const restitchRow = vi.hoisted(() => ({
  operation: 'restitch' as const,
  startImageIds: [],
  endImageIds: [],
  fitMode: 'contain' as const,
  finalDurationMode: 'random-30-40' as const,
  customFinalDurationSeconds: 2700,
  startEnabled: true,
  endEnabled: true,
  startDurationMode: 'one-frame' as const,
  customStartDurationMs: 100,
  sourceMode: 'drive' as const,
  configured: true,
  updatedAt: '2026-10-08T00:00:00.000Z',
  updatedBy: 'someone'
}));
vi.mock('../apps/web/src/team/workspace/restitch/restitch-row', async importOriginal => ({
  ...(await importOriginal<object>()),
  readRestitchRow: async () => restitchRow
}));

const STORAGE_KEY = 'wishly.active-team.v1';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  driveSync.on = true;
});

function renderEnteredSpace(
  client: ReturnType<typeof makeClient>,
  teamId: string,
  refreshClient?: { listTeams: () => Promise<ReturnType<typeof makeTeam>[]> }
) {
  localStorage.setItem(STORAGE_KEY, teamId);
  return render(
    <TeamProvider client={refreshClient} realtime={false}>
      <TeamSpace client={client} directAddMode="disabled" />
    </TeamProvider>
  );
}

describe('space settings surface', () => {
  it.each(['owner', 'viewer'] as const)(
    'offers the Catalog tab without the retired text and price setup for a %s',
    async role => {
      const team = makeTeam({ role, permissions: DEFAULT_ROLE_PERMISSIONS[role] });
      const client = Object.assign(makeClient({ listTeams: vi.fn().mockResolvedValue([team]) }), {
        getProductCatalogSettings: vi
          .fn()
          .mockRejectedValue(new Error('retired settings unavailable')),
        setProductCatalogSettings: vi
          .fn()
          .mockRejectedValue(new Error('retired settings unavailable'))
      });
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
      window.history.replaceState(null, '', `/team/${team.id}?settings=1`);
      const user = userEvent.setup();
      renderEnteredSpace(client, team.id);
      const dialog = await screen.findByRole('dialog', { name: 'Space settings' });
      expect(within(dialog).getAllByRole('tab')).toHaveLength(4);
      await user.click(within(dialog).getByRole('tab', { name: 'Catalogs' }));
      expect(window.location.search).toContain('tab=product-catalog');
      // Names, descriptions and prices are automatic since 055: nothing here asks for them.
      expect(within(dialog).queryByRole('heading', { name: 'Catalog settings' })).toBeNull();
      expect(within(dialog).queryByText('When names are missing')).toBeNull();
      await user.click(within(dialog).getByRole('tab', { name: 'Tags' }));
      await user.click(within(dialog).getByRole('button', { name: 'Back to space' }));
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: 'Space settings' })).toBeNull()
      );
      expect(confirm).not.toHaveBeenCalled();
      expect(client.getProductCatalogSettings).not.toHaveBeenCalled();
      expect(client.setProductCatalogSettings).not.toHaveBeenCalled();
    }
  );

  it('asks before it drops a re-stitch that was changed and not saved', async () => {
    const team = makeTeam({ role: 'owner', permissions: DEFAULT_ROLE_PERMISSIONS.owner });
    const client = Object.assign(makeClient({ listTeams: vi.fn().mockResolvedValue([team]) }), {
      getRestitchDefaults: vi.fn().mockResolvedValue(restitchRow),
      setRestitchDefaults: vi.fn().mockResolvedValue({ ...restitchRow, startEnabled: false })
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    window.history.replaceState(null, '', `/team/${team.id}?settings=1&tab=restitch`);
    const user = userEvent.setup();
    renderEnteredSpace(client, team.id);
    const dialog = within(await screen.findByRole('dialog', { name: 'Space settings' }));
    const start = () => dialog.findByRole('switch', { name: 'Picture at the start' });
    const isOn = (one: HTMLElement) => one.getAttribute('aria-checked') === 'true';
    await user.click(await start());
    expect(isOn(await start())).toBe(false);
    await user.click(dialog.getByRole('tab', { name: 'General' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(isOn(await start())).toBe(false);
    await user.click(dialog.getByRole('button', { name: 'Back to space' }));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(isOn(await start())).toBe(false);
    // Saved, there is nothing to ask about.
    await user.click(dialog.getByRole('button', { name: /^Save/u }));
    await waitFor(() => expect(client.setRestitchDefaults).toHaveBeenCalledTimes(1));
    await waitFor(async () => {
      await user.click(dialog.getByRole('tab', { name: 'General' }));
      expect(dialog.queryByRole('switch', { name: 'Picture at the start' })).toBeNull();
    });
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('names whose settings these are, and the gear at the name opens them (092, W4)', async () => {
    const team = makeTeam({ role: 'owner', permissions: DEFAULT_ROLE_PERMISSIONS.owner });
    const client = makeClient({ listTeams: vi.fn().mockResolvedValue([team]) });
    window.history.replaceState(null, '', `/team/${team.id}`);
    const user = userEvent.setup();
    renderEnteredSpace(client, team.id);
    await screen.findByRole('heading', { name: 'Media buyers' });
    await user.click(screen.getByRole('button', { name: 'Space settings' }));
    const dialog = await screen.findByRole('dialog', { name: 'Space settings' });
    expect(window.location.search).toContain('settings=1');
    expect(dialog.querySelector('.team-space-settings-owner')?.textContent).toContain(team.name);
  });

  it('counts one opening of the space settings, not one per tab (092)', async () => {
    const team = makeTeam();
    const client = makeClient({ listTeams: vi.fn().mockResolvedValue([team]) });
    const track = vi.spyOn(analytics, 'track');
    window.history.replaceState(null, '', `/team/${team.id}?settings=1`);
    const user = userEvent.setup();
    renderEnteredSpace(client, team.id);
    const dialog = await screen.findByRole('dialog', { name: 'Space settings' });
    await user.click(within(dialog).getByRole('tab', { name: 'Tags' }));
    await user.click(within(dialog).getByRole('tab', { name: 'Catalogs' }));
    const opened = track.mock.calls.filter(([name]) => name === 'settings_section_opened');
    expect(opened).toEqual([['settings_section_opened', { screen_identifier: 'space' }]]);
  });

  it('exposes every 001 capability behind settings for an owner (<= 2 actions)', async () => {
    const team = makeTeam();
    const client = makeClient({ listTeams: vi.fn().mockResolvedValue([team]) });
    const user = userEvent.setup();
    renderEnteredSpace(client, team.id);

    await screen.findByRole('heading', { name: 'Media buyers' });
    // Action 1 (entering the space) is the cached open; action 2 opens settings.
    // The space's surfaces live in its menu (024, FR-094).
    await user.click(screen.getByRole('button', { name: 'Space' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Space settings' }));

    expect(await screen.findByRole('heading', { name: 'Google Drive storage' })).toBeTruthy();
    // The history is its own panel, from the space's menu (024).
    expect(screen.queryByRole('tab', { name: 'History' })).toBeNull();

    // Capture the browser call on the actual
    // modal so changing rooms also proves that its previous scroll is reset.
    const modal = screen.getByRole('heading', { name: 'Google Drive storage' }).closest('.modal');
    expect(modal).not.toBeNull();
    const scrollTo = vi.spyOn(modal!, 'scrollTo');

    // The room open is in the address, so a reload comes back to it.
    const tags = screen.getByRole('tab', { name: 'Tags' });
    const scroller = tags.closest('.modal') as HTMLElement;
    scroller.scrollTop = 120;
    await user.click(tags);
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 });
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('tab')).toBe('tags')
    );
    expect(scroller.scrollTop).toBe(0);
  });

  it('hides owner-only controls from a viewer', async () => {
    const team = makeTeam({
      role: 'viewer',
      permissions: DEFAULT_ROLE_PERMISSIONS.viewer
    });
    const client = makeClient({ listTeams: vi.fn().mockResolvedValue([team]) });
    const user = userEvent.setup();
    renderEnteredSpace(client, team.id);

    await screen.findByRole('heading', { name: 'Media buyers' });
    // The space's surfaces live in its menu (024, FR-094).
    await user.click(screen.getByRole('button', { name: 'Space' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Space settings' }));
    await screen.findByRole('heading', { name: 'Space settings' });

    // Drive connection (owner) and audit (owner/admin) are not shown to a viewer.
    expect(screen.queryByRole('heading', { name: 'Google Drive storage' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Space history' })).toBeNull();
  });

  it('refreshes the entered space after connecting Drive, so the storage chip shows indexing', async () => {
    let isConnected = false;
    const disconnectedTeam = makeTeam({ connectionState: 'none' });
    const connectedTeam = makeTeam({ connectionState: 'connected' });
    const folder = { id: 'root-folder', name: 'Campaign root', driveKind: 'my_drive' as const };
    const listTeams = vi
      .fn()
      .mockImplementation(async () => [isConnected ? connectedTeam : disconnectedTeam]);
    const client = makeClient({
      listTeams,
      getConnectionStatus: vi.fn().mockResolvedValue({ state: 'none' }),
      // 011: the folder is picked in Google's chooser, injected here.
      pickFolders: async () => [
        { id: folder.id, name: folder.name, mimeType: null, resourceKey: null }
      ],
      chooseRoot: vi.fn().mockImplementation(async () => {
        isConnected = true;
        return {
          state: 'connected' as const,
          folder,
          syncState: 'scanning' as const,
          connectionId: 'connection-1'
        };
      }),
      // The storage chip (011, US4) reads one health value; the scan is in flight.
      getStorageHealth: vi
        .fn()
        .mockImplementation(async () =>
          isConnected
            ? { kind: 'indexing' as const, indexedFolders: 1, totalFolders: null, files: 3 }
            : { kind: 'disconnected' as const }
        )
    });
    const user = userEvent.setup();
    renderEnteredSpace(client, disconnectedTeam.id, client);

    await screen.findByRole('heading', { name: 'Media buyers' });
    // The space's surfaces live in its menu (024, FR-094).
    await user.click(screen.getByRole('button', { name: 'Space' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Space settings' }));
    await user.click(await screen.findByRole('button', { name: 'Connect Google Drive' }));
    // No server-side browse and nothing to confirm: pick, and it is connected.
    await user.click(await screen.findByRole('button', { name: 'Choose folder in Google Drive' }));
    await waitFor(() =>
      expect(client.chooseRoot).toHaveBeenCalledWith(
        expect.objectContaining({ folderId: 'root-folder', name: 'Campaign root' })
      )
    );
    await user.click(screen.getByRole('button', { name: 'Back to space' }));

    // The space-wide storage chip, in the header of every view (011): no per-tab copy.
    expect(await screen.findByRole('button', { name: /Indexing · 3 files so far/ })).toBeTruthy();
    expect(screen.queryByText(/Google Drive is not connected for this space/i)).toBeNull();
  });

  it('queues a full resync for the already connected folder without replacing it', async () => {
    const team = makeTeam({ connectionState: 'connected' });
    const resyncDrive = vi.fn().mockResolvedValue({
      syncJobId: 'resync-job-1',
      initialSyncState: 'scanning' as const
    });
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([team]),
      resyncDrive
    });
    const user = userEvent.setup();
    renderEnteredSpace(client, team.id);

    await screen.findByRole('heading', { name: 'Media buyers' });
    // The space's surfaces live in its menu (024, FR-094).
    await user.click(screen.getByRole('button', { name: 'Space' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Space settings' }));
    const storage = (await screen.findByRole('heading', { name: 'Google Drive storage' })).closest(
      'section'
    );
    expect(storage).not.toBeNull();
    await user.click(await within(storage!).findByRole('button', { name: 'Sync now' }));

    expect(resyncDrive).toHaveBeenCalledWith(team.id);
    expect(client.chooseRoot).not.toHaveBeenCalled();
    // By text, not by role: the shell header now carries its own status chip
    // for a degraded realtime channel, so "the status element" is ambiguous.
    expect(
      await screen.findByText('A full scan of the connected folder has been queued.')
    ).toBeTruthy();
  }, 15_000);

  it('carries the Drive return code into the space address with an ampersand', async () => {
    // Found on the beta stack: the built route already ends in `?settings=1`,
    // and the code was appended with a second `?`. The parameter became part
    // of the settings value, so coming back from Google landed on the
    // create-space wizard instead of the folder it had just authorised.
    const previousPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    window.history.replaceState(null, '', '/team?drive=connected');
    try {
      const team = makeTeam({ connectionState: 'connected' });
      const client = makeClient({ listTeams: vi.fn().mockResolvedValue([team]) });
      renderEnteredSpace(client, team.id);

      await screen.findByRole('heading', { name: 'Media buyers' });
      await waitFor(() => {
        expect(window.location.search).toContain('settings=1');
        expect(window.location.search).toContain('drive=connected');
      });
      expect(new URLSearchParams(window.location.search).get('settings')).toBe('1');
      expect(new URLSearchParams(window.location.search).get('drive')).toBe('connected');
    } finally {
      window.history.replaceState(null, '', previousPath);
    }
  });

  it('keeps Sync now available while the Drive callback has opened folder selection', async () => {
    const previousPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    window.history.replaceState(null, '', '/team?drive=connected');
    try {
      const team = makeTeam({ connectionState: 'connected' });
      const resyncDrive = vi.fn().mockResolvedValue({
        syncJobId: 'resync-job-2',
        initialSyncState: 'scanning' as const
      });
      const client = makeClient({
        listTeams: vi.fn().mockResolvedValue([team]),
        resyncDrive
      });
      const user = userEvent.setup();
      renderEnteredSpace(client, team.id);

      await screen.findByRole('heading', { name: 'Media buyers' });
      // The space's surfaces live in its menu (024, FR-094).
      await user.click(screen.getByRole('button', { name: 'Space' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Space settings' }));
      const storage = (
        await screen.findByRole('heading', { name: 'Google Drive storage' })
      ).closest('section');
      expect(storage).not.toBeNull();
      await user.click(await within(storage!).findByRole('button', { name: 'Sync now' }));

      expect(resyncDrive).toHaveBeenCalledWith(team.id);
      expect(client.chooseRoot).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, '', previousPath);
    }
  }, 15_000);
});
