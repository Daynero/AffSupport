import { useEffect, useRef, useState } from 'react';
import {
  quickCatalogApi,
  type QuickCatalogAttemptSummary,
  type QuickCatalogCursor
} from '../../api/quick-catalogs';
import { Button, Progress } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { localDateValue, type TaskDateFilter } from '../tasks/useTasks';

/**
 * 079 US1.9: quick catalog batches stand in the launch list as one entry each,
 * «Швидкі каталоги · 10», and open their table and results again. Like the bulk batches
 * above the grid, they are this user's own; a batch still working refreshes itself.
 */
/**
 * Whether a batch belongs under the launch list's dates. The list opens on «today», and the
 * batches were hidden under any date at all: a batch just started from Explorer could not be
 * found (owner, 2026-12-05). One still working is always shown.
 */
export function quickBatchInDates(
  item: Pick<QuickCatalogAttemptSummary, 'createdAt' | 'active'>,
  dates: TaskDateFilter
): boolean {
  if (dates.kind === 'all' || item.active > 0) return true;
  const created = new Date(item.createdAt);
  if (!Number.isFinite(created.getTime())) return true;
  const day = localDateValue(created);
  return day >= dates.from && day <= dates.to;
}

export function QuickCatalogList({
  teamId,
  epoch,
  dates = { kind: 'all' },
  onOpen,
  onCount
}: {
  teamId: string;
  /** The launch list's dates: batches made on other days are left out. */
  dates?: TaskDateFilter;
  /** Bumped when a batch was made, canceled or closed. */
  epoch: number;
  onOpen: (attemptKey: string) => void;
  /** How many batches stand in the list, so the launch list does not call itself empty. */
  onCount?: (count: number) => void;
}) {
  const { t, language } = useI18n();
  const [readItems, setItems] = useState<QuickCatalogAttemptSummary[]>([]);
  const items = readItems.filter(item => quickBatchInDates(item, dates));
  const [next, setNext] = useState<QuickCatalogCursor | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const read = useRef(0);
  const active = items.some(item => item.active > 0);

  useEffect(() => {
    onCount?.(items.length);
  }, [items.length, onCount]);
  useEffect(() => () => onCount?.(0), [onCount]);

  useEffect(() => {
    let timer: number | undefined;
    let disposed = false;
    const load = async () => {
      const current = ++read.current;
      try {
        const page = await quickCatalogApi.list(teamId);
        if (disposed || current !== read.current) return;
        setItems(page.items);
        setNext(page.next);
        if (page.items.some(item => item.active > 0))
          timer = window.setTimeout(() => void load(), 4000);
      } catch {
        // The list is a way back to past batches, not the batches themselves: a server
        // without it (or a failed read) leaves the launch list as it was.
      }
    };
    void load();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [teamId, epoch]);

  if (!items.length) return null;
  const stamp = new Intl.DateTimeFormat(language, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
  return (
    <section
      aria-label={t('quickCatalogs')}
      aria-busy={active || undefined}
      className="flex min-w-0 flex-col gap-2"
    >
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {items.map(item => {
          const done = item.ready + item.failed;
          return (
            <li key={item.id}>
              <Button
                block
                variant="outline"
                className="quick-catalog-batch"
                onClick={() => onOpen(item.attemptKey)}
              >
                {/* Named by what it made (beta 2026-12-03): seven «Quick catalogs · 1» alike
                    could not be told apart without opening each. */}
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-medium" title={item.names.join(', ') || undefined}>
                    {item.names.length
                      ? item.total > 1
                        ? t('quickCatalogBatchNamed', {
                            name: item.names[0]!,
                            more: item.total - 1
                          })
                        : item.names[0]
                      : t('quickCatalogBatchTitle', { count: item.total })}
                  </span>
                  <span className="text-caption text-ink-muted">
                    {item.names.length
                      ? `${t('quickCatalogBatchTitle', { count: item.total })} · ${stamp.format(new Date(item.createdAt))}`
                      : stamp.format(new Date(item.createdAt))}
                  </span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1 text-caption">
                  <span className={item.failed ? 'text-error-text' : 'text-ink-muted'}>
                    {item.failed
                      ? t('quickCatalogBatchReadyFailed', {
                          ready: item.ready,
                          total: item.total,
                          failed: item.failed
                        })
                      : t('quickCatalogBatchReady', { ready: item.ready, total: item.total })}
                  </span>
                  {item.active > 0 && (
                    <Progress
                      value={(100 * done) / Math.max(1, item.total)}
                      label={t('launchesProgressTitle')}
                      size="xs"
                    />
                  )}
                </span>
              </Button>
            </li>
          );
        })}
      </ul>
      {next && (
        <Button
          className="self-start"
          size="sm"
          variant="ghost"
          disabled={loadingMore}
          onClick={() => {
            setLoadingMore(true);
            void quickCatalogApi
              .list(teamId, next)
              .then(page => {
                setItems(current => [
                  ...current,
                  ...page.items.filter(item => !current.some(known => known.id === item.id))
                ]);
                setNext(page.next);
              })
              .catch(() => undefined)
              .finally(() => setLoadingMore(false));
          }}
        >
          {t('teamExplorerLoadMore')}
        </Button>
      )}
    </section>
  );
}
