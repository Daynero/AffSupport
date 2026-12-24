import { Suspense, useEffect, useState } from 'react';
import type { SpaceStorageCategory } from '@video-compressor/shared';
import { billingRoute, PEOPLE_ANCHOR } from '../../billing/route';
import { Flow } from '../../billing/expansion/Flow';
import { Button, ErrorState, LoadingState } from '../../components/ui/index';
import {
  STORAGE_CATEGORY_LABEL,
  useSpaceStorage,
  useStorageWords,
  type SpaceStorageClient
} from './useSpaceStorage';
import { StorageScale } from './StorageScale';
import { navigateTo } from '../../lib/navigation';
import { quietImport } from '../../lib/quiet-import';
import { recoverableLazy } from '../../lib/recoverable-lazy';
import type { StorageItemsClient, StorageItemTarget } from './StorageItemsList';

/*
 * The list deletes and erases, so it brings the delete window's chunk: neither belongs to a
 * space's first screen. It is fetched as soon as a scale is shown, before a category is pressed.
 */
const itemsList = recoverableLazy(
  () => quietImport(() => import('./StorageItemsList')),
  module => module.StorageItemsList
);
const StorageItemsList = itemsList.Component;

/** The phone's width, where the scale takes its compact form (breakpoint `sm`). */
const COMPACT_QUERY = '(max-width: 640px)';

function useCompact(forced?: boolean): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(COMPACT_QUERY).matches
      : false
  );
  useEffect(() => {
    if (forced !== undefined || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(COMPACT_QUERY);
    const follow = () => setMatches(query.matches);
    query.addEventListener('change', follow);
    return () => query.removeEventListener('change', follow);
  }, [forced]);
  return forced ?? matches;
}

/**
 * 057 T057: the memory of an R2 space (US9) — the scale, and under it the list of whichever
 * category was chosen, biggest first. Shown where a person looks at the space's state and in
 * its settings beside the tariff; the same component in both, so the two never disagree.
 */
export function StorageMeterPanel({
  teamId,
  client,
  itemsClient,
  initialCategory = null,
  compact,
  onOpenItem,
  canDelete = false
}: {
  teamId: string;
  client?: SpaceStorageClient;
  itemsClient?: StorageItemsClient;
  initialCategory?: SpaceStorageCategory | null;
  /** Forces the form; otherwise the viewport decides. */
  compact?: boolean;
  onOpenItem?: (item: StorageItemTarget) => void;
  canDelete?: boolean;
}) {
  const words = useStorageWords();
  const { t } = words;
  const { view, failed, revision, reload } = useSpaceStorage(teamId, client ? { client } : {});
  const [category, setCategory] = useState<SpaceStorageCategory | 'biggest' | null>(
    initialCategory
  );
  const narrow = useCompact(compact);
  useEffect(() => {
    void itemsList.preload();
  }, []);

  if (!view)
    return failed ? (
      <ErrorState
        message={t('spaceStorageLoadFailed')}
        onRetry={reload}
        retryLabel={t('tryAgain')}
      />
    ) : (
      <LoadingState shape="row" count={2} label={t('spaceStorageTitle')} />
    );

  const own = view.scope === 'own';
  const { segments, usedBytes } = own ? view.own : view.summary;
  const choose = (next: SpaceStorageCategory | 'biggest') =>
    setCategory(current => (current === next ? null : next));
  // «Найбільші файли» is of one's own; a space's list always names its category.
  const listed = category === 'biggest' && !own ? null : category;
  const kind = listed === 'biggest' ? null : listed;
  return (
    <div className="space-storage-panel" data-testid="space-storage-panel">
      <StorageScale
        view={view}
        heading={<Flow className="space-storage-flow" text={words.statusLine(view)} />}
        compact={narrow}
        selected={kind}
        onSelect={choose}
      />
      {view.scope === 'space' && view.summary.poolBytes > 0n && (
        <p className="space-storage-panel-note">
          {t('spaceStoragePool', { size: words.bytes(view.summary.poolBytes) })}
        </p>
      )}
      {own && usedBytes > 0n && (
        <Button
          className="space-storage-panel-action"
          size="sm"
          variant="outline"
          color="neutral"
          aria-pressed={listed === 'biggest'}
          onClick={() => choose('biggest')}
        >
          {t('ownStorageBiggest')}
        </Button>
      )}
      {view.scope === 'space' && view.people && (
        <Button
          className="space-storage-panel-action"
          size="sm"
          variant="outline"
          color="neutral"
          onClick={() =>
            navigateTo(`${billingRoute({ screen: 'home', space: teamId })}#${PEOPLE_ANCHOR}`)
          }
        >
          {t('spaceStorageWho')}
        </Button>
      )}
      {listed && (
        <Suspense
          fallback={
            <LoadingState
              shape="row"
              count={3}
              label={t(kind ? STORAGE_CATEGORY_LABEL[kind] : 'ownStorageBiggest')}
            />
          }
        >
          <StorageItemsList
            key={listed}
            teamId={teamId}
            category={kind}
            own={own}
            revision={view.scope === 'space' ? view.summary.revision : revision}
            {...(itemsClient ? { client: itemsClient } : {})}
            {...(onOpenItem ? { onOpen: onOpenItem } : {})}
            canDelete={canDelete}
            categoryBytes={segments.find(segment => segment.category === kind)?.bytes ?? 0n}
            onChanged={reload}
          />
        </Suspense>
      )}
    </div>
  );
}
