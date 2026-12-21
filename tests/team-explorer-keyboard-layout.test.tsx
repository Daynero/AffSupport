// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import type { FolderPage, TeamFolderNode, TeamMaterialRow } from '@video-compressor/shared';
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
 * Feature 011 (T057): the content area under the keyboard — arrows move the
 * focus, Enter opens, Escape clears, space toggles the selection — and the
 * narrow layout keeps the tree behind a toggle rather than dropping it.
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

function renderShell(client: ExplorerShellClient, onPreview = vi.fn()) {
  const onQueryChange = vi.fn();
  render(
    <ToastProvider>
      <TeamProvider realtime={false} initialTeams={[TEAM]}>
        <ExplorerShell
          teamId={TEAM.id}
          client={client}
          query={{ ...emptyTeamRouteQuery(), view: 'list' }}
          onQueryChange={onQueryChange}
          onFolderChange={vi.fn()}
          onSearched={vi.fn()}
          onPreview={onPreview}
        />
      </TeamProvider>
    </ToastProvider>
  );
  return { onQueryChange, onPreview };
}

describe('explorer keyboard', () => {
  it('moves, opens, toggles and clears from the keyboard', async () => {
    const { onPreview } = renderShell(makeClient([row(1), row(2), row(3)]));
    await screen.findByText('file-3.png');
    const area = document.querySelector<HTMLElement>('.team-explorer-content-keys')!;
    const selectedName = () =>
      document.querySelector('.team-explorer-row.is-selected')?.textContent ?? '';
    fireEvent.keyDown(area, { key: 'ArrowDown' });
    await waitFor(() => expect(selectedName()).toContain('file-1.png'));
    fireEvent.keyDown(area, { key: 'ArrowDown' });
    await waitFor(() => expect(selectedName()).toContain('file-2.png'));
    fireEvent.keyDown(area, { key: ' ' });
    // The bar's own name is static; the count is the text inside it.
    const bar = await screen.findByRole('toolbar', { name: 'What to do with the selection' });
    expect(bar.textContent).toContain('Selected: 1');
    fireEvent.keyDown(area, { key: 'Enter' });
    await waitFor(() =>
      expect(onPreview).toHaveBeenCalledWith(expect.objectContaining({ id: 'id-2' }))
    );
    fireEvent.keyDown(area, { key: 'Escape' });
    await waitFor(() =>
      expect(document.querySelector('.team-explorer-row.is-selected')).toBeNull()
    );
    expect(screen.queryByRole('toolbar', { name: 'What to do with the selection' })).toBeNull();
  });

  it('leaves Cmd+C to the browser while text is selected, and copies the file otherwise', async () => {
    // 063: a transcript or its translation selected with the mouse is what Cmd+C means.
    renderShell(makeClient([row(1)]));
    await screen.findByText('file-1.png');
    const area = document.querySelector<HTMLElement>('.team-explorer-content-keys')!;
    fireEvent.keyDown(area, { key: 'ArrowDown' });
    const text = document.createElement('p');
    text.textContent = 'Обіцяю тобі, вибір тепер у твоїх руках.';
    document.body.append(text);
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    expect(fireEvent.keyDown(document.body, { key: 'c', metaKey: true })).toBe(true);
    window.getSelection()!.removeAllRanges();
    text.remove();
    expect(fireEvent.keyDown(document.body, { key: 'c', metaKey: true })).toBe(false);
  });

  it('follows the highlighted row in the pane once the pane is open (090, FR-021)', async () => {
    renderShell(makeClient([row(1)]));
    await screen.findByText('file-1.png');
    // Nothing asked for it, no pane: the list has the width (024, FR-091).
    expect(screen.queryByRole('complementary', { name: 'Selected item' })).toBeNull();
    fireEvent.click(document.querySelector('.team-explorer-row')!);
    await waitFor(() =>
      expect(document.querySelector('.team-explorer-row.is-selected')).not.toBeNull()
    );
    // A click chooses; it no longer brings the pane in, so nothing reflows under a double-click.
    expect(document.querySelector('.team-explorer.has-pane')).toBeNull();
    expect(screen.queryByRole('complementary', { name: 'Selected item' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    await waitFor(() =>
      expect(screen.getByRole('complementary', { name: 'Selected item' }).textContent).toContain(
        'file-1.png'
      )
    );
  });
});

describe('showing a file in its folder', () => {
  it('selects and scrolls to the file the address names', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    render(
      <ToastProvider>
        <TeamProvider realtime={false} initialTeams={[TEAM]}>
          <ExplorerShell
            teamId={TEAM.id}
            client={makeClient([row(1), row(2), row(3)])}
            query={{ ...emptyTeamRouteQuery(), view: 'list', itemId: 'id-3' }}
            onQueryChange={vi.fn()}
            onFolderChange={vi.fn()}
            onSearched={vi.fn()}
            onPreview={vi.fn()}
          />
        </TeamProvider>
      </ToastProvider>
    );
    await waitFor(() =>
      expect(document.querySelector('.team-explorer-row.is-selected')?.textContent).toContain(
        'file-3.png'
      )
    );
    await waitFor(() => expect(scrolled).toHaveBeenCalled());
  });

  it('opens the root when the named folder is not in the tree', async () => {
    const onQueryChange = vi.fn();
    render(
      <ToastProvider>
        <TeamProvider realtime={false} initialTeams={[TEAM]}>
          <ExplorerShell
            teamId={TEAM.id}
            client={makeClient([row(1)])}
            query={{
              ...emptyTeamRouteQuery(),
              view: 'list',
              folderId: 'root-drive-id',
              itemId: 'id-1'
            }}
            onQueryChange={onQueryChange}
            onFolderChange={vi.fn()}
            onSearched={vi.fn()}
            onPreview={vi.fn()}
          />
        </TeamProvider>
      </ToastProvider>
    );
    await waitFor(() =>
      expect(onQueryChange).toHaveBeenCalledWith({ folderId: null, itemId: 'id-1' })
    );
  });
});

describe('explorer narrow layout', () => {
  it('keeps the tree behind a toggle, in a drawer, instead of dropping it (070, FR-007)', async () => {
    const user = userEvent.setup();
    // Up to 1024 px the tree is a drawer; jsdom has no layout, so the width is stated.
    vi.stubGlobal(
      'matchMedia',
      (query: string) =>
        ({
          matches: query.includes('max-width: 1024px'),
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {}
        }) as unknown as MediaQueryList
    );
    try {
      renderShell(makeClient([row(1)]));
      await screen.findByText('file-1.png');
      expect(screen.queryByRole('complementary', { name: 'Folders' })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Folders' }));
      const drawer = await screen.findByRole('dialog', { name: 'Folders' });
      expect(within(drawer).getByRole('complementary', { name: 'Folders' })).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/**
 * Found in the browser (011 findings H): keys typed into the rename field
 * reached the explorer's shortcuts, Delete did nothing, and `/` only worked
 * once the search it was meant to open was already on screen.
 */
describe('explorer keyboard, second pass', () => {
  function actionsClient() {
    return {
      trashMaterial: vi.fn(async (input: { materialId: string }) => ({
        operationId: 'op',
        state: 'succeeded' as const,
        materialId: input.materialId,
        reused: false
      })),
      restoreMaterial: vi.fn(async (input: { materialId: string }) => ({
        operationId: 'op',
        state: 'succeeded' as const,
        materialId: input.materialId,
        reused: false
      })),
      renameMaterial: vi.fn().mockResolvedValue({ state: 'succeeded' })
    };
  }

  function renderWithActions(rows: TeamMaterialRow[]) {
    // The shell reads its permissions from the active space.
    localStorage.setItem('wishly.active-team.v1', TEAM.id);
    const actions = actionsClient();
    const onQueryChange = vi.fn();
    const onPreview = vi.fn();
    render(
      <ToastProvider>
        <TeamProvider realtime={false} initialTeams={[TEAM]}>
          <ExplorerShell
            teamId={TEAM.id}
            client={makeClient(rows)}
            actionsClient={actions as never}
            query={{ ...emptyTeamRouteQuery(), view: 'list' }}
            onQueryChange={onQueryChange}
            onFolderChange={vi.fn()}
            onSearched={vi.fn()}
            onPreview={onPreview}
          />
        </TeamProvider>
      </ToastProvider>
    );
    return { actions, onQueryChange, onPreview };
  }

  it('sends the focused row to the trash on Delete and offers the way back', async () => {
    const user = userEvent.setup();
    const { actions } = renderWithActions([row(1), row(2)]);
    await screen.findByText('file-2.png');
    const area = document.querySelector<HTMLElement>('.team-explorer-content-keys')!;
    fireEvent.keyDown(area, { key: 'ArrowDown' });
    await waitFor(() =>
      expect(document.querySelector('.team-explorer-row.is-selected')?.textContent).toContain(
        'file-1.png'
      )
    );
    fireEvent.keyDown(area, { key: 'Delete' });
    await waitFor(() =>
      expect(actions.trashMaterial).toHaveBeenCalledWith(
        expect.objectContaining({ teamId: TEAM.id, materialId: 'id-1' })
      )
    );
    await screen.findByText('Deleted');
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(actions.restoreMaterial).toHaveBeenCalledWith(
        expect.objectContaining({ materialId: 'id-1' })
      )
    );
    await screen.findByText('Restored');
  });

  it('leaves the rename field its own keys, focused with the base name selected', async () => {
    const user = userEvent.setup();
    const { actions, onPreview } = renderWithActions([row(1)]);
    await screen.findByText('file-1.png');
    await user.click(screen.getByRole('button', { name: 'Actions for file-1.png' }));
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    // The name itself turns into the field: no dialog covers the row (090, FR-033).
    const input = (await screen.findByRole('textbox', { name: 'New name' })) as HTMLInputElement;
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'file-1'.length]);
    // The menu closed behind the form rather than sitting under it.
    expect(screen.queryByRole('menuitem', { name: 'Download' })).toBeNull();
    await user.keyboard('walk one{Enter}');
    await waitFor(() =>
      expect(actions.renameMaterial).toHaveBeenCalledWith(
        expect.objectContaining({ materialId: 'id-1', newName: 'walk one.png' })
      )
    );
    expect(onPreview).not.toHaveBeenCalled();
    // Space in the new name toggled nothing.
    expect(screen.queryByRole('toolbar', { name: 'What to do with the selection' })).toBeNull();
  }, 20_000);

  it('puts the caret in the toolbar search box on `/` (070, T012)', async () => {
    const { onQueryChange } = renderWithActions([row(1)]);
    await screen.findByText('file-1.png');
    fireEvent.keyDown(document.body, { key: '/' });
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search files' }));
    expect(onQueryChange).not.toHaveBeenCalledWith({ scope: 'space' });
  });

  it('leaves `/` and Cmd+V alone while another section hides it', async () => {
    // The workspace keeps the explorer mounted behind `hidden` while Tasks is open; a paste
    // there once dropped a copy of the explorer's focused file into its folder on Drive.
    localStorage.setItem('wishly.active-team.v1', TEAM.id);
    const onQueryChange = vi.fn();
    render(
      <ToastProvider>
        <TeamProvider realtime={false} initialTeams={[TEAM]}>
          <div hidden>
            <ExplorerShell
              teamId={TEAM.id}
              client={makeClient([row(1)])}
              actionsClient={actionsClient() as never}
              query={{ ...emptyTeamRouteQuery(), view: 'list' }}
              onQueryChange={onQueryChange}
              onFolderChange={vi.fn()}
              onSearched={vi.fn()}
              onPreview={vi.fn()}
            />
          </div>
        </TeamProvider>
      </ToastProvider>
    );
    await waitFor(() => expect(document.body.textContent).toContain('file-1.png'));
    // A focused row is what Cmd+C would take.
    fireEvent.keyDown(document.querySelector<HTMLElement>('.team-explorer-content-keys')!, {
      key: 'ArrowDown'
    });
    // `fireEvent` answers false when a handler called preventDefault — i.e. acted on the key.
    expect(fireEvent.keyDown(document.body, { key: '/' })).toBe(true);
    expect(fireEvent.keyDown(document.body, { key: 'c', metaKey: true })).toBe(true);
    expect(fireEvent.keyDown(document.body, { key: 'v', metaKey: true })).toBe(true);
    expect(onQueryChange).not.toHaveBeenCalledWith({ scope: 'space' });
    expect(document.body.textContent).not.toMatch(/Скопійовано|Copied/);
  });
});

/**
 * The batch's way in, under the keyboard.
 *
 * "Process" was reachable only through an unlabelled ▶ that appeared after
 * something was selected — and that button then ignored the selection. It is a
 * toolbar door now, and a door that says `role="menu"` has to answer arrow keys
 * and hand focus back where it came from: choosing an item unmounts it, and the
 * window that opens next restores focus to whatever was focused when it
 * appeared.
 */
describe('the batch entry points', () => {
  const FOLDER: TeamFolderNode = {
    id: 'folder-row',
    driveFileId: 'drive-folder',
    parentFolderId: null,
    selectionId: null,
    name: 'spy joints',
    indexedAt: null,
    childFolderCount: 0,
    childFileCount: 2,
    thumbnailReadyCount: 0
  };

  function renderInFolder(rows: TeamMaterialRow[], folderId: string | null = FOLDER.driveFileId) {
    // The provider reads the active space from storage; without it the space has
    // no permissions and the toolbar renders no actions at all.
    localStorage.setItem('wishly.active-team.v1', TEAM.id);
    const client = makeClient(rows);
    (client.listFolderTree as ReturnType<typeof vi.fn>).mockResolvedValue([FOLDER]);
    const onProcess = vi.fn();
    render(
      <ToastProvider>
        <TeamProvider realtime={false} initialTeams={[TEAM]}>
          <ExplorerShell
            teamId={TEAM.id}
            client={client}
            query={{ ...emptyTeamRouteQuery(), view: 'list', folderId }}
            onQueryChange={vi.fn()}
            onFolderChange={vi.fn()}
            onSearched={vi.fn()}
            onPreview={vi.fn()}
            onProcess={onProcess}
          />
        </TeamProvider>
      </ToastProvider>
    );
    return { onProcess };
  }

  it('holds the folder work in the toolbar "…", named, and gives focus back on Escape (070, T013)', async () => {
    const user = userEvent.setup();
    renderInFolder([row(1), row(2)]);
    const button = await screen.findByRole('button', { name: 'More actions' });
    // The rare work left the row: no Process or Compress button beside the primary.
    expect(screen.queryByRole('button', { name: 'Process' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Compress this folder…' })).toBeNull();

    button.focus();
    await user.keyboard('{Enter}');
    const items = await screen.findAllByRole('menuitem');
    // Compressing is one of Process's answers now (owner, 2026-12-04), not its own item.
    expect(items.map(item => item.textContent?.trim())).toEqual(['Process this folder…']);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('leaves the whole space to the space menu: at the root there is no "…" at all (090, FR-014)', async () => {
    renderInFolder([row(1)], null);
    await screen.findByText('file-1.png');
    // The trash moved under the folder tree, so nothing is left to put behind the button.
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });

  it('hands the batch every chosen file it can take, and counts only those', async () => {
    const user = userEvent.setup();
    const clip = (index: number) =>
      row(index, {
        name: `clip-${index}.mp4`,
        category: 'video',
        kind: 'video',
        mimeType: 'video/mp4',
        fileExtension: 'mp4'
      });
    // The third is an image: checkable like anything else, and nothing the
    // batch can do. It must not be counted and must not be sent.
    const { onProcess } = renderInFolder([clip(1), clip(2), row(3)]);
    await screen.findByText('file-3.png');
    const boxes = document.querySelectorAll<HTMLInputElement>(
      '.team-explorer-row input[type="checkbox"]'
    );
    await user.click(boxes[0]!);
    await user.click(boxes[1]!);
    await user.click(boxes[2]!);

    const process = await screen.findByRole('button', { name: 'Process · 2 videos' });
    await user.click(process);
    // One dialog behind every door (070, T062): it opens on the selection, and
    // knows the folder and the space as the other scopes it may offer.
    expect(onProcess).toHaveBeenCalledWith(
      expect.objectContaining({
        intent: 'process',
        initial: 'selection',
        picked: 3,
        space: true,
        folder: expect.objectContaining({ driveFileId: FOLDER.driveFileId })
      })
    );
    const origin = onProcess.mock.calls[0]![0] as { selection: Array<{ id: string }> };
    expect(origin.selection.map(file => file.id)).toEqual(['id-1', 'id-2']);
  });

  it('offers no batch at all when nothing chosen can be processed', async () => {
    const user = userEvent.setup();
    renderInFolder([row(1), row(2)]);
    await screen.findByText('file-2.png');
    const boxes = document.querySelectorAll<HTMLInputElement>(
      '.team-explorer-row input[type="checkbox"]'
    );
    await user.click(boxes[0]!);
    const bar = await screen.findByRole('toolbar', { name: 'What to do with the selection' });
    // "Everything is already up to date" over an image reads as done; the
    // honest answer is not to offer the action. (The toolbar's own scope menu
    // is a different button and stays.)
    expect(
      Array.from(bar.querySelectorAll('button')).map(button => button.getAttribute('aria-label'))
    ).not.toContain('Process');
  });

  it('reaches rows past the first page from the keyboard and the pane', async () => {
    const user = userEvent.setup();
    // Two pages: the explorer used to list the folder twice, and only the grid's
    // own copy ever paged — so everything the shell decided (the pane, the
    // arrows, Delete, the upload's name check) stopped at row 100 forever.
    const all = Array.from({ length: 120 }, (_, index) => row(index));
    const client = makeClient(all);
    (client.listFolderPage as ReturnType<typeof vi.fn>).mockImplementation(
      async (_teamId: string, input: { after: { id: string } | null }) => {
        const start = input.after ? all.findIndex(item => item.id === input.after!.id) + 1 : 0;
        const rows = all.slice(start, start + 100);
        const last = rows[rows.length - 1];
        return {
          rows,
          total: all.length,
          next: start + rows.length < all.length ? { sortKey: last!.name, id: last!.id } : null
        };
      }
    );
    localStorage.setItem('wishly.active-team.v1', TEAM.id);
    renderShell(client);
    await screen.findByText('file-0.png');
    // One listing for the folder, not two.
    expect(client.listFolderPage).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Show more' }));
    const later = await screen.findByText('file-110.png');
    await user.click(later);
    await user.click(screen.getByRole('button', { name: 'Details' }));
    await waitFor(() =>
      expect(screen.getByRole('complementary', { name: 'Selected item' }).textContent).toContain(
        'file-110.png'
      )
    );
    // 120 rows drawn twice: about 4 s on a quiet machine, past the default 5 s on a busy one.
  }, 20_000);

  it('says how much of the selection is no longer on screen', async () => {
    const user = userEvent.setup();
    // The selection survives walking into another folder, which is what makes
    // it useful and what makes the bin a surprise.
    const inside = row(9, { name: 'inside.png', parentFolderId: 'nested' });
    const folderRow = row(2, {
      name: 'nested',
      kind: 'folder',
      category: null,
      driveFileId: 'nested',
      parentFolderId: FOLDER.driveFileId
    } as Partial<TeamMaterialRow>);
    const client = makeClient([]);
    (client.listFolderPage as ReturnType<typeof vi.fn>).mockImplementation(
      async (_teamId: string, input: { parentFolderId: string | null }) => {
        const rows = input.parentFolderId === 'nested' ? [inside] : [row(1), folderRow];
        return { rows, total: rows.length, next: null };
      }
    );
    localStorage.setItem('wishly.active-team.v1', TEAM.id);
    // The folder lives in the address: opening one writes it there and the shell follows (058).
    function Routed() {
      const [folderId, setFolderId] = useState<string | null>(FOLDER.driveFileId);
      return (
        <ExplorerShell
          teamId={TEAM.id}
          client={client}
          query={{ ...emptyTeamRouteQuery(), view: 'list', folderId }}
          onQueryChange={vi.fn()}
          onFolderChange={setFolderId}
          onSearched={vi.fn()}
          onPreview={vi.fn()}
        />
      );
    }
    render(
      <ToastProvider>
        <TeamProvider realtime={false} initialTeams={[TEAM]}>
          <Routed />
        </TeamProvider>
      </ToastProvider>
    );
    await screen.findByText('file-1.png');
    await user.click(document.querySelector('.team-explorer-row input[type="checkbox"]')!);
    let bar = await screen.findByRole('toolbar', { name: 'What to do with the selection' });
    // On screen, so nothing is elsewhere — including at the root, where the
    // folder id is null and every row still carries the drive's real one.
    expect(bar.textContent).toContain('Selected: 1');
    expect(bar.textContent).not.toContain('in other folders');

    // Two presses to open, one to select: the list's own grammar (011).
    await user.dblClick(screen.getByText('nested'));
    await screen.findByText('inside.png');
    bar = await screen.findByRole('toolbar', { name: 'What to do with the selection' });
    expect(bar.textContent).toContain('1 of them in other folders');
  });
});

/**
 * 090 (FR-030): the folder strip and the file grid are two lists with their own tracks, and the
 * arrows walk them as one screen. jsdom has no layout, so each tile is given the box it would
 * have: folders in a strip of two columns, files in a grid of three.
 */
describe('arrows across the folder strip and the file grid', () => {
  const folder = (index: number) =>
    row(index, {
      name: `folder-${index}`,
      kind: 'folder',
      category: null,
      driveFileId: `drive-folder-${index}`
    } as Partial<TeamMaterialRow>);

  // Centres: folders at 100 and 400 (two wide tracks); files at 100, 250 and 400.
  const BOXES: Record<string, { top: number; left: number; width: number }> = {
    'id-1': { top: 0, left: 0, width: 200 },
    'id-2': { top: 0, left: 300, width: 200 },
    'id-3': { top: 50, left: 0, width: 200 },
    'id-4': { top: 200, left: 0, width: 200 },
    'id-5': { top: 200, left: 150, width: 200 },
    'id-6': { top: 200, left: 300, width: 200 },
    'id-7': { top: 350, left: 0, width: 200 }
  };

  const rows = [folder(1), folder(2), folder(3), row(4), row(5), row(6), row(7)];

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const box = BOXES[this.dataset.materialId ?? ''];
      if (!box) return new DOMRect(0, 0, 0, 0);
      return new DOMRect(box.left, box.top, box.width, 40);
    });
  });

  async function renderGrid() {
    const client = makeClient(rows);
    render(
      <ToastProvider>
        <TeamProvider realtime={false} initialTeams={[TEAM]}>
          <ExplorerShell
            teamId={TEAM.id}
            client={client}
            query={{ ...emptyTeamRouteQuery(), view: 'grid' }}
            onQueryChange={vi.fn()}
            onFolderChange={vi.fn()}
            onSearched={vi.fn()}
            onPreview={vi.fn()}
          />
        </TeamProvider>
      </ToastProvider>
    );
    await screen.findByText('file-7.png');
    const area = document.querySelector<HTMLElement>('.team-explorer-content-keys')!;
    const selected = () =>
      document.querySelector('.team-explorer-tile.is-selected')?.getAttribute('data-material-id');
    const press = async (key: string, expected: string) => {
      fireEvent.keyDown(area, { key });
      await waitFor(() => expect(selected()).toBe(expected));
    };
    return { press, selected };
  }

  it('stands the folders in a strip of their own above the files', async () => {
    await renderGrid();
    expect(document.querySelectorAll('.team-explorer-folders .team-explorer-tile')).toHaveLength(3);
    expect(document.querySelectorAll('.team-explorer-grid .team-explorer-tile')).toHaveLength(4);
  });

  it('walks left and right through the strip and on into the first file', async () => {
    const { press } = await renderGrid();
    await press('ArrowRight', 'id-1');
    await press('ArrowRight', 'id-2');
    await press('ArrowRight', 'id-3');
    await press('ArrowRight', 'id-4');
    await press('ArrowLeft', 'id-3');
  });

  it('goes down from the strip into the nearest file and back up through the strip', async () => {
    const { press } = await renderGrid();
    await press('ArrowRight', 'id-1');
    await press('ArrowRight', 'id-2');
    // The strip's second row holds one folder, at x 100: the strip's own tracks, not the files'.
    await press('ArrowDown', 'id-3');
    // The files under it: `id-4` stands at x 100, the nearest.
    await press('ArrowDown', 'id-4');
    await press('ArrowRight', 'id-5');
    await press('ArrowDown', 'id-7');
    await press('ArrowUp', 'id-4');
    // Up from the first row of files lands on the strip's last row, and on from there.
    await press('ArrowUp', 'id-3');
    await press('ArrowUp', 'id-1');
  });

  it('keeps the highlight at the very first and very last row, and Home/End span both lists', async () => {
    const { press } = await renderGrid();
    await press('End', 'id-7');
    await press('ArrowDown', 'id-7');
    await press('Home', 'id-1');
    await press('ArrowUp', 'id-1');
  });
});
