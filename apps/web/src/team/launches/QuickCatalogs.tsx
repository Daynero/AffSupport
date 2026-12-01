import { teamApi } from '../../api/team';
import { requireCompletedFileOperation } from '../materials/file-operation-outcome';
import { useEffect, useRef, useState } from 'react';
import { balanceCopies, draftCreatives, type LaunchDraft } from '@video-compressor/shared';
import { isR2Space } from '../../api/space-storage';
import { quickCatalogApi, type QuickCatalogReceipt } from '../../api/quick-catalogs';
import { Button, Checkbox, Input, Modal } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { LaunchCreativePicker } from './LaunchCreativePicker';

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

const CANCEL_WAKE = 'soty:quick-catalog-cancel';

const cancelPrefix = (teamId: string, actorId: string) =>
  `soty.quick-catalog-cancel.${teamId}.${actorId}.`;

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
          } catch {
            // The persisted key is retried by the same actor after reconnect.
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
  onClose
}: {
  onNameTemplate?: () => void;
  teamId: string;
  actorId: string;
  defaults: LaunchDraft['catalog'];
  canRename: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const productCount = defaults?.productCount ?? 100;
  const storageKey = `soty.quick-catalogs.${teamId}.${actorId}`;
  const [rows, setRows] = useState<Row[]>(() => [blank(productCount)]);
  const [restitch, setRestitch] = useState(defaults?.restitchEnabled ?? false);
  const [variationCount, setVariationCount] = useState(defaults?.videoVariationCount ?? 1);
  const [attempt, setAttemptState] = useState<string | null>(() =>
    localStorage.getItem(storageKey)
  );
  const currentAttempt = useRef(attempt);
  const setAttempt = (key: string | null) => {
    currentAttempt.current = key;
    setAttemptState(key);
  };
  const [rename, setRename] = useState<{ id: string; name: string; key: string } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [receipt, setReceipt] = useState<QuickCatalogReceipt | null>(null);
  const [error, setError] = useState<unknown>();
  const [invalidRows, setInvalidRows] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const active = useRef<string | null>(null);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const frozen = useRef<{ key: string; rows: Record<string, unknown>[] } | null>(null);
  const terminal =
    receipt?.canceled ||
    Boolean(receipt?.rows.every(row => ['ready', 'failed', 'canceled'].includes(row.state)));

  useEffect(() => {
    if (!attempt || terminal) return;
    let disposed = false;
    let timer: number | undefined;
    const observe = async () => {
      try {
        const result = await quickCatalogApi.read(teamId, attempt);
        if (!disposed && currentAttempt.current === attempt && result) {
          setReceipt(result);
          setError(undefined);
        }
      } catch (cause) {
        if (!disposed && currentAttempt.current === attempt) setError(cause);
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

  const update = (id: string, change: (row: Row) => Row) =>
    setRows(current => current.map(row => (row.id === id ? change(row) : row)));

  async function submit() {
    if (active.current) return;
    if (!frozen.current) {
      const nonempty = rows.filter(
        row => row.sourceLink.trim() || draftCreatives(row.config).length
      );
      const invalid = nonempty
        .filter(
          row => !/^https?:\/\//iu.test(row.sourceLink.trim()) || !draftCreatives(row.config).length
        )
        .map(row => row.id);
      setInvalidRows(invalid);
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
        const makeVariants = restitch && creativeKind === 'video';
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
          ...(makeVariants && defaults
            ? {
                restitchDuration: {
                  finalDurationMode: defaults.finalDurationMode,
                  customFinalDurationSeconds: defaults.customFinalDurationSeconds ?? 2700,
                  ...(defaults.finalDurationRangeSeconds
                    ? { finalDurationRangeSeconds: defaults.finalDurationRangeSeconds }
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
      if (active.current === key) setError(cause);
    } finally {
      if (active.current === key) {
        active.current = null;
        setBusy(false);
      }
    }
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
      className="launch-name-modal"
      size="xl"
      onClose={onClose}
      footer={
        !attempt ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => void submit()}>
              {t('quickCatalogGenerate')}
            </Button>
          </>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-3 p-4">
        {onNameTemplate && (
          <Button size="sm" variant="ghost" onClick={onNameTemplate}>
            {t('launchNameEntry')}
          </Button>
        )}
        {error !== undefined && <p role="alert">{teamErrorMessageFor(error, t)}</p>}
        {attempt ? (
          <>
            {receipt ? (
              <ol className="flex flex-col gap-2" aria-live="polite">
                {receipt.rows.map(row => (
                  <li key={row.ordinal}>
                    {row.name && row.url ? (
                      rename && rename.id === row.catalogId ? (
                        <form
                          className="flex flex-wrap items-center gap-2"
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
                            disabled={renaming || !rename.name.trim()}
                          >
                            {t('launchNameSave')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={renaming}
                            onClick={() => setRename(null)}
                          >
                            {t('cancel')}
                          </Button>
                        </form>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <a href={row.url} target="_blank" rel="noreferrer">
                            {row.name}
                          </a>
                          {canRename && isR2Space(teamId) && row.catalogId && (
                            <Button
                              size="sm"
                              disabled={renaming}
                              onClick={() =>
                                setRename({
                                  id: row.catalogId!,
                                  name: row.name!,
                                  key: crypto.randomUUID()
                                })
                              }
                            >
                              {t('teamFileRename')}
                            </Button>
                          )}
                        </div>
                      )
                    ) : row.errorCode ? (
                      row.errorCode
                    ) : (
                      t('quickCatalogPending')
                    )}
                  </li>
                ))}
              </ol>
            ) : (
              <p role="status">{t('quickCatalogPending')}</p>
            )}
            {!receipt && frozen.current && !busy && (
              <Button onClick={() => void submit()}>{t('retry')}</Button>
            )}
            {!terminal && isR2Space(teamId) && (
              <Button
                onClick={() => {
                  localStorage.setItem(cancelPrefix(teamId, actorId) + attempt, '1');
                  window.dispatchEvent(new Event(CANCEL_WAKE));
                  localStorage.removeItem(storageKey);
                  frozen.current = null;
                  active.current = null;
                  setBusy(false);
                  setAttempt(null);
                  setReceipt(null);
                  setError(undefined);
                }}
              >
                {t('cancel')}
              </Button>
            )}
            {terminal && (
              <Button
                onClick={() => {
                  localStorage.removeItem(storageKey);
                  frozen.current = null;
                  setReceipt(null);
                  setAttempt(null);
                }}
              >
                {t('quickCatalogNew')}
              </Button>
            )}
          </>
        ) : (
          <>
            {rows.map((row, index) => (
              <div key={row.id} className="flex min-w-0 flex-col gap-3 rounded-sm border p-3">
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
                    invalid={invalidRows.includes(row.id)}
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
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={rows.length >= 100}
                    onClick={() => {
                      setRows(current => {
                        if (current.length >= 100) return current;
                        const from = current.findIndex(candidate => candidate.id === row.id);
                        if (from < 0) return current;
                        const copy = { ...current[from]!, id: crypto.randomUUID() };
                        return [...current.slice(0, from + 1), copy, ...current.slice(from + 1)];
                      });
                    }}
                  >
                    {t('quickCatalogDuplicate')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={rows.length === 1}
                    onClick={() => {
                      setRows(current =>
                        current.length > 1
                          ? current.filter(candidate => candidate.id !== row.id)
                          : current
                      );
                    }}
                  >
                    {t('quickCatalogRemove')}
                  </Button>
                </div>
              </div>
            ))}
            <Button
              className="self-start"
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
            <div className="flex flex-wrap items-center gap-3">
              <Checkbox
                label={t('quickCatalogRestitch')}
                checked={restitch}
                onChange={setRestitch}
              />
              {restitch && (
                <Input
                  type="number"
                  width="narrow"
                  aria-label={t('quickCatalogVariations')}
                  min={1}
                  max={productCount}
                  value={variationCount}
                  onChange={event => {
                    const value = event.currentTarget.valueAsNumber;
                    if (Number.isSafeInteger(value) && value >= 1 && value <= productCount)
                      setVariationCount(value);
                  }}
                />
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
