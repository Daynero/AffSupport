// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TeamPermissions } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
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
      expect.objectContaining({ permanent: true, withCatalogs: [CATALOG] })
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
      expect.objectContaining({ permanent: true, withCatalogs: [CATALOG] })
    )
  );
  expect(await screen.findByText(/Nothing was erased/u)).toBeTruthy();
});
