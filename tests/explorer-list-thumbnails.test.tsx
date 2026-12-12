// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FolderPage, TeamMaterialRow, ThumbnailSession } from '@video-compressor/shared';
import { ExplorerProvider, useExplorer } from '../apps/web/src/team/explorer/ExplorerProvider';
import { ContentList } from '../apps/web/src/team/explorer/ContentList';
import { useFolderPage } from '../apps/web/src/team/explorer/useFolderPage';
import {
  clearThumbnailSessions,
  type ThumbnailSessionClient
} from '../apps/web/src/team/explorer/useThumbnailSession';
import { forgetBrokenPictures } from '../apps/web/src/team/explorer/brokenPictures';
import { clearTileHoverFrames } from '../apps/web/src/team/explorer/TileHoverFrames';
import { clearSpaceStorageCaches, rememberSpaceBackend } from '../apps/web/src/api/space-storage';

/**
 * The list's name column introduces a file with the tile's own picture, small: an image's, a
 * video's poster and — in an R2 space — its frames under the pointer. Where there is no picture
 * the kind icon stays, and nothing is asked for a row that has not come near the screen.
 */

const TEAM = 'team-1';
const SESSION: ThumbnailSession = {
  token: 'session-token',
  expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  teamId: TEAM,
  endpoint: 'https://p.supabase.co/functions/v1/drive-transfer/thumbnail'
};

function row(id: string, overrides: Partial<TeamMaterialRow> = {}): TeamMaterialRow {
  return {
    id,
    teamId: TEAM,
    name: `${id}.mp4`,
    category: 'video',
    mimeType: 'video/mp4',
    fileExtension: 'mp4',
    sizeBytes: 2048,
    kind: 'video',
    driveFileId: `drive-${id}`,
    parentFolderId: 'root',
    modifiedAt: null,
    driveVersion: '1',
    previewState: 'ready',
    thumbnailReady: true,
    ...overrides
  };
}

type Client = ThumbnailSessionClient & {
  listFolderPage: () => Promise<FolderPage>;
};

function makeClient(rows: TeamMaterialRow[], withSprite = false): Client {
  return {
    listFolderPage: vi.fn(async () => ({ rows, total: rows.length, next: null })),
    mintThumbnailSession: vi.fn().mockResolvedValue(SESSION),
    thumbnailUrl: (session, materialId) => `${session.endpoint}?material=${materialId}`,
    ...(withSprite
      ? { spriteUrl: (_s: ThumbnailSession, id: string) => `https://f/${id}/sprite` }
      : {})
  };
}

function List({ client, pictures = true }: { client: Client; pictures?: boolean }) {
  const { currentFolderId } = useExplorer();
  const page = useFolderPage({ teamId: TEAM, client, parentFolderId: currentFolderId });
  return <ContentList page={page} client={pictures ? client : undefined} />;
}

function renderList(client: Client, pictures = true) {
  return render(
    <ExplorerProvider teamId={TEAM} client={{ listFolderTree: vi.fn().mockResolvedValue([]) }}>
      <List client={client} pictures={pictures} />
    </ExplorerProvider>
  );
}

beforeEach(() => {
  forgetBrokenPictures();
  clearTileHoverFrames();
});
afterEach(() => {
  cleanup();
  clearThumbnailSessions();
  clearSpaceStorageCaches();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ContentList pictures', () => {
  it('shows the picture of an image and a video instead of a bare icon, and keeps icons elsewhere', async () => {
    const client = makeClient([
      row('clip'),
      row('still', { kind: 'image', mimeType: 'image/png', name: 'still.png' }),
      row('folder', { kind: 'folder', name: 'Folder', thumbnailReady: false }),
      row('doc', { kind: 'document', name: 'Brief', thumbnailReady: false })
    ]);
    const { container } = renderList(client);
    await waitFor(() =>
      expect(container.querySelectorAll('.team-explorer-row-thumb img')).toHaveLength(2)
    );
    const sources = [...container.querySelectorAll('.team-explorer-row-thumb img')].map(
      image => image.getAttribute('src') ?? ''
    );
    expect(sources.some(src => src.endsWith('material=clip'))).toBe(true);
    expect(sources.some(src => src.endsWith('material=still'))).toBe(true);
    // The folder and the document keep their icon, centred in the picture's slot so the names
    // stay in one column; neither is given a picture.
    for (const id of ['folder', 'doc']) {
      const slot = container.querySelector(`[data-material-id="${id}"] .team-explorer-row-thumb`)!;
      expect(slot.classList.contains('is-icon')).toBe(true);
      expect(slot.querySelector('.team-kind-icon')).not.toBeNull();
      expect(slot.querySelector('img')).toBeNull();
    }
    // One session for the whole list.
    expect(client.mintThumbnailSession).toHaveBeenCalledTimes(1);
  });

  it('keeps the icon for a video with no picture yet, and when the list is given no client', async () => {
    const client = makeClient([row('clip', { thumbnailReady: false, previewState: 'pending' })]);
    const { container, unmount } = renderList(client);
    await waitFor(() => expect(container.querySelector('.team-explorer-row')).not.toBeNull());
    expect(container.querySelector('.team-explorer-row-thumb')).toBeNull();
    expect(container.querySelector('.team-explorer-row .team-kind-icon')).not.toBeNull();
    expect(client.mintThumbnailSession).not.toHaveBeenCalled();
    unmount();

    const ready = makeClient([row('clip')]);
    const bare = renderList(ready, false);
    await waitFor(() => expect(bare.container.querySelector('.team-explorer-row')).not.toBeNull());
    expect(bare.container.querySelector('.team-explorer-row-thumb')).toBeNull();
    expect(bare.container.querySelector('.team-explorer-row .team-kind-icon')).not.toBeNull();
    expect(ready.mintThumbnailSession).not.toHaveBeenCalled();
  });

  it('puts the icon back when the picture is refused', async () => {
    const client = makeClient([row('clip')]);
    const { container } = renderList(client);
    const image = await waitFor(() => {
      const found = container.querySelector('.team-explorer-row-thumb img');
      expect(found).not.toBeNull();
      return found!;
    });
    fireEvent.error(image);
    await waitFor(() => expect(container.querySelector('.team-explorer-row-thumb img')).toBeNull());
    expect(container.querySelector('.team-explorer-row-thumb .team-kind-icon')).not.toBeNull();
  });

  it('asks for a picture only once its row has come near the screen', async () => {
    const watched: Array<{ node: Element; fire: () => void }> = [];
    class Observer {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(node: Element) {
        watched.push({
          node,
          fire: () =>
            this.callback(
              [{ isIntersecting: true, target: node } as IntersectionObserverEntry],
              this as never
            )
        });
      }
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal('IntersectionObserver', Observer);
    const client = makeClient([row('near'), row('far')]);
    const { container } = renderList(client);
    await waitFor(() =>
      expect(container.querySelectorAll('.team-explorer-row-thumb')).toHaveLength(2)
    );
    expect(container.querySelectorAll('.team-explorer-row-thumb img')).toHaveLength(0);

    const near = watched.find(entry => entry.node.closest('[data-material-id="near"]'))!;
    act(() => near.fire());
    await waitFor(() =>
      expect(container.querySelectorAll('.team-explorer-row-thumb img')).toHaveLength(1)
    );
    expect(
      container.querySelector('[data-material-id="far"] .team-explorer-row-thumb img')
    ).toBeNull();
  });

  it("lays the tile's hover frames over an R2 video, and gives a Drive video the poster only", async () => {
    rememberSpaceBackend(TEAM, 'r2');
    const r2 = renderList(makeClient([row('clip')], true));
    await waitFor(() =>
      expect(
        r2.container.querySelector('.team-explorer-row-thumb .team-explorer-tile-frames')
      ).not.toBeNull()
    );
    r2.unmount();
    clearThumbnailSessions();

    rememberSpaceBackend(TEAM, 'drive');
    const drive = renderList(makeClient([row('clip')], true));
    await waitFor(() =>
      expect(drive.container.querySelector('.team-explorer-row-thumb img')).not.toBeNull()
    );
    expect(drive.container.querySelector('.team-explorer-tile-frames')).toBeNull();
  });
});
