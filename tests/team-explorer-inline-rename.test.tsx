// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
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
import { rememberSpaceBackend } from '../apps/web/src/api/space-storage';
import { useRenameDraft } from '../apps/web/src/team/materials/useRenameDraft';
import { makeTeam } from './team-space-fixtures';

// Trash and restore are owned by the signed-in actor; without one, Delete deliberately does nothing.
vi.mock('../apps/web/src/auth/AuthContext', () => ({
  useOptionalAuth: () => ({ user: { id: '00000000-0000-4000-8000-0000000000aa' } })
}));
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';

/**
 * 090, FR-033: «Перейменувати» happens on the name itself — in a list row and on a grid tile and
 * in the folder strip — and never in a dialog over the row. Enter saves, Escape and a lost focus
 * cancel, an unchanged name just closes, a folder's duplicate is told under the field.
 */
beforeEach(() => setPrivateCacheScope('00000000-0000-4000-8000-0000000000aa', 'owner'));
afterEach(() => {
  rememberSpaceBackend(TEAM.id, 'drive');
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

function actionsClient(rename?: ReturnType<typeof vi.fn>) {
  const done = (input: { materialId: string }) => ({
    operationId: 'op',
    state: 'succeeded' as const,
    materialId: input.materialId,
    reused: false
  });
  return {
    trashMaterial: vi.fn(async (input: { materialId: string }) => done(input)),
    restoreMaterial: vi.fn(async (input: { materialId: string }) => done(input)),
    renameMaterial: rename ?? vi.fn().mockResolvedValue({ state: 'succeeded' })
  };
}

function renderExplorer(
  rows: TeamMaterialRow[],
  view: 'list' | 'grid' = 'list',
  rename?: ReturnType<typeof vi.fn>
) {
  localStorage.setItem('wishly.active-team.v1', TEAM.id);
  const actions = actionsClient(rename);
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

const field = () => screen.queryByRole('textbox', { name: 'New name' }) as HTMLInputElement | null;
const startFromMenu = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(screen.getByRole('button', { name: `Actions for ${name}` }));
  await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
  return (await screen.findByRole('textbox', { name: 'New name' })) as HTMLInputElement;
};

describe.each(['list', 'grid'] as const)('renaming in place, %s view', view => {
  vi.setConfig({ testTimeout: 20_000 });
  it('saves on Enter with the extension kept, and shows no dialog', async () => {
    const user = userEvent.setup();
    const { actions } = renderExplorer([row(1)], view);
    await screen.findByText('file-1.png');
    const input = await startFromMenu(user, 'file-1.png');
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'file-1'.length]);
    await user.keyboard('walk one{Enter}');
    await waitFor(() =>
      expect(actions.renameMaterial).toHaveBeenCalledWith(
        expect.objectContaining({ materialId: 'id-1', newName: 'walk one.png' })
      )
    );
    await waitFor(() => expect(field()).toBeNull());
  });

  it('cancels on Escape, saving nothing', async () => {
    const user = userEvent.setup();
    const { actions } = renderExplorer([row(1)], view);
    await screen.findByText('file-1.png');
    await startFromMenu(user, 'file-1.png');
    await user.keyboard('typed{Escape}');
    expect(field()).toBeNull();
    expect(actions.renameMaterial).not.toHaveBeenCalled();
  });

  it('keeps what was typed when the field is left: a new name is saved, the same one closes', async () => {
    const user = userEvent.setup();
    const { actions } = renderExplorer([row(1)], view);
    await screen.findByText('file-1.png');
    await startFromMenu(user, 'file-1.png');
    await user.click(document.body);
    await waitFor(() => expect(field()).toBeNull());
    expect(actions.renameMaterial).not.toHaveBeenCalled();
    await startFromMenu(user, 'file-1.png');
    await user.keyboard('left behind');
    await user.click(document.body);
    await waitFor(() =>
      expect(actions.renameMaterial).toHaveBeenCalledWith(
        expect.objectContaining({ materialId: 'id-1', newName: 'left behind.png' })
      )
    );
    await waitFor(() => expect(field()).toBeNull());
  });

  it('closes without asking the storage when the name is unchanged or empty', async () => {
    const user = userEvent.setup();
    const { actions } = renderExplorer([row(1)], view);
    await screen.findByText('file-1.png');
    await startFromMenu(user, 'file-1.png');
    await user.keyboard('{Enter}');
    expect(field()).toBeNull();
    await startFromMenu(user, 'file-1.png');
    await user.keyboard('{Control>}a{/Control}{Backspace}{Enter}');
    expect(field()).toBeNull();
    expect(actions.renameMaterial).not.toHaveBeenCalled();
  });

  it('keeps the field open with the refusal when the server refuses', async () => {
    const user = userEvent.setup();
    const refuse = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('x'), { code: 'PERMISSION_DENIED' }));
    renderExplorer([row(1)], view, refuse);
    await screen.findByText('file-1.png');
    await startFromMenu(user, 'file-1.png');
    await user.keyboard('other{Enter}');
    await waitFor(() => expect(refuse).toHaveBeenCalled());
    await waitFor(() => expect(field()).not.toBeNull());
    expect(field()!.value).toBe('other.png');
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
  });
});

describe('«Теги» and «Примітка» open beside the row (FR-033)', () => {
  it.each([
    ['Tags', 'Tags: file-1.png'],
    ['Note', 'Note']
  ])('%s grows out of the row as a popover, not a dialog over it', async (item, label) => {
    const user = userEvent.setup();
    renderExplorer([row(1)], 'list');
    await screen.findByText('file-1.png');
    await user.click(screen.getByRole('button', { name: 'Actions for file-1.png' }));
    await user.click(screen.getByRole('menuitem', { name: item }));
    const surface = await screen.findByRole('dialog', { name: label });
    expect(surface.classList.contains('ui-popover')).toBe(true);
    expect(document.querySelector('.ui-modal')).toBeNull();
    // Escape closes it, and the row it was opened from is still there.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: label })).toBeNull());
    expect(screen.getByText('file-1.png')).toBeTruthy();
  });
});

describe('the rename rules shared by the dialog and the field', () => {
  const folder = { name: 'beta', kind: 'folder', parentFolderId: null };

  it('remembers a refused folder name: it is a clash, and is not sent again', async () => {
    const rename = vi.fn().mockResolvedValue('NAME_CONFLICT');
    const onDone = vi.fn();
    const { result } = renderHook(() => useRenameDraft({ material: folder, rename, onDone }));
    act(() => result.current.setValue('alpha'));
    expect(result.current.clash).toBe(false);
    await act(async () => {
      expect(await result.current.submit()).toBe(false);
    });
    expect(result.current.clash).toBe(true);
    await act(async () => {
      expect(await result.current.submit()).toBe(false);
    });
    expect(rename).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('closes on the same name or an empty one, and saves a new one', async () => {
    const rename = vi.fn().mockResolvedValue(null);
    const onDone = vi.fn();
    const { result } = renderHook(() => useRenameDraft({ material: folder, rename, onDone }));
    await act(async () => void (await result.current.submit()));
    act(() => result.current.setValue('  '));
    await act(async () => void (await result.current.submit()));
    expect(rename).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledTimes(2);
    act(() => result.current.setValue('gamma'));
    await act(async () => void (await result.current.submit()));
    expect(rename).toHaveBeenCalledWith('gamma');
    expect(onDone).toHaveBeenCalledTimes(3);
  });
});
