// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import type { FolderPage, TeamMaterialRow } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import {
  ExplorerShell,
  type ExplorerShellClient
} from '../apps/web/src/team/explorer/ExplorerShell';
import {
  registerExplorerCommands,
  runExplorerCommand
} from '../apps/web/src/team/explorer/explorerCommands';
import { emptyTeamRouteQuery } from '../apps/web/src/team/routes';
import { clearThumbnailSessions } from '../apps/web/src/team/explorer/useThumbnailSession';
import { makeTeam } from './team-space-fixtures';

// The empty place's menu is its own chunk; here the chunk takes a moment to arrive, as it does on
// a cold start, so the test can tell "opened at once" from "opened when it came".
const chunk = vi.hoisted(() => ({ arrive: null as null | (() => void) }));
vi.mock('../apps/web/src/team/explorer/ExplorerBackgroundMenu', async importOriginal => {
  const real =
    await importOriginal<typeof import('../apps/web/src/team/explorer/ExplorerBackgroundMenu')>();
  await new Promise<void>(resolve => {
    chunk.arrive = resolve;
  });
  return real;
});

afterEach(() => {
  cleanup();
  clearThumbnailSessions();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('the explorer commands for the palette (090)', () => {
  it('answers false when no explorer is mounted', () => {
    expect(runExplorerCommand('upload')).toBe(false);
    expect(runExplorerCommand('new-folder')).toBe(false);
  });

  it('runs the handler in the same tick and returns what it answered', () => {
    const calls: string[] = [];
    const off = registerExplorerCommands(command => {
      calls.push(command);
      return command === 'upload';
    });
    expect(runExplorerCommand('upload')).toBe(true);
    // The handler has already run: the file picker may only open inside the caller's gesture.
    expect(calls).toEqual(['upload']);
    expect(runExplorerCommand('new-folder')).toBe(false);
    expect(calls).toEqual(['upload', 'new-folder']);
    off();
    expect(runExplorerCommand('upload')).toBe(false);
  });

  it('keeps a newer handler when an older one unregisters late', () => {
    const first = vi.fn(() => true);
    const second = vi.fn(() => true);
    const offFirst = registerExplorerCommands(first);
    const offSecond = registerExplorerCommands(second);
    offFirst();
    expect(runExplorerCommand('upload')).toBe(true);
    expect(second).toHaveBeenCalledTimes(1);
    offSecond();
  });
});

function file(): TeamMaterialRow {
  return {
    id: 'id-1',
    teamId: '20000000-0000-4000-8000-000000000001',
    name: 'clip-1.mp4',
    category: 'video',
    mimeType: 'video/mp4',
    fileExtension: 'mp4',
    sizeBytes: 1_000,
    kind: 'video',
    driveFileId: 'drive-1',
    parentFolderId: 'root',
    modifiedAt: null,
    driveVersion: '1',
    previewState: 'pending',
    thumbnailReady: false
  };
}

function client(): ExplorerShellClient {
  return {
    listFolderTree: vi.fn().mockResolvedValue([]),
    listFolderPage: vi.fn(async (): Promise<FolderPage> => ({
      rows: [file()],
      total: 1,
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

function renderShell(
  role: 'admin' | 'viewer',
  query: Partial<ReturnType<typeof emptyTeamRouteQuery>> = {}
) {
  const team = makeTeam({ permissions: DEFAULT_ROLE_PERMISSIONS[role], role });
  localStorage.setItem('wishly.active-team.v1', team.id);
  render(
    <ToastProvider>
      <TeamProvider realtime={false} initialTeams={[team]}>
        <ExplorerShell
          teamId={team.id}
          client={client()}
          query={{ ...emptyTeamRouteQuery(), view: 'list', ...query }}
          onQueryChange={vi.fn()}
          onFolderChange={vi.fn()}
          onSearched={vi.fn()}
          onPreview={vi.fn()}
        />
      </TeamProvider>
    </ToastProvider>
  );
}

describe('the toolbar handler of the explorer commands', () => {
  it('takes "new folder" where the reader may upload, and refuses without the right', async () => {
    renderShell('admin');
    await screen.findByText('clip-1.mp4');
    // Taken: the toolbar's own "New folder" opens its dialog from the command.
    expect(runExplorerCommand('new-folder')).toBe(true);
    await screen.findByRole('dialog');
    cleanup();
    expect(runExplorerCommand('new-folder')).toBe(false);

    renderShell('viewer');
    await screen.findByText('clip-1.mp4');
    expect(runExplorerCommand('upload')).toBe(false);
    expect(runExplorerCommand('new-folder')).toBe(false);
  });

  it('refuses while the trash is open', async () => {
    renderShell('admin', { trash: true });
    await waitFor(() => expect(document.querySelector('.team-explorer')).not.toBeNull());
    expect(runExplorerCommand('upload')).toBe(false);
    expect(runExplorerCommand('new-folder')).toBe(false);
  });
});

describe('the first right-click on the empty place', () => {
  it('opens the menu when its chunk arrives, at the point that was clicked', async () => {
    renderShell('admin');
    await screen.findByText('clip-1.mp4');
    const zone = document.querySelector<HTMLElement>('.team-explorer-content-keys')!;
    const click = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 410,
      clientY: 333
    });
    zone.dispatchEvent(click);
    // Taken at once — the browser's own menu must not flash up while the chunk is on its way.
    expect(click.defaultPrevented).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
    await waitFor(() => expect(chunk.arrive).not.toBeNull());
    chunk.arrive!();
    expect(await screen.findByRole('menu')).toBeTruthy();
    const point = [...document.querySelectorAll('[data-layer-host] > *')].find(
      element => element.tagName === 'SPAN' && element.getAttribute('aria-hidden') === 'true'
    ) as HTMLElement | undefined;
    expect(point?.style.left).toBe(`${410 + window.scrollX}px`);
    expect(point?.style.top).toBe(`${333 + window.scrollY}px`);
    fireEvent.keyDown(document.body, { key: 'Escape' });
  });
});
