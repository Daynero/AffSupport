import {
  CatalogGrowCountChoice,
  growCountDraft,
  growCountOf,
  type GrowCountDraft
} from './CatalogGrowCount';
import { isR2Space } from '../../api/space-storage';
import { useProductCountMax } from '../product-catalog/useProductCountMax';
import { useLegacyCatalogImageSettings } from '../TeamContext';
import { privateClientId, usePrivateCacheSpaceEpoch } from '../private-cache-scope';
import { captureCatalogMutationOwner } from './captureCatalogMutationOwner';
import { TeamApiError, type CatalogMutationOptions } from '../../api/team';
import { withReadDeadline } from '../readCoordinator';
import { withCatalogCommandDeadline } from './catalogCommandCoordinator';
import { useEffect, useRef, useState } from 'react';
import { CircleHelp, Settings2 } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import './catalog-defaults.css';
import {
  Accordion,
  Button,
  Checkbox,
  ErrorState,
  IconButton,
  LoadingState,
  Popover
} from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { useTeam } from '../TeamContext';
import { teamErrorCodeOf, teamErrorMessageFor } from '../errors';
import { beginCatalogUiFlow, type CatalogUiFlow } from './analytics';

export interface CatalogDefaultsClient {
  getCatalogUpdaterRestitchDefault?: (teamId: string) => Promise<boolean>;
  setCatalogUpdaterRestitch?: (
    teamId: string,
    value: boolean,
    options?: CatalogMutationOptions
  ) => Promise<unknown>;
  getCatalogUpdaterRandomLinkVariation?: (teamId: string) => Promise<boolean>;
  setCatalogUpdaterRandomLinkVariation?: (
    teamId: string,
    value: boolean,
    options?: CatalogMutationOptions
  ) => Promise<boolean>;
  getCatalogUpdaterRefreshImages?: (teamId: string) => Promise<boolean>;
  setCatalogUpdaterRefreshImages?: (
    teamId: string,
    value: boolean,
    options?: CatalogMutationOptions
  ) => Promise<boolean>;
  getCatalogUpdaterRefreshTexts?: (teamId: string) => Promise<boolean>;
  setCatalogUpdaterRefreshTexts?: (
    teamId: string,
    value: boolean,
    options?: CatalogMutationOptions
  ) => Promise<boolean>;
  getCatalogUpdaterGrow?: (teamId: string) => Promise<boolean>;
  setCatalogUpdaterGrow?: (
    teamId: string,
    value: boolean,
    options?: CatalogMutationOptions
  ) => Promise<boolean>;
  getCatalogUpdaterChangeIds?: (teamId: string) => Promise<boolean>;
  setCatalogUpdaterChangeIds?: (
    teamId: string,
    value: boolean,
    options?: CatalogMutationOptions
  ) => Promise<boolean>;
  /** The space's number for new catalogs; null is the 1–5 draw. Absent on an older client. */
  getCatalogUpdaterGrowCount?: (teamId: string) => Promise<number | null>;
  setCatalogUpdaterGrowCount?: (
    teamId: string,
    value: number | null,
    options?: CatalogMutationOptions
  ) => Promise<number | null>;
}

const FIELDS = [
  [
    'restitch',
    'getCatalogUpdaterRestitchDefault',
    'setCatalogUpdaterRestitch',
    'catalogDefaultsRestitchAction',
    'catalogUpdaterRestitchEffect'
  ],
  [
    'randomLinkVariation',
    'getCatalogUpdaterRandomLinkVariation',
    'setCatalogUpdaterRandomLinkVariation',
    'catalogDefaultsLinksAction',
    'catalogUpdaterLinkVariationEffect'
  ],
  [
    'refreshImages',
    'getCatalogUpdaterRefreshImages',
    'setCatalogUpdaterRefreshImages',
    'catalogDefaultsImagesAction',
    'catalogUpdaterImagesEffect'
  ],
  [
    'changeIds',
    'getCatalogUpdaterChangeIds',
    'setCatalogUpdaterChangeIds',
    'catalogDefaultsIdsAction',
    'catalogUpdaterIdsEffect'
  ],
  [
    'refreshTexts',
    'getCatalogUpdaterRefreshTexts',
    'setCatalogUpdaterRefreshTexts',
    'catalogDefaultsTextsAction',
    'catalogUpdaterTextsEffect'
  ],
  [
    'growProducts',
    'getCatalogUpdaterGrow',
    'setCatalogUpdaterGrow',
    'catalogDefaultsGrowAction',
    'catalogUpdaterGrowEffect'
  ]
] as const;
type Defaults = Record<(typeof FIELDS)[number][0], boolean>;

/** Space-level defaults are a draft until Save. No registry/profile mutation is used here. */
export function CatalogDefaultsEditor(props: Parameters<typeof CatalogDefaultsEditorScope>[0]) {
  const epoch = usePrivateCacheSpaceEpoch(props.teamId);
  return (
    <CatalogDefaultsEditorScope
      key={`${props.teamId}:${privateClientId(props.client)}:${epoch}`}
      {...props}
    />
  );
}
function CatalogDefaultsEditorScope({
  teamId,
  client,
  onDraftChange,
  open: controlledOpen,
  onOpenChange
}: {
  teamId: string;
  client: CatalogDefaultsClient;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onDraftChange?: (state: { dirty: boolean; saving: boolean }) => void;
}) {
  const activeTeamId = teamId;
  const spaceR2 = Boolean(activeTeamId && isR2Space(activeTeamId));
  const legacyImages = useLegacyCatalogImageSettings();
  const fields = FIELDS.filter(
    ([field]) =>
      (legacyImages || field !== 'refreshImages') &&
      (!spaceR2 || field !== 'randomLinkVariation') &&
      // Keeping IDs is one more tick only where the client can read it; the rest do not wait.
      (field !== 'changeIds' || Boolean(client.getCatalogUpdaterChangeIds))
  );
  const mounted = useRef(true);
  const [owner] = useState(() => captureCatalogMutationOwner(() => mounted.current, teamId));
  const controllers = useRef(new Set<AbortController>());
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const controller of controllers.current) controller.abort();
    };
  }, []);
  const { t } = useI18n();
  const countMax = useProductCountMax(teamId);
  const { can } = useTeam();
  const editable = can('process');
  const supported = fields.every(([, get]) => Boolean(client[get]));
  const [saved, setSaved] = useState<Defaults | null>(null);
  const [draft, setDraft] = useState<Defaults | null>(null);
  // The number new catalogs add, next to the growth tick: its own read and its own write, in
  // the same draft and under the same Save.
  const countSupported = Boolean(
    client.getCatalogUpdaterGrowCount && client.setCatalogUpdaterGrowCount
  );
  const [savedCount, setSavedCount] = useState<number | null>(null);
  const [countDraft, setCountDraft] = useState<GrowCountDraft>({ mode: 'random' });
  const [countResult, setCountResult] = useState<'saved' | 'failed' | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const saveLocked = useRef(false);
  const [confirmed, setConfirmed] = useState(false);
  const [readVisibleAttempt, setReadVisibleAttempt] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const [fieldResults, setFieldResults] = useState<
    Partial<Record<keyof Defaults, 'saved' | 'failed'>>
  >({});
  const flow = useRef<CatalogUiFlow | null>(null);
  useEffect(() => {
    if (readVisibleAttempt && flow.current?.id === readVisibleAttempt) flow.current.complete();
  }, [readVisibleAttempt]);
  useEffect(() => {
    if (confirmed) flow.current?.complete();
  }, [confirmed]);
  useEffect(
    () => () => {
      flow.current?.cancel();
    },
    []
  );

  useEffect(() => {
    if (!supported) return;
    let active = true;
    const controller = new AbortController();
    controllers.current.add(controller);
    flow.current?.cancel();
    flow.current = beginCatalogUiFlow('template');
    const readFlow = flow.current;
    readFlow.stage('readback_requested');
    setSaved(null);
    setDraft(null);
    setError(null);
    setFieldResults({});
    setCountResult(undefined);
    setConfirmed(false);
    void Promise.all([
      Promise.all(
        fields.map(async ([field, get]) => {
          const value = await withReadDeadline(() => client[get]!(teamId), controller.signal);
          if (typeof value !== 'boolean') throw new TeamApiError('INVALID_RESPONSE', false);
          return [field, value] as const;
        })
      ),
      client.getCatalogUpdaterGrowCount
        ? withReadDeadline(() => client.getCatalogUpdaterGrowCount!(teamId), controller.signal)
        : null
    ])
      .then(([values, count]) => {
        if (!active || !owner.current()) return;
        const loaded = Object.fromEntries(values) as Defaults;
        setSaved(loaded);
        setDraft(loaded);
        setSavedCount(count);
        setCountDraft(growCountDraft(count));
        setReadVisibleAttempt(readFlow.id);
      })
      .catch(cause => {
        if (active && owner.current()) {
          setError(teamErrorMessageFor(cause, t));
          readFlow.fail(teamErrorCodeOf(cause) ?? 'READ_FAILED');
        }
      });
    return () => {
      active = false;
      controller.abort();
      controllers.current.delete(controller);
    };
  }, [client, teamId, supported, revision, legacyImages, spaceR2, t]);

  const changed = fields.filter(([field]) => saved && draft && saved[field] !== draft[field]);
  // The number counts only while the growth tick is on in the draft: off, it is not asked for.
  const growing = countSupported && Boolean(draft?.growProducts);
  const wantedCount = growCountOf(countDraft);
  const countChanged = growing && wantedCount !== savedCount;
  const countInvalid = growing && wantedCount === undefined;
  const dirty = changed.length > 0 || countChanged;
  useEffect(() => {
    onDraftChange?.({ dirty, saving });
  }, [dirty, saving, onDraftChange]);
  useEffect(
    () => () => {
      onDraftChange?.({ dirty: false, saving: false });
    },
    [onDraftChange]
  );
  useEffect(() => {
    if (!dirty && !saving) return;
    const prevent = (event: BeforeUnloadEvent) => {
      if (!owner.current()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [dirty, saving, owner]);
  if (!supported) return null;
  const save = async () => {
    if (
      !owner.current() ||
      !draft ||
      !saved ||
      saving ||
      saveLocked.current ||
      !editable ||
      !dirty ||
      countInvalid
    )
      return;
    saveLocked.current = true;
    flow.current?.cancel();
    flow.current = beginCatalogUiFlow('template');
    const saveFlow = flow.current;
    saveFlow.stage('save_requested');
    const controller = new AbortController();
    controllers.current.add(controller);
    setSaving(true);
    setConfirmed(false);
    setError(null);
    // The legacy defaults have separate RPCs. Keep every confirmed success so a partial
    // failure remains a retryable draft instead of reporting an all-or-nothing success.
    const results = await Promise.allSettled(
      changed.map(async ([field, get, set]) => {
        if (!client[set]) throw new TeamApiError('CATALOG_COMMAND_UNSUPPORTED', false);
        await withCatalogCommandDeadline(
          signal => client[set]!(teamId, draft[field], owner.options(signal)),
          controller.signal
        );
        if (!owner.current()) throw new DOMException('Catalog scope changed', 'AbortError');
        if (
          (await withReadDeadline(() => client[get]!(teamId), controller.signal)) !== draft[field]
        )
          throw new TeamApiError('INVALID_RESPONSE', false);
        return field;
      })
    );
    // The number is one more write of the same Save, confirmed by reading it back.
    let countFailure: unknown;
    let countSaved = false;
    if (countChanged && wantedCount !== undefined) {
      try {
        await withCatalogCommandDeadline(
          signal => client.setCatalogUpdaterGrowCount!(teamId, wantedCount, owner.options(signal)),
          controller.signal
        );
        if (!owner.current()) throw new DOMException('Catalog scope changed', 'AbortError');
        if (
          (await withReadDeadline(
            () => client.getCatalogUpdaterGrowCount!(teamId),
            controller.signal
          )) !== wantedCount
        )
          throw new TeamApiError('INVALID_RESPONSE', false);
        countSaved = true;
      } catch (cause) {
        countFailure = cause;
      }
    }
    controllers.current.delete(controller);
    saveLocked.current = false;
    if (!owner.current()) {
      saveFlow.cancel();
      return;
    }
    if (countSaved && wantedCount !== undefined) setSavedCount(wantedCount);
    if (countChanged) setCountResult(countSaved ? 'saved' : 'failed');
    const next = { ...saved };
    let failure: unknown;
    const statuses: typeof fieldResults = {};
    results.forEach((result, index) => {
      const field = changed[index][0];
      if (result.status === 'fulfilled') {
        next[result.value] = draft[result.value];
        statuses[field] = 'saved';
      } else {
        failure = result.reason;
        statuses[field] = 'failed';
      }
    });
    setFieldResults(current => ({ ...current, ...statuses }));
    setSaved(next);
    failure ??= countFailure;
    if (results.some(result => result.status === 'rejected') || countFailure !== undefined) {
      setError(teamErrorMessageFor(failure, t));
      saveFlow.fail(teamErrorCodeOf(failure) ?? 'SAVE_FAILED');
    } else {
      saveFlow.stage('save_confirmed');
      setConfirmed(true);
    }
    setSaving(false);
  };

  return (
    <section className="catalog-defaults" aria-label={t('catalogDefaultsRulesTitle')}>
      <Accordion
        openIds={new Set(open ? ['catalog-default-rules'] : [])}
        onToggle={() => {
          setLocalOpen(!open);
          onOpenChange?.(!open);
        }}
        items={[
          {
            id: 'catalog-default-rules',
            title: t('catalogDefaultsRulesTitle'),
            icon: <Settings2 size={ICON_SIZE} strokeWidth={ICON_STROKE} />,
            aside: (
              <span className="catalog-defaults-summary">
                {/* Changing IDs is what every update did: the summary names only the exception. */}
                {saved &&
                  (fields
                    .filter(([field]) => field !== 'changeIds' && saved[field])
                    .map(([field, , , label]) =>
                      field === 'growProducts' && savedCount !== null
                        ? t('catalogDefaultsGrowExactAction', { count: savedCount })
                        : t(label)
                    )
                    .concat(
                      fields.some(([field]) => field === 'changeIds') && !saved.changeIds
                        ? [t('catalogDefaultsIdsKept')]
                        : []
                    )
                    .join(' · ') ||
                    t('catalogDefaultsEnabled', { count: 0 }))}
                {dirty && <span>{t('catalogDefaultsUnsaved')}</span>}
                {error && (
                  <span>
                    {t(draft ? 'catalogDefaultsFieldFailed' : 'catalogDefaultsLoadFailed')}
                  </span>
                )}
              </span>
            ),
            content: (
              <>
                <p className="field-hint prose">{t('catalogUpdaterDefaultsScope')}</p>
                {!editable && <p className="field-hint">{t('catalogDefaultsReadOnly')}</p>}
                {!draft && !error && (
                  <LoadingState count={2} label={t('catalogUpdaterDefaultsTitle')} />
                )}
                {error && (
                  <ErrorState
                    message={error}
                    onRetry={() => (draft ? void save() : setRevision(value => value + 1))}
                    retryLabel={t('catalogUpdaterRetry')}
                  />
                )}
                {draft && (
                  <form
                    className="catalog-defaults-form"
                    onSubmit={event => {
                      event.preventDefault();
                      void save();
                    }}
                  >
                    {fields.map(([field, , set, savedLabel, savedHint]) => {
                      // With «how many» asked right below, the tick itself no longer says 1–5.
                      const counted = field === 'growProducts' && countSupported;
                      const label = counted ? 'catalogDefaultsGrowAnyAction' : savedLabel;
                      const hint = counted ? 'catalogDefaultsGrowAnyEffect' : savedHint;
                      return (
                        <div key={field} className="catalog-defaults-row">
                          <Checkbox
                            checked={draft[field]}
                            disabled={!editable || !client[set] || saving}
                            label={t(label)}
                            onChange={checked => {
                              setDraft({ ...draft, [field]: checked });
                              setConfirmed(false);
                              setFieldResults(current => ({ ...current, [field]: undefined }));
                              flow.current?.stage('draft_changed');
                            }}
                          />
                          <DefaultsHelp label={t(label)} hint={t(hint, { max: countMax.text })} />
                          {!client[set] && (
                            <span className="field-hint">{t('catalogDefaultsUnavailable')}</span>
                          )}
                          {fieldResults[field] && (
                            <span
                              className={
                                fieldResults[field] === 'failed'
                                  ? 'team-inline-error'
                                  : 'field-hint'
                              }
                              role="status"
                            >
                              {t(
                                fieldResults[field] === 'failed'
                                  ? 'catalogDefaultsFieldFailed'
                                  : 'catalogDefaultsFieldSaved'
                              )}
                            </span>
                          )}
                        </div>
                      );
                    })}
                    {growing && (
                      <div
                        className="catalog-defaults-sub"
                        data-testid="catalog-defaults-grow-count"
                      >
                        <CatalogGrowCountChoice
                          draft={countDraft}
                          disabled={!editable || saving}
                          help={t('catalogGrowCountDefaultHint')}
                          error={
                            countResult === 'failed' ? t('catalogDefaultsFieldFailed') : undefined
                          }
                          after={
                            countResult === 'saved' && (
                              <span className="field-hint" role="status">
                                {t('catalogDefaultsFieldSaved')}
                              </span>
                            )
                          }
                          onChange={next => {
                            setCountDraft(next);
                            setConfirmed(false);
                            setCountResult(undefined);
                            flow.current?.stage('draft_changed');
                          }}
                        />
                      </div>
                    )}
                    {editable && (
                      <div className="settings-section-actions">
                        <Button
                          type="submit"
                          color="success"
                          loading={saving}
                          disabled={!dirty || countInvalid}
                        >
                          {t('catalogUpdaterSaveProfile')}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={!dirty || saving}
                          onClick={() => {
                            flow.current?.cancel();
                            setDraft(saved);
                            setCountDraft(growCountDraft(savedCount));
                            setCountResult(undefined);
                            setError(null);
                            setFieldResults({});
                            setConfirmed(false);
                            flow.current?.stage('draft_changed');
                          }}
                        >
                          {t('teamCancel')}
                        </Button>
                      </div>
                    )}
                    {confirmed && <p role="status">{t('catalogUpdaterDefaultsSaved')}</p>}
                  </form>
                )}
              </>
            )
          }
        ]}
      />
    </section>
  );
}

function DefaultsHelp({ label, hint }: { label: string; hint: string }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  return (
    <span ref={anchor}>
      <IconButton
        label={label}
        title={hint}
        variant="ghost"
        onClick={() => setOpen(value => !value)}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <CircleHelp size={ICON_SIZE} strokeWidth={ICON_STROKE} />
      </IconButton>
      <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} label={label}>
        <p className="prose">{hint}</p>
      </Popover>
    </span>
  );
}
