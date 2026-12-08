// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import type { CatalogRegistryRow, TeamContextSnapshot } from '../apps/web/src/api/team';
import { ToastProvider } from '../apps/web/src/components/toast';
import { rememberSpaceBackend } from '../apps/web/src/api/space-storage';
import { teamApi } from '../apps/web/src/api/team';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { useMaterialActionHost } from '../apps/web/src/team/materials/MaterialActionHost';
import { UpdaterRowActions } from '../apps/web/src/team/catalog-updater/UpdaterRowActions';

/**
 * 070 T025 — a catalog in the updater opens the same details card the explorer's pane is,
 * over the updater, instead of only a link to the sheet and a way to its folder.
 */

const TEAM_ID = '23000000-0000-4000-8000-0000000000ab';
const owned: TeamContextSnapshot = {
  id: TEAM_ID,
  name: 'Creatives',
  role: 'owner',
  permissions: DEFAULT_ROLE_PERMISSIONS.owner,
  connectionState: 'connected'
};

const row = {
  catalogId: '23000000-0000-4000-8000-000000000001',
  name: 'TR 7 catalog',
  sheetUrl: 'https://docs.google.com/spreadsheets/d/1/edit',
  videoId: '23000000-0000-4000-8000-000000000101',
  videoName: 'TR 7.mp4',
  folderName: 'Polo',
  productCount: 100,
  createdAt: '2026-09-15T10:00:00.000Z',
  lastUpdatedAt: '2026-11-20T10:00:00.000Z',
  updateCount: 3,
  inUpdater: true,
  lastUpdateError: null,
  updateInterval: null,
  nextRunAt: null,
  updatePending: false,
  updateStage: null,
  restitchProgress: null,
  restitchStage: null,
  folderDriveId: 'folder-polo'
} satisfies CatalogRegistryRow;

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  rememberSpaceBackend(TEAM_ID, 'drive');
});

const renderRow = () =>
  render(
    <ToastProvider>
      <TeamProvider realtime={false} initialTeams={[owned]}>
        <UpdaterRowActions
          row={row}
          teamId={TEAM_ID}
          permissions={DEFAULT_ROLE_PERMISSIONS.owner}
          onChanged={vi.fn()}
        />
      </TeamProvider>
    </ToastProvider>
  );

// Click test of the beta, 2026-12-05: a catalog of a space on Soty storage is deleted at once and
// for good (20261227220000), yet its row's menu said «До кошика» and warned in the words of R2.
describe('deleting a catalog from its row', () => {
  it('in a space on Soty storage the item says «for good» and asks at once, in plain words', async () => {
    localStorage.setItem('language', 'en');
    rememberSpaceBackend(TEAM_ID, 'r2');
    // The row is a catalog: nothing is asked of the server before the question.
    const signals = vi.spyOn(teamApi.catalogVideoR2, 'listSignals');
    const trash = vi.spyOn(teamApi, 'trashMaterial');
    const user = userEvent.setup();
    renderRow();
    await user.click(screen.getByRole('button', { name: /^Actions for/ }));
    const names = (await screen.findAllByRole('menuitem')).map(item => item.textContent ?? '');
    expect(names.some(name => name.startsWith('Move to trash'))).toBe(false);
    await user.click(screen.getByRole('menuitem', { name: /^Delete for good/ }));
    // The confirm is a `dialog` here, never an `alertdialog` (ui/patterns): waiting for the
    // other role first spent the whole query timeout, and with it the test's own.
    expect(
      await screen.findByRole('dialog', { name: 'Delete the catalog for good?' })
    ).toBeTruthy();
    const body = document.body.textContent ?? '';
    expect(body).toContain('The catalog “TR 7 catalog” and its ad videos are deleted for good.');
    expect(body).toContain('The original video stays in the space.');
    expect(body).not.toMatch(/has its video in R2/u);
    expect(signals).not.toHaveBeenCalled();
    expect(trash).not.toHaveBeenCalled();
  });

  it('a Drive space keeps «Move to trash»', async () => {
    localStorage.setItem('language', 'en');
    const user = userEvent.setup();
    renderRow();
    await user.click(screen.getByRole('button', { name: /^Actions for/ }));
    const names = (await screen.findAllByRole('menuitem')).map(item => item.textContent ?? '');
    expect(names.some(name => name.startsWith('Move to trash'))).toBe(true);
    expect(names.some(name => name.startsWith('Delete for good'))).toBe(false);
  });
});

describe('a catalog in the updater', () => {
  it('opens its details card, with where it lives, and does not offer the card again', async () => {
    localStorage.setItem('language', 'en');
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <TeamProvider realtime={false} initialTeams={[owned]}>
          <UpdaterRowActions
            row={row}
            teamId={TEAM_ID}
            permissions={DEFAULT_ROLE_PERMISSIONS.owner}
            onChanged={vi.fn()}
          />
        </TeamProvider>
      </ToastProvider>
    );
    await user.click(screen.getByRole('button', { name: /^Actions for/ }));
    await user.click(await screen.findByRole('menuitem', { name: /^Details/ }));
    const card = await screen.findByRole('dialog', { name: 'Details' });
    expect(card.querySelector('.team-material-detail-name')?.textContent).toContain('TR 7 catalog');
    expect(card.textContent).toContain('Polo');
    const more = within(card).queryByRole('button', { name: /^Actions for/ });
    if (more) {
      await user.click(more);
      const names = screen.getAllByRole('menuitem').map(item => item.textContent ?? '');
      expect(names.some(name => name.startsWith('Details'))).toBe(false);
    }
  });
});

// Production, 2026-12-07: «Copy link» in a catalog's menu copied Soty's link to the file's preview
// in an R2 space and opened the sheet's sharing dialog on Drive. It copies the catalog's address.
describe('copy link on a catalog row', () => {
  const FEED = 'https://feed.soty.example/c/7.csv';

  it('copies the CSV feed address in a space on Soty storage', async () => {
    localStorage.setItem('language', 'en');
    rememberSpaceBackend(TEAM_ID, 'r2');
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    render(
      <ToastProvider>
        <TeamProvider realtime={false} initialTeams={[owned]}>
          <UpdaterRowActions
            row={{ ...row, sheetUrl: FEED }}
            teamId={TEAM_ID}
            permissions={DEFAULT_ROLE_PERMISSIONS.owner}
            onChanged={vi.fn()}
          />
        </TeamProvider>
      </ToastProvider>
    );
    await user.click(screen.getByRole('button', { name: /^Actions for/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Copy catalog link' }));
    expect(write).toHaveBeenCalledWith(FEED);
    expect(await screen.findByText('Feed address copied')).toBeTruthy();
  }, 20_000);

  it('copies the sheet address on Drive, without opening the sharing dialog', async () => {
    localStorage.setItem('language', 'en');
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    const link = vi.spyOn(teamApi, 'shareLibraryMaterial').mockRejectedValue(new Error('not used'));
    renderRow();
    await user.click(screen.getByRole('button', { name: /^Actions for/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Copy catalog link' }));
    expect(write).toHaveBeenCalledWith(row.sheetUrl);
    expect(link).not.toHaveBeenCalled();
    expect(await screen.findByText('Catalog link copied')).toBeTruthy();
  });

  it('shows the feed address in the details of a catalog in a space on Soty storage', async () => {
    localStorage.setItem('language', 'en');
    rememberSpaceBackend(TEAM_ID, 'r2');
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <TeamProvider realtime={false} initialTeams={[owned]}>
          <UpdaterRowActions
            row={{ ...row, sheetUrl: FEED }}
            teamId={TEAM_ID}
            permissions={DEFAULT_ROLE_PERMISSIONS.owner}
            onChanged={vi.fn()}
          />
        </TeamProvider>
      </ToastProvider>
    );
    await user.click(screen.getByRole('button', { name: /^Actions for/ }));
    await user.click(await screen.findByRole('menuitem', { name: /^Details/ }));
    const card = await screen.findByRole('dialog', { name: 'Details' });
    expect((within(card).getByDisplayValue(FEED) as HTMLInputElement).readOnly).toBe(true);
  }, 20_000);

  it('leaves an ordinary file alone: Soty link in a space on Soty storage', async () => {
    localStorage.setItem('language', 'en');
    rememberSpaceBackend(TEAM_ID, 'r2');
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    function Probe() {
      const host = useMaterialActionHost({
        teamId: TEAM_ID,
        material: {
          id: 'file-1',
          teamId: TEAM_ID,
          name: 'a.mp4',
          kind: 'file',
          category: 'video',
          availability: 'ready',
          parentFolderId: 'folder-1'
        },
        permissions: DEFAULT_ROLE_PERMISSIONS.owner,
        browseClient: teamApi,
        onChanged: vi.fn()
      });
      return <button onClick={() => host.handlers.copyLink?.()}>copy</button>;
    }
    render(
      <ToastProvider>
        <TeamProvider realtime={false} initialTeams={[owned]}>
          <Probe />
        </TeamProvider>
      </ToastProvider>
    );
    await user.click(screen.getByRole('button', { name: 'copy' }));
    const copied = String(write.mock.calls[0]?.[0] ?? '');
    expect(copied).toContain(window.location.origin);
    expect(copied).toContain('file-1');
    expect(copied).not.toContain('feed.soty.example');
  });
});
