import { useAgentLock } from '../../agent-lock/AgentLockProvider';
import { useRestitchExecutor } from './useRestitchExecutor';
import { Check, Copy, ExternalLink, Pencil, Split, Trash2, X } from 'lucide-react';
import { TeamApiError, launchApi, teamApi } from '../../api/team';
import { requireCompletedFileOperation } from '../materials/file-operation-outcome';
import { useEffect, useRef, useState } from 'react';
import {
  balanceCopies,
  catalogNameValues,
  draftCreatives,
  productCatalogName,
  renderLaunchName,
  type CatalogNameField,
  type LaunchDraft,
  type LaunchNameBlock
} from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { isR2Space } from '../../api/space-storage';
import { quickCatalogApi, type QuickCatalogReceipt } from '../../api/quick-catalogs';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  IconButton,
  Input,
  Modal,
  Spinner,
  type RestitchDurationValue
} from '../../components/ui/index';
import { LaunchRestitchDurationField } from './LaunchRestitchDurationField';
import { quickCatalogCountKey, useI18n } from '../../i18n';
import { teamErrorMessage, teamErrorMessageFor } from '../errors';
import { LaunchCreativePicker } from './LaunchCreativePicker';
import { spaceRouteFor } from '../SpaceSettingsLink';
import { navigateTo } from '../../lib/navigation';
import { withSeedCreatives, type LaunchSeed } from './launchSeed';
import { creativesPatch } from './launchCreatives';

type Row = { id: string; sourceLink: string; config: LaunchDraft };
const blank = (productCount: number): Row => ({
  id: crypto.randomUUID(),
  sourceLink: '',
  config: {
    method: 'catalog',
    catalog: {
      productCount,
      restitchEnabled: false,
      finalDurationMode: 'random-30-40',
      customFinalDurationSeconds: null
    }
  }
});

/**
 * Every row of several creatives becomes one row per creative, its link kept (owner,
 * 2026-12-05): two links of two videos each are four catalogs, two per link, one video in each.
 * A row of one creative stays as it is, in its place.
 */
export function splitRowsByCreative(rows: readonly Row[]): Row[] {
  return rows.flatMap(row => {
    const creatives = draftCreatives(row.config);
    if (creatives.length < 2) return [row];
    return creatives.map(creative => ({
      id: crypto.randomUUID(),
      sourceLink: row.sourceLink,
      config: {
        ...row.config,
        ...creativesPatch(
          row.config,
          [{ ...creative, pinned: null }],
          row.config.creativeKind ?? null
        )
      }
    }));
  });
}

const CANCEL_WAKE = 'soty:quick-catalog-cancel';

const filled = (row: Row) => Boolean(row.sourceLink.trim() || draftCreatives(row.config).length);
/** What keeps a started row from generating; a fully empty row is simply skipped. */
const problemsOf = (row: Row) =>
  filled(row)
    ? {
        link: !/^https?:\/\//iu.test(row.sourceLink.trim()),
        creative: draftCreatives(row.config).length === 0
      }
    : { link: false, creative: false };

/**
 * The name the server will give this row's catalog: the same renderer and values as
 * drive-ops/quick-catalogs.ts, the space's catalog template (or the standing default when the
 * space has none), the first creative and `+N` for the rest. Offer and buyer are not known
 * here, so a template that uses them shows those parts only once the catalog exists.
 * The variant reads `N`: it is the video's next number across the whole space, taken when the
 * catalog is made, so rows of one batch and other launches share it (beta 2026-12-02: a row
 * and its duplicate both previewed `_v1_` and got v2 and v1). The result row shows the real one.
 */
const VARIANT_PROBE = 987_654_321;
const unknownVariant = (name: string) => name.split(String(VARIANT_PROBE)).join('N');

export function quickCatalogName(
  row: Row,
  ordinal: number,
  template: readonly LaunchNameBlock<CatalogNameField>[] | null,
  date: string
): string | null {
  const creatives = draftCreatives(row.config);
  const first = creatives[0]?.alias.trim();
  if (!first) return null;
  if (!template)
    return unknownVariant(productCatalogName(first, VARIANT_PROBE, creatives.length - 1));
  const { name } = renderLaunchName(
    template,
    catalogNameValues({
      fileName: first,
      creativeCount: creatives.length,
      variant: VARIANT_PROBE,
      ordinal,
      date
    }),
    512
  );
  return name ? unknownVariant(name) : null;
}

const cancelPrefix = (teamId: string, actorId: string) =>
  `soty.quick-catalog-cancel.${teamId}.${actorId}.`;

/**
 * A refusal the server will repeat word for word: retrying it only burns requests.
 * `INVALID_RESPONSE` is left out on purpose — the request may have landed and only its
 * answer was unreadable, so the attempt key is still the way to find it again.
 */
function isFinalRefusal(cause: unknown): boolean {
  return cause instanceof TeamApiError && !cause.retryable && cause.code !== 'INVALID_RESPONSE';
}

export function useQuickCatalogCancellation(teamId: string, actorId: string | null) {
  useEffect(() => {
    if (!actorId) return;
    const prefix = cancelPrefix(teamId, actorId);
    let disposed = false;
    let active = false;
    const flush = async () => {
      if (active || disposed) return;
      active = true;
      try {
        const keys = Object.keys(localStorage)
          .filter(key => key.startsWith(prefix))
          .slice(0, 10);
        for (const key of keys) {
          if (disposed) break;
          try {
            await quickCatalogApi.cancel(teamId, actorId, key.slice(prefix.length));
            localStorage.removeItem(key);
          } catch (cause) {
            // A refusal (no permission, a finished attempt) is final: retrying it every two
            // seconds forever helps nobody. Anything else is retried after reconnect.
            if (cause instanceof TeamApiError && !cause.retryable) localStorage.removeItem(key);
          }
        }
      } finally {
        active = false;
      }
    };
    void flush();
    const wake = () => void flush();
    window.addEventListener(CANCEL_WAKE, wake);
    window.addEventListener('online', wake);
    const interval = window.setInterval(wake, 2000);
    return () => {
      disposed = true;
      window.removeEventListener(CANCEL_WAKE, wake);
      window.removeEventListener('online', wake);
      window.clearInterval(interval);
    };
  }, [teamId, actorId]);
}

export function QuickCatalogs({
  onNameTemplate,
  teamId,
  actorId,
  defaults,
  canRename,
  templateRevision = 0,
  openAttempt,
  seed,
  onClose
}: {
  /** A batch opened from the list (US1.9), instead of the one this browser remembers. */
  openAttempt?: string;
  /** Explorer's selection: a new batch, its first row holding these files as creatives. */
  seed?: LaunchSeed;
  onNameTemplate?: () => void;
  /** Bumped when the name template was just changed, so the row names are read again. */
  templateRevision?: number;
  teamId: string;
  actorId: string;
  defaults: LaunchDraft['catalog'];
  canRename: boolean;
  onClose: () => void;
}) {
  const { t, language } = useI18n();
  const productCount = defaults?.productCount ?? 100;
  const storageKey = `soty.quick-catalogs.${teamId}.${actorId}`;
  /** Whether this row's videos are re-stitched: pictures never are. */
  const restitchApplies = (row: Row) => (row.config.creativeKind ?? 'video') === 'video';
  const [rows, setRows] = useState<Row[]>(() => {
    const first = blank(productCount);
    if (!seed) return [first];
    return [{ ...first, config: withSeedCreatives(first.config, seed.materials, seed.kind) }];
  });
  /**
   * 062 US3.3: at least one variation per video. A row of several videos gets that many
   * anyway, and the field showed 1 over it (beta 2026-12-02); it now shows what will be made.
   */
  const minVariations = Math.max(
    1,
    ...rows.filter(restitchApplies).map(row => draftCreatives(row.config).length)
  );
  const [restitch, setRestitch] = useState(defaults?.restitchEnabled ?? false);
  // 077: who would re-stitch, known before Start instead of from the rows after it.
  const agentLock = useAgentLock();
  const executor = useRestitchExecutor(teamId, restitch);
  const [variationCount, setVariationCount] = useState(defaults?.videoVariationCount ?? 1);
  // A selection brought from Explorer is a new batch: the remembered one stays in the list.
  const [attempt, setAttemptState] = useState<string | null>(
    () => openAttempt ?? (seed ? null : localStorage.getItem(storageKey))
  );
  /** Rows canceled here and not yet canceled in a read: shown canceled at once (US2.6). */
  const [canceledRows, setCanceledRows] = useState<ReadonlySet<number>>(new Set());
  const currentAttempt = useRef(attempt);
  const setAttempt = (key: string | null) => {
    currentAttempt.current = key;
    setAttemptState(key);
  };
  const [rename, setRename] = useState<{ id: string; name: string; key: string } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [receipt, setReceipt] = useState<QuickCatalogReceipt | null>(null);
  const [error, setError] = useState<unknown>();
  /** The server has no attempt under the remembered key: it never arrived. */
  const [missing, setMissing] = useState(false);
  /** Set by the first refused «Згенерувати»: from then on a row says what it still lacks. */
  const [checked, setChecked] = useState(false);
  const [duration, setDuration] = useState<RestitchDurationValue>(() => ({
    finalDurationMode: defaults?.finalDurationMode ?? 'random-30-40',
    customFinalDurationSeconds: defaults?.customFinalDurationSeconds ?? 2700,
    ...(defaults?.finalDurationRangeSeconds
      ? { finalDurationRangeSeconds: defaults.finalDurationRangeSeconds }
      : {})
  }));
  const [copiedAll, setCopiedAll] = useState<'copied' | 'failed' | null>(null);
  const [copiedRow, setCopiedRow] = useState<{
    ordinal: number;
    outcome: 'copied' | 'failed';
  } | null>(null);
  const [busy, setBusy] = useState(false);
  /** `undefined` while unknown: then no row shows a name rather than a wrong one. */
  const [template, setTemplate] = useState<
    readonly LaunchNameBlock<CatalogNameField>[] | null | undefined
  >();
  useEffect(() => {
    let current = true;
    setTemplate(undefined);
    void launchApi
      .nameTemplates(teamId)
      .then(value => {
        if (current) setTemplate(value?.catalog ?? null);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [teamId, templateRevision]);
  // The server dates the name by the attempt's UTC day.
  const today = new Date().toISOString().slice(0, 10);
  const previewNames = rows.map((row, index) =>
    template === undefined || !filled(row)
      ? null
      : quickCatalogName(row, rows.slice(0, index + 1).filter(filled).length, template, today)
  );
  const filledCount = rows.filter(filled).length;
  const active = useRef<string | null>(null);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const frozen = useRef<{ key: string; rows: Record<string, unknown>[] } | null>(null);
  const stuck = Boolean(attempt) && !receipt && missing && !frozen.current && !busy;
  const rowState = (row: { ordinal: number; state: string }) =>
    canceledRows.has(row.ordinal) ? 'canceled' : row.state;
  const terminal =
    receipt?.canceled ||
    Boolean(receipt?.rows.every(row => ['ready', 'failed', 'canceled'].includes(rowState(row))));
  const readyCount = receipt?.rows.filter(row => rowState(row) === 'ready').length ?? 0;

  useEffect(() => {
    if (!attempt || terminal) return;
    let disposed = false;
    let timer: number | undefined;
    const observe = async () => {
      try {
        const result = await quickCatalogApi.read(teamId, attempt);
        if (!disposed && currentAttempt.current === attempt) {
          setMissing(result === null);
          if (result) {
            setReceipt(result);
            setError(undefined);
          }
        }
      } catch (cause) {
        if (!disposed && currentAttempt.current === attempt) {
          setError(cause);
          // A refusal the server will repeat: the way out is to start over, not to wait.
          if (isFinalRefusal(cause)) setMissing(true);
        }
      } finally {
        if (!disposed && currentAttempt.current === attempt)
          timer = window.setTimeout(() => void observe(), 1500);
      }
    };
    void observe();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [attempt, teamId, terminal]);

  // A finished batch stays in the launch list; remembered, it came back over the form every
  // time «Швидкі каталоги» was opened for a new one (beta 2026-12-02). Still shown here.
  useEffect(() => {
    if (terminal && attempt && localStorage.getItem(storageKey) === attempt)
      localStorage.removeItem(storageKey);
  }, [attempt, storageKey, terminal]);

  const update = (id: string, change: (row: Row) => Row) =>
    setRows(current => current.map(row => (row.id === id ? change(row) : row)));

  async function submit() {
    if (active.current) return;
    if (!frozen.current) {
      const nonempty = rows.filter(filled);
      const invalid = nonempty
        .filter(row => {
          const problems = problemsOf(row);
          return problems.link || problems.creative;
        })
        .map(row => row.id);
      setChecked(true);
      if (invalid.length || !nonempty.length) {
        inputs.current.get(invalid[0] ?? rows[0]!.id)?.focus();
        return;
      }
      const requestRows = nonempty.map(row => {
        const creativeKind = row.config.creativeKind ?? 'video';
        const picked = draftCreatives(row.config);
        const rowCount = Math.max(productCount, picked.length);
        const creatives = balanceCopies(picked, rowCount).map(({ materialId, alias, copies }) => ({
          materialId,
          alias,
          copies
        }));
        const makeVariants = restitch && restitchApplies(row);
        return {
          sourceLink: row.sourceLink.trim(),
          videoMaterialId: creatives[0]!.materialId,
          creatives,
          creativeKind,
          productCount: rowCount,
          catalogImageContractVersion: 3,
          catalogVideoProtocolVersion: 1,
          restitchEnabled: makeVariants,
          videoVariationCount: makeVariants ? Math.max(variationCount, creatives.length) : 1,
          videoPublication: { mode: 'immediate' },
          ...(makeVariants
            ? {
                restitchDuration: {
                  finalDurationMode: duration.finalDurationMode,
                  customFinalDurationSeconds: duration.customFinalDurationSeconds ?? 2700,
                  ...(duration.finalDurationRangeSeconds
                    ? { finalDurationRangeSeconds: duration.finalDurationRangeSeconds }
                    : {})
                }
              }
            : {})
        };
      });
      frozen.current = { key: crypto.randomUUID(), rows: requestRows };
    }
    const { key, rows: submitted } = frozen.current;
    active.current = key;
    setBusy(true);
    setError(undefined);
    try {
      localStorage.setItem(storageKey, key);
      setAttempt(key);
      const confirmed = await quickCatalogApi.submit(teamId, actorId, key, submitted);
      if (currentAttempt.current === key) {
        setReceipt(current => (current?.attemptKey === key ? current : confirmed));
      }
    } catch (cause) {
      if (active.current === key) {
        setError(cause);
        // Refused outright: nothing was admitted, so the rows go back to the form to be fixed
        // rather than leaving a "pending" that no server will ever answer.
        if (isFinalRefusal(cause)) discardAttempt();
      }
    } finally {
      if (active.current === key) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  /** Fence the attempt (R2 spaces), so a late admission is canceled, then forget it. */
  function cancelAttempt() {
    if (attempt) localStorage.setItem(cancelPrefix(teamId, actorId) + attempt, '1');
    window.dispatchEvent(new Event(CANCEL_WAKE));
    active.current = null;
    setBusy(false);
    setError(undefined);
    discardAttempt();
  }

  /** One row out: it shows canceled at once; the server cleans up what it made. */
  async function cancelRow(ordinal: number) {
    if (!attempt) return;
    const key = attempt;
    setCanceledRows(current => new Set(current).add(ordinal));
    setRename(current =>
      current && receipt?.rows[ordinal - 1]?.catalogId === current.id ? null : current
    );
    try {
      const result = await quickCatalogApi.cancelRow(teamId, actorId, key, ordinal);
      if (currentAttempt.current === key) setReceipt(result);
    } catch (cause) {
      if (currentAttempt.current !== key) return;
      // NOT_FOUND: the row is gone already — nothing left to undo on screen.
      if (cause instanceof TeamApiError && cause.code === 'NOT_FOUND') return;
      setCanceledRows(current => {
        const next = new Set(current);
        next.delete(ordinal);
        return next;
      });
      setError(cause);
    }
  }

  /** Forget the attempt and return to the (still filled) form. */
  function discardAttempt() {
    // A batch opened from the list is not the one this browser remembers.
    if (localStorage.getItem(storageKey) === currentAttempt.current)
      localStorage.removeItem(storageKey);
    setCanceledRows(new Set());
    frozen.current = null;
    setMissing(false);
    setReceipt(null);
    setAttempt(null);
  }

  /** A row's link to the clipboard; the button says copied, or that it could not. */
  async function copyLink(ordinal: number, url: string) {
    let outcome: 'copied' | 'failed' = 'copied';
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      outcome = 'failed';
    }
    setCopiedRow({ ordinal, outcome });
    window.setTimeout(
      () => setCopiedRow(current => (current?.ordinal === ordinal ? null : current)),
      1500
    );
  }

  async function copyAll() {
    const ready =
      receipt?.rows.filter(row => rowState(row) === 'ready' && row.name && row.url) ?? [];
    try {
      await navigator.clipboard.writeText(ready.map(row => `${row.name} — ${row.url}`).join('\n'));
      setCopiedAll('copied');
    } catch {
      setCopiedAll('failed');
    }
    window.setTimeout(() => setCopiedAll(null), 1500);
  }

  async function saveName() {
    if (!attempt || !rename || !rename.name.trim() || renaming) return;
    setRenaming(true);
    setError(undefined);
    try {
      requireCompletedFileOperation(
        await teamApi.renameMaterial({
          teamId,
          materialId: rename.id,
          newName: rename.name.trim(),
          conflictMode: 'cancel',
          idempotencyKey: rename.key
        })
      );
      const refreshed = await quickCatalogApi.read(teamId, attempt);
      if (currentAttempt.current === attempt && refreshed) setReceipt(refreshed);
      setRename(null);
    } catch (cause) {
      if (currentAttempt.current === attempt) setError(cause);
    } finally {
      setRenaming(false);
    }
  }

  return (
    <Modal
      title={t('quickCatalogs')}
      className="launch-name-modal quick-catalogs-modal"
      size="xl"
      onClose={onClose}
      // Videos brought from Explorer, a typed link, a batch being sent: a click beside the
      // window closed it and all of that was gone (owner, 2026-12-05).
      closeOnBackdrop={!busy && !(attempt === null && rows.some(filled))}
      footer={
        attempt ? (
          <>
            {readyCount > 0 && (
              <Button className="mr-auto" variant="ghost" onClick={() => void copyAll()}>
                {copiedAll === 'copied' ? (
                  <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                ) : (
                  <Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                )}
                {t(
                  copiedAll === 'copied'
                    ? 'launchesCopied'
                    : copiedAll === 'failed'
                      ? 'quickCatalogCopyAllFailed'
                      : 'quickCatalogCopyAll'
                )}
              </Button>
            )}
            {!receipt && frozen.current && !busy && (
              <Button variant="ghost" onClick={() => void submit()}>
                {t('retry')}
              </Button>
            )}
            {!terminal && !stuck && isR2Space(teamId) && (
              <Button variant="ghost" onClick={cancelAttempt}>
                {readyCount > 0 ? t('quickCatalogCancelAll', { count: readyCount }) : t('cancel')}
              </Button>
            )}
            {/* Done too: links copied, the way out is plain, not only «another batch». */}
            <Button variant="ghost" onClick={onClose}>
              {t('quickCatalogClose')}
            </Button>
            {terminal && (
              <Button variant="primary" onClick={discardAttempt}>
                {t('quickCatalogNew')}
              </Button>
            )}
          </>
        ) : (
          <>
            {onNameTemplate && (
              <Button className="mr-auto" variant="ghost" onClick={onNameTemplate}>
                <Pencil size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                {t('quickCatalogNameTemplate')}
              </Button>
            )}
            <Button variant="ghost" onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              locked={restitch && executor === 'none'}
              onClick={() =>
                restitch && executor === 'none'
                  ? agentLock.explain({ subject: t('quickCatalogRestitch') })
                  : void submit()
              }
            >
              {filledCount > 0
                ? t(quickCatalogCountKey(language, filledCount), { count: filledCount })
                : t('quickCatalogGenerate')}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-3">
        {error !== undefined && (
          <Alert color="error" live="alert">
            {teamErrorMessageFor(error, t)}
          </Alert>
        )}
        {attempt ? (
          <>
            {receipt ? (
              <ol className="m-0 flex list-none flex-col gap-2 p-0" aria-live="polite">
                {receipt.rows.map(row => (
                  <li
                    key={row.ordinal}
                    className="flex min-w-0 flex-col gap-2 rounded-sm border p-3"
                    data-state={rowState(row)}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <strong className="shrink-0 text-caption">
                        {t('quickCatalogRowTitle', { number: row.ordinal })}
                      </strong>
                      {rename && rename.id === row.catalogId ? (
                        <form
                          className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
                          onSubmit={event => {
                            event.preventDefault();
                            void saveName();
                          }}
                        >
                          <Input
                            aria-label={t('launchNameCatalog')}
                            value={rename.name}
                            disabled={renaming}
                            onChange={event =>
                              setRename({
                                ...rename,
                                name: event.currentTarget.value,
                                key: crypto.randomUUID()
                              })
                            }
                          />
                          <Button
                            type="submit"
                            size="sm"
                            variant="primary"
                            disabled={renaming || !rename.name.trim()}
                          >
                            {t('launchNameSave')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={renaming}
                            onClick={() => setRename(null)}
                          >
                            {t('cancel')}
                          </Button>
                        </form>
                      ) : rowState(row) === 'ready' && row.name ? (
                        <>
                          <span className="min-w-0 truncate" title={row.name}>
                            {row.name}
                          </span>
                          {canRename && isR2Space(teamId) && row.catalogId && (
                            <IconButton
                              size="sm"
                              label={t('quickCatalogRename', { name: row.name })}
                              disabled={renaming}
                              onClick={() =>
                                setRename({
                                  id: row.catalogId!,
                                  name: row.name!,
                                  key: crypto.randomUUID()
                                })
                              }
                            >
                              <Pencil
                                size={ICON_SIZE}
                                strokeWidth={ICON_STROKE}
                                aria-hidden="true"
                              />
                            </IconButton>
                          )}
                        </>
                      ) : rowState(row) === 'failed' ? (
                        <Badge color="error">
                          {row.errorCode
                            ? teamErrorMessage(
                                row.errorCode,
                                t,
                                isR2Space(teamId) ? 'r2' : undefined
                              )
                            : t('quickCatalogFailed')}
                        </Badge>
                      ) : rowState(row) === 'canceled' ? (
                        <Badge>{t('quickCatalogCanceled')}</Badge>
                      ) : (
                        <span className="flex items-center gap-2 text-caption text-ink-muted">
                          <Spinner />
                          {/* All variations ready: what is left is the catalog itself. */}
                          {row.videoProgress && row.videoProgress.done < row.videoProgress.total
                            ? t('quickCatalogRestitching', {
                                done: row.videoProgress.done,
                                total: row.videoProgress.total
                              })
                            : t('quickCatalogPending')}
                        </span>
                      )}
                      {isR2Space(teamId) && !receipt.canceled && rowState(row) !== 'canceled' && (
                        <IconButton
                          size="sm"
                          className="ml-auto"
                          label={t('quickCatalogRemoveRow', { number: row.ordinal })}
                          onClick={() => void cancelRow(row.ordinal)}
                        >
                          <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                        </IconButton>
                      )}
                    </div>
                    {rowState(row) === 'ready' && row.url && (
                      <div className="flex min-w-0 items-center gap-1">
                        <a
                          href={row.url}
                          target="_blank"
                          rel="noreferrer"
                          title={row.url}
                          className="min-w-0 flex-1 truncate text-caption text-ink-muted"
                        >
                          {row.url}
                        </a>
                        <IconButton
                          size="sm"
                          label={t(
                            copiedRow?.ordinal !== row.ordinal
                              ? 'quickCatalogCopyLink'
                              : copiedRow.outcome === 'copied'
                                ? 'launchesCopied'
                                : 'quickCatalogCopyAllFailed'
                          )}
                          onClick={() => void copyLink(row.ordinal, row.url!)}
                        >
                          {copiedRow?.ordinal === row.ordinal && copiedRow.outcome === 'copied' ? (
                            <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                          ) : (
                            <Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                          )}
                        </IconButton>
                        <IconButton
                          size="sm"
                          label={t('quickCatalogOpenLink')}
                          onClick={() => window.open(row.url!, '_blank', 'noopener,noreferrer')}
                        >
                          <ExternalLink
                            size={ICON_SIZE}
                            strokeWidth={ICON_STROKE}
                            aria-hidden="true"
                          />
                        </IconButton>
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            ) : stuck ? (
              // After a reload the rows of a submit that never arrived are gone and the server
              // has nothing under the key: without this the page would wait for ever.
              <Alert
                color="warning"
                live="status"
                action={
                  <Button size="sm" onClick={isR2Space(teamId) ? cancelAttempt : discardAttempt}>
                    {t('quickCatalogStartOver')}
                  </Button>
                }
              >
                {t('quickCatalogNotReceived')}
              </Alert>
            ) : (
              <p role="status" className="flex items-center gap-2 text-caption text-ink-muted">
                <Spinner />
                {t('quickCatalogPending')}
              </p>
            )}
          </>
        ) : (
          <>
            {rows.map((row, index) => {
              const name = previewNames[index] ?? null;
              return (
                <div key={row.id} className="flex min-w-0 flex-col gap-3 rounded-sm border p-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <strong className="shrink-0 text-caption">
                      {t('quickCatalogRowTitle', { number: index + 1 })}
                    </strong>
                    {name && (
                      <span
                        className="min-w-0 truncate text-caption text-ink-muted"
                        title={name}
                        data-testid="quick-catalog-name"
                      >
                        {name}
                      </span>
                    )}
                    <div className="ml-auto flex shrink-0 gap-1">
                      <IconButton
                        size="sm"
                        label={t('quickCatalogDuplicate')}
                        disabled={rows.length >= 100}
                        onClick={() => {
                          setRows(current => {
                            if (current.length >= 100) return current;
                            const from = current.findIndex(candidate => candidate.id === row.id);
                            if (from < 0) return current;
                            const copy = { ...current[from]!, id: crypto.randomUUID() };
                            return [
                              ...current.slice(0, from + 1),
                              copy,
                              ...current.slice(from + 1)
                            ];
                          });
                        }}
                      >
                        <Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                      </IconButton>
                      <IconButton
                        size="sm"
                        label={t('quickCatalogRemove')}
                        disabled={rows.length === 1}
                        onClick={() => {
                          setRows(current =>
                            current.length > 1
                              ? current.filter(candidate => candidate.id !== row.id)
                              : current
                          );
                        }}
                      >
                        <Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                      </IconButton>
                    </div>
                  </div>
                  <label className="flex min-w-0 flex-col gap-1">
                    <span className="text-caption font-medium">{t('quickCatalogLink')}</span>
                    <Input
                      ref={input => {
                        if (input) inputs.current.set(row.id, input);
                        else inputs.current.delete(row.id);
                      }}
                      type="url"
                      placeholder="https://"
                      aria-label={`${t('quickCatalogLink')} ${index + 1}`}
                      value={row.sourceLink}
                      invalid={checked && problemsOf(row).link}
                      onChange={event => {
                        const sourceLink = event.currentTarget.value;
                        update(row.id, current => ({ ...current, sourceLink }));
                      }}
                    />
                  </label>
                  <LaunchCreativePicker
                    compact
                    teamId={teamId}
                    config={row.config}
                    disabled={busy}
                    onChange={patch =>
                      update(row.id, current => ({
                        ...current,
                        config: { ...current.config, ...patch }
                      }))
                    }
                  />
                  {checked && (problemsOf(row).link || problemsOf(row).creative) && (
                    <p className="m-0 text-caption text-error-text" role="alert">
                      {[
                        problemsOf(row).link && t('quickCatalogNeedLink'),
                        problemsOf(row).creative && t('quickCatalogNeedCreative')
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  )}
                  {restitch && row.config.creativeKind === 'image' && (
                    <p className="m-0 text-caption text-ink-muted">
                      {t('quickCatalogImagesNoRestitch')}
                    </p>
                  )}
                </div>
              );
            })}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={rows.length >= 100}
                onClick={() => {
                  setRows(current =>
                    current.length < 100 ? [...current, blank(productCount)] : current
                  );
                }}
              >
                {t('quickCatalogAdd')}
              </Button>
              {rows.some(row => draftCreatives(row.config).length > 1) && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || splitRowsByCreative(rows).length > 100}
                  title={t('quickCatalogSplitHint')}
                  onClick={() => setRows(current => splitRowsByCreative(current))}
                >
                  <Split size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  {t('quickCatalogSplit')}
                </Button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Checkbox
                label={t('quickCatalogRestitch')}
                checked={restitch}
                onChange={setRestitch}
              />
              {restitch && (
                <label className="flex items-center gap-2 text-caption">
                  <span>{t('quickCatalogVariations')}</span>
                  <Input
                    type="number"
                    width="narrow"
                    aria-label={t('quickCatalogVariations')}
                    min={minVariations}
                    max={productCount}
                    value={Math.max(variationCount, minVariations)}
                    onChange={event => {
                      const value = event.currentTarget.valueAsNumber;
                      if (
                        Number.isSafeInteger(value) &&
                        value >= minVariations &&
                        value <= productCount
                      )
                        setVariationCount(value);
                    }}
                  />
                  <span className="text-ink-muted">
                    {t('quickCatalogVariationsMax', { max: productCount })}
                  </span>
                </label>
              )}
              {restitch && (
                // 079 US1.5: the rest of the re-stitch comes from the space's settings (071);
                // they open over this dialog, which keeps the table as it is.
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    navigateTo(spaceRouteFor(teamId, { kind: 'settings', tab: 'restitch' }))
                  }
                >
                  {t('quickCatalogRestitchSettings')}
                </Button>
              )}
            </div>
            {restitch && (executor === 'none' || executor === 'background') && (
              <p className="text-caption text-ink-muted" role="status">
                {t(executor === 'none' ? 'restitchExecutorNone' : 'restitchExecutorBackground')}
              </p>
            )}
            {restitch && (
              <LaunchRestitchDurationField
                value={duration}
                onChange={setDuration}
                disabled={busy}
              />
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
