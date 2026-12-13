// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FolderPage, TeamMaterialRow } from '@video-compressor/shared';
import { ExplorerProvider } from '../apps/web/src/team/explorer/ExplorerProvider';
import { ContentList } from '../apps/web/src/team/explorer/ContentList';
import { useFolderPage, type FolderPageClient } from '../apps/web/src/team/explorer/useFolderPage';
import { useExplorer } from '../apps/web/src/team/explorer/ExplorerProvider';

/**
 * Feature 011 (T024): the first screen and the total arrive together, the
 * next page appends behind a stable cursor, a realtime revision re-reads the
 * first page, and the provider is never asked for anything.
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/**
 * The folder's rows. The listing is the inventory's Table (021, T089), so a row
 * is a `row` — and the first one is the column header, which is not a file.
 */
const fileRows = () => screen.getAllByRole('row').slice(1);

const TEAM = 'team-1';

function row(index: number, overrides: Partial<TeamMaterialRow> = {}): TeamMaterialRow {
  return {
    id: `id-${index}`,
    teamId: TEAM,
    name: `file-${String(index).padStart(3, '0')}.png`,
    category: 'image',
    mimeType: 'image/png',
    fileExtension: 'png',
    sizeBytes: 1024 * index,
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

function pages(total: number, size: number) {
  return vi.fn(
    async (_team: string, input: { after?: { id: string } | null }): Promise<FolderPage> => {
      const start = input.after ? Number(input.after.id.replace('id-', '')) + 1 : 0;
      const rows = Array.from({ length: Math.min(size, total - start) }, (_, i) => row(start + i));
      const last = rows.at(-1);
      return {
        rows,
        total,
        next:
          last && start + rows.length < total ? { sortKey: `1|${last.name}`, id: last.id } : null
      };
    }
  );
}

/** Stands in for the shell, which is where the folder's page now lives. */
function List({
  client,
  revision
}: {
  client: { listFolderPage: ReturnType<typeof pages> };
  revision: number;
}) {
  const { currentFolderId } = useExplorer();
  const page = useFolderPage({ teamId: TEAM, client, parentFolderId: currentFolderId, revision });
  return <ContentList page={page} />;
}

function renderList(listFolderPage: ReturnType<typeof pages>, revision = 0) {
  const client = { listFolderTree: vi.fn().mockResolvedValue([]), listFolderPage };
  return render(
    <ExplorerProvider teamId={TEAM} client={client} revision={revision}>
      <List client={client} revision={revision} />
    </ExplorerProvider>
  );
}

/** The same list, with a preview handler, so opening a row has somewhere to go. */
function PreviewingList({
  client,
  onPreview
}: {
  client: FolderPageClient;
  onPreview: (material: { name: string }) => void;
}) {
  const { currentFolderId } = useExplorer();
  const page = useFolderPage({ teamId: TEAM, client, parentFolderId: currentFolderId });
  return <ContentList page={page} onPreview={onPreview} />;
}

describe('selecting and opening a row', () => {
  it('takes one press to select and two to open', async () => {
    const user = userEvent.setup();
    const onPreview = vi.fn();
    const listFolderPage = vi.fn(async (): Promise<FolderPage> => ({
      rows: [
        row(0, { name: 'nested', kind: 'folder', driveFileId: 'drive-nested' }),
        row(1, { name: 'clip.png' })
      ],
      total: 2,
      next: null
    }));
    const client = { listFolderTree: vi.fn().mockResolvedValue([]), listFolderPage };
    render(
      <ExplorerProvider teamId={TEAM} client={client}>
        <PreviewingList client={client} onPreview={onPreview} />
      </ExplorerProvider>
    );
    await waitFor(() => expect(fileRows()).toHaveLength(2));

    // One press on the row selects it and opens nothing.
    await user.click(fileRows()[1]!);
    expect(onPreview).not.toHaveBeenCalled();
    expect(fileRows()[1]!.getAttribute('aria-selected')).toBe('true');
    await user.dblClick(fileRows()[1]!);
    expect(onPreview).toHaveBeenCalledWith(expect.objectContaining({ name: 'clip.png' }));

    // The name behaves as the rest of the row (the owner, 024): a press selects,
    // two open — it used to open on the first.
    onPreview.mockClear();
    await user.click(screen.getByRole('button', { name: 'clip.png' }));
    expect(onPreview).not.toHaveBeenCalled();
    await user.dblClick(screen.getByRole('button', { name: 'clip.png' }));
    expect(onPreview).toHaveBeenCalledTimes(1);

    // A folder too: one press selects it, two open it.
    await user.click(fileRows()[0]!);
    expect(fileRows()[0]!.getAttribute('aria-selected')).toBe('true');
    expect(listFolderPage).not.toHaveBeenCalledWith(
      TEAM,
      expect.objectContaining({ parentFolderId: 'drive-nested' })
    );
    await user.dblClick(fileRows()[0]!);
    await waitFor(() =>
      expect(listFolderPage).toHaveBeenCalledWith(
        TEAM,
        expect.objectContaining({ parentFolderId: 'drive-nested' })
      )
    );
  });
});

describe('incomplete folder refresh', () => {
  it('does not flash the previous folder’s rows while opening another folder', async () => {
    const client = {
      listFolderPage: vi.fn(async (_team: string, input: { parentFolderId: string | null }) => ({
        rows: input.parentFolderId === 'first' ? [row(1)] : [],
        total: input.parentFolderId === 'first' ? 1 : 0,
        next: null
      }))
    };
    const view = renderHook(
      ({ parentFolderId }) =>
        useFolderPage({ teamId: TEAM, client, parentFolderId, preserveOnEmpty: true }),
      { initialProps: { parentFolderId: 'first' } }
    );
    await waitFor(() => expect(view.result.current.rows).toHaveLength(1));
    view.rerender({ parentFolderId: 'second' });
    expect(view.result.current.rows).toHaveLength(0);
    expect(view.result.current.loading).toBe(true);
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    expect(view.result.current.rows).toHaveLength(0);
  });

  it('shows a folder seen before at once, and brings it up to date under that', async () => {
    let second = [row(2)];
    const client = {
      listFolderPage: vi.fn(async (_team: string, input: { parentFolderId: string | null }) => {
        const rows = input.parentFolderId === 'first' ? [row(1)] : second;
        return { rows, total: rows.length, next: null };
      })
    };
    const view = renderHook(
      ({ parentFolderId }) => useFolderPage({ teamId: TEAM, client, parentFolderId }),
      { initialProps: { parentFolderId: 'first' } }
    );
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    // A folder not seen yet starts from nothing, as before.
    view.rerender({ parentFolderId: 'second' });
    expect(view.result.current.rows).toHaveLength(0);
    expect(view.result.current.loading).toBe(true);
    await waitFor(() => expect(view.result.current.rows.map(item => item.id)).toEqual(['id-2']));
    await waitFor(() => expect(view.result.current.loading).toBe(false));

    // Back to the first: there in the same render, no placeholder to sit through.
    view.rerender({ parentFolderId: 'first' });
    expect(view.result.current.rows.map(item => item.id)).toEqual(['id-1']);
    await waitFor(() => expect(view.result.current.loading).toBe(false));

    // And the second, which changed meanwhile: as it was, then as it is.
    second = [row(2), row(3)];
    const reads = client.listFolderPage.mock.calls.length;
    view.rerender({ parentFolderId: 'second' });
    expect(view.result.current.rows.map(item => item.id)).toEqual(['id-2']);
    await waitFor(() =>
      expect(view.result.current.rows.map(item => item.id)).toEqual(['id-2', 'id-3'])
    );
    // It was read again — what is remembered is only what is shown meanwhile.
    expect(client.listFolderPage.mock.calls.length).toBeGreaterThan(reads);
  });

  it('lets an empty answer replace remembered rows, even while a scan is unfinished', async () => {
    let first = [row(1)];
    const client = {
      listFolderPage: vi.fn(async (_team: string, input: { parentFolderId: string | null }) => {
        const rows = input.parentFolderId === 'first' ? first : [row(2)];
        return { rows, total: rows.length, next: null };
      })
    };
    const view = renderHook(
      ({ parentFolderId }) =>
        useFolderPage({ teamId: TEAM, client, parentFolderId, preserveOnEmpty: true }),
      { initialProps: { parentFolderId: 'first' } }
    );
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    view.rerender({ parentFolderId: 'second' });
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    first = [];
    view.rerender({ parentFolderId: 'first' });
    expect(view.result.current.rows).toHaveLength(1);
    await waitFor(() => expect(view.result.current.rows).toHaveLength(0));
    // An empty folder is not remembered: next time it is read before anything is said.
    view.rerender({ parentFolderId: 'second' });
    view.rerender({ parentFolderId: 'first' });
    expect(view.result.current.rows).toHaveLength(0);
    expect(view.result.current.loading).toBe(true);
  });

  it('keeps visible rows through a transient empty read, then accepts a confirmed empty result', async () => {
    const first = { rows: [row(1)], total: 1, next: null };
    const empty = { rows: [], total: 0, next: null };
    const listFolderPage = vi.fn().mockResolvedValueOnce(first).mockResolvedValue(empty);
    const client = { listFolderPage };
    const view = renderHook(
      ({ revision, preserveOnEmpty }) =>
        useFolderPage({
          teamId: TEAM,
          client,
          parentFolderId: 'root',
          revision,
          preserveOnEmpty
        }),
      { initialProps: { revision: 0, preserveOnEmpty: false } }
    );
    await waitFor(() => expect(view.result.current.rows).toHaveLength(1));
    view.rerender({ revision: 0, preserveOnEmpty: true });
    expect(view.result.current.rows).toHaveLength(1);
    expect(listFolderPage).toHaveBeenCalledTimes(1);
    view.rerender({ revision: 1, preserveOnEmpty: true });
    await waitFor(() => expect(listFolderPage).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    expect(view.result.current.rows).toHaveLength(1);
    await act(async () => view.result.current.reloadStrict());
    expect(view.result.current.rows).toHaveLength(0);
  });
});

describe('ContentList', () => {
  it('shows the first hundred rows with the total, then appends the next page', async () => {
    const user = userEvent.setup();
    const listFolderPage = pages(150, 100);
    renderList(listFolderPage);
    await waitFor(() => expect(fileRows()).toHaveLength(100));
    expect(fileRows()).toHaveLength(100);
    expect(listFolderPage).toHaveBeenCalledWith(
      TEAM,
      expect.objectContaining({ parentFolderId: null, limit: 100 })
    );

    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(fileRows()).toHaveLength(150));
    expect(listFolderPage).toHaveBeenLastCalledWith(
      TEAM,
      expect.objectContaining({ after: { sortKey: '1|file-099.png', id: 'id-99' } })
    );
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
    // Order is the server's order, untouched by the append.
    const names = fileRows().map(item => item.textContent);
    expect(names[0]).toContain('file-000.png');
    expect(names[149]).toContain('file-149.png');
  });

  it('re-reads the first page when the revision moves, and never calls the provider', async () => {
    const listFolderPage = pages(3, 100);
    const client = { listFolderTree: vi.fn().mockResolvedValue([]), listFolderPage };
    const { rerender } = render(
      <ExplorerProvider teamId={TEAM} client={client} revision={0}>
        <List client={client} revision={0} />
      </ExplorerProvider>
    );
    await waitFor(() => expect(fileRows()).toHaveLength(3));
    expect(listFolderPage).toHaveBeenCalledTimes(1);
    rerender(
      <ExplorerProvider teamId={TEAM} client={client} revision={1}>
        <List client={client} revision={1} />
      </ExplorerProvider>
    );
    await waitFor(() => expect(listFolderPage).toHaveBeenCalledTimes(2));
    expect(listFolderPage).toHaveBeenLastCalledWith(TEAM, expect.objectContaining({ after: null }));
  });

  it('names every kind and explains the ones Soty cannot open', async () => {
    const listFolderPage = vi.fn(async (): Promise<FolderPage> => ({
      rows: [
        row(1, {
          name: 'Campaign',
          kind: 'folder',
          category: null,
          driveFileId: 'f-1'
        } as Partial<TeamMaterialRow>),
        row(2, {
          name: 'Brief',
          kind: 'document',
          mimeType: 'application/vnd.google-apps.document',
          category: null
        }),
        row(3, { name: 'Link', kind: 'shortcut', category: null }),
        row(4, { name: 'clip.mp4', kind: 'video', category: 'video', mimeType: 'video/mp4' })
      ],
      total: 4,
      next: null
    }));
    renderList(listFolderPage);
    await waitFor(() => expect(fileRows()).toHaveLength(4));
    // Facts about a kind are icons that say them (024, FR-095).
    expect(screen.getByRole('img', { name: 'Opens in Google Drive, not in Soty.' })).toBeTruthy();
    expect(screen.getByRole('img', { name: /A shortcut/ })).toBeTruthy();
    expect(screen.getByText('Video')).toBeTruthy();
    expect(screen.getByText('Folder')).toBeTruthy();
  });

  it('says the folder is empty rather than showing nothing', async () => {
    renderList(pages(0, 100));
    expect(await screen.findByText('This folder is empty.')).toBeTruthy();
  });
});
