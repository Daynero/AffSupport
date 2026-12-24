import { useCallback, useEffect, useRef, useState } from 'react';
import type { CatalogContentReceipt } from '@video-compressor/shared';
import { catalogContentApi, type CatalogContentClient } from '../../../api/catalog-content';
import { TeamApiError, type CatalogRegistryRow } from '../../../api/team';
import { Button } from '../../../components/ui/index';
import { useI18n, type TranslationKey } from '../../../i18n';
import { privateCacheActor } from '../../private-cache-scope';
import type { CatalogRowContext } from '../CatalogUpdaterRow';
import { beginCatalogUiFlow } from '../analytics';
import { REINSERT_BLOCKER_WORDS } from '../reinsert/useCatalogReinsert';
import { CATALOG_CONTENT_DONE_WORDS, CATALOG_CONTENT_SKIP_WORDS } from './catalogContentWords';
import {
  catalogContentNote,
  contentSetting,
  undoOpen,
  useCatalogContentStore,
  type CatalogContentStore
} from './catalogContentStore';
import './catalog-content.css';

/** A long value cut in the middle, where a link keeps its host at one end and its tail at the other. */
const middle = (text: string, max = 48) =>
  text.length <= max
    ? text
    : `${text.slice(0, Math.ceil(max / 2) - 1)}…${text.slice(-(Math.floor(max / 2) - 1))}`;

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
  /** «Revert» of the inserts: under way, or why it did not go. */
  const [insertsWord, setInsertsWord] = useState<'working' | TranslationKey | null>(null);
  const [states, setStates] = useState<ReadonlyMap<string, 'working' | 'changed_later' | 'failed'>>(
    () => new Map()
  );
  const snapshot = useCatalogContentStore(store);
  const working = snapshot.batch?.stage === 'applying' || snapshot.batch?.stage === 'undoing';
  // A queue that ends wrote to the journal: the lines are read again, whichever way it ended.
  const stage = snapshot.batch?.stage;
  useEffect(() => {
    if (stage === 'done' || stage === 'undone') setRevision(value => value + 1);
  }, [stage]);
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
    const flow = beginCatalogUiFlow('content', {
      count: 1,
      source: 'card',
      ...contentSetting(receipt.kind)
    });
    flow.stage('undo_requested');
    try {
      const answer = await client.undo({
        teamId,
        expectedActorId,
        changeId: receipt.changeId,
        undoId: crypto.randomUUID()
      });
      // A busy catalog answers with a skipped receipt: nothing was given back.
      if (answer.state === 'skipped' || answer.state === 'refused') {
        flow.fail('UNKNOWN');
        if (!alive.current) return;
        mark(receipt.changeId, 'failed');
        return;
      }
      flow.stage('undo_confirmed');
      flow.complete();
      if (!alive.current) return;
      mark(receipt.changeId, null);
      setRevision(value => value + 1);
      onChanged();
    } catch (error) {
      const conflict = error instanceof TeamApiError && error.code === 'SOURCE_CHANGED';
      flow.fail(conflict ? 'CONFLICT' : error instanceof TeamApiError ? error.code : 'UNKNOWN');
      if (!alive.current) return;
      mark(receipt.changeId, conflict ? 'changed_later' : 'failed');
    }
  };

  const changes = (receipts ?? []).filter(
    receipt =>
      receipt.kind !== 'undo' &&
      ['applied', 'output_pending', 'output_by_round', 'undone'].includes(receipt.state)
  );
  const previous = reinsert?.previousVideoOf?.(row) ?? null;
  const inserts = reinsert?.insertsChangeOf?.(row) ?? null;
  if (changes.length === 0 && !previous && !inserts) return null;
  const undoInserts = async () => {
    if (!reinsert?.undoInserts) return;
    setInsertsWord('working');
    const answer = await reinsert.undoInserts(
      row,
      t('catalogReinsertOutputName', { name: row.videoName.replace(/\.[^./\\]{1,8}$/u, '') })
    );
    if (answer.state === 'done') onChanged();
    if (alive.current)
      setInsertsWord(
        answer.state === 'done'
          ? null
          : answer.state === 'blocked'
            ? REINSERT_BLOCKER_WORDS[answer.blocker]
            : CATALOG_CONTENT_SKIP_WORDS.failed
      );
  };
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
      {inserts && (
        <li>
          <span className="catalog-content-name">
            {t('catalogReinsertChanged')} · {when(inserts.at)}
          </span>
          {inserts.undone ? (
            <span className="catalog-content-count catalog-content-word">
              {t('catalogContentReverted')}
            </span>
          ) : (
            <>
              {insertsWord && insertsWord !== 'working' && (
                <span className="catalog-content-count catalog-content-word">{t(insertsWord)}</span>
              )}
              <Button
                size="sm"
                variant="ghost"
                loading={insertsWord === 'working'}
                disabled={insertsWord === 'working'}
                onClick={() => void undoInserts()}
              >
                {t('catalogContentRevert')}
              </Button>
            </>
          )}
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
          undoOpen(receipt) && receipt.state !== 'undone' && local !== 'changed_later';
        const note = receipt.action
          ? catalogContentNote(receipt.action)
          : store.noteOf(receipt.changeId);
        return (
          <li key={receipt.changeId}>
            <span className="catalog-content-name">
              {receipt.kind !== 'undo' && t(CATALOG_CONTENT_DONE_WORDS[receipt.kind])}
              {receipt.createdAt ? ` · ${when(receipt.createdAt)}` : ''}
              {note && (
                <span className="catalog-content-note" title={note}>
                  {middle(note)}
                </span>
              )}
            </span>
            {word && <span className="catalog-content-count">{t(word)}</span>}
            {canRevert && working && local !== 'working' && (
              <span className="catalog-content-count">{t('catalogWordChanging')}</span>
            )}
            {canRevert && (
              <Button
                size="sm"
                variant="ghost"
                loading={local === 'working'}
                disabled={local === 'working' || working}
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
