import { useCallback, useEffect, useRef, useState } from 'react';
import type { TeamTrashedMaterial } from '../../api/team';
import { withReadDeadline } from '../readCoordinator';
import { useSpaceStorageSignals } from '../storage/spaceSignals';
import type { TrashViewClient } from './TrashView';

const PAGE_SIZE = 50;
/** Changes elsewhere come in bursts; one read answers for all of them. */
const SIGNAL_GATHER_MS = 300;

/**
 * The rows of the trash as the server has them. One act there moves more than the row it was
 * pressed on: erasing a video erases its catalogs lying beside it, a catalog that comes back brings
 * its video. So after every act, and on every change of the space, the rows are read again — as many
 * as are on screen, put in place at once, so the list neither jumps to its top nor loses its pages.
 */
export function useTrashList({
  teamId,
  client,
  r2,
  current
}: {
  teamId: string;
  client: Pick<TrashViewClient, 'listTrashedMaterials'>;
  r2: boolean;
  /** Whether the person and the screen that asked are still the ones here. */
  current: () => boolean;
}) {
  const [items, setItems] = useState<TeamTrashedMaterial[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const shown = useRef<TeamTrashedMaterial[] | null>(null);
  const controller = useRef<AbortController | null>(null);
  const wantsMore = useRef(false);
  // A failure is told unless every read it stands for was only a check.
  const loud = useRef(false);

  const show = useCallback((rows: TeamTrashedMaterial[]) => {
    shown.current = rows;
    setItems(rows);
  }, []);

  /**
   * Reads everything on screen anew, or only the page after it. A read under way is dropped: the
   * new one answers for it, the page it was asked for included.
   */
  const read = useCallback(
    async (quiet: boolean, onlyNext = false) => {
      if (!current()) return;
      controller.current?.abort();
      const own = new AbortController();
      controller.current = own;
      loud.current ||= !quiet || shown.current === null;
      const before = onlyNext ? (shown.current ?? []) : [];
      const length = Math.max(PAGE_SIZE, shown.current?.length ?? 0);
      const wanted = () => length + (wantsMore.current ? PAGE_SIZE : 0);
      const live = () => controller.current === own && current();
      try {
        const rows = new Map<string, TeamTrashedMaterial>();
        let last = before.at(-1);
        let end = false;
        while (!end && before.length + rows.size < wanted()) {
          const from = last;
          const page = await withReadDeadline(
            signal =>
              client.listTrashedMaterials({
                teamId,
                limit: PAGE_SIZE,
                before: from?.trashedAt ?? null,
                beforeId: from?.id ?? null,
                signal
              }),
            own.signal
          );
          if (!live()) return;
          for (const row of page) rows.set(row.id, row);
          last = page.at(-1);
          end = page.length < PAGE_SIZE;
        }
        setFailed(false);
        setExhausted(end);
        // A row that left while its next page was on the way does not come back with it.
        const above = onlyNext ? (shown.current ?? []).filter(row => !rows.has(row.id)) : [];
        show([...above, ...rows.values()]);
      } catch {
        if (live() && loud.current) setFailed(true);
      }
      if (!live()) return;
      controller.current = null;
      loud.current = false;
      wantsMore.current = false;
      setLoadingMore(false);
    },
    [client, current, show, teamId]
  );

  useEffect(() => {
    void read(false);
    return () => {
      controller.current?.abort();
      controller.current = null;
    };
  }, [read]);

  const missed = useRef(false);
  const gather = useRef<number | null>(null);
  const follow = useCallback(() => {
    if (document.visibilityState === 'hidden') {
      missed.current = true;
      return;
    }
    gather.current ??= window.setTimeout(() => {
      gather.current = null;
      void read(true);
    }, SIGNAL_GATHER_MS);
  }, [read]);
  useSpaceStorageSignals(teamId, r2, signal => {
    if (signal.kind === 'content') follow();
  });
  useEffect(() => {
    const seen = () => {
      if (!missed.current || document.visibilityState === 'hidden') return;
      missed.current = false;
      follow();
    };
    document.addEventListener('visibilitychange', seen);
    return () => {
      document.removeEventListener('visibilitychange', seen);
      if (gather.current !== null) window.clearTimeout(gather.current);
      gather.current = null;
    };
  }, [follow]);

  return {
    items,
    failed,
    exhausted,
    loadingMore,
    retry: () => {
      setLoadingMore(true);
      void read(false);
    },
    loadMore: () => {
      if (wantsMore.current) return;
      wantsMore.current = true;
      setLoadingMore(true);
      // A read under way goes on to that page by itself.
      if (controller.current) loud.current = true;
      else void read(false, true);
    },
    /** After an act: `gone` is what the server said has left, dropped before the read confirms it. */
    settle: (gone?: ReadonlySet<string> | 'all', quiet = true) => {
      if (gone && shown.current)
        show(gone === 'all' ? [] : shown.current.filter(row => !gone.has(row.id)));
      // In a Drive space nothing leaves beside the row itself.
      if (r2 || !gone) void read(quiet);
    }
  };
}
