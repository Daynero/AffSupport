import { isR2Space } from '../../api/space-storage';
import { useLegacyCatalogImageSettings, useOptionalTeam } from '../TeamContext';
import { privateCacheSpaceEpoch, privateCacheSuperseded } from '../private-cache-scope';
import { TeamApiError, clampedGrowCountText } from '../../api/team';
import { useProductCountMax } from '../product-catalog/useProductCountMax';
import { saveCatalogProfile } from './saveCatalogProfile';
import { profilePatchMatches } from './profilePatchMatches';
import { switchedAlong, type CatalogSnapshot } from './useCatalogInlineChanges';
import { catalogSwitchLine } from './catalogSwitchLine';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  CATALOG_PRODUCT_COUNT_MAX,
  CATALOG_VARIANT_COUNT_MAX,
  catalogUpdateFieldAllowed,
  type CatalogUpdateProfile,
  type CatalogUpdateProfilePatch
} from '@video-compressor/shared';
import { Button, FormField, Input, SegmentedControl } from '../../components/ui/index';
import { catalogBulkTitleKey, useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import type { CatalogUpdaterInterval } from '../../api/team';
import { beginCatalogUiFlow } from './analytics';
import { UpdaterIntervalPicker } from './UpdaterIntervalPicker';
import { CatalogBulkUndo, type CatalogBulkUndoReceipt } from './CatalogBulkUndo';
import { catalogFieldAllowed } from './catalogFieldAllowed';
import { CATALOG_FIELDS } from './CatalogIconControls';
import { CatalogFold } from './CatalogFold';
import { CatalogWindow } from './CatalogWindow';

/** The toggles in the order of the card and the row: the video first, the growth last. */
const FIELDS = CATALOG_FIELDS.map(entry => [entry.field, entry.label] as const);

/**
 * 062: a bulk change leaves out the fields a catalog of several creatives or of
 * images does not offer, rather than failing the whole batch on it.
 */
function allowedPatchFor(
  profile: CatalogUpdateProfile,
  patch: CatalogUpdateProfilePatch,
  space: { r2: boolean }
): CatalogUpdateProfilePatch {
  const next: CatalogUpdateProfilePatch = { ...patch };
  // Several videos add products only while they re-stitch: the change itself may turn that on.
  const after = { ...profile, restitch: patch.restitch ?? profile.restitch };
  for (const [field] of FIELDS)
    if (field in next && !catalogFieldAllowed(after, field, space)) delete next[field];
  if ('videoVariantCount' in next && profile.creativeKind === 'image')
    delete next.videoVariantCount;
  // The number alone (growth left as it is) goes only to catalogs that grow already.
  if ('growCount' in next && !('growProducts' in patch) && !profile.growProducts)
    delete next.growCount;
  // The number of new products goes where the growth setting itself may go.
  if ('growCount' in next && !catalogUpdateFieldAllowed(after, 'growProducts', space))
    delete next.growCount;
  return next;
}

type Item = {
  catalogId: string;
  name: string;
  productCount?: number;
  profile: CatalogUpdateProfile;
  interval: CatalogUpdaterInterval | null;
  /** Not to be changed now: an update of it is running, or another change of it is being saved. */
  locked?: 'running' | 'saving';
};
type Saved = {
  snapshot: CatalogSnapshot;
  patch: CatalogUpdateProfilePatch;
  /** This window wrote it, so this window may give it back. */
  own: boolean;
};

class UnknownSave extends Error {}
class NotSaved extends Error {}

export function CatalogBulkEditor({
  items: chosen,
  save,
  read,
  onSaved,
  onDirtyChange,
  onPendingChange,
  onUncertainChange,
  onReceipts,
  clockOffsetMs = 0,
  mode = 'all',
  notice,
  onClose
}: {
  /** `schedule`: only how often, from the selection bar's own button. */
  mode?: 'all' | 'schedule';
  /** Above the settings: how many of the selection are left out, updating now. */
  notice?: (running: number) => ReactNode;
  onClose: () => void;
  clockOffsetMs?: number;
  items: Item[];
  save: (
    catalogId: string,
    expectedVersion: number,
    patch: CatalogUpdateProfilePatch
  ) => Promise<CatalogUpdateProfile>;
  read?: (catalogId: string, options?: { signal?: AbortSignal }) => Promise<CatalogSnapshot>;
  onSaved: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onPendingChange?: (pending: boolean) => void;
  onUncertainChange?: (uncertain: boolean) => void;
  /** What the last save changed and can still be given back: the manager keeps it after closing. */
  onReceipts?: (receipts: CatalogBulkUndoReceipt[]) => void;
}) {
  const team = useOptionalTeam();
  const activeTeamId = team?.activeTeamId;
  // The window stays when the right to change catalogs goes; only its save stops.
  const mayRun = team?.can?.('process') !== false;
  const spaceR2 = Boolean(activeTeamId && isR2Space(activeTeamId));
  const [pending, setPending] = useState(false);
  const [undoActivity, setUndoActivity] = useState({ pending: false, uncertain: false });
  const unknownIds = useRef(new Set<string>());
  const locked =
    pending || unknownIds.current.size > 0 || undoActivity.pending || undoActivity.uncertain;
  // While something is written or not known, the window keeps the catalogs it started with: one
  // that begins to update meanwhile still gets its result, its check and its way back.
  const shownIds = useRef(new Set<string>());
  if (!locked)
    shownIds.current = new Set(chosen.filter(item => !item.locked).map(item => item.catalogId));
  const items = chosen.filter(item => shownIds.current.has(item.catalogId));
  const leftRunning = chosen.filter(
    item => item.locked === 'running' && !shownIds.current.has(item.catalogId)
  ).length;
  const legacyImages = useLegacyCatalogImageSettings();
  const fields = FIELDS.filter(
    ([field]) =>
      (legacyImages || field !== 'refreshImages') &&
      (!spaceR2 || field !== 'randomLinkVariation') &&
      // Keeping IDs is offered only when every chosen catalog comes from a server that says it.
      (field !== 'changeIds' || items.every(item => item.profile.changeIds !== undefined))
  );
  const mounted = useRef(true);
  const spaceId = useRef(activeTeamId ?? '').current;
  const scopeEpoch = useRef(privateCacheSpaceEpoch(spaceId)).current;
  const applyLocked = useRef(false);
  const scopeActive = () => mounted.current && privateCacheSpaceEpoch(spaceId) === scopeEpoch;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { t, language } = useI18n();
  const [scheduleOpen, setScheduleOpen] = useState(false);
  // A Drive space's catalog holds 400, so it never grows by more (owner, 2026-12-05).
  const countMax = useProductCountMax(activeTeamId);
  const [draft, setDraft] = useState<CatalogUpdateProfilePatch>({});
  const skippedIds = useRef(new Set<string>());
  useEffect(() => {
    if (!legacyImages || spaceR2)
      setDraft(current => {
        const next = { ...current };
        if (!legacyImages) delete next.refreshImages;
        if (spaceR2) delete next.randomLinkVariation;
        return next;
      });
  }, [legacyImages, spaceR2]);
  const [successCount, setSuccessCount] = useState(0);
  const [skippedCount, setSkippedCount] = useState(0);
  const [undoReceipts, setUndoReceipts] = useState<CatalogBulkUndoReceipt[]>([]);
  /** The same receipts without the ones already given back. */
  const leftReceipts = useRef<CatalogBulkUndoReceipt[]>([]);
  const currentItems = useRef(new Map(items.map(item => [item.catalogId, item])));
  currentItems.current = new Map(items.map(item => [item.catalogId, item]));
  const [resultsByCatalog, setResultsByCatalog] = useState<
    Array<{
      id: string;
      name: string;
      ok: boolean;
      restored?: boolean;
      unknown?: boolean;
      /** The write never arrived: the same one can be sent again. */
      unsaved?: boolean;
      /** What the server switched along with the asked change. */
      along?: string;
      error?: string;
    }>
  >([]);
  const flow = useRef<ReturnType<typeof beginCatalogUiFlow> | null>(null);
  const bulkFlowId = useRef<string | undefined>(undefined);
  const [delivery, setDelivery] = useState<{
    flow: ReturnType<typeof beginCatalogUiFlow>;
    failed: boolean;
    unknown: boolean;
  } | null>(null);
  useEffect(() => {
    flow.current = beginCatalogUiFlow('bulk', { count: items.length });
    bulkFlowId.current = flow.current.id;
    return () => flow.current?.cancel();
  }, []);
  useEffect(() => {
    onDirtyChange?.(
      pending || undoActivity.pending || undoActivity.uncertain || Object.keys(draft).length > 0
    );
  }, [draft, pending, undoActivity, onDirtyChange]);
  useEffect(() => {
    if (!pending && !undoActivity.pending && !undoActivity.uncertain && !Object.keys(draft).length)
      return;
    const prevent = (event: BeforeUnloadEvent) => {
      if (!mounted.current || privateCacheSpaceEpoch(spaceId) !== scopeEpoch) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [draft, pending, undoActivity, spaceId, scopeEpoch]);
  useEffect(() => {
    if (!delivery) return;
    // Passive effects run after the result list and counts have committed.
    delivery.flow.stage('result_visible');
    if (delivery.failed) delivery.flow.fail(delivery.unknown ? 'UNKNOWN' : 'SAVE_FAILED');
    else delivery.flow.complete();
  }, [delivery]);
  useEffect(() => {
    onPendingChange?.(pending || undoActivity.pending);
  }, [pending, undoActivity.pending, onPendingChange]);
  useEffect(
    () => () => {
      onPendingChange?.(false);
    },
    [onPendingChange]
  );
  const confirmedIds = useRef(new Set<string>());
  const baselineItems = useRef(new Map(items.map(item => [item.catalogId, item])));
  if (!Object.keys(draft).length && !pending)
    baselineItems.current = new Map(items.map(item => [item.catalogId, item]));
  /** Refused because the catalog had changed: the next save starts from its fresh settings. */
  const conflictIds = useRef(new Set<string>());
  /** Said to be not saved: that write may still have arrived after it was read back. */
  const unsentIds = useRef(new Set<string>());
  const uncertain = unknownIds.current.size > 0 || undoActivity.uncertain;
  useEffect(() => {
    onUncertainChange?.(uncertain);
  }, [uncertain, onUncertainChange]);
  useEffect(() => () => onUncertainChange?.(false), [onUncertainChange]);
  const readControllers = useRef(new Set<AbortController>());
  useEffect(
    () => () => {
      for (const controller of readControllers.current) controller.abort();
    },
    []
  );
  const saveItem = async (item: Item): Promise<Saved> => {
    const active = () => scopeActive() && currentItems.current.has(item.catalogId);
    if (!active()) throw privateCacheSuperseded();
    const patch = allowedPatchFor(item.profile, draft, { r2: spaceR2 });
    if (Object.keys(patch).length === 0) {
      // Nothing this catalog offers was changed: it is left as it is.
      skippedIds.current.add(item.catalogId);
      return { snapshot: { profile: item.profile, interval: item.interval }, patch, own: false };
    }
    if (conflictIds.current.delete(item.catalogId)) {
      const fresh = { profile: item.profile, interval: item.interval };
      if (profilePatchMatches(fresh, patch)) return { snapshot: fresh, patch, own: false };
    }
    const controller = new AbortController();
    readControllers.current.add(controller);
    try {
      const outcome = await saveCatalogProfile({
        base: { profile: item.profile, interval: item.interval },
        patch,
        write: () => save(item.catalogId, item.profile.version, patch),
        read: read ? signal => read(item.catalogId, { signal }) : undefined,
        readOnly: unknownIds.current.has(item.catalogId),
        signal: controller.signal,
        canContinue: active,
        onStage: stage => flow.current?.stage(stage)
      });
      if (!active()) throw privateCacheSuperseded();
      if (outcome.kind === 'confirmed') {
        unknownIds.current.delete(item.catalogId);
        if (
          (currentItems.current.get(item.catalogId)?.profile.version ?? 0) >
          outcome.snapshot.profile.version
        ) {
          flow.current?.stage('conflict');
          conflictIds.current.add(item.catalogId);
          baselineItems.current.delete(item.catalogId);
          throw new TeamApiError('STALE_RESULT', false);
        }
        return { snapshot: outcome.snapshot, patch, own: true };
      }
      if (outcome.kind === 'unknown') {
        unknownIds.current.add(item.catalogId);
        throw new UnknownSave();
      }
      unknownIds.current.delete(item.catalogId);
      if (outcome.kind === 'not_saved') {
        unsentIds.current.add(item.catalogId);
        throw new NotSaved();
      }
      if (outcome.kind === 'conflict') {
        const late = unsentIds.current.delete(item.catalogId);
        const fresh = outcome.snapshot;
        if (fresh && profilePatchMatches(fresh, patch))
          // The very next version after a write of ours that seemed lost is that write.
          return {
            snapshot: fresh,
            patch,
            own: late && fresh.profile.version === item.profile.version + 1
          };
        conflictIds.current.add(item.catalogId);
        if (fresh)
          baselineItems.current.set(item.catalogId, {
            ...item,
            profile: fresh.profile,
            interval: fresh.interval
          });
        // Not read back: the row, as the list reads it again, is the fresh one.
        else baselineItems.current.delete(item.catalogId);
        throw new TeamApiError('STALE_RESULT', false);
      }
      throw outcome.error;
    } finally {
      readControllers.current.delete(controller);
    }
  };
  const errorText = (cause: unknown) =>
    cause instanceof UnknownSave
      ? t('catalogIconsUnknown')
      : cause instanceof NotSaved
        ? t('catalogIconsNotSaved')
        : teamErrorMessageFor(cause, t);
  const resetResults = () => {
    baselineItems.current = new Map(items.map(item => [item.catalogId, item]));
    confirmedIds.current.clear();
    conflictIds.current.clear();
    unsentIds.current.clear();
    leftReceipts.current = [];
    setUndoReceipts([]);
    setResultsByCatalog([]);
    setSuccessCount(0);
  };
  const keys = Object.keys(draft) as (keyof CatalogUpdateProfilePatch)[];
  const changesItem = (item: Item) =>
    !profilePatchMatches({ profile: item.profile, interval: item.interval }, draft);
  const changedItems = items
    .map(item => baselineItems.current.get(item.catalogId) ?? item)
    .filter(
      item =>
        !confirmedIds.current.has(item.catalogId) &&
        (conflictIds.current.has(item.catalogId) || changesItem(item))
    );
  const affected = changedItems.length;
  const showVideoCount = mode !== 'schedule';
  const countsKnown =
    items.length > 0 &&
    items.every(
      item =>
        Number.isSafeInteger(item.productCount) &&
        item.productCount! >= 1 &&
        item.productCount! <= CATALOG_PRODUCT_COUNT_MAX
    );
  const countLimit = countsKnown
    ? Math.min(CATALOG_VARIANT_COUNT_MAX, ...items.map(item => item.productCount!))
    : 0;
  const currentCount = items.every(
    item => (item.profile.videoVariantCount ?? 1) === (items[0]?.profile.videoVariantCount ?? 1)
  )
    ? String(items[0]?.profile.videoVariantCount ?? 1)
    : t('catalogUpdaterMixed');
  const invalidVideoCount =
    draft.videoVariantCount !== undefined &&
    (!countsKnown ||
      !Number.isSafeInteger(draft.videoVariantCount) ||
      draft.videoVariantCount < 1 ||
      draft.videoVariantCount > countLimit);
  // «How many products»: offered only when every chosen catalog comes from a server that says
  // the number. In the draft, null is the 1–5 draw and 0 is «my number» not typed yet.
  const showGrowCount =
    mode === 'all' && items.length > 0 && items.every(item => item.profile.growCount !== undefined);
  const growChoice =
    draft.growCount === undefined ? 'keep' : draft.growCount === null ? 'random' : 'exact';
  const invalidGrowCount =
    typeof draft.growCount === 'number' &&
    (!Number.isSafeInteger(draft.growCount) ||
      draft.growCount < 1 ||
      draft.growCount > countMax.max);
  const currentInterval = items.every(item => item.interval === items[0]?.interval)
    ? (items[0]?.interval ?? null)
    : 'mixed';
  const firstSchedule = items[0]?.profile.schedule ?? null;
  const mixedSchedule = !items.every(item => {
    const value = item.profile.schedule ?? null;
    return (
      value?.time === firstSchedule?.time &&
      value?.weekday === firstSchedule?.weekday &&
      value?.timeZone === firstSchedule?.timeZone
    );
  });
  const currentSchedule = mixedSchedule ? null : firstSchedule;
  const apply = async () => {
    if (
      !scopeActive() ||
      applyLocked.current ||
      !keys.length ||
      !affected ||
      invalidVideoCount ||
      invalidGrowCount ||
      pending ||
      undoActivity.pending ||
      undoActivity.uncertain
    )
      return;
    applyLocked.current = true;
    onPendingChange?.(true);
    // «Check» only reads: what is known to be unsaved waits for its own press.
    const targets = unknownIds.current.size
      ? changedItems.filter(item => unknownIds.current.has(item.catalogId))
      : changedItems;
    try {
      // A retry gets its own attempt; completed earlier results remain visible.
      if (!flow.current)
        flow.current = beginCatalogUiFlow('bulk', {
          count: targets.length,
          parentFlowId: bulkFlowId.current
        });
      const attemptFlow = flow.current;
      attemptFlow.stage(
        targets.every(item => unknownIds.current.has(item.catalogId))
          ? 'readback_requested'
          : 'save_requested'
      );
      setPending(true);
      const results: PromiseSettledResult<Awaited<ReturnType<typeof saveItem>>>[] = new Array(
        targets.length
      );
      let nextIndex = 0;
      // Keep large selections from opening hundreds of simultaneous writes.
      await Promise.all(
        Array.from({ length: Math.min(4, targets.length) }, async () => {
          while (scopeActive() && nextIndex < targets.length) {
            const index = nextIndex++;
            const item = targets[index]!;
            try {
              results[index] = {
                status: 'fulfilled',
                value: await saveItem(item)
              };
            } catch (reason) {
              results[index] = { status: 'rejected', reason };
            }
          }
        })
      );
      if (!scopeActive()) {
        attemptFlow.cancel();
        return;
      }
      const failed = results.flatMap((result, index) =>
        result.status === 'rejected' ? [`${targets[index]?.name}: ${errorText(result.reason)}`] : []
      );
      const alongOf = (index: number) => {
        const result = results[index];
        const item = targets[index]!;
        return result?.status === 'fulfilled' && result.value.own
          ? catalogSwitchLine(
              switchedAlong(item, result.value.snapshot, Object.keys(result.value.patch)),
              t
            )
          : '';
      };
      const nextResults = results.map((result, index) => ({
        id: targets[index]!.catalogId,
        name: targets[index]!.name,
        ok: result.status === 'fulfilled',
        unknown: result.status === 'rejected' && result.reason instanceof UnknownSave,
        unsaved: result.status === 'rejected' && result.reason instanceof NotSaved,
        along: alongOf(index) || undefined,
        error: result.status === 'rejected' ? errorText(result.reason) : undefined
      }));
      setResultsByCatalog(previous => {
        const byId = new Map(previous.map(result => [result.id, result]));
        nextResults.forEach(result => byId.set(result.id, result));
        return [...byId.values()];
      });
      results.forEach((result, index) => {
        const catalogId = targets[index]!.catalogId;
        if (result.status === 'fulfilled' && !skippedIds.current.has(catalogId))
          confirmedIds.current.add(catalogId);
      });
      const receipts = new Map(leftReceipts.current.map(receipt => [receipt.catalogId, receipt]));
      results.forEach((result, index) => {
        const item = targets[index]!;
        // Left as it was, or set so by somebody else: there is nothing of ours to give back.
        if (result.status !== 'fulfilled' || !result.value.own) return;
        receipts.set(item.catalogId, {
          catalogId: item.catalogId,
          name: item.name,
          before: { profile: item.profile, interval: item.interval },
          after: result.value.snapshot,
          patch: result.value.patch
        });
      });
      leftReceipts.current = [...receipts.values()];
      setUndoReceipts(leftReceipts.current);
      if (leftReceipts.current.length) onReceipts?.(leftReceipts.current);
      setSuccessCount(confirmedIds.current.size);
      setSkippedCount(skippedIds.current.size);
      skippedIds.current.clear();
      if (results.some(result => result.status === 'fulfilled'))
        attemptFlow.stage('save_confirmed');
      setDelivery({
        flow: attemptFlow,
        failed: failed.length > 0,
        unknown: results.some(
          result => result.status === 'rejected' && result.reason instanceof UnknownSave
        )
      });
      flow.current = null;
      if (!failed.length && targets.length === changedItems.length) setDraft({});
      setPending(false);
      onSaved();
    } finally {
      applyLocked.current = false;
      if (scopeActive()) {
        setPending(false);
        onPendingChange?.(false);
      }
    }
  };
  // Back online: what could not be read back is read by itself. Nothing is written by it.
  const check = useRef(() => {});
  check.current = () => {
    if (unknownIds.current.size > 0) void apply();
  };
  useEffect(() => {
    const online = () => check.current();
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, []);
  const failures = pending ? [] : resultsByCatalog.filter(result => !result.ok);
  const alongLines = [
    ...new Set(
      resultsByCatalog.flatMap(result => (result.along && !result.restored ? [result.along] : []))
    )
  ];
  const canSave =
    mayRun &&
    keys.length > 0 &&
    affected > 0 &&
    !invalidVideoCount &&
    !invalidGrowCount &&
    !pending &&
    !undoActivity.pending &&
    !undoActivity.uncertain;
  const toggleFields = mode === 'all' ? fields : [];
  const three = (field: (typeof FIELDS)[number][0]) =>
    draft[field] === undefined ? 'keep' : draft[field] ? 'on' : 'off';
  const threeOptions = [
    { value: 'keep', label: t('catalogBulkKeep') },
    { value: 'on', label: t('catalogBulkOn') },
    { value: 'off', label: t('catalogBulkOff') }
  ] as const;
  const current = (field: (typeof FIELDS)[number][0]) =>
    items.every(item => item.profile[field] === items[0]?.profile[field])
      ? items[0]?.profile[field]
        ? t('catalogUpdaterBulkOn')
        : t('catalogUpdaterBulkOff')
      : t('catalogBulkMixed');
  // The number is asked while growth is on or left as it is and some chosen catalog grows.
  const growOffered =
    draft.growProducts === true ||
    (draft.growProducts === undefined && items.some(item => item.profile.growProducts));
  const changeSchedule = scheduleOpen || draft.updateInterval !== undefined;
  return (
    <CatalogWindow
      title={
        mode === 'schedule'
          ? t('catalogIconsSchedule')
          : t(catalogBulkTitleKey(language, items.length), { count: items.length })
      }
      size="lg"
      onClose={onClose}
      closeDisabled={pending || undoActivity.pending}
      footer={
        <>
          <Button
            color="neutral"
            variant="ghost"
            disabled={pending || undoActivity.pending}
            onClick={onClose}
          >
            {t('teamCancel')}
          </Button>
          <Button
            color="primary"
            disabled={!mayRun || (!canSave && unknownIds.current.size === 0)}
            loading={pending}
            onClick={() => void apply()}
          >
            {unknownIds.current.size > 0
              ? t('catalogIconsCheck')
              : failures.some(result => result.unsaved)
                ? t('catalogUpdaterRetry')
                : t('catalogBulkSave', { count: affected || items.length })}
          </Button>
        </>
      }
    >
      {notice?.(leftRunning)}
      <div className="catalog-bulk-rows" role="group" aria-label={t('catalogUpdaterBulkSettings')}>
        <div className="catalog-bulk-row">
          <span className="catalog-bulk-name">{t('catalogUpdaterWhen')}</span>
          <div className="catalog-card-line">
            <SegmentedControl
              size="sm"
              label={t('catalogUpdaterFilterInterval')}
              value={changeSchedule ? 'change' : 'keep'}
              disabled={locked}
              options={[
                { value: 'keep', label: t('catalogBulkKeep') },
                { value: 'change', label: t('catalogBulkChange') }
              ]}
              onChange={value => {
                resetResults();
                setScheduleOpen(value === 'change');
                if (value === 'keep')
                  setDraft(current => {
                    const next = { ...current };
                    delete next.updateInterval;
                    delete next.schedule;
                    return next;
                  });
              }}
            />
            {changeSchedule && (
              <UpdaterIntervalPicker
                clockOffsetMs={clockOffsetMs}
                value={draft.updateInterval === undefined ? currentInterval : draft.updateInterval}
                label={t('catalogUpdaterBulkIntervalTogether')}
                disabled={locked}
                schedule={draft.schedule === undefined ? currentSchedule : draft.schedule}
                onSaveSchedule={async (value, schedule) => {
                  resetResults();
                  setDraft(current => ({ ...current, updateInterval: value, schedule }));
                }}
                onChange={value => {
                  resetResults();
                  setDraft(current => ({ ...current, updateInterval: value }));
                }}
              />
            )}
          </div>
        </div>
        {toggleFields.map(([field, savedLabel]) => {
          const Icon = CATALOG_FIELDS.find(entry => entry.field === field)!.icon;
          const label = t(savedLabel);
          return (
            <div key={field} className="catalog-bulk-row" data-bulk-field={field}>
              <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              <span className="catalog-bulk-name" title={`${label} · ${current(field)}`}>
                <span className="catalog-bulk-label">{label}</span>
                <span className="catalog-bulk-state">{current(field)}</span>
              </span>
              <SegmentedControl
                size="sm"
                label={label}
                value={three(field)}
                disabled={locked}
                options={threeOptions}
                onChange={value => {
                  resetResults();
                  setDraft(current => {
                    const next = { ...current };
                    if (value === 'keep') delete next[field];
                    else next[field] = value === 'on';
                    if (field === 'growProducts' && value === 'off') delete next.growCount;
                    return next;
                  });
                }}
              />
              {field === 'growProducts' && growOffered && showGrowCount && (
                <div className="catalog-bulk-sub">
                  <span className="catalog-bulk-label">{t('catalogGrowCountLabel')}</span>
                  <SegmentedControl
                    size="sm"
                    label={t('catalogGrowCountLabel')}
                    value={growChoice}
                    disabled={locked}
                    options={[
                      { value: 'keep', label: t('catalogBulkKeep') },
                      { value: 'random', label: t('catalogGrowCountRandom') },
                      { value: 'exact', label: t('catalogGrowCountExact') }
                    ]}
                    onChange={value => {
                      resetResults();
                      setDraft(current => {
                        const next = { ...current };
                        if (value === 'keep') delete next.growCount;
                        else if (value === 'random') next.growCount = null;
                        else
                          next.growCount =
                            typeof current.growCount === 'number' ? current.growCount : 0;
                        return next;
                      });
                    }}
                  />
                  {growChoice === 'exact' && (
                    <FormField help={t('productCatalogCountInvalid', { max: countMax.text })}>
                      <Input
                        aria-label={t('catalogGrowCountNumber')}
                        width="narrow"
                        inputMode="numeric"
                        disabled={locked}
                        placeholder={t('catalogGrowCountNumber')}
                        value={draft.growCount ? String(draft.growCount) : ''}
                        onChange={event => {
                          resetResults();
                          const raw = clampedGrowCountText(event.target.value, countMax.max);
                          setDraft(current => ({
                            ...current,
                            growCount: raw === '' ? 0 : Number(raw)
                          }));
                        }}
                      />
                    </FormField>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {showVideoCount && (
          <div className="catalog-bulk-row">
            <span className="catalog-bulk-name">{t('catalogVideoVariationCount')}</span>
            <FormField
              error={
                invalidVideoCount
                  ? t('catalogVideoVariationLimit', { count: countLimit })
                  : undefined
              }
            >
              <Input
                aria-label={t('catalogVideoVariationCount')}
                title={t('catalogVideoCountFuture')}
                width="narrow"
                inputMode="numeric"
                disabled={locked || !countsKnown}
                placeholder={currentCount}
                value={draft.videoVariantCount === undefined ? '' : String(draft.videoVariantCount)}
                onChange={event => {
                  resetResults();
                  const raw = event.target.value.replace(/[^\d]/gu, '').slice(0, 3);
                  setDraft(current => {
                    const next = { ...current };
                    if (raw === '') delete next.videoVariantCount;
                    else next.videoVariantCount = Number(raw);
                    return next;
                  });
                }}
              />
            </FormField>
          </div>
        )}
      </div>
      <div className="catalog-bulk-outcome">
        <CatalogFold open={skippedCount > 0}>
          <p className="field-hint">
            {t('catalogUpdaterBulkSkippedMulti', { count: skippedCount })}
          </p>
        </CatalogFold>
        <CatalogFold open={successCount > 0}>
          <p role="status">
            {[t('catalogUpdaterBulkSaved', { count: successCount }), ...alongLines].join(' · ')}
          </p>
        </CatalogFold>
        <CatalogFold open={Boolean(read) && undoReceipts.length > 0}>
          {read && (
            <CatalogBulkUndo
              receipts={undoReceipts}
              allowedIds={items.map(item => item.catalogId)}
              read={read}
              save={save}
              disabled={pending || unknownIds.current.size > 0}
              parentFlowId={bulkFlowId.current}
              onStart={() => setDraft({})}
              onConfirmed={receipt => {
                confirmedIds.current.delete(receipt.catalogId);
                leftReceipts.current = leftReceipts.current.filter(
                  item => item.catalogId !== receipt.catalogId
                );
                onReceipts?.(leftReceipts.current);
                setSuccessCount(confirmedIds.current.size);
                setResultsByCatalog(current =>
                  current.map(result =>
                    result.id === receipt.catalogId ? { ...result, restored: true } : result
                  )
                );
              }}
              onSaved={onSaved}
              onActivityChange={setUndoActivity}
            />
          )}
        </CatalogFold>
        <CatalogFold open={failures.length > 0}>
          <div className="team-inline-error" role="alert">
            {failures.map(({ id, name, error }) => (
              <p key={id}>{`${name}: ${error}`}</p>
            ))}
          </div>
        </CatalogFold>
        <CatalogFold open={resultsByCatalog.length > 0}>
          <details>
            <summary>{t('catalogUpdaterBulkResults', { count: resultsByCatalog.length })}</summary>
            <ol>
              {resultsByCatalog.map(result => (
                <li key={result.id}>
                  {result.name}:{' '}
                  {result.unknown
                    ? t('catalogIconsUnknown')
                    : result.restored
                      ? t('catalogUpdaterBulkResultRestored')
                      : result.ok
                        ? [t('catalogUpdaterBulkResultSaved'), result.along]
                            .filter(Boolean)
                            .join(' · ')
                        : `${t('catalogUpdaterBulkResultFailed')} · ${result.error}`}
                </li>
              ))}
            </ol>
          </details>
        </CatalogFold>
      </div>
    </CatalogWindow>
  );
}
