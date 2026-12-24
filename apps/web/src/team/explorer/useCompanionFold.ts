import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TeamMaterialRow, TeamMaterialRowKind } from '@video-compressor/shared';
import type { ExplorerView, TeamRouteQuery } from '../routes';
import { companionOf, companionWait, foldCompanions } from './companions';
import type { FolderPageState } from './useFolderPage';

/** The grid never unfolds companions in place; a stable empty set keeps the memo quiet. */
const NO_COMPANIONS_OPEN: ReadonlySet<string> = new Set();

/** How far back from the end of what is read a file without its video is still worth a read: two pages. */
const CHASE_ROWS = 200;

/**
 * The folder's rows with each video's companions folded under it (024, US25), and which
 * videos have them out (070, FR-001, out of `ExplorerShell`).
 *
 * A page boundary can fall between a video and its files. Then the next page is read here,
 * without waiting for the scroll, while a file read lately is still waiting for its video. Not
 * for a count alone, and not on and on for a file whose video is gone: that would read the
 * whole folder. Those wait for the scroll like anything further down.
 */
export function useCompanionFold(
  allRows: TeamMaterialRow[],
  view: ExplorerView,
  currentFolderId: string | null,
  page: Pick<FolderPageState, 'rows' | 'hasMore' | 'loading' | 'error' | 'loadMore'>,
  { kinds, itemId }: Pick<TeamRouteQuery, 'kinds' | 'itemId'>
) {
  // The address is read anew on every render, and its array with it; the words in it are not.
  const kindsKey = kinds.join(',');
  const wait = useMemo(
    () =>
      companionWait(
        page.rows,
        page.hasMore,
        kindsKey ? (kindsKey.split(',') as TeamMaterialRowKind[]) : []
      ),
    [page.rows, page.hasMore, kindsKey]
  );
  const chasing = useMemo(
    () => page.rows.slice(-CHASE_ROWS).some(row => wait.held.has(row.id)),
    [page.rows, wait]
  );
  const loadMore = useRef(page.loadMore);
  loadMore.current = page.loadMore;
  useEffect(() => {
    // A page that would not load is not asked for again on its own: retry is the person's.
    if (!chasing || page.loading || page.error) return;
    // A tick later, so the read that has just painted these rows has also let go.
    const timer = window.setTimeout(() => void loadMore.current(), 0);
    return () => window.clearTimeout(timer);
  }, [chasing, page.loading, page.error, page.rows]);
  /*
   * A transcript and a catalog belong to their video (024, US25): the folder shows the video with
   * a count, and they come out under it on a press. Opened ones are remembered per folder only.
   */
  const [openedCompanions, setOpenedCompanions] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => setOpenedCompanions(new Set()), [currentFolderId]);
  /* A file the address names may be folded away: in the list its video is opened for it, once,
     so there is a row to stand on. The grid scrolls to the video instead. */
  const named = view === 'list' ? page.rows.find(row => row.id === itemId) : undefined;
  const namedOwner = named ? companionOf(named) : null;
  useEffect(() => {
    if (namedOwner) setOpenedCompanions(current => new Set(current).add(namedOwner));
  }, [itemId, namedOwner]);
  /*
   * Only the list unfolds them in place. In the grid a catalog is a grey document tile the size of
   * a thumbnail: opened, two of them pushed every video after them down a row and looked like
   * strangers in the folder. There the video's tile lists them itself, so the grid never unfolds.
   */
  const folded = useMemo(
    () => foldCompanions(allRows, view === 'grid' ? NO_COMPANIONS_OPEN : openedCompanions, wait),
    [allRows, openedCompanions, view, wait]
  );
  const toggleCompanions = useCallback((rowId: string) => {
    setOpenedCompanions(current => {
      const next = new Set(current);
      if (!next.delete(rowId)) next.add(rowId);
      return next;
    });
  }, []);
  return { folded, held: wait.held, openedCompanions, toggleCompanions };
}
