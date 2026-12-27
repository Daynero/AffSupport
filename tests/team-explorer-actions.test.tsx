// @vitest-environment jsdom
import React from 'react';
import userEvent from '@testing-library/user-event';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import type { FolderPage, TeamMaterialRow } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import {
  ExplorerShell,
  type ExplorerShellClient
} from '../apps/web/src/team/explorer/ExplorerShell';
import { emptyTeamRouteQuery } from '../apps/web/src/team/routes';
import { clearThumbnailSessions } from '../apps/web/src/team/explorer/useThumbnailSession';
import { makeTeam } from './team-space-fixtures';

/**
 * What a member can reach without opening a menu.
 *
 * Both of these started as prose: the file's card offered "download" and "delete" and hid
 * everything else behind the row's ⋯, and the selection bar spelled five actions out in
 * full-height buttons that wrapped onto three lines above the files. The actions are the same
 * ones — what changed is that they are icons carrying their names for a screen reader and on
 * hover, which is what this checks: the name is the contract, not the glyph.
 */

afterEach(() => {
  cleanup();
  clearThumbnailSessions();
  localStorage.clear();
  vi.restoreAllMocks();
});

const TEAM = makeTeam({ permissions: DEFAULT_ROLE_PERMISSIONS.admin, role: 'admin' });

function video(index: number): TeamMaterialRow {
  return {
    id: `id-${index}`,
    teamId: TEAM.id,
    name: `clip-${index}.mp4`,
    category: 'video',
    mimeType: 'video/mp4',
    fileExtension: 'mp4',
    sizeBytes: 1_000,
    kind: 'video',
    driveFileId: `drive-${index}`,
    parentFolderId: 'root',
    modifiedAt: null,
    driveVersion: '1',
    previewState: 'pending',
    thumbnailReady: false
  };
}

function makeClient(rows: TeamMaterialRow[]): ExplorerShellClient {
  return {
    listFolderTree: vi.fn().mockResolvedValue([]),
    listFolderPage: vi.fn(async (): Promise<FolderPage> => ({
      rows,
      total: rows.length,
      next: null
    })),
    mintThumbnailSession: vi.fn().mockRejectedValue(new Error('no session in this test')),
    thumbnailUrl: () => '',
    listMaterials: vi.fn().mockResolvedValue([]),
    searchCatalog: vi.fn(),
    getCatalogVocabulary: vi
      .fn()
      .mockResolvedValue({ geo: [], languages: [], offers: [], tags: [] }),
    updateMaterialMetadata: vi.fn()
  } as unknown as ExplorerShellClient;
}

function renderShell(rows: TeamMaterialRow[]) {
  // The provider reads the active space from storage, and a space with no permissions renders
  // no actions at all — which would make every assertion below pass for the wrong reason.
  localStorage.setItem('wishly.active-team.v1', TEAM.id);
  render(
    <ToastProvider>
      <TeamProvider realtime={false} initialTeams={[TEAM]}>
        <ExplorerShell
          teamId={TEAM.id}
          client={makeClient(rows)}
          query={{ ...emptyTeamRouteQuery(), view: 'list' }}
          onQueryChange={vi.fn()}
          onFolderChange={vi.fn()}
          onSearched={vi.fn()}
          onPreview={vi.fn()}
        />
      </TeamProvider>
    </ToastProvider>
  );
}

describe('a video’s card', () => {
  it('offers the whole set, each one named', async () => {
    renderShell([video(1)]);
    await screen.findByText('clip-1.mp4');
    fireEvent.click(document.querySelector('.team-explorer-row')!);
    const card = await screen.findByRole('complementary', { name: 'Selected item' });
    await waitFor(() => expect(card.textContent).toContain('clip-1.mp4'));

    const user = userEvent.setup();
    // The same buttons a selection of many gets; the file's own menu is behind «More».
    expect(await within(card).findByRole('button', { name: 'Delete' })).toBeTruthy();
    await user.click(within(card).getByRole('button', { name: 'More' }));

    // One vocabulary now: the card offers the same actions, under the same
    // names, as the row above it and the task beside it (024). "The original"
    // and "the re-stitched copy" were two names for downloads that the row
    // called something else.
    expect(screen.getByRole('menuitem', { name: 'Share' })).toBeTruthy();
    // What stands as a button is not said again in the menu.
    for (const name of ['Download', 'Delete', 'Tags', 'Move to…'])
      expect(screen.queryByRole('menuitem', { name })).toBeNull();
    await user.keyboard('{Escape}');
    // The three downloads fold into one button: the re-stitched copy is one level down (090).
    await user.click(within(card).getByRole('button', { name: 'Download' }));
    expect(await screen.findByRole('menuitem', { name: 'Re-stitched' })).toBeTruthy();
  });
});

describe('a folder’s actions', () => {
  it('offers Delete', async () => {
    renderShell([
      {
        ...video(1),
        name: 'Campaign',
        kind: 'folder',
        category: null,
        mimeType: 'application/vnd.google-apps.folder',
        fileExtension: null
      }
    ]);
    await screen.findByText('Campaign');
    // A press on a folder goes into it; it is chosen with its box (090, FR-020).
    fireEvent.click(document.querySelector('.team-explorer-row input[type="checkbox"]')!);
    const card = await screen.findByRole('complementary', { name: 'Selected item' });
    expect(await within(card).findByRole('button', { name: 'Delete' })).toBeTruthy();
  });
});

describe('the selection bar', () => {
  it('offers a re-stitched download for the videos in the selection', async () => {
    renderShell([video(1), video(2)]);
    await screen.findByText('clip-2.mp4');
    const rows = document.querySelectorAll<HTMLElement>('.team-explorer-row-check input');
    fireEvent.click(rows[0] as HTMLElement);
    fireEvent.click(rows[1] as HTMLElement);

    const bar = await screen.findByRole('toolbar', { name: 'What to do with the selection' });
    const named = (name: string) => within(bar).queryAllByRole('button', { name }).length > 0;
    expect(named('Delete')).toBe(true);
    // The press that clears a selection says how much it is about to clear; it is the pane's cross.
    const card = screen.getByRole('complementary', { name: 'Selected item' });
    expect(within(card).getByRole('button', { name: 'Clear selection (2)' })).toBeTruthy();
    /*
     * Each action says what it is. The bar used to be five bare icons — one of
     * them a bin — with four hundred pixels of itself unused, and the owner
     * read it as a row of guesses. The words are in the markup and only CSS
     * takes them away, and only where the bar genuinely runs out of room.
     */
    expect(card.textContent).toContain('Selected: 2');
    expect(bar.textContent).toContain('Delete');

    // «Download ▾» folds the three downloads; the re-stitched copy is one level down (090).
    const user = userEvent.setup();
    await user.click(within(bar).getByRole('button', { name: 'Download' }));
    expect(await screen.findByRole('menuitem', { name: 'Re-stitched' })).toBeTruthy();
  });
});

/**
 * T100 — the right-click menu is the same menu (024, FR-021).
 *
 * The explorer had no context menu at all, which in a file manager is the
 * first place anybody looks. It offers the registry's list, not a second
 * shorter one — a context menu that knows fewer things than the "…" beside it
 * is a context menu people stop using.
 */
describe('right-clicking a row', () => {
  it('opens the file’s own action list, and leaves the rest of the page to the browser', async () => {
    renderShell([video(1)]);
    await screen.findByText('clip-1.mp4');
    const row = document.querySelector('.team-explorer-row') as HTMLElement;
    expect(row).toBeTruthy();

    const onRow = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 320,
      clientY: 240
    });
    row.dispatchEvent(onRow);
    expect(onRow.defaultPrevented).toBe(true);
    expect(await screen.findByRole('menu')).toBeTruthy();
    // The menu grows out of the click: a point in the page's coordinates under the body (a
    // fixed point has no offset parent, and the menu opened at the top of the window).
    const point = [...document.querySelectorAll('[data-layer-host] > *')].find(
      element => element.tagName === 'SPAN' && element.getAttribute('aria-hidden') === 'true'
    ) as HTMLElement | undefined;
    expect(point?.style.position).toBe('absolute');
    expect(point?.style.left).toBe(`${320 + window.scrollX}px`);
    expect(point?.style.top).toBe(`${240 + window.scrollY}px`);

    // Off the row it is the browser's menu, as it should be: taking the
    // right-click everywhere is how a web page starts feeling like it is
    // holding you hostage.
    const elsewhere = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    document.body.dispatchEvent(elsewhere);
    expect(elsewhere.defaultPrevented).toBe(false);
  });
});
