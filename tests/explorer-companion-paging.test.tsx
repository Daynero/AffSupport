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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FolderPage, TeamMaterialRow, TeamMaterialRowKind } from '@video-compressor/shared';
import { useCompanionFold } from '../apps/web/src/team/explorer/useCompanionFold';
import { useFolderPage, type FolderPageClient } from '../apps/web/src/team/explorer/useFolderPage';
import { useExplorerReveal } from '../apps/web/src/team/explorer/useExplorerReveal';
import { ContentGrid } from '../apps/web/src/team/explorer/ContentGrid';
import { ExplorerProvider } from '../apps/web/src/team/explorer/ExplorerProvider';
import { MorePages } from '../apps/web/src/team/explorer/MorePages';

/**
 * A folder is read a hundred files at a time, sorted by name, and `X_v2_catalog` sorts before
 * `X.mp4`: at the page boundary a video's catalogs arrived without the video and stood in the
 * folder as files of their own until somebody scrolled far enough (prod 1.8.5, 2026-12-23).
 */

const row = (id: string, name: string, patch: Partial<TeamMaterialRow> = {}): TeamMaterialRow =>
  ({
    id,
    teamId: 'team-1',
    name,
    category: 'video',
    mimeType: 'video/mp4',
    fileExtension: 'mp4',
    sizeBytes: 1000,
    kind: 'video',
    driveFileId: `drive-${id}`,
    parentFolderId: 'folder-1',
    modifiedAt: '2026-09-17T10:00:00.000Z',
    driveVersion: '1',
    previewState: 'ready',
    thumbnailReady: false,
    ...patch
  }) as TeamMaterialRow;

const catalog = (id: string, name: string, of: string): TeamMaterialRow =>
  ({
    ...row(id, name, { kind: 'document', category: 'other' }),
    companionOf: of,
    companionKind: 'product_catalog'
  }) as TeamMaterialRow;

const fillers = (count: number, from = 0) =>
  Array.from({ length: count }, (_, i) => row(`f${from + i}`, `a${from + i}.mp4`));

/** Pages in the order given, the way the server's keyset walk hands them out. */
function paged(files: TeamMaterialRow[], failFrom = Number.POSITIVE_INFINITY) {
  const requests: number[] = [];
  const client: FolderPageClient = {
    listFolderPage: async (_team, input) => {
      const start = input.after ? Number(input.after.id) : 0;
      const limit = input.limit ?? 100;
      requests.push(start / limit + 1);
      if (start / limit + 1 >= failFrom) throw new Error('offline');
      const end = start + limit;
      return {
        rows: files.slice(start, end),
        total: files.length,
        next: end < files.length ? { sortKey: `1|${files[end - 1]!.name}`, id: String(end) } : null
      } as FolderPage;
    }
  };
  return { client, requests };
}

const frames: { names: string[]; counts: Record<string, number> }[] = [];

function Folder({
  client,
  kinds = []
}: {
  client: FolderPageClient;
  kinds?: TeamMaterialRowKind[];
}) {
  const page = useFolderPage({
    teamId: 'team-1',
    client,
    parentFolderId: 'folder-1',
    ...(kinds.length ? { kinds } : {})
  });
  const { folded } = useCompanionFold(page.rows, 'grid', 'folder-1', page, { kinds, itemId: null });
  frames.push({
    names: folded.rows.map(item => item.name),
    counts: Object.fromEntries(folded.counts)
  });
  return (
    <>
      <button type="button" onClick={() => void page.loadMore()}>
        scroll on
      </button>
      <ul>
        {folded.rows.map(item => (
          <li key={item.id}>
            {item.name}
            {folded.counts.has(item.id) ? ` +${folded.counts.get(item.id)}` : ''}
            {folded.partial === item.id ? ' or more' : ''}
          </li>
        ))}
      </ul>
    </>
  );
}

/** Every name that was ever drawn as a file of its own. */
const everShown = () => new Set(frames.flatMap(frame => frame.names));
const catalogNames = (names: Set<string>) => [...names].filter(name => name.includes('_catalog'));

beforeEach(() => {
  frames.length = 0;
  localStorage.setItem('language', 'en');
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

const six = (video: string) =>
  [10, 11, 2, 3, 4, 5].map(n => catalog(`c${n}`, `X_v${n}_catalog`, video));

describe('a video’s files and the page boundary', () => {
  it('never deals out the catalogs the boundary cut off from their video', async () => {
    const files = [...fillers(97), ...six('vx'), row('vx', 'X.mp4')];
    const { client, requests } = paged(files);
    render(<Folder client={client} />);

    await screen.findByText('X.mp4 +6');
    expect(catalogNames(everShown())).toEqual([]);
    expect(requests).toEqual([1, 2]);
  });

  it('keeps reading until the video turns up on the third page', async () => {
    const files = [...fillers(97), ...six('vx'), ...fillers(120, 200), row('vx', 'X.mp4')];
    const { client, requests } = paged(files);
    render(<Folder client={client} />);

    await screen.findByText('X.mp4 +6');
    expect(catalogNames(everShown())).toEqual([]);
    expect(requests).toEqual([1, 2, 3]);
  });

  it('lets the files of a video that is not here stand on their own once every page is in', async () => {
    const files = [...six('v-gone'), ...fillers(130)];
    const { client, requests } = paged(files);
    render(<Folder client={client} />);

    await screen.findByText('X_v2_catalog');
    expect(catalogNames(everShown())).toHaveLength(6);
    expect(requests).toEqual([1, 2]);
    // Not one of them before the walk ended.
    const first = frames.findIndex(frame => frame.names.includes('X_v2_catalog'));
    expect(frames[first]!.names).toContain('a129.mp4');
  });

  it('keeps the files already read within reach, and does not call their number whole', async () => {
    const video = row('vx', 'X.mp4', { hasTranscriptCompanion: true } as never);
    const transcript = {
      ...row('t', 'X.txt', { kind: 'transcript', category: 'transcript' }),
      companionOf: 'vx',
      companionKind: 'transcript'
    } as TeamMaterialRow;
    const files = [...fillers(97), ...six('vx').slice(0, 2), video, transcript];
    const { client, requests } = paged(files);
    render(<Folder client={client} />);

    await screen.findByText('X.mp4 +2 or more');
    // The rest of the count alone is not worth a read: it arrives with the scroll.
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(requests).toEqual([1]);
    fireEvent.click(screen.getByText('scroll on'));
    await screen.findByText('X.mp4 +3');
    expect(everShown().has('X.txt')).toBe(false);
  });

  it('does not walk a folder of transcribed videos for the sake of their counts', async () => {
    const pairs = Array.from({ length: 120 }, (_, i) => [
      row(`v${i}`, `v${i}.mp4`, { hasTranscriptCompanion: true } as never),
      {
        ...row(`t${i}`, `v${i}.txt`, { kind: 'transcript', category: 'transcript' }),
        companionOf: `v${i}`,
        companionKind: 'transcript'
      } as TeamMaterialRow
    ]).flat();
    const { client, requests } = paged(pairs);
    render(<Folder client={client} />);

    await screen.findByText('v0.mp4 +1');
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(requests).toEqual([1]);
  });

  it('spends two more pages on a file whose video is gone, and shows it at the end', async () => {
    const orphan = catalog('o', 'X_v2_catalog', 'gone');
    const { client, requests } = paged([orphan, ...fillers(450)]);
    render(<Folder client={client} />);

    await waitFor(() => expect(requests).toEqual([1, 2, 3]));
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(requests).toEqual([1, 2, 3]);
    expect(everShown().has('X_v2_catalog')).toBe(false);
    fireEvent.click(screen.getByText('scroll on'));
    await screen.findByText('a298.mp4');
    await new Promise(resolve => setTimeout(resolve, 30));
    fireEvent.click(screen.getByText('scroll on'));
    await screen.findByText('X_v2_catalog');
  });

  it('reads no further than asked when nothing is waiting for its video', async () => {
    const { client, requests } = paged(fillers(150));
    render(<Folder client={client} />);

    await screen.findByText('a0.mp4');
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(requests).toEqual([1]);
  });

  it('shows the files at once when the filter leaves their videos out', async () => {
    const { client, requests } = paged([...six('vx'), ...fillers(130)]);
    render(<Folder client={client} kinds={['document']} />);

    await screen.findByText('X_v2_catalog');
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(requests).toEqual([1]);
  });

  it('asks once and waits for the person when the next page will not load', async () => {
    const { client, requests } = paged([...fillers(97), ...six('vx'), row('vx', 'X.mp4')], 2);
    render(<Folder client={client} />);

    await waitFor(() => expect(requests).toContain(2));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(requests).toEqual([1, 2]);
    expect(catalogNames(everShown())).toEqual([]);
  });

  it('holds them back on a return to the folder too, from the very first frame', async () => {
    const files = [...fillers(97), ...six('vx'), row('vx', 'X.mp4')];
    const whole = paged(files);
    let stall = true;
    const client: FolderPageClient = {
      listFolderPage: (team, input) =>
        stall && input.after
          ? new Promise<FolderPage>(() => undefined)
          : whole.client.listFolderPage(team, input)
    };
    const first = render(<Folder client={client} />);
    await screen.findByText('a0.mp4');
    first.unmount();
    frames.length = 0;
    stall = false;

    render(<Folder client={client} />);
    await screen.findByText('X.mp4 +6');
    expect(catalogNames(everShown())).toEqual([]);
  });
});

describe('around the fold', () => {
  it('shows a placeholder, not an empty grid, while the whole first page waits for videos', () => {
    const page = {
      rows: [catalog('c', 'X_v2_catalog', 'vx')],
      total: 101,
      loading: false,
      error: false,
      hasMore: true,
      loadMore: vi.fn(),
      reload: vi.fn()
    } as never;
    render(
      <ExplorerProvider teamId="team-1" client={{ listFolderTree: vi.fn().mockResolvedValue([]) }}>
        <ContentGrid
          page={page}
          rows={[]}
          expectedCount={101}
          client={{ thumbnailUrl: () => null, openSession: async () => null } as never}
        />
      </ExplorerProvider>
    );
    expect(document.querySelector('.team-explorer-placeholder')).not.toBeNull();
    // The grid stays mounted under the placeholder, out of sight.
    expect(
      document.querySelector('ul.team-explorer-grid[role="list"]')!.closest('[hidden]')
    ).not.toBeNull();
  });

  it('goes on to the next page for a file the address names while it is still held back', () => {
    const loadMore = vi.fn(async () => undefined);
    const select = vi.fn();
    renderHook(() =>
      useExplorerReveal({
        query: { folderId: null, itemId: 'c', q: '', kinds: [], trash: false } as never,
        searching: false,
        explorer: { select, nodeOf: () => null, pathTo: () => [], nodes: [] } as never,
        currentFolderId: null,
        page: {
          rows: [catalog('c', 'X_v2_catalog', 'vx')],
          loading: false,
          error: false,
          hasMore: true,
          loadMore
        } as never,
        held: new Set(['c']),
        onQueryChange: vi.fn()
      })
    );
    expect(loadMore).toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });

  it('scrolls to the video a named file is folded under, where it has no element of its own', async () => {
    const tile = document.createElement('div');
    tile.dataset.materialId = 'vx';
    const scrolled = vi.fn();
    tile.scrollIntoView = scrolled;
    document.body.append(tile);
    const select = vi.fn();
    renderHook(() =>
      useExplorerReveal({
        query: { folderId: null, itemId: 'c', q: '', kinds: [], trash: false } as never,
        searching: false,
        explorer: { select, nodeOf: () => null, pathTo: () => [], nodes: [] } as never,
        currentFolderId: null,
        page: {
          rows: [catalog('c', 'X_v2_catalog', 'vx'), row('vx', 'X.mp4')],
          loading: false,
          error: false,
          hasMore: false,
          loadMore: vi.fn()
        } as never,
        held: new Set(),
        onQueryChange: vi.fn()
      })
    );
    await waitFor(() => expect(scrolled).toHaveBeenCalled());
    expect(select).toHaveBeenCalledWith('c');
    tile.remove();
  });

  it('opens the video in the list for a named file, and leaves it shut once the person shuts it', () => {
    const page = {
      rows: [catalog('c', 'X_v2_catalog', 'vx'), row('vx', 'X.mp4')],
      loading: false,
      error: false,
      hasMore: false,
      loadMore: vi.fn()
    } as never;
    const fold = renderHook(
      ({ view }: { view: 'grid' | 'list' }) =>
        useCompanionFold((page as { rows: TeamMaterialRow[] }).rows, view, null, page, {
          kinds: [],
          itemId: 'c'
        }),
      { initialProps: { view: 'list' } }
    );
    const names = () => fold.result.current.folded.rows.map(item => item.name);
    expect(names()).toEqual(['X.mp4', 'X_v2_catalog']);
    act(() => fold.result.current.toggleCompanions('vx'));
    fold.rerender({ view: 'list' });
    expect(names()).toEqual(['X.mp4']);
  });

  it('reads again from the end of a page that drew nothing, but not after one that failed', () => {
    const observed: (() => void)[] = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private readonly seen: IntersectionObserverCallback) {}
        observe = () =>
          observed.push(() =>
            this.seen([{ isIntersecting: true } as never], this as unknown as IntersectionObserver)
          );
        disconnect = () => undefined;
      }
    );
    const load = vi.fn();
    const more = render(<MorePages hasMore loading={false} loaded={100} onLoadMore={load} />);
    // A failed page adds no rows.
    more.rerender(<MorePages hasMore loading={false} loaded={100} onLoadMore={load} />);
    expect(observed).toHaveLength(1);
    more.rerender(<MorePages hasMore loading={false} loaded={200} onLoadMore={load} />);
    expect(observed).toHaveLength(2);
    observed[1]!();
    expect(load).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('does not ask again, render after render, for a page that would not load', () => {
    const loadMore = vi.fn(async () => undefined);
    const select = vi.fn();
    renderHook(() =>
      useExplorerReveal({
        query: { folderId: null, itemId: 'c', q: '', kinds: [], trash: false } as never,
        searching: false,
        explorer: { select, nodeOf: () => null, pathTo: () => [], nodes: [] } as never,
        currentFolderId: null,
        page: {
          rows: [catalog('c', 'X_v2_catalog', 'vx')],
          loading: false,
          error: true,
          hasMore: true,
          loadMore
        } as never,
        held: new Set(['c']),
        onQueryChange: vi.fn()
      })
    );
    expect(loadMore).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });
});
