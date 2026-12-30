// @vitest-environment jsdom

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FolderPage, TeamFolderNode, TeamMaterialRow } from '@video-compressor/shared';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import {
  ExplorerShell,
  type ExplorerShellClient
} from '../apps/web/src/team/explorer/ExplorerShell';
import { emptyTeamRouteQuery } from '../apps/web/src/team/routes';
import { teamApi } from '../apps/web/src/api/team';
import { uploadTeamFile } from '../apps/web/src/team/catalog/material-actions-client';
import { makeTeam } from './team-space-fixtures';
import {
  WorkspaceOperationsProvider,
  WorkspaceOperationsContextOverride,
  type WorkspaceOperationsValue
} from '../apps/web/src/team/explorer/WorkspaceOperationsProvider';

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

vi.mock('../apps/web/src/team/catalog/material-actions-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../apps/web/src/team/catalog/material-actions-client')>();
  return { ...actual, uploadTeamFile: vi.fn().mockResolvedValue({}) };
});
vi.mock('../apps/web/src/api/team', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/api/team')>();
  return {
    ...actual,
    teamApi: {
      ...actual.teamApi,
      ensureUploadFolder: vi.fn().mockResolvedValue({
        folderId: 'created-drive-folder',
        materialId: 'created-folder',
        name: 'created',
        created: true
      })
    }
  };
});

const team = makeTeam({ permissions: DEFAULT_ROLE_PERMISSIONS.admin, role: 'admin' });
const folders: TeamFolderNode[] = ['drive-a', 'drive-b'].map(id => ({
  id,
  driveFileId: id,
  parentFolderId: null,
  selectionId: null,
  name: id,
  indexedAt: '2026-09-25T00:00:00Z',
  childFolderCount: 0,
  childFileCount: 0,
  thumbnailReadyCount: 0
}));

function client(rows: TeamMaterialRow[] = []): ExplorerShellClient {
  return {
    listFolderTree: vi.fn().mockResolvedValue(folders),
    listFolderPage: vi.fn(async (): Promise<FolderPage> => ({
      rows,
      total: rows.length,
      next: null
    })),
    mintThumbnailSession: vi.fn().mockRejectedValue(new Error('unused')),
    thumbnailUrl: () => '',
    listMaterials: vi.fn().mockResolvedValue([]),
    searchCatalog: vi.fn(),
    getCatalogVocabulary: vi
      .fn()
      .mockResolvedValue({ geo: [], languages: [], offers: [], tags: [] }),
    updateMaterialMetadata: vi.fn()
  } as unknown as ExplorerShellClient;
}

function shell(folderId: string | null, coordinated = false, view: 'list' | 'grid' = 'list') {
  const explorer = (
    <ExplorerShell
      teamId={team.id}
      client={testClient}
      query={{ ...emptyTeamRouteQuery(), folderId, view }}
      onQueryChange={vi.fn()}
      onFolderChange={vi.fn()}
      onSearched={vi.fn()}
      onPreview={vi.fn()}
    />
  );
  return (
    <ToastProvider>
      <TeamProvider realtime={false} initialTeams={[team]}>
        {coordinated ? (
          <WorkspaceOperationsProvider teamId={team.id}>{explorer}</WorkspaceOperationsProvider>
        ) : (
          explorer
        )}
      </TeamProvider>
    </ToastProvider>
  );
}

function syncStatus(
  jobId: string,
  state: 'queued' | 'running' | 'succeeded' | 'failed',
  scopeFolderId: string
) {
  return {
    jobId,
    scopeFolderId,
    state,
    phase: state === 'succeeded' || state === 'failed' ? ('done' as const) : ('listing' as const),
    discoveredFiles: 0,
    completedFolders: 0,
    pendingFolders: null,
    lastProgressAt: null,
    completedAt: null,
    errorCode: null
  };
}

let testClient: ExplorerShellClient;

/** The Drive scan lives in the toolbar's "…" (070, T013); this opens it and finds the item. */
async function moreItem(name: RegExp) {
  fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
  return screen.findByRole('menuitem', { name });
}
async function closeMore() {
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
}

beforeEach(() => localStorage.setItem('wishly.active-team.v1', team.id));
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
  driveSync.on = true;
});

describe('folder intake in Explorer', () => {
  it('waits for a full Drive resync and refreshes the root after completion', async () => {
    testClient = client();
    testClient.resyncDrive = vi.fn().mockResolvedValue({
      syncJobId: 'full-job',
      initialSyncState: 'scanning'
    });
    const status = vi.fn().mockResolvedValue(syncStatus('full-job', 'succeeded', '__root__'));
    testClient.getFolderSyncStatus = status;
    render(shell(null));
    fireEvent.click(await moreItem(/^Sync with Drive/));
    expect(testClient.resyncDrive).toHaveBeenCalledWith(team.id, expect.anything());
    await waitFor(() => expect(testClient.listFolderPage).toHaveBeenCalledTimes(2));
    expect(status).toHaveBeenLastCalledWith(team.id, 'full-job', expect.anything());
    expect((await moreItem(/^Sync with Drive/)).getAttribute('aria-disabled')).not.toBe('true');
  });

  it('offers no Drive sync item while Drive sync is switched off', async () => {
    driveSync.on = false;
    testClient = client();
    render(shell(null));
    // 090: at the root, with sync off, «…» has nothing to offer and is not drawn at all (the
    // trash is a row under the folder tree) — so there is no menu for a sync item to be in.
    expect(await screen.findByRole('button', { name: 'Trash' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Sync with Drive/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Sync this folder with Drive/ })).toBeNull();
  });

  it.each(['list', 'grid'] as const)(
    'does not call a new, unindexed folder empty in %s view',
    async view => {
      testClient = client();
      testClient.listFolderTree = vi.fn().mockResolvedValue([{ ...folders[0], indexedAt: null }]);
      render(shell('drive-a', false, view));
      expect(
        await screen.findByText('This folder’s contents have not been checked yet.')
      ).toBeTruthy();
      expect(screen.queryByText('This folder is empty.')).toBeNull();
    }
  );

  it('keeps an ancestor sync visible in a child, with a labeled and disabled sync item', async () => {
    testClient = client();
    testClient.listFolderTree = vi
      .fn()
      .mockResolvedValue([folders[0], { ...folders[1], parentFolderId: 'drive-a' }]);
    testClient.resyncFolder = vi.fn().mockResolvedValue({ syncJobId: 'job-parent' });
    testClient.getFolderSyncStatus = vi
      .fn()
      .mockResolvedValue(syncStatus('job-parent', 'running', 'drive-a'));
    const view = render(shell('drive-a'));
    fireEvent.click(await moreItem(/^Sync this folder with Drive/));
    // No second run: the item says the scan is going and cannot be chosen (070, US1-5).
    const running = await moreItem(/^Syncing with Drive…/);
    expect(running.getAttribute('aria-disabled')).toBe('true');
    expect(running.textContent).toContain('Already running');
    fireEvent.click(running);
    await closeMore();
    view.rerender(shell('drive-b'));
    expect(await screen.findByText('Syncing this folder’s contents…')).toBeTruthy();
    expect(screen.queryByText('This folder is empty.')).toBeNull();
    expect((await moreItem(/^Syncing with Drive…/)).getAttribute('aria-disabled')).toBe('true');
    expect(testClient.resyncFolder).toHaveBeenCalledTimes(1);
  });

  it('marks a folder created by an active upload as incomplete without hiding its files', async () => {
    testClient = client();
    testClient.resyncFolder = vi.fn();
    testClient.getFolderSyncStatus = vi.fn();
    const value: WorkspaceOperationsValue = {
      groups: [
        {
          id: 'upload-root',
          teamId: team.id,
          destination: { driveFolderId: null, materialId: null },
          state: 'running',
          stage: 'transferring',
          items: [
            {
              clientItemKey: 'folder:drive-a',
              relativePath: 'drive-a',
              idempotencyKey: 'folder-key',
              state: 'succeeded',
              errorCode: null,
              resultFolderId: 'drive-a'
            }
          ]
        }
      ],
      startUploadGroup: vi.fn(),
      retryUploadGroup: vi.fn(),
      cancelGroup: vi.fn()
    };
    render(
      <ToastProvider>
        <TeamProvider realtime={false} initialTeams={[team]}>
          <WorkspaceOperationsContextOverride value={value}>
            <ExplorerShell
              teamId={team.id}
              client={testClient}
              query={{ ...emptyTeamRouteQuery(), folderId: 'drive-a', view: 'list' }}
              onQueryChange={vi.fn()}
              onFolderChange={vi.fn()}
              onSearched={vi.fn()}
            />
          </WorkspaceOperationsContextOverride>
        </TeamProvider>
      </ToastProvider>
    );
    expect(await screen.findByText('Adding files to this folder…')).toBeTruthy();
    expect(screen.queryByText('This folder is empty.')).toBeNull();
    expect((await moreItem(/^Syncing with Drive…/)).getAttribute('aria-disabled')).toBe('true');
  });

  it('reselects into the original destination through retry, never a fresh group', async () => {
    testClient = client();
    const retryUploadGroup = vi
      .fn()
      .mockRejectedValueOnce(new Error('RESELECTION_MISMATCH'))
      .mockResolvedValue({ state: 'succeeded' });
    const startUploadGroup = vi.fn();
    const onRetryComplete = vi.fn();
    const value: WorkspaceOperationsValue = {
      groups: [
        {
          id: 'retry-me',
          teamId: team.id,
          destination: { driveFolderId: 'drive-a', materialId: 'folder-a' },
          state: 'partial',
          stage: 'done',
          items: [
            {
              clientItemKey: 'file:retry.txt:1',
              relativePath: 'retry.txt',
              idempotencyKey: 'key',
              state: 'failed',
              errorCode: 'DRIVE_UNAVAILABLE'
            }
          ]
        }
      ],
      startUploadGroup,
      retryUploadGroup,
      cancelGroup: vi.fn()
    };
    render(
      <ToastProvider>
        <TeamProvider realtime={false} initialTeams={[team]}>
          <WorkspaceOperationsContextOverride value={value}>
            <ExplorerShell
              teamId={team.id}
              client={testClient}
              retryGroupId="retry-me"
              onRetryComplete={onRetryComplete}
              query={{ ...emptyTeamRouteQuery(), folderId: 'drive-b', view: 'list' }}
              onQueryChange={vi.fn()}
              onFolderChange={vi.fn()}
              onSearched={vi.fn()}
            />
          </WorkspaceOperationsContextOverride>
        </TeamProvider>
      </ToastProvider>
    );
    expect(screen.getByText(/Select the same files again/i)).toBeTruthy();
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [new File(['x'], 'retry.txt')] } });
    await waitFor(() => expect(retryUploadGroup).toHaveBeenCalledOnce());
    expect(await screen.findByText(/This selection does not match the original set/i)).toBeTruthy();
    expect(onRetryComplete).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { files: [new File(['x'], 'retry.txt')] } });
    await waitFor(() => expect(retryUploadGroup).toHaveBeenCalledTimes(2));
    expect(retryUploadGroup).toHaveBeenCalledWith(
      'retry-me',
      expect.objectContaining({
        destination: { driveFolderId: 'drive-a', materialId: 'folder-a' }
      })
    );
    expect(startUploadGroup).not.toHaveBeenCalled();
    expect(onRetryComplete).toHaveBeenCalledOnce();
  });

  it('shows discovered folder counts while a child file is still being read', async () => {
    testClient = client();
    let deliver!: (file: File) => void;
    const file = new File([], 'zero.txt');
    const child = {
      name: file.name,
      isFile: true,
      isDirectory: false,
      file: (success: (value: File) => void) => {
        deliver = success;
      }
    };
    let batch = 0;
    const root = {
      name: 'root',
      isFile: false,
      isDirectory: true,
      createReader: () => ({
        readEntries: (success: (entries: unknown[]) => void) =>
          success(batch++ === 0 ? [child] : [])
      })
    };
    render(shell(null, true));
    const zone = document.querySelector('.team-explorer-dropzone')!;
    fireEvent.drop(zone, {
      dataTransfer: { types: ['Files'], items: [{ webkitGetAsEntry: () => root }], files: [] }
    });
    expect(await screen.findByText('0 files and 1 folders found')).toBeTruthy();
    // The drop's placeholder has its own bar (090); the preparing toast's is the indeterminate one.
    const toastBar = screen
      .getAllByRole('progressbar')
      .find(bar => !bar.closest('.team-explorer-pending'));
    expect(toastBar?.hasAttribute('aria-valuenow')).toBe(false);
    expect(deliver).toBeTypeOf('function');
    await act(async () => deliver(file));
    await waitFor(() => expect(uploadTeamFile).toHaveBeenCalled());
  });

  it('cancels delayed enumeration before any remote mutation', async () => {
    testClient = client();
    let deliver!: (file: File) => void;
    const file = new File(['x'], 'later.txt');
    const entry = {
      name: file.name,
      isFile: true,
      isDirectory: false,
      file: (success: (value: File) => void) => {
        deliver = success;
      }
    };
    render(shell(null, true));
    fireEvent.drop(document.querySelector('.team-explorer-dropzone')!, {
      dataTransfer: { types: ['Files'], items: [{ webkitGetAsEntry: () => entry }], files: [] }
    });
    expect(await screen.findByRole('button', { name: 'Cancel operation' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel operation' }));
    await act(async () => deliver(file));
    expect(uploadTeamFile).not.toHaveBeenCalled();
    expect(teamApi.ensureUploadFolder).not.toHaveBeenCalled();
  });

  it('preserves an empty dropped directory through the workspace coordinator', async () => {
    testClient = client();
    render(shell(null, true));
    const empty = {
      name: 'empty',
      isFile: false,
      isDirectory: true,
      createReader: () => ({ readEntries: (success: (entries: unknown[]) => void) => success([]) })
    };
    const zone = document.querySelector('.team-explorer-dropzone')!;
    fireEvent.drop(zone, {
      dataTransfer: { types: ['Files'], items: [{ webkitGetAsEntry: () => empty }], files: [] }
    });
    await waitFor(() => expect(teamApi.ensureUploadFolder).toHaveBeenCalled());
    expect(teamApi.ensureUploadFolder).toHaveBeenCalledWith(
      team.id,
      expect.objectContaining({
        name: 'empty',
        parentMaterialId: null
      })
    );
    expect(uploadTeamFile).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'keeps a loose video when a mixed directory drop has no entry for that file (coordinated=%s)',
    async coordinated => {
      testClient = client();
      render(shell(null, coordinated));
      const video = new File(['video'], 'loose.mp4', { type: 'video/mp4' });
      const empty = {
        name: 'empty',
        isFile: false,
        isDirectory: true,
        createReader: () => ({
          readEntries: (success: (entries: unknown[]) => void) => success([])
        })
      };
      fireEvent.drop(document.querySelector('.team-explorer-dropzone')!, {
        dataTransfer: {
          types: ['Files'],
          files: [video],
          items: [
            { kind: 'file', webkitGetAsEntry: () => empty, getAsFile: () => null },
            { kind: 'file', webkitGetAsEntry: () => null, getAsFile: () => video }
          ]
        }
      });
      // Every drop with a video asks what to do with it.
      fireEvent.click(await screen.findByRole('button', { name: 'Original' }));
      await waitFor(() =>
        expect(uploadTeamFile).toHaveBeenCalledWith(
          expect.objectContaining({ file: video, destinationFolderId: null })
        )
      );
      if (coordinated)
        expect(teamApi.ensureUploadFolder).toHaveBeenCalledWith(
          team.id,
          expect.objectContaining({ name: 'empty', parentMaterialId: null })
        );
    }
  );

  it('freezes the drop destination before asynchronous file enumeration', async () => {
    testClient = client();
    let deliver!: (file: File) => void;
    const file = new File(['content'], 'image.png', { type: 'image/png' });
    const entry = {
      name: file.name,
      isFile: true,
      isDirectory: false,
      file: (success: (value: File) => void) => {
        deliver = success;
      }
    };
    const view = render(shell('drive-a'));
    await waitFor(() => expect(document.querySelector('.team-explorer-dropzone')).toBeTruthy());
    const zone = document.querySelector('.team-explorer-dropzone')!;
    fireEvent.drop(zone, {
      dataTransfer: { types: ['Files'], items: [{ webkitGetAsEntry: () => entry }], files: [] }
    });
    expect(deliver).toBeTypeOf('function');
    view.rerender(shell('drive-b'));
    deliver(file);
    await waitFor(() => expect(uploadTeamFile).toHaveBeenCalled());
    expect(uploadTeamFile).toHaveBeenCalledWith(
      expect.objectContaining({ destinationFolderId: 'drive-a', file })
    );
  });

  it('continues other files when one parent folder cannot be created', async () => {
    testClient = client();
    vi.mocked(teamApi.ensureUploadFolder).mockImplementation(async (_teamId, request) => {
      if (request.name === 'bad') throw new Error('PERMISSION_DENIED');
      return {
        folderId: 'good-folder',
        materialId: 'good-folder',
        name: request.name,
        created: true
      };
    });
    render(shell(null));
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const bad = new File(['a'], 'a.txt');
    const good = new File(['b'], 'b.txt');
    Object.defineProperty(bad, 'webkitRelativePath', { value: 'bad/a.txt' });
    Object.defineProperty(good, 'webkitRelativePath', { value: 'good/b.txt' });
    fireEvent.change(input, { target: { files: [bad, good] } });
    await waitFor(() =>
      expect(uploadTeamFile).toHaveBeenCalledWith(
        expect.objectContaining({ file: good, destinationFolderId: 'good-folder' })
      )
    );
    expect(uploadTeamFile).toHaveBeenCalledTimes(1);
    expect(vi.mocked(uploadTeamFile).mock.calls[0]?.[0].file).toBe(good);
  });

  it.each([
    ['Keep both', 'Clips (2)'],
    ['Merge', 'Clips']
  ])(
    'asks once about a dropped folder whose name is taken: %s (owner, 2026-12-04)',
    async (answer, made) => {
      const existing = {
        id: 'existing-folder',
        teamId: team.id,
        name: 'Clips',
        category: 'other',
        mimeType: 'application/vnd.google-apps.folder',
        fileExtension: null,
        sizeBytes: null,
        kind: 'folder',
        driveFileId: 'drive-clips',
        parentFolderId: null,
        modifiedAt: null,
        driveVersion: '1',
        previewState: 'none',
        thumbnailReady: false
      } as unknown as TeamMaterialRow;
      testClient = client([existing]);
      render(shell(null, true));
      await screen.findAllByText('Clips');
      const clip = new File(['video'], 'a.txt', { type: 'text/plain' });
      const folder = {
        name: 'Clips',
        isFile: false,
        isDirectory: true,
        createReader: () => {
          let read = false;
          return {
            readEntries: (success: (entries: unknown[]) => void) => {
              success(
                read
                  ? []
                  : [
                      {
                        name: clip.name,
                        isFile: true,
                        isDirectory: false,
                        file: (done: (value: File) => void) => done(clip)
                      }
                    ]
              );
              read = true;
            }
          };
        }
      };
      fireEvent.drop(document.querySelector('.team-explorer-dropzone')!, {
        dataTransfer: { types: ['Files'], items: [{ webkitGetAsEntry: () => folder }], files: [] }
      });
      expect(await screen.findByText('A folder named “Clips” is already here')).toBeTruthy();
      expect(teamApi.ensureUploadFolder).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: answer }));
      await waitFor(() =>
        expect(teamApi.ensureUploadFolder).toHaveBeenCalledWith(
          team.id,
          expect.objectContaining({ name: made, parentMaterialId: null })
        )
      );
    }
  );

  it('requires an explicit conflict choice before uploading a same-name file', async () => {
    const existing: TeamMaterialRow = {
      id: 'existing',
      teamId: team.id,
      name: 'same.txt',
      category: 'other',
      mimeType: 'text/plain',
      fileExtension: 'txt',
      sizeBytes: 1,
      kind: 'document',
      driveFileId: 'drive-existing',
      parentFolderId: null,
      modifiedAt: null,
      driveVersion: '1',
      previewState: 'pending',
      thumbnailReady: false
    };
    testClient = client([existing]);
    render(shell(null));
    await screen.findByText('same.txt');
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [new File(['new'], 'same.txt')] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Skip this one' }));
    expect(uploadTeamFile).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { files: [new File(['newer'], 'same.txt')] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Keep both' }));
    await waitFor(() => expect(uploadTeamFile).toHaveBeenCalledTimes(1));
  });
});

describe('who may sync, and where the space scan shows (028)', () => {
  it('the sync button is shown only to owner and admin', async () => {
    testClient = client();
    testClient.resyncDrive = vi.fn();
    testClient.getFolderSyncStatus = vi.fn();
    // An editor with every admin permission still does not get the button: the RPC checks the role.
    const member = makeTeam({ permissions: DEFAULT_ROLE_PERMISSIONS.admin, role: 'editor' });
    localStorage.setItem('wishly.active-team.v1', member.id);
    render(
      <ToastProvider>
        <TeamProvider realtime={false} initialTeams={[member]}>
          <ExplorerShell
            teamId={member.id}
            client={testClient}
            query={{ ...emptyTeamRouteQuery(), folderId: null, view: 'list' }}
            onQueryChange={vi.fn()}
            onFolderChange={vi.fn()}
            onSearched={vi.fn()}
            onPreview={vi.fn()}
          />
        </TeamProvider>
      </ToastProvider>
    );
    expect(await screen.findByRole('button', { name: 'Upload' })).toBeTruthy();
    // 090: sync was the only thing «…» could hold at the root; without the role there is no «…».
    expect(await screen.findByRole('button', { name: 'Trash' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Sync/ })).toBeNull();
  });

  it('a running space scan is visible inside a child folder and blocks a second request', async () => {
    testClient = client();
    testClient.resyncFolder = vi.fn();
    testClient.resyncDrive = vi.fn();
    testClient.getFolderSyncStatus = vi
      .fn()
      .mockResolvedValue(syncStatus('job-root', 'running', '__root__'));
    localStorage.setItem(`soty:folder-resync:${team.id}:__root__`, 'job-root');
    render(shell('drive-a'));
    await waitFor(() => expect(testClient.getFolderSyncStatus).toHaveBeenCalled());
    expect((await moreItem(/^Syncing with Drive…/)).getAttribute('aria-disabled')).toBe('true');
    expect(testClient.getFolderSyncStatus).toHaveBeenCalledWith(
      team.id,
      'job-root',
      expect.anything()
    );
    expect(testClient.resyncFolder).not.toHaveBeenCalled();
    expect(testClient.resyncDrive).not.toHaveBeenCalled();
  });
});
