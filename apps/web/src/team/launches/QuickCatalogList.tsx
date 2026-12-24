import { useEffect, useRef, useState } from 'react';
import {
  quickCatalogApi,
  type QuickCatalogAttemptSummary,
  type QuickCatalogCursor
} from '../../api/quick-catalogs';
import { ListTodo, MoreHorizontal, Trash2 } from 'lucide-react';
import type { TeamWorkTask } from '@video-compressor/shared';
import { TeamApiError, teamApi } from '../../api/team';
import { navigateTo } from '../../lib/navigation';
import { buildTeamRoute } from '../routes';
import { isR2Space } from '../../api/space-storage';
import {
  Button,
  ConfirmDialog,
  DropdownMenu,
  IconButton,
  Progress
} from '../../components/ui/index';
import { useOptionalToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { useOptionalTeam } from '../TeamContext';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { teamErrorMessageFor } from '../errors';
import { launchAction } from './analytics';
import { cancelPrefix } from './quickCatalogCancel';
import { changeQuickCatalogDraft, endSentTable } from './quickCatalogDraft';
import { batchDurationMs, formatBatchDuration } from './QuickCatalogTimer';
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
  actorId,
  epoch,
  dates = { kind: 'all' },
  search = '',
  onOpen,
  onCount,
  onRead
}: {
  teamId: string;
  /** Who made the batches: a batch is deleted in its maker's name. */
  actorId: string;
  /** The launch list's dates: batches made on other days are left out. */
  dates?: TaskDateFilter;
  /** Bumped when a batch was made, canceled or closed. */
  epoch: number;
  onOpen: (attemptKey: string) => void;
  /** The launch list's search: a batch is found by the names of the catalogs it made (096). */
  search?: string;
  /** How many batches stand in the list, so the launch list does not call itself empty. */
  onCount?: (count: number) => void;
  /** The first read answered (or failed): the board waits for it, so the block never drops in. */
  onRead?: () => void;
}) {
  const { t, language } = useI18n();
  const [readItems, setItems] = useState<QuickCatalogAttemptSummary[]>([]);
  const words = search.trim().toLocaleLowerCase();
  /** Batches deleted here whose cancel is still on its way: a read meanwhile does not bring them back. */
  const leaving = useRef(new Set<string>());
  // A cancel from the window stops only what is not made: a batch with ready catalogs stays.
  const canceled = (item: QuickCatalogAttemptSummary) =>
    leaving.current.has(item.id) ||
    (item.ready === 0 &&
      localStorage.getItem(cancelPrefix(teamId, actorId) + item.attemptKey) !== null);
  // Deleting a batch takes its ready catalogs with it in an R2 space, which needs the right to
  // delete; the server refuses it otherwise.
  const canDelete = useOptionalTeam()?.can('delete') !== false;
  const deletable = (item: QuickCatalogAttemptSummary | undefined) =>
    Boolean(item) && (canDelete || !isR2Space(teamId) || item!.ready === 0);
  const hasMenu = (item: QuickCatalogAttemptSummary) => tasks.has(item.id) || deletable(item);
  const items = readItems.filter(
    item =>
      !canceled(item) &&
      quickBatchInDates(item, dates) &&
      (!words || item.names.some(name => name.toLocaleLowerCase().includes(words)))
  );
  const [next, setNext] = useState<QuickCatalogCursor | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const read = useRef(0);
  const onReadRef = useRef(onRead);
  onReadRef.current = onRead;
  const active = items.some(item => item.active > 0);
  const toasts = useOptionalToasts();
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const menuAnchor = useRef<HTMLButtonElement | null>(null);
  const [deleting, setDeleting] = useState<QuickCatalogAttemptSummary | null>(null);
  /**
   * The whole batch at once (owner, 2026-12-05: «щоб просто взяти і видалити … весь цей масовий
   * запуск», not row by row). The batch is canceled: what is still to make is not made, it
   * leaves the list, and in an R2 space the catalogs it made go to the trash for seven days.
   */
  // Gone from the list at the click (096): the answer took 1–3 s, with the dialog held open.
  // A refusal puts the batch back where it stood.
  const deleteBatch = async (item: QuickCatalogAttemptSummary) => {
    let at = -1;
    setItems(current => {
      at = current.findIndex(known => known.id === item.id);
      return current.filter(known => known.id !== item.id);
    });
    setDeleting(null);
    leaving.current.add(item.id);
    try {
      await quickCatalogApi.cancel(teamId, actorId, item.attemptKey);
      // Deleted on purpose: its unmade rows do not come back beside the next form.
      changeQuickCatalogDraft(teamId, actorId, draft =>
        endSentTable(draft, item.attemptKey, () => false)
      );
      launchAction({ flowId: item.attemptKey }, 'cancel', 'success');
    } catch (cause) {
      launchAction(
        { flowId: item.attemptKey },
        'cancel',
        'failure',
        cause instanceof TeamApiError ? cause.code : undefined
      );
      leaving.current.delete(item.id);
      setItems(current =>
        current.some(known => known.id === item.id)
          ? current
          : [...current.slice(0, Math.max(at, 0)), item, ...current.slice(Math.max(at, 0))]
      );
      toasts?.push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    }
  };

  /**
   * The task a batch was started from (089): named on the batch, and a way back to it. A server
   * without the answer leaves the list as it was.
   */
  const [tasks, setTasks] = useState<ReadonlyMap<string, TeamWorkTask>>(new Map());
  const attemptIds = readItems.map(item => item.id).join(',');
  useEffect(() => {
    if (!attemptIds) return;
    const controller = new AbortController();
    void teamApi
      .listWorkTasks(teamId, { attemptIds: attemptIds.split(',') }, controller.signal)
      .then(found => {
        if (controller.signal.aborted) return;
        setTasks(new Map(found.flatMap(task => (task.attemptId ? [[task.attemptId, task]] : []))));
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [teamId, attemptIds]);

  useEffect(() => {
    onCount?.(items.length);
  }, [items.length, onCount]);
  useEffect(() => () => onCount?.(0), [onCount]);

  useEffect(() => {
    let timer: number | undefined;
    let disposed = false;
    // A hidden tab is not watched: the next look comes when it is shown again (096).
    const later = () => {
      if (document.visibilityState === 'visible') void load();
      else document.addEventListener('visibilitychange', later, { once: true });
    };
    const load = async () => {
      const current = ++read.current;
      try {
        const page = await quickCatalogApi.list(teamId);
        if (disposed || current !== read.current) return;
        // A batch canceled in the window stays gone while its cancel is on the way (096): it
        // showed again for a few seconds, between the window's close and the server's answer.
        setItems(
          page.items.filter(item => {
            if (canceled(item)) leaving.current.add(item.id);
            return !leaving.current.has(item.id);
          })
        );
        setNext(page.next);
        if (page.items.some(item => item.active > 0)) timer = window.setTimeout(later, 4000);
      } catch {
        // The list is a way back to past batches, not the batches themselves: a server
        // without it (or a failed read) leaves the launch list as it was.
      } finally {
        if (!disposed) onReadRef.current?.();
      }
    };
    void load();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', later);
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
          const title = t('quickCatalogBatchTitle', { count: item.total });
          return (
            <li key={item.id} className="quick-catalog-batch-item">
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
                      : item.ready > 0
                        ? // Ready, yet nothing to name it by: every catalog it made was deleted.
                          `${title} · ${t(
                            item.ready > 1
                              ? 'quickCatalogBatchDeletedMany'
                              : 'quickCatalogBatchDeleted'
                          )}`
                        : item.failed > 0 && item.active === 0
                          ? // Nothing made and nothing still at work: the batch failed.
                            `${title} · ${t('quickCatalogBatchFailed')}`
                          : title}
                  </span>
                  <span className="flex min-w-0 items-center gap-1 text-caption text-ink-muted">
                    <span className="shrink-0">
                      {item.names.length
                        ? `${title} · ${stamp.format(new Date(item.createdAt))}`
                        : stamp.format(new Date(item.createdAt))}
                    </span>
                    {tasks.get(item.id) && (
                      <>
                        <ListTodo
                          className="shrink-0"
                          size={ICON_SIZE}
                          strokeWidth={ICON_STROKE}
                          aria-hidden="true"
                        />
                        <span className="truncate">{tasks.get(item.id)!.title}</span>
                      </>
                    )}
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
                    {(() => {
                      const took = batchDurationMs(item.createdAt, item.finishedAt);
                      return took === null
                        ? null
                        : ` · ${t('quickCatalogTimerDone', { time: formatBatchDuration(took) })}`;
                    })()}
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
              {hasMenu(item) && (
                <IconButton
                  ref={menuFor === item.id ? menuAnchor : undefined}
                  title=""
                  size="xs"
                  variant="ghost"
                  color="neutral"
                  className="quick-catalog-batch-menu"
                  label={t('launchesCardActions')}
                  onClick={event => {
                    menuAnchor.current = event.currentTarget;
                    setMenuFor(current => (current === item.id ? null : item.id));
                  }}
                >
                  <MoreHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </IconButton>
              )}
            </li>
          );
        })}
      </ul>
      <DropdownMenu
        open={menuFor !== null}
        onClose={() => setMenuFor(null)}
        anchor={menuAnchor}
        placement="start-top"
        label={t('launchesCardActions')}
        items={[
          ...(menuFor && tasks.get(menuFor)
            ? [
                {
                  id: 'task',
                  label: t('quickCatalogBatchOpenTask'),
                  icon: <ListTodo size={ICON_SIZE} />,
                  onSelect: () => {
                    const task = tasks.get(menuFor);
                    setMenuFor(null);
                    if (task)
                      navigateTo(
                        buildTeamRoute({
                          spaceId: teamId,
                          section: 'tasks',
                          query: { taskId: task.taskId }
                        })
                      );
                  }
                }
              ]
            : []),
          ...(deletable(items.find(item => item.id === menuFor))
            ? [
                {
                  id: 'delete',
                  label: t('quickCatalogBatchDelete'),
                  icon: <Trash2 size={ICON_SIZE} />,
                  destructive: true,
                  onSelect: () => {
                    setDeleting(items.find(item => item.id === menuFor) ?? null);
                    setMenuFor(null);
                  }
                }
              ]
            : [])
        ]}
      />
      {deleting && (
        <ConfirmDialog
          title={t('quickCatalogBatchDeleteTitle', { count: deleting.total })}
          body={t(
            isR2Space(teamId) ? 'quickCatalogBatchDeleteBodyR2' : 'quickCatalogBatchDeleteBody'
          )}
          confirmLabel={t('quickCatalogBatchDelete')}
          cancelLabel={t('launchesCancel')}
          onConfirm={() => void deleteBatch(deleting)}
          onCancel={() => setDeleting(null)}
        />
      )}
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
