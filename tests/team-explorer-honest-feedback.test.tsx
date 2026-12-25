// @vitest-environment jsdom
import React from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TeamFolderNode } from '@video-compressor/shared';
import { rememberSpaceBackend, spaceStorageApi } from '../apps/web/src/api/space-storage';
import { TeamApiError } from '../apps/web/src/api/team';
import { ToastProvider } from '../apps/web/src/components/toast';
import { useMaterialActions } from '../apps/web/src/team/catalog/useMaterialActions';
import type { MaterialActionsClient } from '../apps/web/src/team/catalog/material-actions-client';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { CreateFolderDialog } from '../apps/web/src/team/explorer/CreateFolderDialog';
import { ExplorerProvider } from '../apps/web/src/team/explorer/ExplorerProvider';
import { FolderTree } from '../apps/web/src/team/explorer/FolderTree';
import { Breadcrumb } from '../apps/web/src/team/explorer/Breadcrumb';
import { ROOT_DROP, TRASH_DROP } from '../apps/web/src/team/explorer/materialDrag';
import { DRAG_TYPE } from '../apps/web/src/team/explorer/rowKinds';
import { moveWorkspaceMaterials } from '../apps/web/src/team/explorer/moveCoordinator';
import { useExplorerFileOps } from '../apps/web/src/team/explorer/useExplorerFileOps';
import { useBulkTrash, type BulkTrashClient } from '../apps/web/src/team/explorer/useBulkTrash';
import { TaskLabelMenu } from '../apps/web/src/team/labels/TaskLabelMenu';

/**
 * 090, wave 2 (W2-B): an action ends with the truth. A delete whose answer was lost says "Deleted",
 * not an error; a folder name that is taken says so in the field; a tag that cannot be made says
 * so in the field and is tried once; a file Soty saved says where; the crumbs, the root and the
 * trash take a drop; and the hooks hand out the same object while nothing changed.
 */

const TEAM = '37000000-0000-4000-8000-000000000051';
const ACTOR = '37000000-0000-4000-8000-000000000052';
const MATERIAL = {
  id: '37000000-0000-4000-8000-000000000053',
  teamId: TEAM,
  name: 'launch.mp4',
  kind: 'file' as const,
  fileExtension: 'mp4',
  sizeBytes: 1024
};

vi.mock('../apps/web/src/team/materials/download-material', () => ({
  downloadMaterial: vi.fn(async () => 'agent_saved')
}));

beforeEach(() => {
  localStorage.clear();
  setPrivateCacheScope(ACTOR, 'honest-owner');
  rememberSpaceBackend(TEAM, 'r2');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setPrivateCacheScope(null, 'honest-ended');
});

function client(trash: MaterialActionsClient['trashMaterial']): MaterialActionsClient {
  return {
    uploadFile: vi.fn(),
    requestDownload: vi.fn(),
    downloadWithAgent: vi.fn(),
    renameMaterial: vi.fn(),
    moveMaterial: vi.fn(),
    trashMaterial: trash,
    restoreMaterial: vi.fn()
  };
}

function Trasher({ api, action }: { api: MaterialActionsClient; action: 'trash' | 'download' }) {
  const actions = useMaterialActions({
    teamId: TEAM,
    material: MATERIAL,
    client: api,
    onChanged: () => undefined
  });
  return <button onClick={() => void actions[action]()}>Go</button>;
}

const snapshot = (lifecycle: 'active' | 'trashed') => ({
  id: MATERIAL.id,
  teamId: TEAM,
  parentMaterialId: null,
  name: MATERIAL.name,
  kind: 'file' as const,
  lifecycle,
  materialRevision: '1',
  contentId: null,
  sizeBytes: null,
  mimeType: null
});

describe('a delete tells the truth', () => {
  it('says "Deleted" when the answer was a timeout but the write went through', async () => {
    const api = client(vi.fn().mockRejectedValue(new TeamApiError('STORAGE_UNAVAILABLE', true)));
    const read = vi
      .spyOn(spaceStorageApi, 'readMaterials')
      .mockResolvedValue([snapshot('trashed')]);
    render(
      <ToastProvider>
        <Trasher api={api} action="trash" />
      </ToastProvider>
    );
    await userEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(await screen.findByText('Deleted')).toBeTruthy();
    expect(read).toHaveBeenCalledOnce();
    // One outcome: the error never appeared, and the way back is offered.
    expect(screen.queryByText(/not answering|went wrong/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
  });

  it('shows one error, only after the state was read and the item is still there', async () => {
    const api = client(vi.fn().mockRejectedValue(new TeamApiError('STORAGE_UNAVAILABLE', true)));
    vi.spyOn(spaceStorageApi, 'readMaterials').mockResolvedValue([snapshot('active')]);
    render(
      <ToastProvider>
        <Trasher api={api} action="trash" />
      </ToastProvider>
    );
    await userEvent.click(screen.getByRole('button', { name: 'Go' }));
    await waitFor(() => expect(screen.getAllByText(/not answering/i)).toHaveLength(1));
    expect(screen.queryByText('Deleted')).toBeNull();
  });

  it('a refusal that is not a timeout is not second-guessed', async () => {
    const api = client(vi.fn().mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false)));
    const read = vi.spyOn(spaceStorageApi, 'readMaterials');
    render(
      <ToastProvider>
        <Trasher api={api} action="trash" />
      </ToastProvider>
    );
    await userEvent.click(screen.getByRole('button', { name: 'Go' }));
    await waitFor(() => expect(api.trashMaterial).toHaveBeenCalled());
    await act(async () => undefined);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('a delete of several ends like a delete of one', () => {
  const rows = [
    { id: 'a', name: 'a.txt', category: null, kind: 'document' },
    { id: 'b', name: 'b.txt', category: null, kind: 'document' }
  ];
  const item = (id: string, lifecycle: 'active' | 'trashed') => ({ ...snapshot(lifecycle), id });

  function Deleter({ restoreMaterial }: { restoreMaterial: ReturnType<typeof vi.fn> }) {
    const ops = useExplorerFileOps({
      teamId: TEAM,
      actionsClient: { ...client(vi.fn()), restoreMaterial } as MaterialActionsClient,
      page: { rows: [] } as never,
      currentFolderId: null,
      permissions: { delete: true, edit: true } as never,
      // The group's work is the panel's; here it is accepted and settles at once.
      workspaceOperations: {
        bulkTrash: {
          start: async (_rows: unknown, _tail: unknown, settled?: () => void) => {
            settled?.();
            return { id: 'group' };
          }
        }
      } as never,
      changed: vi.fn(),
      clearSelection: vi.fn(),
      select: vi.fn(),
      nodeOf: () => null,
      pathTo: () => [],
      inTrash: false
    });
    return <button onClick={() => void ops.trashRows(rows)}>Go</button>;
  }

  it('says how many went and offers the way back for exactly those', async () => {
    vi.spyOn(spaceStorageApi, 'readMaterials').mockResolvedValue([
      item('a', 'trashed'),
      item('b', 'trashed')
    ]);
    const restoreMaterial = vi.fn(async (input: { materialId: string }) => ({
      operationId: `op-${input.materialId}`,
      state: 'succeeded' as const,
      materialId: input.materialId,
      reused: false
    }));
    render(
      <ToastProvider>
        <Deleter restoreMaterial={restoreMaterial} />
      </ToastProvider>
    );
    await userEvent.click(screen.getByText('Go'));
    expect(await screen.findByText('Deleted 2 items')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(restoreMaterial).toHaveBeenCalledTimes(2));
    expect(restoreMaterial.mock.calls.map(([input]) => input.materialId).sort()).toEqual([
      'a',
      'b'
    ]);
    expect(await screen.findByText('Restored')).toBeTruthy();
  });

  it('counts only what is in the trash, and says nothing when nothing is', async () => {
    const read = vi.spyOn(spaceStorageApi, 'readMaterials');
    read.mockResolvedValueOnce([item('a', 'trashed'), item('b', 'active')]);
    render(
      <ToastProvider>
        <Deleter restoreMaterial={vi.fn()} />
      </ToastProvider>
    );
    await userEvent.click(screen.getByText('Go'));
    expect(await screen.findByText('Deleted')).toBeTruthy();
    cleanup();
    read.mockResolvedValueOnce([item('a', 'active'), item('b', 'active')]);
    render(
      <ToastProvider>
        <Deleter restoreMaterial={vi.fn()} />
      </ToastProvider>
    );
    await userEvent.click(screen.getByText('Go'));
    await act(async () => undefined);
    expect(screen.queryByText(/deleted/i)).toBeNull();
  });
});

describe('a move tells the truth', () => {
  const timeout = () => Promise.reject(new TeamApiError('STORAGE_UNAVAILABLE', true));
  const item = { id: MATERIAL.id, name: MATERIAL.name, category: null, sourceFolderId: 'from' };
  const move = (destinationFolderId: string | null, moveMaterial = vi.fn(timeout)) =>
    moveWorkspaceMaterials({
      teamId: TEAM,
      items: [item],
      destinationFolderId,
      conflictMode: 'keep_both',
      client: { moveMaterial }
    });

  it('counts a move the timeout hid: the file is alive and in the folder it was sent to', async () => {
    vi.spyOn(spaceStorageApi, 'readMaterials').mockResolvedValue([
      { ...snapshot('active'), parentMaterialId: 'to' }
    ]);
    const outcome = await move('to');
    expect(outcome).toMatchObject({ completed: 1, failed: 0, error: null });
    expect(outcome.affectedFolderIds).toEqual(['from', 'to']);
  });

  it('a move to the root counts once the file has left its folder', async () => {
    vi.spyOn(spaceStorageApi, 'readMaterials').mockResolvedValue([
      { ...snapshot('active'), parentMaterialId: 'root-record' }
    ]);
    expect(await move(null)).toMatchObject({ completed: 1, error: null });
  });

  it('keeps the failure while the file is where it was, in the trash, or unread', async () => {
    const read = vi.spyOn(spaceStorageApi, 'readMaterials');
    read.mockResolvedValueOnce([{ ...snapshot('active'), parentMaterialId: 'from' }]);
    expect(await move('to')).toMatchObject({ completed: 0, failed: 1 });
    read.mockResolvedValueOnce([{ ...snapshot('active'), parentMaterialId: 'from' }]);
    expect(await move(null)).toMatchObject({ completed: 0, failed: 1 });
    read.mockResolvedValueOnce([{ ...snapshot('trashed'), parentMaterialId: 'to' }]);
    expect(await move('to')).toMatchObject({ completed: 0, failed: 1 });
    read.mockRejectedValueOnce(new TeamApiError('STORAGE_UNAVAILABLE', true));
    expect(await move('to')).toMatchObject({ completed: 0, failed: 1 });
  });

  it('a refusal that is not a timeout is not second-guessed', async () => {
    const read = vi.spyOn(spaceStorageApi, 'readMaterials');
    const refused = vi.fn(() => Promise.reject(new TeamApiError('NOT_A_MEMBER', false)));
    expect(await move('to', refused)).toMatchObject({ completed: 0, failed: 1 });
    expect(read).not.toHaveBeenCalled();
  });
});

describe('a file Soty saved says where', () => {
  it('names the Downloads folder when the app saved it', async () => {
    const api = client(vi.fn());
    render(
      <ToastProvider>
        <Trasher api={api} action="download" />
      </ToastProvider>
    );
    await userEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(await screen.findByText('Saved to Downloads')).toBeTruthy();
  });
});

describe('a new folder with a taken name', () => {
  it('says so in the field and sends nothing', async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    render(
      <CreateFolderDialog onCreate={onCreate} onClose={() => undefined} takenNames={['Reports']} />
    );
    const input = screen.getByRole('textbox', { name: 'Folder name' });
    await userEvent.type(input, 'reports');
    expect(screen.getByRole('alert').textContent).toMatch(/already exists/);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    fireEvent.submit(input.closest('form')!);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('keeps the dialog and the focus when the server finds the clash', async () => {
    const onCreate = vi.fn().mockRejectedValue(new TeamApiError('NAME_CONFLICT', false));
    render(<CreateFolderDialog onCreate={onCreate} onClose={() => undefined} takenNames={[]} />);
    const input = screen.getByRole('textbox', { name: 'Folder name' });
    await userEvent.type(input, 'Fresh{enter}');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/already exists/));
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('a tag made from the field', () => {
  const dictionary = [] as never[];

  it('is tried once however the press arrives, and the failure is told in the field', async () => {
    let settle!: (value: null) => void;
    const onCreate = vi.fn(
      () =>
        new Promise<null>(resolve => {
          settle = resolve;
        })
    );
    render(
      <TaskLabelMenu
        labels={dictionary}
        selectedIds={new Set()}
        onToggle={() => undefined}
        ariaLabel="Tags"
        emptyText="none"
        onCreate={onCreate}
      />
    );
    const field = screen.getByRole('searchbox');
    await userEvent.type(field, 'Promo');
    fireEvent.keyDown(field, { key: 'Enter' });
    await userEvent.keyboard('{Enter}');
    await userEvent.click(screen.getByRole('button', { name: /Promo/ }));
    expect(onCreate).toHaveBeenCalledOnce();
    await act(async () => settle(null));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not create the tag');
  });
});

const NODES: TeamFolderNode[] = [
  ['a', 'root', 'Alpha'],
  ['b', 'a', 'Beta']
].map(([id, parent, name]) => ({
  id: `uuid-${id}`,
  driveFileId: id!,
  parentFolderId: parent!,
  selectionId: null,
  name: name!,
  indexedAt: '2026-12-20T00:00:00.000Z',
  childFolderCount: id === 'a' ? 1 : 0,
  childFileCount: 0,
  thumbnailReadyCount: 0
}));

function dragData(ids: string) {
  return { dataTransfer: { types: [DRAG_TYPE], getData: () => ids, dropEffect: 'none' } };
}

describe('places that take a drop', () => {
  it('«Усі файли», the trash and a crumb hand the dragged ids on', async () => {
    const onDrop = vi.fn();
    render(
      <ExplorerProvider
        teamId="team-1"
        client={{ listFolderTree: vi.fn().mockResolvedValue(NODES) }}
        folderId="b"
        onFolderChange={() => undefined}
      >
        <Breadcrumb onDropMaterials={onDrop} />
        <FolderTree onOpenTrash={() => undefined} onDropMaterials={onDrop} />
      </ExplorerProvider>
    );
    await waitFor(() =>
      expect(document.querySelector('.team-explorer-crumb[title="Alpha"]')).toBeTruthy()
    );
    const crumb = document.querySelector('.team-explorer-crumb[title="Alpha"]')!.closest('span')!;
    const rootButtons = screen
      .getAllByRole('button', { name: 'All files' })
      .map(b => (b.closest('.team-explorer-crumb-drop') ?? b) as HTMLElement);
    // The tree's root and the first crumb both name the root.
    for (const button of rootButtons) {
      fireEvent.dragOver(button, dragData('m1'));
      expect(button.className).toContain('is-drop-target');
      fireEvent.drop(button, dragData('m1,m2'));
    }
    expect(onDrop).toHaveBeenCalledWith(ROOT_DROP, ['m1', 'm2']);
    fireEvent.drop(screen.getByRole('button', { name: 'Trash' }), dragData('m3'));
    expect(onDrop).toHaveBeenCalledWith(TRASH_DROP, ['m3']);
    fireEvent.drop(crumb, dragData('m4'));
    expect(onDrop).toHaveBeenCalledWith('a', ['m4']);
  });
});

describe('values handed out stay the same while nothing changes', () => {
  it('useBulkTrash returns the same object on a second render', () => {
    const bulk = {
      listBulkTrash: vi.fn(async () => []),
      startBulkTrash: vi.fn(),
      prepareBulkTrashItem: vi.fn(),
      markBulkTrashRequest: vi.fn()
    } satisfies BulkTrashClient;
    const { result, rerender } = renderHook(() => useBulkTrash(TEAM, 1, bulk, ACTOR));
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });
});
