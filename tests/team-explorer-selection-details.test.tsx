// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

// Trash and restore are owned by the signed-in actor; without one, Delete deliberately does nothing.
vi.mock('../apps/web/src/auth/AuthContext', () => ({
  useOptionalAuth: () => ({ user: { id: '00000000-0000-4000-8000-0000000000aa' } })
}));
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';

/**
 * 090, wave 2 (FR-020…022): a click chooses the file and leaves the grid as it is; the details
 * pane opens by its button or `I` and remembers; and every key acts on the highlighted file.
 */

// Mutations are owned by the signed-in actor; without one, Delete deliberately does nothing.
beforeEach(() => setPrivateCacheScope('00000000-0000-4000-8000-0000000000aa', 'owner'));
afterEach(() => {
  cleanup();
  clearThumbnailSessions();
  localStorage.clear();
  vi.restoreAllMocks();
});

const TEAM = makeTeam({ permissions: DEFAULT_ROLE_PERMISSIONS.admin, role: 'admin' });

function row(index: number, overrides: Partial<TeamMaterialRow> = {}): TeamMaterialRow {
  return {
    id: `id-${index}`,
    teamId: TEAM.id,
    name: `file-${index}.png`,
    category: 'image',
    mimeType: 'image/png',
    fileExtension: 'png',
    sizeBytes: 100,
    kind: 'image',
    driveFileId: `drive-${index}`,
    parentFolderId: 'root',
    modifiedAt: null,
    driveVersion: '1',
    previewState: 'pending',
    thumbnailReady: false,
    ...overrides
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

function actionsClient() {
  const done = (input: { materialId: string }) => ({
    operationId: 'op',
    state: 'succeeded' as const,
    materialId: input.materialId,
    reused: false
  });
  return {
    trashMaterial: vi.fn(async (input: { materialId: string }) => done(input)),
    restoreMaterial: vi.fn(async (input: { materialId: string }) => done(input)),
    renameMaterial: vi.fn().mockResolvedValue({ state: 'succeeded' })
  };
}

function renderExplorer(rows: TeamMaterialRow[], view: 'list' | 'grid' = 'list') {
  localStorage.setItem('wishly.active-team.v1', TEAM.id);
  const actions = actionsClient();
  const onPreview = vi.fn();
  const onFolderChange = vi.fn();
  render(
    <ToastProvider>
      <TeamProvider realtime={false} initialTeams={[TEAM]}>
        <ExplorerShell
          teamId={TEAM.id}
          client={makeClient(rows)}
          actionsClient={actions as never}
          query={{ ...emptyTeamRouteQuery(), view }}
          onQueryChange={vi.fn()}
          onFolderChange={onFolderChange}
          onSearched={vi.fn()}
          onPreview={onPreview}
        />
      </TeamProvider>
    </ToastProvider>
  );
  return { actions, onPreview, onFolderChange };
}

const area = () => document.querySelector<HTMLElement>('.team-explorer-content-keys')!;
const highlighted = () =>
  document.querySelector('.team-explorer-row.is-selected')?.textContent ?? '';
const checkedNames = () =>
  Array.from(document.querySelectorAll('.team-explorer-row.is-checked')).map(
    node => node.textContent ?? ''
  );
const bar = () => screen.queryByRole('toolbar', { name: 'What to do with the selection' });
const pane = () => screen.queryByRole('complementary', { name: 'Selected item' });
const key = (init: KeyboardEventInit) => fireEvent.keyDown(area(), init);

describe('a click chooses (FR-020)', () => {
  it('ticks the file and brings the pane with what can be done, a moment later', async () => {
    renderExplorer([row(1), row(2)], 'grid');
    await screen.findByText('file-2.png');
    fireEvent.click(document.querySelector('.team-explorer-tile')!);
    await waitFor(() =>
      expect(document.querySelector('.team-explorer-tile.is-checked')).not.toBeNull()
    );
    // Not on the press itself: a double click opens the file, and nothing may move under it.
    expect(pane()).toBeNull();
    await waitFor(() => expect(bar()).not.toBeNull());
    expect(pane()?.contains(bar())).toBe(true);
    expect(document.querySelector('.team-explorer-selection-bar')).toBeNull();
  });

  it('a second click on another file moves the choice; a folder is only highlighted', async () => {
    renderExplorer([
      row(1),
      row(2),
      row(3, { kind: 'folder', category: null, name: 'Campaign', driveFileId: 'drive-folder' })
    ]);
    await screen.findByText('Campaign');
    // Folders sort first: find each row by its name.
    const named = (name: string) =>
      Array.from(document.querySelectorAll('.team-explorer-row')).find(node =>
        node.textContent?.includes(name)
      )!;
    fireEvent.click(named('file-1.png'));
    await waitFor(() => expect(checkedNames()).toHaveLength(1));
    fireEvent.click(named('file-2.png'));
    await waitFor(() => expect(checkedNames()[0]).toContain('file-2.png'));
    expect(checkedNames()).toHaveLength(1);
    // What was chosen stays while a folder is pressed on its way in (the first half of a double-click).
    fireEvent.click(named('Campaign'));
    await waitFor(() => expect(highlighted()).toContain('Campaign'));
    expect(checkedNames()[0]).toContain('file-2.png');
  });
});

describe('the details pane (FR-021)', () => {
  it('comes with the choice, goes with Escape, and nothing can switch it off', async () => {
    renderExplorer([row(1)]);
    await screen.findByText('file-1.png');
    expect(screen.queryByRole('button', { name: 'Details' })).toBeNull();
    fireEvent.click(document.querySelector('.team-explorer-row')!);
    await waitFor(() => expect(pane()?.textContent).toContain('file-1.png'));
    fireEvent.keyDown(document.body, { key: 'i' });
    expect(pane()).not.toBeNull();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(pane()).toBeNull());
    expect(checkedNames()).toHaveLength(0);
  });

  it('goes with Back, and only then does Back leave the folder', async () => {
    window.history.pushState(null, '', '/before');
    window.history.pushState(null, '', '/explorer');
    renderExplorer([row(1), row(2)]);
    await screen.findByText('file-2.png');
    fireEvent.click(document.querySelector('.team-explorer-row')!);
    await waitFor(() => expect(pane()?.textContent).toContain('file-1.png'));
    act(() => window.history.back());
    await waitFor(() => expect(pane()).toBeNull());
    expect(window.location.pathname).toBe('/explorer');
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe('/before'));
  });

  it('is there for somebody who had closed it before', async () => {
    localStorage.setItem('soty.team.explorer.details', 'closed');
    renderExplorer([row(1)]);
    await screen.findByText('file-1.png');
    fireEvent.click(document.querySelector('.team-explorer-row')!);
    await waitFor(() => expect(bar()).not.toBeNull());
  });

  it('sums up several files', async () => {
    renderExplorer([
      row(1, { sizeBytes: 1000 }),
      row(2, { sizeBytes: 1000 }),
      row(3, { kind: 'folder', category: null, name: 'Campaign', driveFileId: 'drive-folder' })
    ]);
    await screen.findByText('file-2.png');
    key({ key: 'a', metaKey: true });
    await waitFor(() => expect(pane()?.textContent).toContain('Selected: 3'));
    expect(pane()?.textContent).toContain('Image2');
    expect(pane()?.textContent).toContain('Folder1');
    expect(pane()?.textContent).toContain('2 KB');
  });

  it('acts on the file ticked by its box while a folder has the focus', async () => {
    renderExplorer([
      row(1),
      row(2, { kind: 'folder', category: null, name: 'Campaign', driveFileId: 'drive-folder' })
    ]);
    await screen.findByText('Campaign');
    const named = (name: string) =>
      Array.from(document.querySelectorAll('.team-explorer-row')).find(node =>
        node.textContent?.includes(name)
      )!;
    fireEvent.click(named('Campaign'));
    await waitFor(() => expect(highlighted()).toContain('Campaign'));
    fireEvent.click(named('file-1.png').querySelector('input[type="checkbox"]')!);
    await waitFor(() => expect(checkedNames()).toHaveLength(1));
    await waitFor(() => expect(pane()?.textContent).toContain('file-1.png'));
    expect(pane()?.textContent).not.toContain('Campaign');
  });

  it('lists the chosen, and a cross there unticks the file in the list too', async () => {
    renderExplorer([row(1), row(2), row(3)]);
    await screen.findByText('file-3.png');
    fireEvent.click(document.querySelector('.team-explorer-row')!);
    await waitFor(() => expect(checkedNames()).toHaveLength(1));
    key({ key: 'a', metaKey: true });
    const list = await screen.findByRole('list', { name: 'Selected files' });
    expect(list.querySelectorAll('li')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Remove file-2.png from selection' }));
    await waitFor(() => expect(checkedNames()).toHaveLength(2));
    expect(checkedNames().join()).not.toContain('file-2.png');
    fireEvent.click(screen.getByRole('button', { name: 'Remove file-1.png from selection' }));
    // One left: its own card in the place of the list.
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Selected files' })).toBeNull());
    expect(pane()?.textContent).toContain('file-3.png');
  });
});

describe('the keys act on the highlighted file (FR-022)', () => {
  it('Space chooses the file the arrows reached, not the first', async () => {
    renderExplorer([row(1), row(2), row(3)]);
    await screen.findByText('file-3.png');
    key({ key: 'ArrowDown' });
    key({ key: 'ArrowDown' });
    key({ key: 'ArrowDown' });
    await waitFor(() => expect(highlighted()).toContain('file-3.png'));
    key({ key: ' ' });
    await waitFor(() => expect(checkedNames()).toHaveLength(1));
    expect(checkedNames()[0]).toContain('file-3.png');
  });

  it('Home and End go to the first and the last, Shift+arrow extends the choice', async () => {
    renderExplorer([row(1), row(2), row(3), row(4)]);
    await screen.findByText('file-4.png');
    key({ key: 'End' });
    await waitFor(() => expect(highlighted()).toContain('file-4.png'));
    key({ key: 'Home' });
    await waitFor(() => expect(highlighted()).toContain('file-1.png'));
    key({ key: 'ArrowDown', shiftKey: true });
    key({ key: 'ArrowDown', shiftKey: true });
    await waitFor(() => expect(checkedNames()).toHaveLength(3));
    key({ key: 'ArrowUp', shiftKey: true });
    await waitFor(() => expect(checkedNames()).toHaveLength(2));
  });

  it('Enter opens the highlighted file', async () => {
    const { onPreview } = renderExplorer([row(1), row(2)]);
    await screen.findByText('file-2.png');
    key({ key: 'ArrowDown' });
    key({ key: 'ArrowDown' });
    key({ key: 'Enter' });
    await waitFor(() =>
      expect(onPreview).toHaveBeenCalledWith(expect.objectContaining({ id: 'id-2' }))
    );
  });

  it('F2 turns the name of the highlighted file into a field, with no dialog (FR-033)', async () => {
    renderExplorer([row(1), row(2)]);
    await screen.findByText('file-2.png');
    key({ key: 'ArrowDown' });
    key({ key: 'ArrowDown' });
    key({ key: 'F2' });
    const field = await screen.findByLabelText('New name');
    expect((field as HTMLInputElement).value).toBe('file-2.png');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Delete trashes the highlighted file; after Escape it does nothing', async () => {
    const { actions } = renderExplorer([row(1), row(2)]);
    await screen.findByText('file-2.png');
    key({ key: 'ArrowDown' });
    key({ key: 'ArrowDown' });
    key({ key: 'Escape' });
    await waitFor(() => expect(highlighted()).toBe(''));
    key({ key: 'Delete' });
    // Let any handler the key started run to its end before saying nothing happened.
    await act(async () => {
      await Promise.resolve();
    });
    expect(actions.trashMaterial).not.toHaveBeenCalled();
    key({ key: 'ArrowDown' });
    key({ key: 'ArrowDown' });
    key({ key: 'Delete' });
    await waitFor(() =>
      expect(actions.trashMaterial).toHaveBeenCalledWith(
        expect.objectContaining({ materialId: 'id-2' })
      )
    );
    // The whole explorer drawn, a dialog opened and two toasts awaited: about 3 s on a quiet
    // machine, past the default 5 s on a busy one.
  }, 20_000);

  it('keeps quiet while the caret is in the search box', async () => {
    const user = userEvent.setup();
    const { actions } = renderExplorer([row(1)]);
    await screen.findByText('file-1.png');
    const box = screen.getByRole('searchbox', { name: 'Search files' });
    await user.click(box);
    await user.keyboard('i ');
    key({ key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'Delete' });
    fireEvent.keyDown(box, { key: ' ' });
    expect(pane()).toBeNull();
    expect(checkedNames()).toHaveLength(0);
    expect(actions.trashMaterial).not.toHaveBeenCalled();
  });
});
