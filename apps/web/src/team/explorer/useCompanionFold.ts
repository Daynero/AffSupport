import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TeamMaterialRow, TeamMaterialRowKind } from '@video-compressor/shared';
import type { ExplorerView } from '../routes';
import { companionWait, foldCompanions } from './companions';
import type { FolderPageState } from './useFolderPage';

/** The grid never unfolds companions in place; a stable empty set keeps the memo quiet. */
const NO_COMPANIONS_OPEN: ReadonlySet<string> = new Set();

/**
 * The folder's rows with each video's companions folded under it (024, US25), and which
 * videos have them out (070, FR-001, out of `ExplorerShell`).
 *
 * A page boundary can fall between a video and its files. Then the next page is read here,
 * without waiting for the scroll, until no file is waiting for its video.
 */
export function useCompanionFold(
  allRows: TeamMaterialRow[],
  view: ExplorerView,
  currentFolderId: string | null,
  page: Pick<FolderPageState, 'rows' | 'hasMore' | 'loading' | 'error' | 'loadMore'>,
  kinds: readonly TeamMaterialRowKind[]
) {
  const wait = useMemo(
    () => companionWait(page.rows, page.hasMore, kinds),
    [page.rows, page.hasMore, kinds]
  );
  const waiting = wait.held.size > 0 || wait.unsettled !== null;
  const loadMore = useRef(page.loadMore);
  loadMore.current = page.loadMore;
  useEffect(() => {
    // A page that would not load is not asked for again on its own: retry is the person's.
    if (!waiting || page.loading || page.error) return;
    // A tick later, so the read that has just painted these rows has also let go.
    const timer = window.setTimeout(() => void loadMore.current(), 0);
    return () => window.clearTimeout(timer);
  }, [waiting, page.loading, page.error, page.rows]);
  /*
   * A transcript and a catalog belong to their video (024, US25): the folder shows the video with
   * a count, and they come out under it on a press. Opened ones are remembered per folder only.
   */
  const [openedCompanions, setOpenedCompanions] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => setOpenedCompanions(new Set()), [currentFolderId]);
  /*
   * Only the list unfolds them in place. In the grid a catalog is a grey document tile the size of
   * a thumbnail: opened, two of them pushed every video after them down a row and looked like
   * strangers in the folder. There the video's tile lists them itself, so the grid never unfolds.
   */
  const folded = useMemo(
    () =>
      foldCompanions(
        allRows,
        view === 'grid' ? NO_COMPANIONS_OPEN : openedCompanions,
        page.error ? { held: wait.held, unsettled: null } : wait
      ),
    [allRows, openedCompanions, view, wait, page.error]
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
