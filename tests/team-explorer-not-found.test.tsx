// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useExplorerReveal } from '../apps/web/src/team/explorer/useExplorerReveal';
import { emptyTeamRouteQuery, type TeamRouteQuery } from '../apps/web/src/team/routes';

/**
 * An address that names what the space no longer has (090 with 092): the explorer knows the
 * fact and hands it to the shell once per address; the shell says it and clears the address.
 */

type Input = Parameters<typeof useExplorerReveal>[0];

const FOLDER = { id: 'folder-1', driveFileId: 'folder-1', name: 'Here' };

function input(
  query: Partial<TeamRouteQuery>,
  page: Partial<Input['page']> = {},
  onNotFound = vi.fn()
): Input & { onNotFound: ReturnType<typeof vi.fn> } {
  return {
    query: { ...emptyTeamRouteQuery(), ...query },
    searching: false,
    explorer: {
      select: vi.fn(),
      nodes: [FOLDER],
      nodeOf: (id: string) => (id === FOLDER.driveFileId ? FOLDER : undefined),
      pathTo: () => [],
      refreshStrict: vi.fn(async () => undefined)
    } as unknown as Input['explorer'],
    currentFolderId: query.folderId ?? null,
    page: {
      rows: [],
      loading: false,
      error: false,
      hasMore: false,
      loadMore: vi.fn(async () => undefined),
      ...page
    } as unknown as Input['page'],
    onQueryChange: vi.fn(),
    onNotFound
  };
}

afterEach(cleanup);

describe('an address the space cannot answer', () => {
  it('a file that is on no page of its folder is told once', () => {
    const props = input({ folderId: 'folder-1', itemId: 'gone' });
    const { rerender } = renderHook((p: Input) => useExplorerReveal(p), { initialProps: props });
    rerender({ ...props, page: { ...props.page } });
    expect(props.onNotFound.mock.calls).toEqual([['file']]);
  });

  it('a folder the tree does not have is told, and the file is looked for in the root', () => {
    const props = input({ folderId: 'no-such', itemId: 'file-1' });
    renderHook((p: Input) => useExplorerReveal(p), { initialProps: props });
    expect(props.onNotFound.mock.calls).toEqual([['folder']]);
    expect(props.onQueryChange).toHaveBeenCalledWith({ folderId: null, itemId: 'file-1' });
  });

  it('a folder alone in the address, gone from the tree, is told after the tree is read again', async () => {
    const props = input({ folderId: 'no-such' });
    renderHook((p: Input) => useExplorerReveal(p), { initialProps: props });
    // The kept tree is half a minute old at most: not proof yet.
    expect(props.onNotFound).not.toHaveBeenCalled();
    expect(props.explorer.refreshStrict).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(props.onNotFound.mock.calls).toEqual([['folder']]));
    expect(props.explorer.refreshStrict).toHaveBeenCalledTimes(1);
  });

  it('a folder the fresh tree does have is not called missing', async () => {
    const props = input({ folderId: 'just-made' });
    const made = { id: 'just-made', driveFileId: 'just-made', name: 'New' };
    const { rerender } = renderHook((p: Input) => useExplorerReveal(p), { initialProps: props });
    // The second read brings the folder a colleague made a moment ago.
    rerender({
      ...props,
      explorer: {
        ...props.explorer,
        nodes: [FOLDER, made],
        nodeOf: (id: string) => (id === made.driveFileId ? made : undefined)
      } as unknown as Input['explorer']
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(props.onNotFound).not.toHaveBeenCalled();
  });

  it('a tree that could not be read again proves nothing about the folder', async () => {
    const props = input({ folderId: 'no-such' });
    (props.explorer.refreshStrict as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('offline')
    );
    renderHook((p: Input) => useExplorerReveal(p), { initialProps: props });
    await Promise.resolve();
    await Promise.resolve();
    expect(props.onNotFound).not.toHaveBeenCalled();
  });

  it('says nothing while more pages may hold the file — and asks for the next one', () => {
    const props = input({ folderId: 'folder-1', itemId: 'later' }, { hasMore: true });
    renderHook((p: Input) => useExplorerReveal(p), { initialProps: props });
    expect(props.onNotFound).not.toHaveBeenCalled();
    expect(props.page.loadMore).toHaveBeenCalled();
  });

  it.each<[string, Partial<TeamRouteQuery>, Partial<Input['page']>]>([
    ['the folder is still loading', {}, { loading: true }],
    ['the folder failed to load', {}, { error: true } as Partial<Input['page']>],
    ['a kind filter hides part of the folder', { kinds: ['video'] }, {}]
  ])('says nothing when %s', (_, query, page) => {
    const props = input({ folderId: 'folder-1', itemId: 'maybe', ...query }, page);
    renderHook((p: Input) => useExplorerReveal(p), { initialProps: props });
    expect(props.onNotFound).not.toHaveBeenCalled();
  });

  it('a file that is there is selected, not reported', () => {
    const props = input(
      { folderId: 'folder-1', itemId: 'file-1' },
      { rows: [{ id: 'file-1', kind: 'file', name: 'a.txt' }] as unknown as Input['page']['rows'] }
    );
    renderHook((p: Input) => useExplorerReveal(p), { initialProps: props });
    expect(props.onNotFound).not.toHaveBeenCalled();
    expect(props.explorer.select).toHaveBeenCalledWith('file-1');
  });
});
