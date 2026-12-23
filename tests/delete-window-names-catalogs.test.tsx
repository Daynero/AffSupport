// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { TeamPermissions } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { teamApi } from '../apps/web/src/api/team';
import { useExplorerFileOps } from '../apps/web/src/team/explorer/useExplorerFileOps';
import { TRASH_DROP } from '../apps/web/src/team/explorer/materialDrag';
import { releaseRowsWorking } from '../apps/web/src/team/explorer/workingRows';
import { rememberSpaceBackend, spaceStorageApi } from '../apps/web/src/api/space-storage';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { resetDeleteForeverForTests } from '../apps/web/src/team/deleteForeverPreference';
import {
  StorageItemsList,
  type StorageItemsClient
} from '../apps/web/src/team/storage/StorageItemsList';
import type { MaterialActionsClient } from '../apps/web/src/team/catalog/material-actions-client';
import type { MaterialRef } from '../apps/web/src/team/materials/actions';
import { MaterialSurface, clickMaterialAction } from './support/material-surface';

/*
 * 20270221110000: deleting a video takes its catalogs along, so every way in names them in the
 * one delete window, sends only the named ids with a delete for good, and never says «deleted
 * forever» when the server answered that the file stayed in the trash.
 */

const TEAM = '11111111-1111-4111-8111-111111111111';
const VIDEO = '22222222-2222-4222-8222-222222222222';
const CATALOG = '33333333-3333-4333-8333-333333333333';
const permissions = {
  view: true,
  upload: true,
  edit: true,
  delete: true,
  process: true,
  manage_members: false,
  manage_metadata: true
} as TeamPermissions;
const material: MaterialRef = {
  id: VIDEO,
  teamId: TEAM,
  name: 'clip.mp4',
  kind: 'file',
  category: 'video',
  sizeBytes: 1024,
  fileExtension: 'mp4'
};
const SENTENCE = 'The catalog “TR 1” goes too.';

const answer = (deletion?: object) => ({
  operationId: 'trash-operation',
  state: 'succeeded' as const,
  materialId: VIDEO,
  reused: false,
  ...(deletion ? { deletion } : {})
});

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'en');
  resetDeleteForeverForTests();
  rememberSpaceBackend(TEAM, 'r2');
  setPrivateCacheScope('44444444-4444-4444-8444-444444444444', 'allowed');
  vi.spyOn(spaceStorageApi, 'deletionEffect').mockResolvedValue({
    leaving: [{ id: CATALOG, name: 'TR 1' }],
    standing: []
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  rememberSpaceBackend(TEAM, 'drive');
});

async function deleteFromMenu(trashMaterial: ReturnType<typeof vi.fn>) {
  render(
    <ToastProvider>
      <MaterialSurface
        teamId={TEAM}
        material={material}
        permissions={permissions}
        client={{ trashMaterial, restoreMaterial: vi.fn() } as unknown as MaterialActionsClient}
      />
    </ToastProvider>
  );
  await userEvent.click(screen.getByRole('button', { name: 'Actions for clip.mp4' }));
  await clickMaterialAction('Delete');
  expect(await screen.findByText(SENTENCE)).toBeTruthy();
}

it('the file menu names the catalog that goes and sends it with a delete for good', async () => {
  const trash = vi.fn().mockResolvedValue(answer({ deleted: 1, held: 0, remaining: 0 }));
  await deleteFromMenu(trash);
  expect(trash).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('checkbox'));
  await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
  await waitFor(() =>
    expect(trash).toHaveBeenCalledWith(
      expect.objectContaining({ permanent: true, withCatalogs: [CATALOG, VIDEO] })
    )
  );
});

it('names a catalog already in the trash only for a delete for good, and sends it then', async () => {
  const WAITING = '66666666-6666-4666-8666-666666666666';
  vi.spyOn(spaceStorageApi, 'deletionEffect').mockResolvedValue({
    leaving: [{ id: CATALOG, name: 'TR 1' }],
    standing: [],
    waiting: [{ id: WAITING, name: 'TR 0' }]
  });
  const trash = vi.fn().mockResolvedValue(answer({ deleted: 1, held: 0, remaining: 0 }));
  await deleteFromMenu(trash);
  expect(screen.queryByText(/TR 0/u)).toBeNull();
  await userEvent.click(screen.getByRole('checkbox'));
  expect(await screen.findByText('The catalogs “TR 1”, “TR 0” go too.')).toBeTruthy();
  expect(trash).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
  await waitFor(() =>
    expect(trash).toHaveBeenCalledWith(
      expect.objectContaining({ permanent: true, withCatalogs: [CATALOG, WAITING, VIDEO] })
    )
  );
});

it('never says «deleted forever» when the server kept the file in the trash', async () => {
  const trash = vi.fn().mockResolvedValue(answer({ deleted: 0, untoldCatalogs: 1 }));
  await deleteFromMenu(trash);
  await userEvent.click(screen.getByRole('checkbox'));
  await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
  expect(await screen.findByText(/Nothing was erased/u)).toBeTruthy();
  expect(screen.queryByText(/deleted forever/iu)).toBeNull();
});

it('the storage list asks in the same window, naming the catalog', async () => {
  const client = {
    storageItems: vi.fn(async () => ({
      category: 'materials' as const,
      items: [
        {
          kind: 'file' as const,
          id: VIDEO,
          name: 'clip.mp4',
          bytes: 10n,
          sharedBytes: 0n,
          freedBytes: 10n,
          authorId: null,
          authorName: 'Owner',
          at: '2026-11-20T10:00:00Z',
          parentFolderId: null,
          materialKind: 'video',
          mimeType: 'video/mp4',
          trashed: false
        }
      ],
      total: 1,
      nextCursor: null
    })),
    mutate: vi.fn(async () => ({ deleted: 0, untoldCatalogs: 1 })),
    emptyTrash: vi.fn(async () => ({}))
  } satisfies StorageItemsClient;
  render(
    <ToastProvider>
      <StorageItemsList teamId={TEAM} category="materials" revision={1} client={client} canDelete />
    </ToastProvider>
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Move to trash' }));
  expect(await screen.findByText(SENTENCE)).toBeTruthy();
  expect(client.mutate).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('checkbox'));
  await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
  await waitFor(() =>
    expect(client.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ permanent: true, withCatalogs: [CATALOG, VIDEO] })
    )
  );
  expect(await screen.findByText(/Nothing was erased/u)).toBeTruthy();
});

const TRANSCRIPT = '55555555-5555-4555-8555-555555555555';

function Explorer({ trashMaterial }: { trashMaterial: ReturnType<typeof vi.fn> }) {
  const ops = useExplorerFileOps({
    teamId: TEAM,
    actionsClient: { trashMaterial, restoreMaterial: vi.fn() } as unknown as MaterialActionsClient,
    page: { rows: [] } as never,
    currentFolderId: null,
    permissions,
    workspaceOperations: null as never,
    changed: vi.fn(),
    clearSelection: vi.fn(),
    select: vi.fn(),
    nodeOf: () => null,
    pathTo: () => [],
    inTrash: false
  });
  return (
    <>
      <button
        onClick={() =>
          ops.askTrash([{ id: VIDEO, name: 'clip.mp4', category: 'video', kind: 'file' }])
        }
      >
        Go
      </button>
      <button onClick={() => ops.dropMaterials?.(TRASH_DROP, [VIDEO])}>Drag to trash</button>
      {ops.trashDialog}
    </>
  );
}

describe('the explorer', () => {
  let companion: MockInstance<typeof teamApi.getTranscriptCompanion>;
  let catalogs: MockInstance<typeof teamApi.listProductCatalogs>;

  beforeEach(() => {
    companion = vi
      .spyOn(teamApi, 'getTranscriptCompanion')
      .mockResolvedValue({ id: TRANSCRIPT, name: 'clip.txt' } as never);
    catalogs = vi
      .spyOn(teamApi, 'listProductCatalogs')
      .mockResolvedValue([{ id: CATALOG, name: 'TR 1', variant: 1 }] as never);
  });
  afterEach(() => releaseRowsWorking([VIDEO]));

  async function press(trash: ReturnType<typeof vi.fn>) {
    render(
      <ToastProvider>
        <Explorer trashMaterial={trash} />
      </ToastProvider>
    );
    await userEvent.click(screen.getByText('Go'));
  }

  it('asks about a file dragged onto the trash, as the menu does', async () => {
    const trash = vi.fn().mockResolvedValue(answer({ deleted: 0 }));
    render(
      <ToastProvider>
        <Explorer trashMaterial={trash} />
      </ToastProvider>
    );
    await userEvent.click(screen.getByText('Drag to trash'));
    expect(await screen.findByText(SENTENCE)).toBeTruthy();
    expect(trash).not.toHaveBeenCalled();
  });

  it.each([
    ['a catalog nobody named', { deleted: 0, untoldCatalogs: 1 }, /Nothing was erased/u],
    ['the file is held', { deleted: 0, held: 1 }, /Not erased for good/u]
  ])(
    'names the catalog, sends it for good and is honest when %s',
    async (_case, deletion, said) => {
      const trash = vi.fn().mockResolvedValue(answer(deletion));
      await press(trash);
      expect(await screen.findByText(SENTENCE)).toBeTruthy();
      expect(trash).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole('checkbox'));
      await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
      expect(await screen.findByText(said)).toBeTruthy();
      expect(screen.queryByText(/deleted forever/iu)).toBeNull();
      // One call, for the video: the catalog and the transcript are the server's to move.
      expect(trash).toHaveBeenCalledOnce();
      expect(trash).toHaveBeenCalledWith(
        expect.objectContaining({
          materialId: VIDEO,
          permanent: true,
          withCatalogs: [CATALOG, VIDEO]
        })
      );
      expect(companion).not.toHaveBeenCalled();
      expect(catalogs).not.toHaveBeenCalled();
    }
  );

  it('in a Drive space asks nothing new and sends the transcript and the catalog itself', async () => {
    rememberSpaceBackend(TEAM, 'drive');
    const trash = vi.fn().mockResolvedValue(answer());
    await press(trash);
    await waitFor(() => expect(trash).toHaveBeenCalledTimes(3));
    expect(trash.mock.calls.map(call => call[0].materialId)).toEqual([VIDEO, TRANSCRIPT, CATALOG]);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});
