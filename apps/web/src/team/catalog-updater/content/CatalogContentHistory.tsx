import { useCallback, useEffect, useRef, useState } from 'react';
import type { CatalogContentReceipt } from '@video-compressor/shared';
import { catalogContentApi, type CatalogContentClient } from '../../../api/catalog-content';
import { TeamApiError, type CatalogRegistryRow } from '../../../api/team';
import { Button } from '../../../components/ui/index';
import { useI18n } from '../../../i18n';
import { privateCacheActor } from '../../private-cache-scope';
import type { CatalogRowContext } from '../CatalogUpdaterRow';
import { CATALOG_CONTENT_SKIP_WORDS } from './catalogContentWords';
import type { CatalogContentStore } from './catalogContentStore';
import './catalog-content.css';

/** The changes made to what a catalog holds, as lines of its history: the change, when, the way back. */
export function CatalogContentHistory({
  teamId,
  row,
  when,
  store,
  reinsert,
  onChanged,
  client = catalogContentApi
}: {
  teamId: string;
  row: CatalogRegistryRow;
  when: (iso: string) => string;
  store: CatalogContentStore;
  reinsert?: CatalogRowContext['reinsert'];
  /** A change was given back: the list reads the registry again. */
  onChanged: () => void;
  client?: CatalogContentClient;
}) {
  const { t } = useI18n();
  const [receipts, setReceipts] = useState<readonly CatalogContentReceipt[] | null>(null);
  const [revision, setRevision] = useState(0);
  const [states, setStates] = useState<ReadonlyMap<string, 'working' | 'changed_later' | 'failed'>>(
    () => new Map()
  );
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const expectedActorId = privateCacheActor();
    if (!expectedActorId) return;
    client.status({ teamId, expectedActorId, catalogId: row.catalogId }, controller.signal).then(
      answer => {
        if (!controller.signal.aborted) setReceipts(answer.receipts);
      },
      () => {
        // The history of attempts below is the page's own; a line that did not come is just absent.
        if (!controller.signal.aborted) setReceipts([]);
      }
    );
    return () => controller.abort();
  }, [client, row.catalogId, teamId, revision]);

  const mark = useCallback(
    (changeId: string, state: 'working' | 'changed_later' | 'failed' | null) =>
      setStates(current => {
        const next = new Map(current);
        if (state) next.set(changeId, state);
        else next.delete(changeId);
        return next;
      }),
    []
  );
  const revert = async (receipt: CatalogContentReceipt) => {
    const expectedActorId = privateCacheActor();
    if (!expectedActorId || store.busy()) return;
    mark(receipt.changeId, 'working');
    try {
      await client.undo({
        teamId,
        expectedActorId,
        changeId: receipt.changeId,
        undoId: crypto.randomUUID()
      });
      if (!alive.current) return;
      mark(receipt.changeId, null);
      setRevision(value => value + 1);
      onChanged();
    } catch (error) {
      if (!alive.current) return;
      mark(
        receipt.changeId,
        error instanceof TeamApiError && error.code === 'SOURCE_CHANGED'
          ? 'changed_later'
          : 'failed'
      );
    }
  };

  const changes = (receipts ?? []).filter(
    receipt =>
      receipt.kind === 'link' &&
      ['applied', 'output_pending', 'output_by_round', 'undone'].includes(receipt.state)
  );
  const previous = reinsert?.previousVideoOf?.(row) ?? null;
  if (changes.length === 0 && !previous) return null;
  return (
    <ul className="catalog-content-list" aria-label={t('catalogContentHistory')}>
      {previous && reinsert && (
        <li>
          <span className="catalog-content-name">
            {t('catalogContentWasVideo', { name: previous.name })}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              reinsert.openSwap([row], { materialId: previous.materialId, name: previous.name })
            }
          >
            {t('catalogContentRevert')}
          </Button>
        </li>
      )}
      {changes.map(receipt => {
        const local = states.get(receipt.changeId);
        const word =
          local === 'changed_later' || receipt.undoBlocked === 'changed_later'
            ? CATALOG_CONTENT_SKIP_WORDS.changed_later
            : local === 'failed'
              ? CATALOG_CONTENT_SKIP_WORDS.failed
              : receipt.undoBlocked === 'gone'
                ? CATALOG_CONTENT_SKIP_WORDS.gone
                : receipt.state === 'undone'
                  ? 'catalogContentReverted'
                  : null;
        const canRevert =
          receipt.undoable && receipt.state !== 'undone' && local !== 'changed_later';
        return (
          <li key={receipt.changeId}>
            <span className="catalog-content-name">
              {t('catalogContentDoneLink')}
              {receipt.createdAt ? ` · ${when(receipt.createdAt)}` : ''}
            </span>
            {word && <span className="catalog-content-count">{t(word)}</span>}
            {canRevert && (
              <Button
                size="sm"
                variant="ghost"
                loading={local === 'working'}
                disabled={local === 'working'}
                onClick={() => void revert(receipt)}
              >
                {t('catalogContentRevert')}
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
