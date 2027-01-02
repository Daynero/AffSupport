// @vitest-environment jsdom

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FolderPage, TeamFolderNode } from '@video-compressor/shared';
import { AGENT_TOOL_CONTRACTS, DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import {
  ExplorerShell,
  type ExplorerShellClient
} from '../apps/web/src/team/explorer/ExplorerShell';
import { WorkspaceOperationsProvider } from '../apps/web/src/team/explorer/WorkspaceOperationsProvider';
import {
  MemoryWorkspaceJournalStorage,
  WorkspaceOperationJournal
} from '../apps/web/src/team/explorer/workspaceOperationJournal';
import { emptyTeamRouteQuery } from '../apps/web/src/team/routes';
import { SETTLE_MS, tallyOf } from '../apps/web/src/team/explorer/uploadBatch';
import {
  batchSummary,
  withMissing,
  withUnread
} from '../apps/web/src/team/explorer/pendingUploadState';
import { translate } from '../apps/web/src/i18n';
import { MATERIAL_ACTION_SURFACES } from '../apps/web/src/team/materials/materialActionAnalytics';
import { uploadTeamFile } from '../apps/web/src/team/catalog/material-actions-client';
import { teamApi, TeamApiError } from '../apps/web/src/api/team';
import { rememberSpaceBackend } from '../apps/web/src/api/space-storage';
import { teamPoolApi } from '../apps/web/src/api/team-pool';
import { teamErrorMessageFor } from '../apps/web/src/team/errors';
import { AgentContextOverride } from '../apps/web/src/AgentContext';
import { calmShare, shareView } from './fixtures/team-share';
import { fakeAgentValue } from './support/fake-agent';
import { makeTeam } from './team-space-fixtures';

/*
 * Uploads in the open folder (090, FR-024): placeholders stand from the drop, the batch ends in
 * one line with a number, and passing a name over in a conflict is never an error.
 */

vi.mock('../apps/web/src/team/catalog/material-actions-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../apps/web/src/team/catalog/material-actions-client')>();
  return {
    ...actual,
    uploadTeamFile: vi.fn(async (input: { file: File }) => ({
      state: 'succeeded',
      materialId: `material-${input.file.name}`
    }))
  };
});
vi.mock('../apps/web/src/api/team', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/api/team')>();
  return {
    ...actual,
    teamApi: {
      ...actual.teamApi,
      startProcess: vi.fn(async () => ({
        operationId: 'trim-operation',
        sourceGrant: { s: 1 },
        finalizeGrant: { f: 1 }
      })),
      cancelOperation: vi.fn(async () => undefined)
    }
  };
});
vi.mock('../apps/web/src/api/client', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/api/client')>();
  return {
    ...actual,
    trimVideoForUpload: vi.fn(
      async (file: File) => new File(['trimmed'], file.name, { type: 'video/mp4' })
    )
  };
});

const team = makeTeam({ permissions: DEFAULT_ROLE_PERMISSIONS.admin, role: 'admin' });
const folders: TeamFolderNode[] = [
  {
    id: 'drive-a',
    driveFileId: 'drive-a',
    parentFolderId: null,
    selectionId: null,
    name: 'Creatives',
    indexedAt: '2026-09-25T00:00:00Z',
    childFolderCount: 0,
    childFileCount: 0,
    thumbnailReadyCount: 0
  }
];

function client(): ExplorerShellClient {
  return {
    listFolderTree: vi.fn().mockResolvedValue(folders),
    listFolderPage: vi.fn(async (): Promise<FolderPage> => ({ rows: [], total: 0, next: null })),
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

function shell(agentReady = true, operations = false, journal?: WorkspaceOperationJournal) {
  const explorer = (
    <ExplorerShell
      teamId={team.id}
      client={client()}
      query={{ ...emptyTeamRouteQuery(), folderId: 'drive-a', view: 'list' }}
      onQueryChange={vi.fn()}
      onFolderChange={vi.fn()}
      onSearched={vi.fn()}
      onPreview={vi.fn()}
    />
  );
  return (
    <AgentContextOverride
      value={fakeAgentValue(
        agentReady
          ? { toolContracts: AGENT_TOOL_CONTRACTS }
          : {
              connection: 'not_installed_or_not_running',
              connectedOnce: false,
              teamWorkspaceAvailable: false,
              teamWorkspaceAvailability: 'disconnected'
            }
      )}
    >
      <ToastProvider>
        <TeamProvider realtime={false} initialTeams={[team]}>
          {operations ? (
            <WorkspaceOperationsProvider teamId={team.id} journal={journal}>
              {explorer}
            </WorkspaceOperationsProvider>
          ) : (
            explorer
          )}
        </TeamProvider>
      </ToastProvider>
    </AgentContextOverride>
  );
}

const picture = () => new File(['png'], 'cover.png', { type: 'image/png' });

async function drop(...files: File[]) {
  await waitFor(() => expect(document.querySelector('.team-explorer-dropzone')).toBeTruthy());
  fireEvent.drop(document.querySelector('.team-explorer-dropzone')!, {
    dataTransfer: {
      types: ['Files'],
      files,
      items: files.map(file => ({
        kind: 'file',
        webkitGetAsEntry: () => null,
        getAsFile: () => file
      }))
    }
  });
}

beforeEach(() => localStorage.setItem('wishly.active-team.v1', team.id));
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

const en = (key: Parameters<typeof translate>[1], values?: Record<string, string | number>) =>
  translate('en', key, values);
const summary = (tally: { total: number; uploaded: number; skipped: number; failed: number }) =>
  batchSummary(tally, { name: 'cover.png', reason: 'Because.' }, 'en', en);

describe('files this computer would not give', () => {
  const unread = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ code: 'UNREADABLE', relativePath: `a/${i}.png` }));
  const line = summary({ total: 117, uploaded: 117, skipped: 0, failed: 0 });

  it('are named instead of a green "uploaded", and the line stays', () => {
    expect(withUnread(line, unread(1), en)).toEqual({
      tone: 'warning',
      sticky: true,
      text: `${line.text}. Could not be read: a/0.png.`
    });
    expect(withUnread(line, unread(5), en).text).toContain('a/0.png, a/1.png, a/2.png, +2');
  });

  it('change nothing when everything was read', () => {
    expect(withUnread(line, [], en)).toBe(line);
  });

  it('are told of when a folder with one of them is dropped', async () => {
    vi.mocked(uploadTeamFile).mockResolvedValue({ state: 'succeeded', materialId: 'm1' } as never);
    // As in a space, where a drop is read entry by entry.
    render(shell(true, true));
    await waitFor(() => expect(document.querySelector('.team-explorer-dropzone')).toBeTruthy());
    const good = { name: 'cover.png', isFile: true, isDirectory: false };
    const entry = (name: string, file: (ok: (f: File) => void, no: () => void) => void) => ({
      kind: 'file',
      getAsFile: () => null,
      webkitGetAsEntry: () => ({ ...good, name, file })
    });
    fireEvent.drop(document.querySelector('.team-explorer-dropzone')!, {
      dataTransfer: {
        types: ['Files'],
        files: [],
        items: [entry('cover.png', ok => ok(picture())), entry('gone.png', (_, no) => no())]
      }
    });
    expect(await screen.findByText(/Could not be read: gone\.png/u)).toBeTruthy();
  });
});

describe('placeholders', () => {
  it('stand in the folder before the server answers, then give way without a second copy', async () => {
    let finish!: () => void;
    vi.mocked(uploadTeamFile).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = () => resolve({ state: 'succeeded', materialId: 'm1' } as never);
        })
    );
    render(shell());
    await drop(picture());
    const row = await waitFor(() => {
      const found = document.querySelector('.team-explorer-pending-row');
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(row.textContent).toContain('cover.png');
    expect(row.textContent).toContain('Uploading');
    // A folder with files coming is not "empty".
    expect(screen.queryByText('This folder is empty.')).toBeNull();
    // The placeholder waits its settle delay for the real row; the clock is moved, not waited for.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      finish();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SETTLE_MS);
      });
      await waitFor(() => expect(document.querySelector('.team-explorer-pending-row')).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the batch summary', () => {
  it('one toast for three files, with the number', async () => {
    render(shell());
    await drop(
      picture(),
      new File(['a'], 'a.png', { type: 'image/png' }),
      new File(['b'], 'b.png', { type: 'image/png' })
    );
    expect(await screen.findByText('Uploaded 3 files')).toBeTruthy();
    expect(screen.queryByText('cover.png uploaded')).toBeNull();
    expect(uploadTeamFile).toHaveBeenCalledTimes(3);
  });

  describe('of files that do not fit', () => {
    const noRoom = () =>
      new TeamApiError('STORAGE_QUOTA_EXCEEDED', false, {
        needBytes: '14000000000',
        freeBytes: '2000000000'
      });
    const heavy = (name: string) => {
      const file = new File(['x'], name, { type: 'image/png' });
      Object.defineProperty(file, 'size', { value: 7_000_000_000 });
      return file;
    };
    // Said in full, so no case leaves the next one its refusal.
    afterEach(() => {
      vi.mocked(uploadTeamFile).mockReset();
      vi.restoreAllMocks();
    });

    it('counts them together against the share, and one press asks for the shortage', async () => {
      vi.mocked(uploadTeamFile).mockRejectedValue(noRoom());
      // 58 of 60 GB: 2 left.
      vi.spyOn(teamPoolApi, 'read').mockResolvedValue(
        shareView(calmShare({ used: [58, 0, 0, 0, 0, 0] }))
      );
      const ask = vi.spyOn(teamPoolApi, 'ask').mockResolvedValue(shareView(calmShare()));
      render(shell());
      await drop(heavy('a.png'), heavy('b.png'));
      expect(
        await screen.findByText(/Doesn’t fit your share\. Needs 14 GB, 2 GB left\./u)
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Ask for 20 GB more' }));
      expect(await screen.findByText('Asked for 20 GB')).toBeTruthy();
      expect(ask).toHaveBeenCalledWith(team.id, 'storage', 20);
    });

    it('in a space without a pool says what it always said', async () => {
      vi.mocked(uploadTeamFile).mockRejectedValue(noRoom());
      vi.spyOn(teamPoolApi, 'read').mockResolvedValue({ pool: false });
      render(shell());
      await drop(heavy('a.png'));
      const words = teamErrorMessageFor(noRoom(), en as never);
      expect(await screen.findByText(new RegExp(words.slice(0, 20), 'u'))).toBeTruthy();
      expect(screen.queryByText(/share/iu)).toBeNull();
      expect(screen.queryByRole('button', { name: /Ask for/u })).toBeNull();
    });
  });

  it('names a single file, counts several, and tells a partial success as "2 of 3"', () => {
    expect(summary({ total: 1, uploaded: 1, skipped: 0, failed: 0 }).text).toBe(
      'cover.png uploaded'
    );
    expect(summary({ total: 3, uploaded: 3, skipped: 0, failed: 0 }).text).toBe('Uploaded 3 files');
    expect(summary({ total: 3, uploaded: 2, skipped: 0, failed: 1 })).toEqual({
      tone: 'warning',
      text: 'Uploaded 2 of 3'
    });
  });

  it('counts a name passed over apart and never makes it an error', () => {
    const skipped = summary({ total: 3, uploaded: 2, skipped: 1, failed: 0 });
    expect(skipped).toEqual({ tone: 'info', text: 'Uploaded 2, skipped 1' });
    expect(summary({ total: 1, uploaded: 0, skipped: 1, failed: 0 }).tone).toBe('info');
    expect(summary({ total: 2, uploaded: 0, skipped: 2, failed: 0 }).tone).not.toBe('error');
  });
});

describe('a batch the connection broke', () => {
  const files = Array.from({ length: 10 }, (_, i) => new File([`${i}`], `clip ${i}.png`));
  const sent = () => vi.mocked(uploadTeamFile).mock.calls.map(([input]) => input.file.name);
  const ok = (input: { file: { name: string } }) =>
    ({ state: 'succeeded', materialId: `m-${input.file.name}` }) as never;
  const journal = () =>
    new WorkspaceOperationJournal({
      actorId: 'actor',
      storage: new MemoryWorkspaceJournalStorage()
    });
  afterEach(() => {
    vi.mocked(uploadTeamFile).mockReset();
    rememberSpaceBackend(team.id, 'drive');
  });

  it('names what did not go up, and one press sends only that', async () => {
    const lost = new Set(['clip 4.png', 'clip 7.png']);
    vi.mocked(uploadTeamFile).mockImplementation(async input => {
      if (lost.has(input.file.name)) throw new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true);
      return ok(input);
    });
    render(shell(true, true, journal()));
    await drop(...files);
    expect(
      await screen.findByText('Uploaded 8 of 10. Not uploaded: clip 4.png, clip 7.png')
    ).toBeTruthy();
    vi.mocked(uploadTeamFile).mockClear();
    lost.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Repeat' }));
    expect(await screen.findByText('Uploaded 2 files')).toBeTruthy();
    expect(sent().sort()).toEqual(['clip 4.png', 'clip 7.png']);
  });

  it('counts the files of a folder that could not be made, when «Retry» brings them', async () => {
    vi.mocked(uploadTeamFile).mockImplementation(async input => ok(input));
    const folder = vi
      .spyOn(teamApi, 'ensureUploadFolder')
      .mockRejectedValueOnce(new TeamApiError('TEAM_CONFLICT', false))
      .mockResolvedValue({
        folderId: 'made',
        materialId: 'made',
        name: 'pack',
        created: true
      } as never);
    const leaf = (file: File) => ({
      name: file.name,
      isFile: true,
      isDirectory: false,
      file: (give: (value: File) => void) => give(file)
    });
    const pack = () => {
      const batches = [files.slice(1, 3).map(leaf), []];
      return {
        name: 'pack',
        isFile: false,
        isDirectory: true,
        createReader: () => ({
          readEntries: (give: (entries: unknown[]) => void) => give(batches.shift() ?? [])
        })
      };
    };
    render(shell(true, true, journal()));
    await waitFor(() => expect(document.querySelector('.team-explorer-dropzone')).toBeTruthy());
    fireEvent.drop(document.querySelector('.team-explorer-dropzone')!, {
      dataTransfer: {
        types: ['Files'],
        files: [],
        items: [leaf(files[0]!), pack()].map(entry => ({
          kind: 'file',
          getAsFile: () => null,
          webkitGetAsEntry: () => entry
        }))
      }
    });
    expect(
      await screen.findByText('Uploaded 1 of 3. Not uploaded: clip 1.png, clip 2.png')
    ).toBeTruthy();
    vi.mocked(uploadTeamFile).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Repeat' }));
    expect(await screen.findByText('Uploaded 2 files')).toBeTruthy();
    expect(sent().sort()).toEqual(['clip 1.png', 'clip 2.png']);
    folder.mockRestore();
  });

  it('does not send the rest to wait once the server is known to be gone', async () => {
    rememberSpaceBackend(team.id, 'r2');
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.mocked(uploadTeamFile).mockImplementation(async () => {
      now += 40_000;
      throw new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true);
    });
    render(shell(true, true));
    await drop(...files);
    expect(await screen.findByText(/Not uploaded: clip 0\.png, .+, \+7/u)).toBeTruthy();
    // The three that were already on their way, and no more.
    expect(sent().length).toBeLessThanOrEqual(3);
    clock.mockRestore();
  });

  it('counts exact copies apart, so nobody looks for them', async () => {
    rememberSpaceBackend(team.id, 'r2');
    vi.mocked(uploadTeamFile).mockImplementation(async input => {
      const number = Number(/\d+/u.exec(input.file.name)![0]);
      return {
        state: 'succeeded',
        materialId: `m-${number % 6}`,
        reused: number >= 6
      } as never;
    });
    render(shell(true, true));
    await drop(...files);
    expect(
      await screen.findByText('Uploaded 6 files. Identical files already here: 4')
    ).toBeTruthy();
  });

  it('a file made from content another folder has is a new file, not a copy', () => {
    const item = { relativePath: 'a.png', state: 'succeeded' as const, errorCode: null };
    const made = { ...item, reused: true, resultMaterialId: 'new' };
    expect(tallyOf([made], 0, new Set()).same).toBe(0);
    expect(tallyOf([made], 0, new Set(['new'])).same).toBe(1);
  });

  it('only copies, one copy, and copies beside a failure', () => {
    const all = { total: 3, uploaded: 3, skipped: 0, failed: 0, same: 3 };
    expect(summary(all as never).text).toBe('Identical files already here: 3');
    expect(summary({ total: 1, uploaded: 1, skipped: 0, failed: 0, same: 1 } as never).tone).toBe(
      'info'
    );
    const line = summary({ total: 4, uploaded: 3, skipped: 0, failed: 1, same: 3 } as never);
    expect(withMissing(line, ['a.png'], vi.fn(), en)).toMatchObject({
      tone: 'warning',
      sticky: true,
      text: 'Identical files already here: 3. Not uploaded: a.png'
    });
  });
});

describe('the toolbar surface', () => {
  it('is in the closed set of surfaces', () => {
    expect(MATERIAL_ACTION_SURFACES).toContain('toolbar');
  });
});
