// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import type { CatalogSearchResponse } from '@video-compressor/shared';
import { AuthContextOverride } from '../apps/web/src/auth/AuthContext';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TeamSpace } from '../apps/web/src/team/TeamSpace';
import { CatalogSearchBar } from '../apps/web/src/team/catalog/CatalogSearchBar';
import { makeClient, makeTeam } from './team-space-fixtures';
import { adminAuthStub } from './support/auth-stub';
import './support/preload-workspace';

/**
 * US2 — file management lives where the files are.
 *
 * The findings behind these: actions were reachable only from search (F1),
 * search itself disappeared in a folder-only root (F2), destinations were raw
 * Drive ids (F3), and nothing past the fiftieth result could be reached (F5).
 */

const TEAM = makeTeam();

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

const adminAuth = adminAuthStub();

function searchResponse(overrides: Partial<CatalogSearchResponse> = {}): CatalogSearchResponse {
  return {
    items: [],
    total: 0,
    activeFilters: {},
    facets: {},
    catalogFreshness: {
      state: 'ready',
      lastSyncedAt: null,
      discoveredCount: 0,
      foldersRemaining: null,
      lastProgressAt: null
    },
    ...overrides
  } as CatalogSearchResponse;
}

function file(id: string, name: string) {
  return {
    id,
    teamId: TEAM.id,
    name,
    kind: 'file' as const,
    category: 'video' as const,
    mimeType: 'video/mp4',
    fileExtension: 'mp4',
    sizeBytes: 1024,
    modifiedAt: null,
    previewState: 'ready'
  };
}

function folder(id: string, name: string) {
  return {
    id,
    providerId: id,
    teamId: TEAM.id,
    name,
    kind: 'folder' as const,
    category: null,
    mimeType: 'application/vnd.google-apps.folder',
    fileExtension: null,
    sizeBytes: null,
    modifiedAt: null,
    previewState: 'ready'
  };
}

/** The explorer reads paged rows from the index (011); the row menu's folder picker still reads the tree. */
function page(rows: Array<ReturnType<typeof file> | ReturnType<typeof folder>>) {
  return {
    rows: rows.map(item => ({
      id: item.id,
      teamId: item.teamId,
      name: item.name,
      category: item.category,
      mimeType: item.mimeType,
      fileExtension: item.fileExtension,
      sizeBytes: item.sizeBytes,
      kind: item.kind === 'folder' ? 'folder' : 'video',
      driveFileId: 'providerId' in item && item.providerId ? item.providerId : item.id,
      parentFolderId: 'root',
      modifiedAt: null,
      driveVersion: '1',
      previewState: 'ready',
      thumbnailReady: false
    })),
    total: rows.length,
    next: null
  };
}

function renderSpace(client: ReturnType<typeof makeClient>) {
  window.history.replaceState(null, '', `/team/${TEAM.id}`);
  return render(
    <AuthContextOverride value={adminAuth}>
      <TeamProvider realtime={false}>
        <TeamSpace client={client} directAddMode="disabled" />
      </TeamProvider>
    </AuthContextOverride>
  );
}

describe('file actions on the Files rows', () => {
  it('offers the permission-shaped set from a row, without going through search', async () => {
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([TEAM]),
      listFolderPage: vi.fn().mockResolvedValue(page([file('material-1', 'launch.mp4')]))
    });
    const user = userEvent.setup();
    renderSpace(client);

    // A whole space renders here; on a loaded machine its first rows take longer than a second.
    await user.click(
      await screen.findByRole('button', { name: 'Actions for launch.mp4' }, { timeout: 10_000 })
    );
    // Owner permissions, so the whole set is offered.
    // The download is named "the original" now that a re-stitched copy can sit beside it.
    // Menu items, not buttons: the row's actions are one grouped menu now, and
    // a menu's rows announce themselves as menu items.
    for (const label of [/^Download/, 'Rename', 'Move', 'Move to trash', 'Process']) {
      expect(screen.getAllByRole('menuitem', { name: label }).length).toBeGreaterThan(0);
    }
  });

  it('hides what the viewer may not do rather than offering a dead control', async () => {
    const viewer = makeTeam({ role: 'viewer', permissions: DEFAULT_ROLE_PERMISSIONS.viewer });
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([viewer]),
      listFolderPage: vi.fn().mockResolvedValue(page([file('material-1', 'launch.mp4')]))
    });
    const user = userEvent.setup();
    renderSpace(client);

    // A whole space renders here; on a loaded machine its first rows take longer than a second.
    await user.click(
      await screen.findByRole('button', { name: 'Actions for launch.mp4' }, { timeout: 10_000 })
    );
    expect(screen.getAllByRole('menuitem', { name: /^Download/ }).length).toBeGreaterThan(0);
    // Present with a reason rather than absent: a viewer can see that renaming
    // exists and why their role cannot do it (024).
    expect(screen.getByRole('menuitem', { name: 'Rename' }).getAttribute('aria-disabled')).toBe(
      'true'
    );
    expect(
      screen.getByRole('menuitem', { name: 'Move to trash' }).getAttribute('aria-disabled')
    ).toBe('true');
  });

  it('picks a move destination from the folder tree instead of a raw id field', async () => {
    const moveMaterial = vi.fn().mockResolvedValue({ operationId: 'op-1', state: 'succeeded' });
    vi.spyOn(await import('../apps/web/src/api/team'), 'teamApi', 'get');
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([TEAM]),
      listFolderPage: vi
        .fn()
        .mockResolvedValue(page([file('material-1', 'launch.mp4'), folder('folder-1', 'Archive')])),
      listMaterials: vi
        .fn()
        .mockResolvedValue([file('material-1', 'launch.mp4'), folder('folder-1', 'Archive')])
    });
    const user = userEvent.setup();
    const { container } = renderSpace(client);
    void container;

    // A whole space renders here; on a loaded machine its first rows take longer than a second.
    await user.click(
      await screen.findByRole('button', { name: 'Actions for launch.mp4' }, { timeout: 10_000 })
    );
    await user.click(screen.getByRole('menuitem', { name: 'Move' }));

    // A dialog of folders, not a text field expecting an id nothing shows you.
    const dialog = await screen.findByRole('dialog');
    expect(screen.queryByLabelText('Destination folder')).toBeNull();
    expect(await within(dialog).findByRole('button', { name: /Archive/ })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Select the space root' })).toBeTruthy();
    void moveMaterial;
  });
});

describe('search availability', () => {
  it('is one click away in a folder-only root, because the space has content elsewhere', async () => {
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([TEAM]),
      // The open folder holds nothing but folders…
      listFolderPage: vi.fn().mockResolvedValue(page([folder('folder-1', 'Archive')])),
      // …while the space-wide probe reports there is content somewhere.
      searchCatalog: vi.fn().mockResolvedValue(
        searchResponse({
          total: 12,
          catalogFreshness: {
            state: 'ready',
            lastSyncedAt: null,
            discoveredCount: 12,
            foldersRemaining: null,
            lastProgressAt: null
          }
        })
      )
    });
    renderSpace(client);

    expect(await screen.findByRole('searchbox', { name: 'Search files' })).toBeTruthy();
    // The folder is shown as a tile; the name may also appear in a tooltip or crumb.
    expect((await screen.findAllByText('Archive')).length).toBeGreaterThanOrEqual(1);
  });

  it('says a genuinely empty folder is empty rather than showing nothing', async () => {
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([TEAM]),
      listFolderPage: vi.fn().mockResolvedValue(page([])),
      searchCatalog: vi.fn().mockResolvedValue(searchResponse())
    });
    renderSpace(client);

    await screen.findByRole('navigation', { name: 'Space sections' });
    expect(await screen.findByText('This folder is empty.')).toBeTruthy();
  });
});

describe('search results past the first fifty', () => {
  it('offers a pager when the total exceeds one page, and reaches page two', async () => {
    const searchCatalog = vi.fn().mockImplementation((_teamId, request) =>
      Promise.resolve(
        searchResponse({
          total: 120,
          items: [
            {
              ...file(`material-p${request.page}`, `page-${request.page}.mp4`),
              classificationVersion: 1,
              classificationSource: 'mime',
              geo: null,
              language: null,
              offer: null,
              tags: [],
              transcriptIngestState: 'not_applicable',
              transcriptTruncated: false,
              lineage: { hasSource: false, hasDerivatives: false, isVersion: false }
            }
          ],
          catalogFreshness: {
            state: 'ready',
            lastSyncedAt: null,
            discoveredCount: 120,
            foldersRemaining: null,
            lastProgressAt: null
          }
        })
      )
    );
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([TEAM]),
      listFolderPage: vi.fn().mockResolvedValue(page([])),
      searchCatalog
    });
    const user = userEvent.setup();
    renderSpace(client);

    // The toolbar's box searches what is typed in it, in place (070, T012, T021): an empty box
    // is the folder, so the old pager-on-Enter of an empty search has a word to search for now.
    await user.type(
      await screen.findByRole('searchbox', { name: 'Search files' }, { timeout: 10_000 }),
      'clip{Enter}'
    );
    expect(await screen.findByText('Page 1 of 3', {}, { timeout: 10_000 })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() =>
      expect(searchCatalog).toHaveBeenCalledWith(
        TEAM.id,
        expect.objectContaining({ page: 2 }),
        expect.anything(),
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      )
    );
    expect(await screen.findByText('page-2.mp4', {}, { timeout: 10_000 })).toBeTruthy();
  });
});

describe('the search field', () => {
  it('takes focus from a bare slash, and never from someone mid-word', async () => {
    const user = userEvent.setup();
    render(
      <>
        <input aria-label="Somewhere else" />
        <CatalogSearchBar value="" onChange={vi.fn()} />
      </>
    );

    const search = screen.getByRole('searchbox');
    const other = screen.getByLabelText('Somewhere else');
    other.focus();
    await user.keyboard('/');
    expect(document.activeElement).toBe(other);

    other.blur();
    await user.keyboard('/');
    await waitFor(() => expect(document.activeElement).toBe(search));
  });

  it('offers recent searches from the empty field and supports keyboard apply and forget', async () => {
    const user = userEvent.setup();
    const first = { query: 'first search', scope: 'space' as const, at: 1 };
    const second = { query: 'second search', scope: 'folder' as const, at: 2 };
    const apply = vi.fn();
    const forget = vi.fn();
    const clear = vi.fn();
    const fieldKey = vi.fn();
    const view = render(
      <CatalogSearchBar
        value=""
        onChange={vi.fn()}
        history={[first, second]}
        onApplyHistory={apply}
        onForgetHistory={forget}
        onClearHistory={clear}
        onFieldKeyDown={fieldKey}
      />
    );
    const search = screen.getByRole('searchbox');
    expect(screen.queryByRole('group', { name: 'Recent searches' })).toBeNull();
    await user.click(search);
    expect(screen.getByRole('group', { name: 'Recent searches' })).toBeTruthy();
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement?.textContent).toContain('first search');
    await user.keyboard('{Enter}');
    expect(apply).toHaveBeenCalledWith(first);
    expect(document.activeElement).toBe(search);
    expect(fieldKey).not.toHaveBeenCalled();

    await user.keyboard('{ArrowDown}{ArrowLeft}');
    expect(document.activeElement).toBe(search);
    await user.keyboard('{ArrowDown}{Escape}');
    expect(document.activeElement).toBe(search);
    await user.keyboard('{Enter}');
    expect(fieldKey).toHaveBeenCalledOnce();

    await user.keyboard('{ArrowDown}{ArrowRight}{Delete}');
    expect(forget).toHaveBeenCalledWith(second);
    await user.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(clear).toHaveBeenCalledOnce();
    view.rerender(
      <CatalogSearchBar value="first" onChange={vi.fn()} history={[first]} onApplyHistory={apply} />
    );
    expect(screen.queryByRole('group', { name: 'Recent searches' })).toBeNull();
  });
});
