import { useCallback, useEffect, useRef, useState } from 'react';
import type { CatalogMaterialItem } from '@video-compressor/shared';
import type { TeamMaterialSummary } from '../../api/team';
import { useI18n } from '../../i18n';
import type { TeamRouteQuery } from '../routes';
import { companionOf } from './companions';
import type { useExplorer } from './ExplorerProvider';
import type { useFolderPage } from './useFolderPage';
import { summaryOf } from './summary';

/**
 * Where a file is, out of `ExplorerShell` (070, FR-001): a file the address names is selected
 * and scrolled to once its folder is in, a search result opens its folder with it selected,
 * and a result's path is read from the cached tree.
 */
export function useExplorerReveal({
  query,
  searching,
  explorer,
  currentFolderId,
  page,
  held,
  onPreview,
  onQueryChange,
  onNotFound
}: {
  query: TeamRouteQuery;
  searching: boolean;
  explorer: ReturnType<typeof useExplorer>;
  currentFolderId: string | null;
  page: ReturnType<typeof useFolderPage>;
  /** Read, but not shown until the video they belong to has been read too. */
  held?: ReadonlySet<string>;
  onPreview?: (material: TeamMaterialSummary) => void;
  onQueryChange: (patch: Partial<TeamRouteQuery>) => void;
  /** The address named a folder or a file the space no longer has; told once per address. */
  onNotFound?: (kind: 'folder' | 'file') => void;
}) {
  const { t } = useI18n();
  const { select, nodeOf, pathTo } = explorer;
  /*
   * A file the address names (`item`) — from "show in folder" on a search result or a task's
   * attachment: once its folder's rows are in, it is selected and scrolled into view, once per
   * address. A later page is fetched if the file is further down the folder.
   */
  const revealedItem = useRef<string | null>(null);
  const toldMissing = useRef<string | null>(null);
  const tellMissing = useCallback(
    (kind: 'folder' | 'file', id: string) => {
      if (toldMissing.current === `${kind}:${id}`) return;
      toldMissing.current = `${kind}:${id}`;
      onNotFound?.(kind);
    },
    [onNotFound]
  );
  const revealItemId = query.itemId;
  useEffect(() => {
    if (!revealItemId) {
      revealedItem.current = null;
      return;
    }
    if (revealedItem.current === revealItemId || searching || query.trash) return;
    if (query.folderId && explorer.nodes && !nodeOf(query.folderId)) {
      tellMissing('folder', query.folderId);
      onQueryChange({ folderId: null, itemId: revealItemId });
      return;
    }
    if (currentFolderId !== (query.folderId ?? null) || page.loading) return;
    if (held?.has(revealItemId) || !page.rows.some(row => row.id === revealItemId)) {
      // Not after a page that would not load: every render would ask for it again, without end.
      if (page.hasMore && !page.error) void page.loadMore();
      // Every page is in and the file is not among them. A folder that failed to load, or one
      // shown through a kind filter, proves nothing about the file.
      else if (!page.hasMore && !page.error && query.kinds.length === 0)
        tellMissing('file', revealItemId);
      return;
    }
    revealedItem.current = revealItemId;
    select(revealItemId);
    // `open=1` beside it: the address was a file being looked at, so it is
    // looked at again rather than merely pointed at (024, FR-050).
    if (query.open) {
      const row = page.rows.find(candidate => candidate.id === revealItemId);
      if (row && row.kind !== 'folder') onPreview?.(summaryOf(row));
    }
    // Tiles far down a long folder are not drawn (content-visibility) and stand at a guessed
    // height, so the first scroll lands short of the file by the guess's error. Scrolled again
    // until the file stops moving, it ends up in the middle of the window, as it was meant to.
    let frames = 0;
    let lastTop = Number.NaN;
    const named = page.rows.find(candidate => candidate.id === revealItemId);
    // A file folded under its video has no element of its own: the video is where it is.
    const owner = named ? companionOf(named) : null;
    const settle = () => {
      const drawn = Array.from(document.querySelectorAll<HTMLElement>('[data-material-id]'));
      const element =
        drawn.find(candidate => candidate.dataset.materialId === revealItemId) ??
        drawn.find(candidate => candidate.dataset.materialId === owner);
      if (!element?.scrollIntoView) return;
      const top = element.getBoundingClientRect().top;
      if (Math.abs(top - lastTop) < 2 || frames >= 12) return;
      lastTop = top;
      frames += 1;
      element.scrollIntoView({ block: 'center', behavior: 'auto' });
      window.requestAnimationFrame(() => window.requestAnimationFrame(settle));
    };
    window.requestAnimationFrame(settle);
  }, [
    currentFolderId,
    explorer.nodes,
    held,
    nodeOf,
    onPreview,
    onQueryChange,
    page,
    query.folderId,
    query.kinds.length,
    query.open,
    query.trash,
    revealItemId,
    searching,
    select,
    tellMissing
  ]);

  /*
   * A folder the address names and the space no longer has, with no file beside it — a link to
   * a folder since deleted. The tree is read once more before anyone is told: it is a kept copy,
   * and a folder a colleague made a moment ago is not in it yet. A read that fails proves
   * nothing, and nothing is said.
   */
  const refreshTree = explorer.refreshStrict;
  const [checkedFolder, setCheckedFolder] = useState<string | null>(null);
  const askedFolder = useRef<string | null>(null);
  const missingFolderId =
    !revealItemId && !searching && !query.trash && query.folderId && explorer.nodes
      ? nodeOf(query.folderId)
        ? null
        : query.folderId
      : null;
  useEffect(() => {
    if (!missingFolderId) return;
    if (checkedFolder === missingFolderId) {
      tellMissing('folder', missingFolderId);
      return;
    }
    if (askedFolder.current === missingFolderId) return;
    askedFolder.current = missingFolderId;
    void refreshTree().then(
      () => setCheckedFolder(missingFolderId),
      // Failed, or overtaken by a newer read: asked again when the tree next changes.
      () => {
        askedFolder.current = null;
      }
    );
  }, [checkedFolder, explorer.nodes, missingFolderId, refreshTree, tellMissing]);

  /**
   * Where a file lives: its folder opens with the file selected. A parent the tree does not know is
   * the space root (a file directly under it has the root's Drive id as its parent).
   */
  const revealMaterial = useCallback(
    (item: { id: string; parentFolderId?: string | null }) => {
      const parent = item.parentFolderId ?? null;
      onQueryChange({
        q: '',
        scope: 'folder',
        filters: undefined,
        trash: false,
        folderId: parent && nodeOf(parent) ? parent : null,
        itemId: item.id
      });
    },
    [nodeOf, onQueryChange]
  );

  /** A folder found by the search, gone into — when the tree knows it (070, US3). */
  const openFolderResult = useCallback(
    (material: { id: string }) => {
      const node = explorer.nodes?.find(candidate => candidate.id === material.id);
      if (!node) return false;
      onQueryChange({
        q: '',
        scope: 'folder',
        filters: undefined,
        folderId: node.driveFileId,
        itemId: null
      });
      return true;
    },
    [explorer.nodes, onQueryChange]
  );

  /** Root-relative path for a search result, from the cached tree. */
  const pathFor = useCallback(
    (item: CatalogMaterialItem) => {
      const parent = item.parentFolderId ?? null;
      if (!parent || !nodeOf(parent)) return t('teamExplorerRootLabel');
      return [t('teamExplorerRootLabel'), ...pathTo(parent).map(node => node.name)].join(' / ');
    },
    [nodeOf, pathTo, t]
  );

  return { revealMaterial, openFolderResult, pathFor };
}
