import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type {
  SpaceMutationAction,
  SpaceStorageCategory,
  SpaceStorageItem,
  SpaceStorageItemSort,
  SpaceStorageItemsPage
} from '@video-compressor/shared';
import { spaceStorageApi, type SpaceDeletionCounts } from '../../api/space-storage';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useOptionalToasts } from '../../components/toast';
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingState,
  SearchField,
  SegmentedControl
} from '../../components/ui/index';
import { teamErrorMessageFor } from '../errors';
import { DeleteItemsDialog } from '../DeleteItemsDialog';
import { trackMaterialAction } from '../materials/materialActionAnalytics';
import {
  emptiedTrashToast,
  emptyTrashFully,
  keptInTrash,
  keptMessage,
  type DeletionTold
} from '../deletionEffect';
import { useErasedAlong } from '../useErasedAlong';
import { STORAGE_CATEGORY_LABEL, useStorageWords } from './useSpaceStorage';

/** What the list reads and changes; the tests hand in a fake. */
export interface StorageItemsClient {
  storageItems: (typeof spaceStorageApi)['storageItems'];
  mutate(input: {
    teamId: string;
    action: Extract<SpaceMutationAction, 'trash' | 'restore'>;
    materialIds: string[];
    permanent?: true;
    withCatalogs?: string[];
  }): Promise<unknown>;
  emptyTrash(
    teamId: string,
    materialIds?: readonly string[],
    withCatalogs?: readonly string[]
  ): Promise<unknown>;
}

/** Where a thing of the list lives, for the screen that opens it. */
export interface StorageItemTarget {
  kind: SpaceStorageItem['kind'];
  id: string;
  parentFolderId: string | null;
  trashed: boolean;
}

/** The first look: the ten biggest (US9.2). */
export const STORAGE_TOP = 10;
const PAGE = 50;
const SEARCH_SETTLE_MS = 250;

/**
 * 057 T057: one category's things (US9.2, US9.3). It opens on the ten biggest; «Весь список»
 * adds the search and the order by size, date or author, a page at a time. A file opens where it
 * is and goes to the trash from here (from the trash: for good); a catalog opens on its three
 * numbers — what it takes, what is shared and stays, what deleting it frees. Re-read whenever the
 * space's usage moves (`revision`), so a delete in another window shows here too.
 *
 * 057 T124: everything a person can free is freed from here (US9.2, US10). A file or a catalog is
 * deleted through the one delete window (20270221110000): to the trash, with a way back, or for
 * good when the tick says so. The trash itself is emptied with one confirmation. `onChanged`
 * redraws the scale at once, without waiting for the `usage` signal. A task's attachment and the
 * shared picture library only open.
 */
export function StorageItemsList({
  teamId,
  category,
  revision,
  client = spaceStorageApi,
  onOpen,
  canDelete = false,
  ofShare = false,
  onChanged
}: {
  teamId: string;
  category: SpaceStorageCategory;
  revision: number;
  client?: StorageItemsClient;
  onOpen?: (item: StorageItemTarget) => void;
  canDelete?: boolean;
  /**
   * The list is of one person's share. The trash is emptied for the whole space, others' files with
   * it, so it is not offered beside a list and a size that are only theirs: each row still erases,
   * and the space's trash, where everything is seen, empties.
   */
  ofShare?: boolean;
  /** After a delete: the scale reads its numbers again. */
  onChanged?: () => void;
}) {
  const words = useStorageWords();
  const { t, language } = words;
  const toasts = useOptionalToasts();
  const titleId = useId();
  const [full, setFull] = useState(false);
  const [sort, setSort] = useState<SpaceStorageItemSort>('size');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<SpaceStorageItemsPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [asked, setAsked] = useState(0);
  const [confirming, setConfirming] = useState<SpaceStorageItem | 'trash' | null>(null);
  const erasing =
    confirming && confirming !== 'trash' && confirming.trashed && confirming.id
      ? [confirming.id]
      : [];
  const { withCatalogs: erasedIds, ...erasedAlong } = useErasedAlong(
    teamId,
    confirming === 'trash' ? null : erasing
  );
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const latest = useRef(0);
  /** Which list is on screen, and how many of its rows. */
  const shown = useRef({ list: '', count: 0 });
  shown.current.count = page?.items.length ?? 0;

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search), SEARCH_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const seq = ++latest.current;
    setFailed(false);
    // The same list read again keeps its length: a delete far down it must not fold it.
    const list = JSON.stringify([teamId, category, full, sort, query]);
    const wanted = shown.current.list === list ? shown.current.count : 0;
    const read = (cursor?: string) =>
      client.storageItems({
        teamId,
        category,
        sort: full ? sort : 'size',
        ...(full && query ? { search: query } : {}),
        ...(cursor ? { cursor } : {}),
        limit: full ? PAGE : STORAGE_TOP
      });
    const readAll = async () => {
      let value = await read();
      while (full && value.nextCursor && value.items.length < wanted && seq === latest.current) {
        const next = await read(value.nextCursor);
        value = { ...next, items: [...value.items, ...next.items] };
      }
      return value;
    };
    void readAll().then(
      value => {
        if (seq !== latest.current) return;
        shown.current.list = list;
        setPage(value);
      },
      () => {
        if (seq === latest.current) setFailed(true);
      }
    );
  }, [asked, category, client, full, query, revision, sort, teamId]);

  const more = async () => {
    if (!page?.nextCursor) return;
    const seq = latest.current;
    setLoadingMore(true);
    try {
      const next = await client.storageItems({
        teamId,
        category,
        sort,
        ...(query ? { search: query } : {}),
        cursor: page.nextCursor,
        limit: PAGE
      });
      if (seq === latest.current)
        setPage(current =>
          current ? { ...next, items: [...current.items, ...next.items] } : next
        );
    } catch (cause) {
      toasts?.push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    } finally {
      setLoadingMore(false);
    }
  };

  const reread = () => {
    setAsked(value => value + 1);
    onChanged?.();
  };

  const restore = async (id: string) => {
    try {
      await client.mutate({ teamId, action: 'restore', materialIds: [id] });
      toasts?.push({ tone: 'success', text: t('teamToastRestored') });
      reread();
    } catch (cause) {
      toasts?.push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    }
  };

  const remove = async (item: SpaceStorageItem, permanent = false, told?: DeletionTold) => {
    const id = item.id;
    if (!id) return;
    setBusy(true);
    try {
      // What stayed in the trash although it was to be erased.
      let kept: string | null = null;
      if (item.trashed) {
        const emptied = await emptyTrashFully(() => client.emptyTrash(teamId, [id], erasedIds));
        if (emptied.untoldCatalogs) kept = t('deleteEraseRefused');
        else if (keptInTrash(emptied)) kept = keptMessage(t, emptied);
      } else {
        const counts = (await client.mutate({
          teamId,
          action: 'trash',
          materialIds: [id],
          ...(permanent
            ? {
                permanent: true as const,
                ...(told?.withCatalogs?.length ? { withCatalogs: told.withCatalogs } : {})
              }
            : {})
        })) as SpaceDeletionCounts | null | undefined;
        trackMaterialAction({ action: 'trash', surface: 'inline', count: 1, teamId });
        if (permanent && keptInTrash(counts ?? undefined))
          kept = keptMessage(t, counts ?? undefined, told?.standing);
      }
      if (kept) toasts?.push({ tone: 'info', text: kept });
      else
        toasts?.push({
          tone: 'success',
          text: t('spaceStorageDeleted', { name: item.name ?? '' }),
          ...(item.trashed || permanent
            ? {}
            : { action: { label: t('teamUndo'), run: () => void restore(id) } })
        });
      setConfirming(null);
      reread();
    } catch (cause) {
      toasts?.push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    } finally {
      setBusy(false);
    }
  };

  const emptyTrash = async () => {
    setBusy(true);
    try {
      const emptied = await emptyTrashFully(() => client.emptyTrash(teamId));
      toasts?.push(emptiedTrashToast(t, emptied));
      setConfirming(null);
      reread();
    } catch (cause) {
      toasts?.push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    } finally {
      setBusy(false);
    }
  };

  const date = (at: string | null) =>
    at ? new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(new Date(at)) : null;
  const deletable = (item: SpaceStorageItem) =>
    canDelete &&
    item.id !== null &&
    (item.kind === 'catalog' || (item.kind === 'file' && category !== 'attachments'));
  const deleteLabel = (item: SpaceStorageItem) =>
    item.trashed ? t('spaceStorageDeleteForever') : t('spaceStorageDelete');
  const canEmptyTrash = canDelete && !ofShare && category === 'trash' && !!page && page.total > 0;

  return (
    <section className="space-storage-list" aria-labelledby={titleId}>
      <div className="space-storage-list-heading">
        <h3 id={titleId}>
          {full
            ? t(STORAGE_CATEGORY_LABEL[category])
            : t('spaceStorageTop', { category: t(STORAGE_CATEGORY_LABEL[category]) })}
        </h3>
        {canEmptyTrash && (
          <Button size="xs" variant="outline" color="error" onClick={() => setConfirming('trash')}>
            {t('spaceStorageEmptyTrash')}
          </Button>
        )}
        {full && (
          <div className="space-storage-list-tools">
            <SearchField
              size="sm"
              value={search}
              onChange={setSearch}
              placeholder={t('spaceStorageSearch')}
              aria-label={t('spaceStorageSearch')}
              clearLabel={t('spaceStorageSearchClear')}
            />
            <SegmentedControl<SpaceStorageItemSort>
              size="sm"
              label={t('spaceStorageSortLabel')}
              value={sort}
              onChange={setSort}
              options={[
                { value: 'size', label: t('spaceStorageSortSize') },
                { value: 'date', label: t('spaceStorageSortDate') },
                { value: 'author', label: t('spaceStorageSortAuthor') }
              ]}
            />
          </div>
        )}
      </div>

      {failed && !page ? (
        <ErrorState
          message={t('spaceStorageLoadFailed')}
          onRetry={() => setAsked(value => value + 1)}
          retryLabel={t('tryAgain')}
        />
      ) : !page ? (
        <LoadingState shape="row" count={3} label={t(STORAGE_CATEGORY_LABEL[category])} />
      ) : page.items.length === 0 ? (
        <EmptyState
          title={query ? t('spaceStorageNoMatch') : t('spaceStorageEmpty')}
          titleAs="strong"
        />
      ) : (
        <ul className="space-storage-rows" data-testid="space-storage-rows">
          {page.items.map(item => {
            const key = item.id ?? `library:${category}`;
            const name = item.kind === 'library' ? t('spaceStorageLibrary') : (item.name ?? '—');
            const meta = [
              item.kind === 'library' ? t('spaceStorageLibraryNote') : (item.authorName ?? null),
              date(item.at),
              item.kind === 'file' && item.sharedBytes > 0n ? t('spaceStorageShared') : null
            ].filter(Boolean);
            const expanded = open === key;
            return (
              <li key={key} className="space-storage-row" data-kind={item.kind}>
                <div className="space-storage-row-title">
                  {/* What deleting frees is said while there is something to free: the trash takes no room. */}
                  {item.kind === 'catalog' && !item.trashed ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      color="neutral"
                      aria-expanded={expanded}
                      leading={
                        expanded ? (
                          <ChevronDown size={ICON_SIZE} strokeWidth={ICON_STROKE} />
                        ) : (
                          <ChevronRight size={ICON_SIZE} strokeWidth={ICON_STROKE} />
                        )
                      }
                      onClick={() => setOpen(expanded ? null : key)}
                    >
                      {name}
                    </Button>
                  ) : (
                    <strong title={name}>{name}</strong>
                  )}
                  {meta.length > 0 && <span>{meta.join(' · ')}</span>}
                  {/* Under «Кошик» every row is there; elsewhere the row has to say it. */}
                  {item.trashed && category !== 'trash' && (
                    <Badge size="xs" className="space-storage-row-trashed">
                      {t('spaceStorageInTrash')}
                    </Badge>
                  )}
                  {item.kind === 'catalog' && !item.trashed && expanded && (
                    <dl className="space-storage-breakdown" data-testid="catalog-storage-breakdown">
                      <div>
                        <dt>{t('spaceStorageCatalogTotal')}</dt>
                        <dd>{words.bytes(item.bytes)}</dd>
                      </div>
                      <div>
                        <dt>{t('spaceStorageCatalogShared')}</dt>
                        <dd>{words.bytes(item.sharedBytes)}</dd>
                      </div>
                      <div>
                        <dt>{t('spaceStorageCatalogFreed')}</dt>
                        <dd>{words.bytes(item.freedBytes)}</dd>
                      </div>
                    </dl>
                  )}
                </div>
                <div className="space-storage-row-size">
                  <strong>{words.bytes(item.bytes)}</strong>
                  {item.kind !== 'file' && !item.trashed && item.freedBytes < item.bytes && (
                    <span>{t('spaceStorageFrees', { size: words.bytes(item.freedBytes) })}</span>
                  )}
                </div>
                <div className="space-storage-row-actions">
                  {onOpen && item.id && (
                    <Button
                      size="xs"
                      variant="outline"
                      color="neutral"
                      onClick={() =>
                        onOpen({
                          kind: item.kind,
                          id: item.id!,
                          parentFolderId: item.parentFolderId,
                          trashed: item.trashed
                        })
                      }
                    >
                      {t('spaceStorageOpen')}
                    </Button>
                  )}
                  {deletable(item) && (
                    <Button
                      size="xs"
                      variant="ghost"
                      color="error"
                      onClick={() => setConfirming(item)}
                    >
                      {deleteLabel(item)}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {page && !full && page.total > page.items.length && (
        <Button size="sm" variant="ghost" color="neutral" onClick={() => setFull(true)}>
          {t('spaceStorageAll', { count: page.total })}
        </Button>
      )}
      {page && full && page.nextCursor && (
        <Button
          size="sm"
          variant="outline"
          color="neutral"
          loading={loadingMore}
          onClick={() => void more()}
        >
          {t('spaceStorageMore')}
        </Button>
      )}

      {confirming === 'trash' ? (
        <ConfirmDialog
          busy={busy}
          onCancel={() => setConfirming(null)}
          onConfirm={() => void emptyTrash()}
          title={t('spaceStorageEmptyTrashTitle')}
          body={t('spaceStorageEmptyTrashBody')}
          {...erasedAlong}
          confirmLabel={t('spaceStorageEmptyTrash')}
          cancelLabel={t('cancel')}
        />
      ) : confirming?.trashed ? (
        <ConfirmDialog
          busy={busy}
          onCancel={() => setConfirming(null)}
          onConfirm={() => void remove(confirming)}
          title={t('spaceStorageDeleteForeverTitle', { name: confirming.name ?? '' })}
          {...erasedAlong}
          body={t('deleteItemsBodyForever')}
          confirmLabel={t('spaceStorageDeleteForever')}
          cancelLabel={t('cancel')}
        />
      ) : confirming?.id ? (
        <DeleteItemsDialog
          teamId={teamId}
          ids={[confirming.id]}
          names={[confirming.name ?? '']}
          busy={busy}
          onCancel={() => setConfirming(null)}
          onConfirm={(permanent, told) => void remove(confirming, permanent, told)}
        />
      ) : null}
    </section>
  );
}
