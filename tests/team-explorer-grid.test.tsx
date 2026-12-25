// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FolderPage, TeamMaterialRow, ThumbnailSession } from '@video-compressor/shared';
import { ExplorerProvider } from '../apps/web/src/team/explorer/ExplorerProvider';
import { ContentGrid, type ContentGridClient } from '../apps/web/src/team/explorer/ContentGrid';
import { useFolderPage } from '../apps/web/src/team/explorer/useFolderPage';
import { useExplorer } from '../apps/web/src/team/explorer/ExplorerProvider';
import { clearThumbnailSessions } from '../apps/web/src/team/explorer/useThumbnailSession';

/**
 * Feature 011 (T041): tiles show the prepared thumbnail through the team's
 * one session, the landing render's first segment, or the kind and its
 * reason — and the session is minted once for the whole grid.
 */

afterEach(() => {
  cleanup();
  clearThumbnailSessions();
  vi.restoreAllMocks();
});

const TEAM = 'team-1';
const SESSION: ThumbnailSession = {
  token: 'session-token',
  expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  teamId: TEAM,
  endpoint: 'https://p.supabase.co/functions/v1/drive-transfer/thumbnail'
};

function row(index: number, overrides: Partial<TeamMaterialRow> = {}): TeamMaterialRow {
  return {
    id: `id-${index}`,
    teamId: TEAM,
    name: `file-${index}.png`,
    category: 'image',
    mimeType: 'image/png',
    fileExtension: 'png',
    sizeBytes: 2048,
    kind: 'image',
    driveFileId: `drive-${index}`,
    parentFolderId: 'root',
    modifiedAt: null,
    driveVersion: '1',
    previewState: 'ready',
    thumbnailReady: true,
    ...overrides
  };
}

function makeClient(
  rows: TeamMaterialRow[],
  overrides: Partial<ContentGridClient> = {}
): ContentGridClient {
  return {
    listFolderPage: vi.fn(async (): Promise<FolderPage> => ({
      rows,
      total: rows.length,
      next: null
    })),
    mintThumbnailSession: vi.fn().mockResolvedValue(SESSION),
    thumbnailUrl: (session, materialId) =>
      `${session.endpoint}?material=${materialId}&session=${session.token}`,
    listLandingRenders: vi.fn().mockResolvedValue([]),
    landingRenderImageUrl: artifact => `https://render/${artifact.materialId}/0`,
    ...overrides
  };
}

/**
 * The shell holds the folder's page and hands it to whichever view is showing;
 * these components no longer fetch their own. This stands in for the shell.
 */
function Grid({ client, canTag }: { client: ContentGridClient; canTag?: boolean }) {
  const { currentFolderId } = useExplorer();
  const page = useFolderPage({ teamId: TEAM, client, parentFolderId: currentFolderId });
  return <ContentGrid client={client} page={page} canTag={canTag} />;
}

function renderGrid(client: ContentGridClient, canTag?: boolean) {
  return render(
    <ExplorerProvider teamId={TEAM} client={{ listFolderTree: vi.fn().mockResolvedValue([]) }}>
      <Grid client={client} canTag={canTag} />
    </ExplorerProvider>
  );
}

describe('tags on a tile', () => {
  it('offers a way to put one on an untagged file, and none to a reader', async () => {
    renderGrid(makeClient([row(1, { labels: [] })]), true);
    expect(await screen.findByRole('button', { name: 'Tags: file-1.png' })).toBeTruthy();

    cleanup();
    clearThumbnailSessions();
    renderGrid(makeClient([row(1, { labels: [] })]));
    await screen.findByText('file-1.png');
    expect(screen.queryByRole('button', { name: /^Tags:/ })).toBeNull();
  });
});

describe('ContentGrid', () => {
  it('shows prepared thumbnails through one session, and a kind icon with a reason otherwise', async () => {
    const client = makeClient([
      row(1),
      row(2, { kind: 'video', category: 'video', mimeType: 'video/mp4', name: 'clip.mp4' }),
      row(3, {
        thumbnailReady: false,
        previewState: 'unavailable',
        previewReason: 'protected',
        name: 'locked.png'
      }),
      row(4, { thumbnailReady: false, previewState: 'pending', name: 'later.png' }),
      row(5, {
        kind: 'document',
        category: null,
        mimeType: 'application/vnd.google-apps.document',
        name: 'Brief',
        thumbnailReady: false,
        previewState: 'not_applicable'
      })
    ]);
    const { container } = renderGrid(client);
    await waitFor(() => expect(container.querySelectorAll('.team-explorer-tile')).toHaveLength(5));
    await waitFor(() => expect(container.querySelectorAll('img')).toHaveLength(2));
    const images = [...container.querySelectorAll('img')]
      .map(img => img.getAttribute('src'))
      .sort();
    // The default sort orders by name, so compare the set, not the order.
    expect(images).toEqual(
      [
        `${SESSION.endpoint}?material=id-1&session=session-token`,
        `${SESSION.endpoint}?material=id-2&session=session-token`
      ].sort()
    );
    expect(client.mintThumbnailSession).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('img', { name: /would not hand over a thumbnail/ })).toBeTruthy();
    // A kind's fact is an icon that says it (024, FR-095).
    expect(screen.getByRole('img', { name: 'Opens in Google Drive, not in Soty.' })).toBeTruthy();
    expect(container.querySelectorAll('img[loading="lazy"]')).toHaveLength(2);
  });

  it('uses the first render segment for a ready landing and names the other states', async () => {
    const client = makeClient(
      [
        row(1, {
          kind: 'landing',
          category: 'landing',
          mimeType: 'application/zip',
          name: 'lp.zip',
          thumbnailReady: false,
          previewState: 'not_applicable',
          landingRender: { state: 'ready' }
        }),
        row(2, {
          kind: 'landing',
          category: 'landing',
          mimeType: 'application/zip',
          name: 'lp2.zip',
          thumbnailReady: false,
          previewState: 'not_applicable',
          landingRender: { state: 'rendering' }
        }),
        row(3, {
          kind: 'landing',
          category: 'landing',
          mimeType: 'application/zip',
          name: 'lp3.zip',
          thumbnailReady: false,
          previewState: 'not_applicable',
          landingRender: { state: 'none' }
        })
      ],
      {
        listLandingRenders: vi.fn().mockResolvedValue([
          {
            materialId: 'id-1',
            state: 'ready',
            sourceVersion: '1',
            fingerprint: 'f'.repeat(64),
            preset: 'default',
            artifact: {
              materialId: 'id-1',
              sourceVersion: '1',
              fingerprint: 'f'.repeat(64),
              preset: 'default',
              segmentCount: 2,
              artifactToken: 'tok'
            }
          }
        ])
      }
    );
    const { container } = renderGrid(client);
    await waitFor(() => expect(container.querySelectorAll('.team-explorer-tile')).toHaveLength(3));
    await waitFor(() =>
      expect(container.querySelector('img')?.getAttribute('src')).toBe('https://render/id-1/0')
    );
    expect(client.listLandingRenders).toHaveBeenCalledWith(TEAM, ['id-1'], 'default');
    expect(screen.getByText('Preparing the landing preview…')).toBeTruthy();
    expect(screen.getByText(/prepared when a local Soty app is open/)).toBeTruthy();
  });

  it('falls back to the kind icon when a thumbnail fails to load', async () => {
    const client = makeClient([row(1)]);
    const { container } = renderGrid(client);
    await waitFor(() => expect(container.querySelector('img')).toBeTruthy());
    fireEvent.error(container.querySelector('img')!);
    await waitFor(() => expect(container.querySelector('img')).toBeNull());
    expect(container.querySelector('.team-explorer-tile-icon')).toBeTruthy();
  });
});

describe('the folders strip and the tile names (090)', () => {
  function folder(index: number): TeamMaterialRow {
    return row(100 + index, {
      name: `folder-${index}`,
      kind: 'folder',
      category: null,
      mimeType: 'application/vnd.google-apps.folder',
      fileExtension: null,
      sizeBytes: null,
      driveFileId: `drive-folder-${index}`
    });
  }

  it('stands folders in a strip of their own above the files, in the order given', async () => {
    const { container } = renderGrid(makeClient([folder(1), folder(2), row(1), row(2)]));
    await screen.findByText('file-1.png');
    const strip = container.querySelector('.team-explorer-folders')!;
    const files = container.querySelector('.team-explorer-grid')!;
    expect(strip.querySelectorAll('.team-explorer-tile.is-folder')).toHaveLength(2);
    expect(strip.querySelector('.is-image')).toBeNull();
    expect(files.querySelectorAll('.team-explorer-tile')).toHaveLength(2);
    expect(files.querySelector('.is-folder')).toBeNull();
    // The strip comes first, so the arrow keys' order (folders, then files) is the page's order.
    expect(strip.compareDocumentPosition(files) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('draws no strip when there are no folders, and keeps a mixed order as it is', async () => {
    const { container } = renderGrid(makeClient([row(1), row(2)]));
    await screen.findByText('file-1.png');
    expect(container.querySelector('.team-explorer-folders')).toBeNull();

    cleanup();
    clearThumbnailSessions();
    const mixed = renderGrid(makeClient([row(1), folder(1), row(2)]));
    await screen.findByText('file-1.png');
    expect(mixed.container.querySelector('.team-explorer-folders')).toBeNull();
    expect(
      mixed.container.querySelectorAll('.team-explorer-grid .team-explorer-tile')
    ).toHaveLength(3);
  });

  it('gives a tile its whole name as a title, for the name that is cut at two lines', async () => {
    const long = 'a-very-long-creative-name-that-will-not-fit-in-two-lines-of-a-tile.png';
    renderGrid(makeClient([row(1, { name: long })]));
    const name = await screen.findByText(long);
    expect(name.getAttribute('title')).toBe(long);
  });
});
