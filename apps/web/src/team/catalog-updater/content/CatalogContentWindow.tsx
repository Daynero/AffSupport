import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode
} from 'react';
import { Copy } from 'lucide-react';
import {
  CATALOG_CONTENT_PREVIEW_LIMITS,
  catalogContentLinkOf,
  catalogContentLinkProblem,
  CATALOG_CONTENT_PLACES,
  type CatalogContentAction,
  type CatalogContentFound,
  type CatalogContentPreview,
  type CatalogContentProblemCode
} from '@video-compressor/shared';
import { catalogContentApi, type CatalogContentClient } from '../../../api/catalog-content';
import type { CatalogRegistryRow } from '../../../api/team';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import { useToasts } from '../../../components/toast';
import { Button, FormField, IconButton, Input, Progress, Tabs } from '../../../components/ui/index';
import { useI18n } from '../../../i18n';
import { privateCacheActor } from '../../private-cache-scope';
import { copyCatalogAddress } from '../../product-catalog/copyCatalogAddress';
import { TaskAttachmentPicker } from '../../tasks/TaskAttachmentPicker';
import { beginCatalogUiFlow, type CatalogUiFlow } from '../analytics';
import { CatalogWindow } from '../CatalogWindow';
import type { CatalogRowContext } from '../CatalogUpdaterRow';
import { REINSERT_BLOCKER_WORDS } from '../reinsert/useCatalogReinsert';
import {
  CATALOG_CONTENT_FIELD_WORDS,
  CATALOG_CONTENT_PROBLEM_WORDS,
  CATALOG_CONTENT_SKIP_WORDS,
  catalogsCountKey,
  linksCountKey,
  rowsCountKey
} from './catalogContentWords';
import { diffLinks } from './catalogContentDiff';
import { type CatalogContentStore, useCatalogContentStore } from './catalogContentStore';
import {
  catalogContentGoesBack,
  catalogContentProgressLine,
  catalogContentSummary,
  catalogContentSummaryLine
} from './catalogContentSummary';
import { useCatalogContentLinks, type CatalogContentLinkReader } from './useCatalogContentLinks';
import {
  CatalogContentFindForm,
  CatalogContentPriceForm,
  CatalogContentTextForm
} from './CatalogContentValueForms';
import {
  EMPTY_FIND,
  EMPTY_PRICE,
  EMPTY_TEXT,
  findAction,
  priceAction,
  textAction,
  type FindFields,
  type PriceFields,
  type TextFields,
  type ValuesResult
} from './catalogContentValues';
import './catalog-content.css';

/** The preview waits for the person to stop typing. */
export const CONTENT_PREVIEW_DELAY_MS = 300;
const NOW_LINKS_SHOWN = 5;
const LISTED = 5;

type Tab = 'link' | 'price' | 'text' | 'find' | 'video';

export interface CatalogContentWindowProps {
  teamId: string;
  /** The catalogs the window is for, as the manager lists them now. */
  rows: readonly CatalogRegistryRow[];
  store: CatalogContentStore;
  reinsert?: CatalogRowContext['reinsert'];
  /** A catalog the manager already knows to be updating or waiting: it is left out, with that word. */
  busyOf?: (row: CatalogRegistryRow) => 'updating' | 'queued' | null;
  /** Where it was opened from, for the count of uses. */
  source: 'menu' | 'selection' | 'card';
  onClose: () => void;
  client?: CatalogContentClient;
  readLinks?: CatalogContentLinkReader;
}

/** Several answers of the server (one a fifty catalogs) as the one it would have been. */
function merged(parts: readonly CatalogContentPreview[]): CatalogContentPreview {
  const found = parts.reduce<CatalogContentFound | null>(
    (sum, part) =>
      part.found
        ? (Object.fromEntries(
            CATALOG_CONTENT_PLACES.map(place => [place, (sum?.[place] ?? 0) + part.found![place]])
          ) as CatalogContentFound)
        : sum,
    null
  );
  return {
    ...(found ? { found } : {}),
    catalogs: parts.flatMap(part => part.catalogs),
    totals: {
      catalogs: parts.reduce((sum, part) => sum + part.totals.catalogs, 0),
      rows: parts.reduce((sum, part) => sum + part.totals.rows, 0)
    },
    // Rows that change the same way are one example: three equal lines say nothing more than one.
    examples: parts
      .flatMap(part => part.examples)
      .filter(
        (example, index, all) =>
          all.findIndex(
            other =>
              other.field === example.field &&
              other.before === example.before &&
              other.after === example.after
          ) === index
      )
      .slice(0, 3),
    problems: parts.flatMap(part => part.problems).slice(0, 50),
    problemCount: parts.reduce((sum, part) => sum + part.problemCount, 0)
  };
}

type PreviewState =
  | { kind: 'idle' }
  | { kind: 'loading'; last: CatalogContentPreview | null }
  | { kind: 'ready'; data: CatalogContentPreview }
  | { kind: 'error' };

/** A link with what changed in it marked: struck out before, underlined after. */
function Marked({ before, after }: { before: string; after: string }) {
  const { t } = useI18n();
  const diff = diffLinks(before, after);
  return (
    <span className="catalog-content-example">
      <span className="sr-only">{t('catalogContentWas')} </span>
      <span className="catalog-content-link">
        {diff.head}
        {diff.was && <del>{diff.was}</del>}
        {diff.tail}
      </span>
      <span className="sr-only">{t('catalogContentBecomes')} </span>
      <span className="catalog-content-link">
        <span aria-hidden="true" className="catalog-content-arrow">
          →{' '}
        </span>
        {diff.head}
        {diff.now && <ins>{diff.now}</ins>}
        {diff.tail}
      </span>
    </span>
  );
}

export function CatalogContentWindow({
  teamId,
  rows,
  store,
  reinsert,
  busyOf,
  source,
  onClose,
  client = catalogContentApi,
  readLinks
}: CatalogContentWindowProps) {
  const { t, language } = useI18n();
  const { push } = useToasts();
  const seed = useRef<string>('');
  if (!seed.current) seed.current = crypto.randomUUID();
  const snapshot = useCatalogContentStore(store);
  // A batch that is still running is shown by whichever window is open, so a window closed in the
  // middle and opened again finds the course of the work, not a form with a dead button.
  const mine =
    snapshot.batch &&
    (snapshot.batch.id === seed.current ||
      snapshot.batch.stage === 'applying' ||
      snapshot.batch.stage === 'undoing' ||
      snapshot.batch.stage === 'paused')
      ? snapshot.batch
      : null;
  const nameOf = useMemo(() => new Map(rows.map(row => [row.catalogId, row.name])), [rows]);
  // A queue that ended wrote to the catalogs: «Now» is read again, so it never shows half a batch.
  const settledStage =
    snapshot.batch && (snapshot.batch.stage === 'done' || snapshot.batch.stage === 'undone')
      ? `${snapshot.batch.id}:${snapshot.batch.stage}`
      : '';
  const links = useCatalogContentLinks(teamId, rows, readLinks, settledStage);

  const swapRows = reinsert ? rows.filter(row => reinsert.swapOffers(row)) : [];
  const tabs: Tab[] = [
    'link',
    'price',
    'text',
    'find',
    ...(swapRows.length > 0 ? (['video'] as const) : [])
  ];
  const [tab, setTab] = useState<Tab>('link');
  const [value, setValue] = useState('');
  const [priceFields, setPriceFields] = useState<PriceFields>(EMPTY_PRICE);
  const [textFields, setTextFields] = useState<TextFields>(EMPTY_TEXT);
  const [findFields, setFindFields] = useState<FindFields>(EMPTY_FIND);

  // What the fields say: the action to preview, or the one word the field answers with.
  const trimmed = catalogContentLinkOf(value.trim());
  let action: CatalogContentAction | null = null;
  let problem: CatalogContentProblemCode | null = null;
  let values: ValuesResult = { action: null, invalid: new Map() };
  if (tab === 'price') {
    values = priceAction(priceFields);
    action = values.action;
  } else if (tab === 'text') {
    values = textAction(textFields);
    action = values.action;
  } else if (tab === 'find') {
    values = findAction(findFields);
    action = values.action;
  } else if (tab === 'link' && trimmed) {
    problem = catalogContentLinkProblem(trimmed);
    if (!problem) action = { kind: 'link', mode: 'replace', value: trimmed };
  }
  const actionKey = action ? JSON.stringify(action) : '';
  const idsKey = rows.map(row => row.catalogId).join(',');

  const flow = useRef<CatalogUiFlow | null>(null);
  const started = useRef(false);
  const previewed = useRef(false);
  useEffect(() => {
    flow.current = beginCatalogUiFlow('content', { count: rows.length, source });
    return () => {
      // Closed without a change: the flow ends as cancelled; a started one is the store's.
      if (!started.current) flow.current?.cancel();
    };
    // One flow for one window.
  }, []);

  const [preview, setPreview] = useState<PreviewState>({ kind: 'idle' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!action || mine) {
      setPreview({ kind: 'idle' });
      return;
    }
    const controller = new AbortController();
    setPreview(current => ({
      kind: 'loading',
      last:
        current.kind === 'ready' ? current.data : current.kind === 'loading' ? current.last : null
    }));
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const actorId = privateCacheActor();
          if (!actorId) throw new Error('actor');
          const size = CATALOG_CONTENT_PREVIEW_LIMITS[action!.kind];
          const ids = idsKey.split(',');
          const parts: CatalogContentPreview[] = [];
          for (let from = 0; from < ids.length; from += size)
            parts.push(
              await client.preview(
                {
                  teamId,
                  expectedActorId: actorId,
                  catalogIds: ids.slice(from, from + size),
                  action: action!,
                  seed: seed.current
                },
                controller.signal
              )
            );
          if (controller.signal.aborted) return;
          const data = merged(parts);
          setPreview({ kind: 'ready', data });
          if (!previewed.current) {
            previewed.current = true;
            flow.current?.stage('preview_ready');
          }
        } catch {
          if (!controller.signal.aborted) {
            setPreview({ kind: 'error' });
            flow.current?.stage('preview_failed', 'READ_FAILED');
          }
        }
      })();
    }, CONTENT_PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // The action is read through its key: a new object with the same words asks nothing again.
  }, [actionKey, idsKey, Boolean(mine), attempt, teamId, client]);

  const data =
    preview.kind === 'ready' ? preview.data : preview.kind === 'loading' ? preview.last : null;
  const localBusy = new Map(
    rows.flatMap(row => {
      const reason = busyOf?.(row);
      return reason ? [[row.catalogId, reason] as const] : [];
    })
  );
  const ready =
    data?.catalogs.filter(
      c => c.state === 'ready' && c.problems === 0 && !localBusy.has(c.catalogId)
    ) ?? [];
  const severalLinks = new Set(
    data?.problems.filter(p => p.code === 'several_links').map(p => p.catalogId) ?? []
  );
  const skipped =
    data?.catalogs.flatMap(catalog => {
      const own = localBusy.get(catalog.catalogId);
      if (own) return [{ id: catalog.catalogId, word: CATALOG_CONTENT_SKIP_WORDS[own] }];
      if (catalog.state === 'skipped')
        return [
          { id: catalog.catalogId, word: CATALOG_CONTENT_SKIP_WORDS[skipWordOf(catalog.reason)] }
        ];
      if (catalog.problems > 0 && severalLinks.has(catalog.catalogId))
        return [{ id: catalog.catalogId, word: CATALOG_CONTENT_SKIP_WORDS.several_links }];
      return [];
    }) ?? [];
  const failing =
    data?.catalogs.filter(
      c => c.state !== 'skipped' && c.problems > 0 && !severalLinks.has(c.catalogId)
    ) ?? [];
  const nothing = preview.kind === 'ready' && ready.length === 0;
  const busy = store.busy();
  const canApply = preview.kind === 'ready' && ready.length > 0 && !busy;

  const onEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || !canApply) return;
    event.preventDefault();
    apply();
  };

  const apply = () => {
    if (!action || !canApply) return;
    started.current = true;
    flow.current?.stage('save_requested');
    flow.current?.complete();
    store.start({
      batchId: seed.current,
      action,
      catalogs: ready.map(catalog => ({
        catalogId: catalog.catalogId,
        name: nameOf.get(catalog.catalogId) ?? '',
        revision: catalog.revision
      }))
    });
  };

  const copy = (link: string) => void copyCatalogAddress({ url: link, feed: false }, { push, t });

  // «Now»: one catalog's link in full, or the summary of several.
  const distinct = useMemo(() => {
    const counts = new Map<string, number>();
    rows.forEach(row => {
      const link = links.get(row.catalogId);
      if (link) counts.set(link, (counts.get(link) ?? 0) + 1);
    });
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [rows, links]);
  const nowBlock =
    tab === 'price' || tab === 'text' || tab === 'find' ? (
      <span>{t(catalogsCountKey(language, rows.length), { count: rows.length })}</span>
    ) : rows.length === 1 ? (
      <>
        {links.get(rows[0]!.catalogId) && (
          <div className="catalog-content-now-link">
            <span className="catalog-content-link">{links.get(rows[0]!.catalogId)}</span>
            <IconButton
              size="sm"
              variant="ghost"
              label={t('catalogContentCopyLink')}
              onClick={() => copy(links.get(rows[0]!.catalogId)!)}
            >
              <Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </IconButton>
          </div>
        )}
        {tab === 'video' && <span>{rows[0]!.videoName}</span>}
      </>
    ) : (
      <>
        <span>
          {t(catalogsCountKey(language, rows.length), { count: rows.length })}
          {tab === 'link' &&
            distinct.length > 0 &&
            ` · ${t(linksCountKey(language, distinct.length), { count: distinct.length })}`}
        </span>
        {tab === 'link' && (
          <ul className="catalog-content-list">
            {distinct.slice(0, NOW_LINKS_SHOWN).map(([link, count]) => (
              <li key={link}>
                <span className="catalog-content-link">{link}</span>
                <span className="catalog-content-count">{count}</span>
              </li>
            ))}
            {distinct.length > NOW_LINKS_SHOWN && (
              <li>{t('catalogContentMore', { count: distinct.length - NOW_LINKS_SHOWN })}</li>
            )}
          </ul>
        )}
      </>
    );

  const fieldId = useId();
  const word = problem ? t(CATALOG_CONTENT_PROBLEM_WORDS[problem]) : undefined;

  const linkField: ReactNode = (
    <FormField label={t('catalogContentModeReplace')} htmlFor={fieldId} error={word}>
      <Input
        id={fieldId}
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        invalid={Boolean(problem)}
        value={value}
        onChange={event => setValue(event.target.value)}
        onBlur={() => setValue(current => current.trim())}
        onKeyDown={onEnter}
      />
    </FormField>
  );

  const form: ReactNode = (
    <>
      {tab === 'price' ? (
        <CatalogContentPriceForm
          fields={priceFields}
          onChange={setPriceFields}
          result={values}
          onEnter={onEnter}
        />
      ) : tab === 'text' ? (
        <CatalogContentTextForm
          fields={textFields}
          onChange={setTextFields}
          result={values}
          onEnter={onEnter}
        />
      ) : tab === 'find' ? (
        <CatalogContentFindForm
          fields={findFields}
          onChange={setFindFields}
          result={values}
          onEnter={onEnter}
          found={action ? (data?.found ?? null) : null}
        />
      ) : (
        linkField
      )}
      {action && (
        <section className="catalog-card-section" aria-label={t('catalogContentWillChange')}>
          <div
            className="catalog-content-preview"
            data-loading={preview.kind === 'loading' || undefined}
          >
            <div className="catalog-content-headline" aria-live="polite">
              {preview.kind === 'error' ? (
                <span className="catalog-content-bad">
                  {t('catalogContentPreviewFailed')}{' '}
                  <Button size="sm" variant="ghost" onClick={() => setAttempt(n => n + 1)}>
                    {t('catalogContentRetry')}
                  </Button>
                </span>
              ) : data ? (
                nothing ? (
                  <strong>
                    {t(
                      // A catalog left out was not searched: «no match» is said of one that was.
                      data.found &&
                        data.catalogs.some(entry => entry.state !== 'skipped') &&
                        CATALOG_CONTENT_PLACES.every(place => !data.found![place])
                        ? 'catalogContentProblemNoMatch'
                        : 'catalogContentNothing'
                    )}
                  </strong>
                ) : (
                  <strong>
                    {t('catalogContentWillChange')}:{' '}
                    {t(catalogsCountKey(language, ready.length), { count: ready.length })}
                    {localBusy.size === 0 &&
                      ` · ${t(rowsCountKey(language, data.totals.rows), { count: data.totals.rows })}`}
                  </strong>
                )
              ) : (
                <span className="catalog-content-count">{t('catalogContentChecking')}</span>
              )}
            </div>
            {preview.kind !== 'error' && data && !nothing && (
              <ul className="catalog-content-list">
                {data.examples.map(example => (
                  <li key={`${example.catalogId}-${example.row}-${example.field}`}>
                    {action?.kind === 'link' ||
                    (action?.kind === 'find' &&
                      example.field !== 'price' &&
                      example.field !== 'salePrice') ? (
                      <Marked before={example.before} after={example.after} />
                    ) : (
                      <Shown before={example.before} after={example.after} />
                    )}
                    {action?.kind === 'find' && (
                      <span className="catalog-content-count">
                        {t(CATALOG_CONTENT_FIELD_WORDS[example.field])}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {preview.kind !== 'error' && ready.some(catalog => catalog.disablesRefreshTexts) && (
            <span className="catalog-content-count">{t('catalogContentRefreshOff')}</span>
          )}
          {skipped.length > 0 && (
            <Listed
              title={t('catalogContentSkipped', { count: skipped.length })}
              items={skipped.map(item => ({
                key: item.id,
                name: nameOf.get(item.id) ?? '',
                word: t(item.word)
              }))}
            />
          )}
          {failing.length > 0 && (
            <Listed
              title={t('catalogContentWillNotPass', { count: failing.length })}
              items={failing.map(catalog => {
                // The server names at most fifty problems: a catalog past them gets the neutral word.
                const code = data?.problems.find(p => p.catalogId === catalog.catalogId)?.code;
                return {
                  key: catalog.catalogId,
                  name: nameOf.get(catalog.catalogId) ?? '',
                  word: t(code ? CATALOG_CONTENT_PROBLEM_WORDS[code] : 'catalogContentWordNotPass')
                };
              })}
            />
          )}
        </section>
      )}
    </>
  );

  const blocked = swapRows.filter(row => reinsert?.blockerOf(row));
  const free = swapRows.filter(row => !reinsert?.blockerOf(row));
  const currentVideos = useMemo(() => new Set(rows.map(row => row.videoId)), [rows]);
  const video: ReactNode = (
    <>
      <TaskAttachmentPicker
        teamId={teamId}
        attachedMaterialIds={currentVideos}
        single
        nested
        showVideoDetails
        hideRestitchOutputs
        accept={material =>
          material.category === 'video' &&
          (material.mimeType
            ? material.mimeType === 'video/mp4'
            : material.fileExtension?.toLowerCase().replace('.', '') === 'mp4')
        }
        title={t('catalogVideoSwapAction')}
        confirmLabel={() => t('catalogContentPickVideo')}
        onAdd={([picked]) => {
          if (picked && reinsert && free.length > 0)
            reinsert.openSwap(free, { materialId: picked.id, name: picked.name });
        }}
        trigger={open => (
          <div className="catalog-card-line">
            <Button
              size="sm"
              variant="outline"
              color="neutral"
              disabled={free.length === 0}
              onClick={open}
            >
              {t('catalogVideoSwapAction')}
            </Button>
            {rows.length === 1 && blocked[0] && reinsert?.blockerOf(blocked[0]) && (
              <span className="text-ink-muted">
                {t(REINSERT_BLOCKER_WORDS[reinsert.blockerOf(blocked[0])!])}
              </span>
            )}
          </div>
        )}
      />
      {rows.length > 1 && blocked.length > 0 && (
        <Listed
          title={t('catalogContentSkipped', { count: blocked.length })}
          items={blocked.map(row => ({
            key: row.catalogId,
            name: row.name,
            word: t(REINSERT_BLOCKER_WORDS[reinsert!.blockerOf(row)!])
          }))}
        />
      )}
    </>
  );

  const summary = mine ? catalogContentSummary(mine) : null;
  // A full success needs nothing more from this window: it goes, the summary and «Revert» stay
  // in the manager's strip. It stays only when something was left out, with the list of words.
  const allDone =
    mine?.id === seed.current &&
    summary &&
    ((mine.stage === 'done' && summary.skipped === 0 && summary.changed > 0) ||
      (mine.stage === 'undone' && summary.notReverted === 0));
  useEffect(() => {
    if (allDone) onClose();
  }, [allDone]);
  const result: ReactNode = mine && summary && (
    <div className="catalog-content-result">
      {(mine.stage === 'applying' || mine.stage === 'undoing' || mine.stage === 'paused') && (
        <div className="catalog-content-progress" role="status">
          <strong>{catalogContentProgressLine(mine, summary, t)}</strong>
          <Progress
            size="sm"
            value={Math.round(
              (100 *
                (catalogContentGoesBack(mine)
                  ? summary.reverted + summary.notReverted
                  : summary.changed + summary.skipped)) /
                Math.max(1, catalogContentGoesBack(mine) ? summary.undoTotal : mine.items.length)
            )}
            label={catalogContentProgressLine(mine, summary, t)}
          />
        </div>
      )}
      {mine.stage === 'paused' && (
        <div className="catalog-card-line">
          <Button size="sm" color="primary" onClick={() => store.resume()}>
            {t('catalogContentResume')}
          </Button>
          {!catalogContentGoesBack(mine) && summary.undoable > 0 && (
            <Button size="sm" variant="outline" color="neutral" onClick={() => store.undo()}>
              {t('catalogContentRevert')}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => store.dismiss()}>
            {t('catalogContentDismiss')}
          </Button>
        </div>
      )}
      {(mine.stage === 'done' || mine.stage === 'undone') && (
        <>
          <p className="catalog-content-done">
            {catalogContentSummaryLine(summary, mine.stage, t, language, mine.action.kind)}
          </p>
          <div className="catalog-card-line">
            {summary.undoable > 0 && (
              <Button size="sm" variant="outline" color="neutral" onClick={() => store.undo()}>
                {t('catalogContentRevert')}
              </Button>
            )}
            {mine.stage === 'done' && summary.skipped > 0 && (
              <Button size="sm" variant="ghost" onClick={() => store.retrySkipped()}>
                {t('catalogContentRetrySkipped')}
              </Button>
            )}
          </div>
          {summary.skipped > 0 && (
            <Listed
              all
              title={t('catalogContentSkipped', { count: summary.skipped })}
              items={mine.items
                .filter(item => item.phase === 'skipped')
                .map(item => ({
                  key: item.catalogId,
                  name: item.name,
                  word: t(CATALOG_CONTENT_SKIP_WORDS[item.skip ?? 'failed'])
                }))}
            />
          )}
          {summary.notReverted > 0 && (
            <Listed
              all
              title={t('catalogContentNotReverted', { count: summary.notReverted })}
              items={mine.items
                .filter(item => item.phase === 'changed' && item.skip)
                .map(item => ({
                  key: item.catalogId,
                  name: item.name,
                  word: t(CATALOG_CONTENT_SKIP_WORDS[item.skip!])
                }))}
            />
          )}
        </>
      )}
    </div>
  );

  // A price and an added text put nothing in another's place: they change.
  const replaces = tab === 'link' || tab === 'find';
  const finished = mine && (mine.stage === 'done' || mine.stage === 'undone');
  return (
    <CatalogWindow
      knowledgePlace="catalog-content"
      title={
        rows.length === 1
          ? t('catalogContentTitle')
          : t('catalogContentTitleMany', { count: rows.length })
      }
      size="lg"
      onClose={onClose}
      footer={
        mine ? (
          <Button color="primary" onClick={onClose}>
            {t('catalogUpdaterClose')}
          </Button>
        ) : (
          <>
            <Button color="neutral" variant="ghost" onClick={onClose}>
              {t('teamCancel')}
            </Button>
            {tab !== 'video' && (
              <Button color="primary" disabled={!canApply} onClick={apply}>
                {ready.length > 1
                  ? t(replaces ? 'catalogContentReplaceMany' : 'catalogContentChangeMany', {
                      count: ready.length
                    })
                  : t(replaces ? 'catalogContentReplace' : 'catalogContentChange')}
              </Button>
            )}
          </>
        )
      }
    >
      <div className="catalog-content">
        {tabs.length > 1 && !mine && (
          <Tabs
            variant="pill"
            size="sm"
            label={t('catalogContentTabs')}
            value={tab}
            onChange={setTab}
            items={tabs.map(id => ({
              id,
              label: t(TAB_WORDS[id])
            }))}
          />
        )}
        {!finished && !mine && (
          <section className="catalog-card-section" aria-label={t('catalogContentNow')}>
            <h3>{t('catalogContentNow')}</h3>
            {nowBlock}
          </section>
        )}
        {mine ? result : tab === 'video' ? video : form}
      </div>
    </CatalogWindow>
  );
}

const TAB_WORDS = {
  link: 'catalogContentTabLink',
  price: 'catalogContentTabPrice',
  text: 'catalogContentTabText',
  find: 'catalogContentModeFind',
  video: 'catalogContentTabVideo'
} as const;

/** A price or a text, was → became (nothing to mark inside: the whole value changed). */
function Shown({ before, after }: { before: string; after: string }) {
  const { t } = useI18n();
  return (
    <span className="catalog-content-example">
      <span className="sr-only">{t('catalogContentWas')} </span>
      <span className="catalog-content-link">{before}</span>
      <span className="sr-only">{t('catalogContentBecomes')} </span>
      <span className="catalog-content-link">
        <span aria-hidden="true" className="catalog-content-arrow">
          →{' '}
        </span>
        {after}
      </span>
    </span>
  );
}

function skipWordOf(reason: string | undefined) {
  switch (reason) {
    case 'updating':
    case 'queued':
    case 'restitch':
    case 'publication':
    case 'creating':
    case 'renaming':
    case 'editing':
    case 'gone':
    case 'no_link':
      return reason;
    default:
      return 'failed';
  }
}

/** A short list of catalogs and the word each answers with; the rest are counted, not listed. */
function Listed({
  title,
  items,
  all = false
}: {
  title: string;
  items: readonly { key: string; name: string; word: string }[];
  /** Every one is listed (a result is read to the end); otherwise a few and the rest counted. */
  all?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="catalog-content-skipped">
      <strong>{title}</strong>
      <ul className="catalog-content-list">
        {(all ? items : items.slice(0, LISTED)).map(item => (
          <li key={item.key}>
            <span className="catalog-content-name">{item.name}</span>
            <span className="catalog-content-count">{item.word}</span>
          </li>
        ))}
        {!all && items.length > LISTED && (
          <li>{t('catalogContentMore', { count: items.length - LISTED })}</li>
        )}
      </ul>
    </div>
  );
}
