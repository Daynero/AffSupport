import { catalogRowWord } from './catalogRowWord';
import { isR2Space } from '../../api/space-storage';
import { preloadDeleteWindow } from '../LazyDeleteItemsDialog';
import { captureCatalogMutationOwner } from './captureCatalogMutationOwner';
import { useCatalogCommands, type CatalogCommandClient } from './useCatalogCommands';
import { privateClientId, usePrivateCacheSpaceEpoch } from '../private-cache-scope';
import { withReadDeadline } from '../readCoordinator';
import type { TeamAnalyticsStorage } from '@video-compressor/shared';
import { useOptionalSpaceAgentQueue } from '../processing/AgentQueueProvider';
import { createPortal } from 'react-dom';
import { layerHost } from '../../lib/layerHost';
import { TeamApiError } from '../../api/team';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode
} from 'react';
import type {
  CatalogMutationOptions,
  CatalogRegistryRow,
  CatalogUpdaterInterval,
  CatalogUpdaterState
} from '../../api/team';
import { teamApi } from '../../api/team';
import { Modal } from '../../components/Modal';
import { Alert, Button } from '../../components/ui/index';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { catalogErrorMessageFor } from '../catalogFixActions';
import { useTeam } from '../TeamContext';
import { navigateTo, BEFORE_NAVIGATION_EVENT, useBrowserRoute } from '../../lib/navigation';
import { spaceRouteFor } from '../SpaceSettingsLink';
import { beginCatalogUiFlow, catalogSearchLength, noteCatalogUi } from './analytics';
import { useCatalogVideoR2Team } from '../product-catalog/useCatalogVideoR2Team';
import { useCatalogInlineChanges, type CatalogField } from './useCatalogInlineChanges';
import {
  useCatalogRegistry,
  useCatalogUpdater,
  type CatalogUpdaterClient
} from './useCatalogUpdater';
import type { CatalogBulkUndoReceipt } from './CatalogBulkUndo';
import { CatalogBulkUndoStrip } from './CatalogBulkUndoStrip';
import { catalogSwitchLine } from './catalogSwitchLine';
import { CatalogCommandNotices } from './CatalogCommandNotices';
import { readCatalogSnapshot } from './readCatalogSnapshot';
import type { CatalogRowContext } from './CatalogUpdaterRow';
import { CatalogUpdaterList } from './CatalogUpdaterList';
import { CatalogUpdaterFooter, CatalogUpdaterHeader } from './CatalogUpdaterToolbar';
import { CatalogUpdaterWindows } from './CatalogUpdaterWindows';
import { CatalogUpdaterSideDialogs } from './CatalogUpdaterSideDialogs';
import { LazyCatalogReinsertWindow } from './reinsert/LazyCatalogReinsertWindow';
import type { CatalogReinsertTarget } from './reinsert/CatalogReinsertWindow';
import { reinsertTargetsOf, useCatalogReinsert } from './reinsert/useCatalogReinsert';
import { LazyCatalogContentWindow } from './content/LazyCatalogContentWindow';
import { catalogContentStoreFor, useCatalogContentStore } from './content/catalogContentStore';
import {
  catalogContentGoesBack,
  catalogContentProgressLine,
  catalogContentSummary,
  catalogContentSummaryLine
} from './content/catalogContentSummary';
import {
  asCatalogSort,
  asCatalogStatusFilter,
  catalogChipCounts,
  shownCatalogRows,
  useCatalogDates
} from './catalogRowState';
import { consumeCatalogAddress } from './catalogAddress';
import { takeManagerEntry } from './managerEntry';
import { useCatalogManagerTrash } from './useCatalogManagerTrash';
import { useCatalogStop } from './useCatalogStop';
import { useCatalogQueuedRows } from './useCatalogQueuedRows';
import { useCatalogListFocus } from './useCatalogListFocus';
import { catalogRowActivity, catalogSettingsLock } from './catalogRowActivity';
import {
  restitchSettingsFailed,
  useRestitchSettingsReady,
  wantsRestitch,
  type RestitchDefaultsReader
} from './useRestitchSettingsReady';

export interface CatalogUpdaterDialogClient extends CatalogUpdaterClient, CatalogCommandClient {
  getConnectionStatus?: (teamId: string) => Promise<{ driveKind?: TeamAnalyticsStorage | null }>;
  setCatalogUpdateInterval: (
    teamId: string,
    catalogIds: string[],
    interval: CatalogUpdaterInterval | null
  ) => Promise<CatalogUpdaterState>;
  runCatalogUpdateNow: (teamId: string, catalogIds: string[]) => Promise<number>;
  cancelCatalogUpdate?: (
    teamId: string,
    catalogId: string,
    observed?: { roundAt: string; attemptId: string | null },
    options?: CatalogMutationOptions
  ) => Promise<boolean>;
  /** Stops a catalog's first videos from its row; missing on an older client stub. */
  cancelCatalogInitialVideo?: (
    teamId: string,
    catalogId: string,
    observedSetId: string,
    requestId: string,
    options?: CatalogMutationOptions
  ) => Promise<boolean>;
  listCatalogUpdateAttempts?: (
    teamId: string,
    catalogId: string,
    options?: { signal?: AbortSignal }
  ) => Promise<import('@video-compressor/shared').CatalogUpdateAttempt[]>;
  retryCatalogUpdate?: (
    teamId: string,
    catalogId: string,
    sourceAttemptId: string
  ) => Promise<number>;
  setCatalogUpdaterRestitch: (teamId: string, restitch: boolean) => Promise<CatalogUpdaterState>;
  getCatalogUpdaterRestitchDefault?: (teamId: string) => Promise<boolean>;
  getCatalogUpdaterRefreshImages?: (teamId: string) => Promise<boolean>;
  setCatalogUpdaterRefreshImages?: (teamId: string, refresh: boolean) => Promise<boolean>;
  getCatalogUpdaterRefreshTexts?: (teamId: string) => Promise<boolean>;
  getCatalogUpdaterRandomLinkVariation?: (teamId: string) => Promise<boolean>;
  setCatalogUpdaterRandomLinkVariation?: (teamId: string, enabled: boolean) => Promise<boolean>;
  setCatalogUpdaterRefreshTexts?: (teamId: string, refresh: boolean) => Promise<boolean>;
  getCatalogUpdaterGrow?: (teamId: string) => Promise<boolean>;
  setCatalogUpdaterGrow?: (teamId: string, grow: boolean) => Promise<boolean>;
  /** Effective re-stitch settings; null when the space has both screens off (2026-11-25). */
  getRestitchDefaults?: RestitchDefaultsReader;
}

const defaultClient: CatalogUpdaterDialogClient = teamApi;
/** How long the typing rests before a search counts. */
const SEARCH_PAUSE_MS = 800;

export function CatalogUpdaterDialog(props: Parameters<typeof CatalogUpdaterDialogScope>[0]) {
  const epoch = usePrivateCacheSpaceEpoch(props.teamId);
  return (
    <CatalogUpdaterDialogScope
      key={`${props.teamId}:${privateClientId(props.client ?? defaultClient)}:${epoch}`}
      {...props}
    />
  );
}

function CatalogUpdaterDialogScope({
  teamId,
  client = defaultClient,
  onClose,
  onChanged,
  onReveal,
  notice,
  returnFocus
}: {
  teamId: string;
  /** Where focus goes on close, when the opener was gone before this window mounted. */
  returnFocus?: HTMLElement | null;
  /** 034 — a line above the list: the updater the pause left off, with its switch. */
  notice?: ReactNode;
  client?: CatalogUpdaterDialogClient;
  /** This tab is preparing a re-stitched copy right now. */
  preparing?: boolean;
  onClose: () => void;
  /** Called after a change, so the chip outside the dialog reads the new state. */
  onChanged?: () => void;
  /** Close the updater and show this catalog's sheet where it lives in the space. */
  onReveal?: (row: CatalogRegistryRow) => void;
}) {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    // The window's code is here with the manager; this lets its first press draw it at once.
    preloadDeleteWindow();
    return () => {
      mounted.current = false;
    };
  }, []);
  const sourceScope = useRef({ teamId, client });
  if (sourceScope.current.teamId !== teamId || sourceScope.current.client !== client)
    sourceScope.current = { teamId, client };
  const owner = useMemo(() => {
    const scope = sourceScope.current;
    return captureCatalogMutationOwner(
      () => mounted.current && sourceScope.current === scope,
      teamId
    );
  }, [teamId, client]);
  const [storageContext, setStorageContext] = useState<{
    teamId: string;
    kind: TeamAnalyticsStorage | null;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setStorageContext(null);
    if (client.getConnectionStatus) {
      void withReadDeadline(() => client.getConnectionStatus!(teamId), controller.signal)
        .then(status => {
          if (!controller.signal.aborted)
            setStorageContext({ teamId, kind: status.driveKind ?? null });
        })
        .catch(() => {
          /* Unknown storage stays unknown; never infer My Drive. */
        });
    }
    return () => controller.abort();
  }, [client, teamId]);
  const { t, language } = useI18n();
  const { push, toasts } = useToasts();
  const space = useOptionalSpaceAgentQueue();
  const { can, permissions } = useTeam();
  const titleId = useId();
  const searchId = useId();
  const mayRun = can('process');
  // 050: the R2 option is one more icon beside the auto-update choices.
  const videoR2 = useCatalogVideoR2Team(teamId);
  const videoR2For = (catalogId: string, locked?: string, kind?: 'video' | 'image') =>
    !isR2Space(teamId) && (videoR2.available || kind === 'image')
      ? {
          row: videoR2.row(catalogId),
          disabledReason: !videoR2.canManage ? t('catalogVideoR2NoPermission') : locked,
          onToggle: (next: boolean) => void videoR2.toggle(catalogId, next, kind)
        }
      : undefined;

  const updater = useCatalogUpdater(teamId, client);
  const registry = useCatalogRegistry(teamId, true, client);
  const [replaceVideoCatalogId, setReplaceVideoCatalogId] = useState<string | null>(null);
  const inline = useCatalogInlineChanges({
    teamId,
    client,
    rows: registry.rows ?? [],
    reload: registry.reload,
    onChanged,
    clockOffsetMs: updater.offsetMs
  });
  const [recentOpen, setRecentOpen] = useState(false);
  const recentReturnTarget = useRef<{ catalogId?: string; field?: CatalogField } | null>(null);
  const [excludedRuns, setExcludedRuns] = useState<string[] | null>(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilterRaw] = useState('all');
  const setStatusFilter = (value: string) => setStatusFilterRaw(asCatalogStatusFilter(value));
  const [createdRange, setCreatedRange] = useState({ from: '', to: '' });
  const [sortBy, setSortByRaw] = useState('created');
  const setSortBy = (value: string) => setSortByRaw(asCatalogSort(value));
  const [visibleCount, setVisibleCount] = useState(60);
  const [confirmDelete, setConfirmDelete] = useState<string[]>([]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  /** Rows with a change on its way, so their controls wait instead of taking a second press. */
  const [localBusyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const commands = useCatalogCommands({
    teamId,
    client,
    reloadFresh: registry.reloadFresh,
    onConfirmed: (receipt, mode) => {
      push({
        tone:
          mode !== 'request' || receipt.status === 'cancelled' || receipt.acceptedCount === 0
            ? 'info'
            : 'success',
        text:
          receipt.status === 'cancelled'
            ? t('catalogCommandCancelled')
            : mode === 'cancel'
              ? t('catalogCommandAlreadyAccepted')
              : mode === 'read'
                ? t('catalogCommandRecovered', { count: receipt.acceptedCount })
                : receipt.acceptedCount === 0
                  ? t('catalogUpdaterNoWorkAccepted')
                  : t('catalogUpdaterNowStarted', { count: receipt.acceptedCount })
      });
      if (mode === 'request' && receipt.status === 'accepted') {
        const took = receipt.items.filter(item => item.accepted).map(item => item.catalogId);
        const left = receipt.items.filter(item => !item.accepted).map(item => item.catalogId);
        // Rows the server left out stop saying «У черзі» now; the rest, with its next snapshot.
        queuedRows.clear(left);
        queuedRows.confirm(took);
      }
      updater.reload();
      onChanged?.();
    }
  });
  const busyIds = new Set([
    ...localBusyIds,
    ...commands.refreshing,
    ...commands.states.flatMap(state => state.intent.catalogIds)
  ]);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkMode, setBulkMode] = useState<'all' | 'schedule'>('all');
  const [undoHeld, setUndoHeld] = useState(false);
  const [undoToast, setUndoToast] = useState<
    import('./useCatalogInlineChanges').CatalogUndo | null
  >(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [editorPending, setEditorPending] = useState(false);
  const [editorUncertain, setEditorUncertain] = useState(false);
  /** The catalogs the settings window is open for, and what its last save can still give back. */
  const [bulkIds, setBulkIds] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkReceipts, setBulkReceipts] = useState<CatalogBulkUndoReceipt[]>([]);
  const bulkRestored = useRef(new Set<CatalogBulkUndoReceipt>());
  useEffect(() => setBulkReceipts([]), [teamId]);
  const noteBulkUndo = useCallback((activity: { pending: boolean; uncertain: boolean }) => {
    setEditorPending(activity.pending);
    setEditorUncertain(activity.uncertain);
  }, []);
  const [discardAction, setDiscardAction] = useState<(() => void) | null>(null);
  const inlinePending = Object.values(inline.states).some(state => state.phase === 'pending');
  const closeUncertain =
    editorUncertain || Object.values(inline.states).some(state => state.phase === 'unknown');
  const guard = (action: () => void) => {
    if (!owner.current()) return;
    if (editorPending || inlinePending) return;
    if (editorDirty || closeUncertain) setDiscardAction(() => action);
    else action();
  };

  useEffect(() => {
    const prevent = (event: Event) => {
      if (!owner.current()) return;
      if (
        editorPending ||
        inlinePending ||
        ((editorDirty || closeUncertain) &&
          !window.confirm(
            t(closeUncertain ? 'catalogUpdaterUncertainCloseBody' : 'catalogUpdaterDiscardDraft')
          ))
      )
        event.preventDefault();
    };
    window.addEventListener(BEFORE_NAVIGATION_EVENT, prevent);
    return () => window.removeEventListener(BEFORE_NAVIGATION_EVENT, prevent);
  }, [editorDirty, editorPending, closeUncertain, inlinePending, t, owner]);
  const listFlow = useRef<ReturnType<typeof beginCatalogUiFlow> | null>(null);
  useEffect(() => {
    const flow = beginCatalogUiFlow('list', { source: takeManagerEntry() });
    listFlow.current = flow;
    return () => flow.cancel();
  }, []);
  useEffect(() => {
    if (registry.rows !== null) {
      listFlow.current?.stage('result_visible');
      if (registry.invalidRowCount > 0) listFlow.current?.fail('INVALID_RESPONSE');
      else listFlow.current?.complete(registry.rows.length);
    } else if (registry.error) listFlow.current?.fail('READ_FAILED');
  }, [registry.rows, registry.error, registry.invalidRowCount]);
  const [renameRow, setRenameRow] = useState<CatalogRegistryRow | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const openRename = (row: CatalogRegistryRow) => {
    setRenameRow(row);
    setRenameOpen(true);
  };
  const [expandedCatalogId, setExpandedCatalogId] = useState<string | null>(null);
  const [publicationCatalogId, setPublicationCatalogId] = useState<string | null>(null);
  const [historyCatalogId, setHistoryCatalogId] = useState<string | null>(null);
  /* The video a catalog was made from, and its other catalogs (070, T057). */
  const [videoCatalogsRow, setVideoCatalogsRow] = useState<CatalogRegistryRow | null>(null);

  const rows = (registry.rows ?? []).map(row => {
    const snapshot = inline.snapshotFor(row.catalogId);
    return snapshot
      ? {
          ...row,
          profile: snapshot.profile,
          updateInterval: snapshot.interval,
          nextRunAt: snapshot.nextRunAt === undefined ? row.nextRunAt : snapshot.nextRunAt
        }
      : row;
  });
  const rowsById = new Map(rows.map(row => [row.catalogId, row]));
  // 088: «Replace inserts» — a new version of a catalog's video, decided on in its own window.
  const reinsert = useCatalogReinsert(teamId, rows, permissions);
  const [reinsertWindow, setReinsertWindow] = useState<{
    targets: CatalogReinsertTarget[];
    focus: string | null;
  } | null>(null);
  const openReinsert = (chosen: readonly CatalogRegistryRow[], focus: string | null = null) => {
    const targets = reinsertTargetsOf(chosen, reinsert.offers);
    if (targets.length) setReinsertWindow({ targets, focus: focus ?? targets[0]!.videoId });
  };
  // «Swap video» (088 / 091): these catalogs take another video of the space. One line a catalog.
  const openSwap = (
    chosen: readonly CatalogRegistryRow[],
    replacement: { materialId: string; name: string }
  ) => {
    const targets = chosen
      .filter(row => reinsert.swapOffers(row) && row.videoId !== replacement.materialId)
      .map(row => ({
        videoId: row.videoId,
        videoName: row.videoName,
        catalogId: row.catalogId,
        replacement
      }));
    if (targets.length) setReinsertWindow({ targets, focus: targets[0]!.catalogId });
  };
  // «Change content» (091, wave 5): in an R2 space, for a person who may edit and run.
  const contentStore = catalogContentStoreFor(teamId);
  const content = useCatalogContentStore(contentStore);
  const [contentWindow, setContentWindow] = useState<{
    ids: string[];
    source: 'menu' | 'selection' | 'card';
  } | null>(null);
  const contentAllowed = isR2Space(teamId) && Boolean(permissions?.edit) && mayRun;
  const openContent = (
    chosen: readonly CatalogRegistryRow[],
    source: 'menu' | 'selection' | 'card'
  ) => {
    if (chosen.length) setContentWindow({ ids: chosen.map(row => row.catalogId), source });
  };
  // A queue that ended wrote to the records: the list reads them again.
  const contentStage = content.batch?.stage;
  useEffect(() => {
    if (contentStage === 'done' || contentStage === 'undone') registry.reload();
    // The reload is the registry's own; the stage is what is being waited for.
  }, [contentStage]);
  const contentWorking = contentStage === 'applying' || contentStage === 'undoing';
  const contentPaused = contentStage === 'paused';
  const contentSummary = content.batch ? catalogContentSummary(content.batch) : null;
  const contentStrip =
    content.batch && contentSummary
      ? {
          line:
            contentWorking || contentPaused
              ? catalogContentProgressLine(content.batch, contentSummary, t)
              : catalogContentSummaryLine(
                  contentSummary,
                  content.batch.stage,
                  t,
                  language,
                  content.batch.action.kind
                ),
          working: contentWorking,
          // The page was closed in the middle: what is done stays done, the rest waits for a word.
          onResume: contentPaused ? () => contentStore.resume() : undefined,
          onRevert:
            !contentWorking &&
            !(contentPaused && catalogContentGoesBack(content.batch)) &&
            contentSummary.undoable > 0
              ? () => contentStore.undo()
              : undefined,
          onRetry:
            contentStage === 'done' && contentSummary.skipped > 0
              ? () => contentStore.retrySkipped()
              : undefined,
          onDismiss: () => contentStore.dismiss()
        }
      : null;
  const isRunning = (row: CatalogRegistryRow | undefined) =>
    Boolean(row && catalogSettingsLock(row, Date.now() + updater.offsetMs));
  // 091: a press on «Оновити» is answered at once with «У черзі», before the server says a word.
  const queuedRows = useCatalogQueuedRows({
    version: registry.rows,
    isActive: id => {
      const row = rowsById.get(id);
      return Boolean(row && catalogRowActivity(row, Date.now() + updater.offsetMs).active);
    }
  });
  // Re-stitching works out of the box; the one case it cannot is a space with both the start and
  // the end turned off. Such a run is refused where it was pressed, with the way to the setting,
  // instead of a round that waits «Готуємо відео…» for ever (production 2026-11-25).
  const restitchSettings = useRestitchSettingsReady(teamId, client.getRestitchDefaults);
  const [restitchRefused, setRestitchRefused] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (restitchSettings.state === 'ready') setRestitchRefused(new Set());
  }, [restitchSettings.state]);
  const markRestitchRefused = (ids: readonly string[]) =>
    setRestitchRefused(current => new Set([...current, ...ids]));
  /** The catalogs among these whose re-stitching cannot run here; each row is told why. */
  const refuseWithoutRestitch = async (ids: string[]): Promise<string[]> => {
    const wanting = ids.filter(id => wantsRestitch(rowsById.get(id)));
    if (!wanting.length) return [];
    const state = restitchSettings.state === 'ready' ? 'ready' : await restitchSettings.recheck();
    if (state !== 'missing') return [];
    if (owner.current()) markRestitchRefused(wanting);
    return wanting;
  };
  const scheduledRestitchCount = rows.filter(
    row => wantsRestitch(row) && row.updateInterval !== null
  ).length;
  const nameCounts = new Map<string, number>();
  for (const row of rows) nameCounts.set(row.name, (nameCounts.get(row.name) ?? 0) + 1);
  const duplicateNames = new Set(
    [...nameCounts].filter(([, count]) => count > 1).map(([name]) => name)
  );
  const heldRows = useRef(new Map<string, CatalogRegistryRow>());
  const listRef = useRef<HTMLTableElement>(null);
  const [changeNotice, setChangeNotice] = useState('');
  const [heldRevision, setHeldRevision] = useState(0);
  useCatalogListFocus({
    owner,
    listRef,
    searchId,
    recentOpen,
    setRecentOpen,
    recentReturnTarget,
    undoCount: inline.undo.length,
    heldRows,
    inlineStates: inline.states,
    setHeldRevision,
    setChangeNotice,
    t
  });
  // One clock for the chips and the list: both count «working» and «needs attention» from it.
  const [minute, setMinute] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setMinute(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const now = minute + updater.offsetMs;
  const shown = useMemo(
    () =>
      // A held row keeps its place in the filters and the order while its change is saved; what
      // the row shows is always the live one (072, П5: a held copy froze «run» over a round that
      // had started meanwhile).
      shownCatalogRows(
        rows.map(row => heldRows.current.get(row.catalogId) ?? row),
        { query, status: statusFilter, sortBy, createdRange },
        now
      ).map(row => rowsById.get(row.catalogId) ?? row),
    [rows, rowsById, query, statusFilter, sortBy, heldRevision, createdRange, now]
  );
  const previousView = useRef({ statusFilter, sortBy, createdRange });
  /** An address took the chips off to show its catalog: nobody chose a filter. */
  const viewResetByAddress = useRef(false);
  useEffect(() => {
    const before = previousView.current;
    previousView.current = { statusFilter, sortBy, createdRange };
    const byAddress = viewResetByAddress.current;
    viewResetByAddress.current = false;
    if (registry.rows === null || byAddress) return;
    const changed =
      before.createdRange.from !== createdRange.from || before.createdRange.to !== createdRange.to
        ? { field: 'createdAt' as const }
        : before.statusFilter !== statusFilter
          ? { detail: `status_${statusFilter}` }
          : before.sortBy !== sortBy
            ? { detail: `sort_${sortBy}` }
            : null;
    if (!changed) return;
    const flow = beginCatalogUiFlow('filter', { count: shown.length, ...changed });
    flow.stage('result_visible');
    flow.complete();
  }, [statusFilter, sortBy, createdRange]);
  // A search counts once, when the typing pauses; its text stays here.
  const shownCount = useRef(shown.length);
  shownCount.current = shown.length;
  const searched = useRef('');
  const listRead = registry.rows !== null;
  useEffect(() => {
    const typed = query.trim();
    if (!typed) {
      searched.current = '';
      return;
    }
    if (typed === searched.current || !listRead) return;
    const timer = setTimeout(() => {
      searched.current = typed;
      noteCatalogUi('search', { count: shownCount.current, detail: catalogSearchLength(typed) });
    }, SEARCH_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [query, listRead]);
  const liveSelected = rows.filter(row => selected.has(row.catalogId));
  // What the panel counts and acts on: a ticked catalog behind a filter is not touched unseen.
  const shownSelected = shown.filter(row => selected.has(row.catalogId));
  const shownChosen = shownSelected.length;
  useEffect(() => setVisibleCount(60), [query, statusFilter, sortBy, createdRange]);
  const allShownChosen = shown.length > 0 && shownChosen === shown.length;

  useEffect(() => {
    const latest = inline.undo.at(-1);
    if (!latest) {
      setUndoToast(null);
      return;
    }
    setUndoToast(latest);
    // One change stands for ten seconds; with several, the strip stays so «Ще N» stays reachable.
    // It waits while the pointer or the focus is on it.
    if (inline.undo.length > 1 || undoHeld) return;
    const timer = window.setTimeout(() => setUndoToast(null), 10_000);
    return () => window.clearTimeout(timer);
  }, [inline.undo, undoHeld]);

  const toggle = (catalogId: string) =>
    setSelected(current => {
      const next = new Set(current);
      if (next.has(catalogId)) next.delete(catalogId);
      else next.add(catalogId);
      return next;
    });

  const toggleShown = () =>
    setSelected(current => {
      const next = new Set(current);
      for (const row of shown) {
        if (allShownChosen) next.delete(row.catalogId);
        else next.add(row.catalogId);
      }
      return next;
    });

  const busyRef = useRef(new Set<string>());
  const withBusy = async (
    ids: string[],
    work: () => Promise<void>,
    options: {
      rethrow?: boolean;
      refreshOnFailure?: boolean;
      onFailure?: (error: unknown) => void;
    } = {}
  ) => {
    if (!owner.current()) return;
    if (ids.some(id => busyRef.current.has(id))) {
      if (options.rethrow) throw new TeamApiError('WRONG_STATE', false);
      return;
    }
    ids.forEach(id => busyRef.current.add(id));
    setBusyIds(current => new Set([...current, ...ids]));
    try {
      await work();
      if (!owner.current()) return;
      updater.reload();
      registry.reload();
      onChanged?.();
    } catch (error) {
      if (owner.current()) {
        if (options.onFailure) options.onFailure(error);
        else push({ tone: 'error', text: teamErrorMessageFor(error, t) });
        if (options.refreshOnFailure) {
          updater.reload();
          registry.reload();
        }
      }
      if (options.rethrow) throw error;
    } finally {
      ids.forEach(id => busyRef.current.delete(id));
      if (owner.current())
        setBusyIds(current => new Set([...current].filter(id => !ids.includes(id))));
    }
  };

  const executeNow = (ids: string[]) => {
    if (!owner.current()) return;
    if (ids.some(id => inline.blocked(id) || commands.blocked(id) || busyRef.current.has(id))) {
      queuedRows.clear(ids);
      return;
    }
    if (ids.some(id => rowsById.get(id)?.profile?.reconciliationRequired)) {
      queuedRows.clear(ids);
      push({ tone: 'error', text: t('catalogUpdaterReconciliationHold') });
      return;
    }
    return commands.submit(ids).then(outcome => {
      // The server's answer replaces the guess: a refusal or a failure takes «У черзі» back (and
      // says why); an accepted run stands until the row itself shows it running.
      if (
        outcome.kind !== 'confirmed' ||
        outcome.receipt.status !== 'accepted' ||
        outcome.receipt.acceptedCount === 0
      )
        queuedRows.clear(ids);
      if (owner.current() && outcome.kind === 'rejected')
        push({ tone: 'error', text: catalogErrorMessageFor(outcome.error, t) });
    });
  };

  const updateNow = async (requested: string[]) => {
    queuedRows.mark(requested);
    const refused = await refuseWithoutRestitch(requested);
    if (!owner.current()) return;
    // A row says it in place; a selection may hide some rows, so it is also said once here.
    if (refused.length && requested.length > 1)
      push({ tone: 'error', text: t('catalogRestitchOff') });
    queuedRows.clear(refused);
    const ids = requested.filter(id => !refused.includes(id));
    if (!ids.length) return;
    const excluded = ids.filter(
      id =>
        inline.blocked(id) ||
        busyIds.has(id) ||
        rowsById.get(id)?.profile?.reconciliationRequired ||
        isRunning(rowsById.get(id))
    );
    if (excluded.length) {
      queuedRows.clear(requested);
      setExcludedRuns(ids);
      return;
    }
    return executeNow(ids);
  };

  /** Whether a catalog's settings can be asked to change; a save on its way only puts it behind. */
  const takesChange = (row: CatalogRegistryRow) =>
    owner.current() &&
    mayRun &&
    !inline.uncertain(row.catalogId) &&
    !commands.blocked(row.catalogId) &&
    !busyRef.current.has(row.catalogId) &&
    // 072 П5: a running catalog's settings wait for the round (the server refuses them too).
    !isRunning(row);
  /** The row keeps its place in the list until the change is on the server. */
  const hold = (row: CatalogRegistryRow) => {
    if (!heldRows.current.has(row.catalogId)) heldRows.current.set(row.catalogId, row);
  };
  const changeField = (
    row: CatalogRegistryRow,
    field: import('./useCatalogInlineChanges').CatalogField,
    value: import('./useCatalogInlineChanges').Value
  ) => {
    if (!takesChange(row)) return;
    // A schedule that would re-stitch in a space with both screens off is not saved.
    const schedulesRestitch =
      (field === 'updateInterval' && value !== null && wantsRestitch(row)) ||
      (field === 'restitch' && value === true && row.updateInterval !== null);
    if (schedulesRestitch && restitchSettings.state === 'missing') {
      markRestitchRefused([row.catalogId]);
      return;
    }
    hold(row);
    void inline.change(row.catalogId, field, value);
  };
  const retryField = (row: CatalogRegistryRow) => {
    if (!takesChange(row)) return;
    const state = inline.states[row.catalogId];
    const restitchOn = state?.field === 'restitch' && state.intended === true;
    if (restitchOn && row.updateInterval !== null && restitchSettings.state === 'missing') {
      markRestitchRefused([row.catalogId]);
      return;
    }
    hold(row);
    void inline.retry(row.catalogId);
  };
  useEffect(() => {
    for (const row of shown.slice(0, visibleCount)) inline.delivered(row.catalogId);
  });
  const blocked = (id: string) => inline.blocked(id) || commands.blocked(id);
  const { cancelNow } = useCatalogStop({
    teamId,
    client,
    owner,
    push,
    toasts,
    t,
    busyRef,
    withBusy,
    blocked
  });
  const { managerTrash, receipts, trashPanels, deleteSelected } = useCatalogManagerTrash({
    teamId,
    rows,
    permissions,
    owner,
    withBusy,
    setSelected,
    confirmDelete,
    setConfirmDelete,
    reload: registry.reload,
    onChanged,
    push,
    t
  });

  const { when, shortWhen, createdDateFormat } = useCatalogDates(language);

  const ctx: CatalogRowContext = {
    teamId,
    client,
    mayRun,
    permissions,
    storageKind: storageContext?.teamId === teamId ? storageContext.kind : null,
    clockOffsetMs: updater.offsetMs,
    editorPending,
    busyIds,
    queuedIds: queuedRows.queued,
    changingIds: content.changing,
    content: contentAllowed ? { offers: () => true, open: openContent } : undefined,
    inline,
    when,
    shortWhen,
    createdDate: createdDateFormat,
    changeField,
    retryField,
    saveSchedule: async (row, interval, schedule) => {
      if (!mayRun) throw new TeamApiError('PERMISSION_DENIED', false);
      if (busyRef.current.has(row.catalogId) || isRunning(row))
        throw new TeamApiError('WRONG_STATE', false);
      if (interval !== null && (await refuseWithoutRestitch([row.catalogId])).length)
        throw new TeamApiError('RESTITCH_INVALID', false);
      await inline.saveSchedule(row.catalogId, { interval, schedule });
    },
    videoR2For,
    onReveal,
    open: (what, row, from = 'row', word) => {
      if (what === 'configure') {
        noteCatalogUi('card', { source: from });
        setExpandedCatalogId(row.catalogId);
      } else if (what === 'history') {
        noteCatalogUi('history', { source: from, ...(word ? { detail: word } : {}) });
        setHistoryCatalogId(row.catalogId);
      } else if (what === 'rename') openRename(row);
      else if (what === 'publication') setPublicationCatalogId(row.catalogId);
      else setVideoCatalogsRow(row);
    },
    restitchOff: row =>
      restitchSettings.state !== 'ready' &&
      (restitchRefused.has(row.catalogId) || restitchSettingsFailed(row)),
    openRestitchSettings: () =>
      guard(() => navigateTo(spaceRouteFor(teamId, { kind: 'settings', tab: 'restitch' }))),
    run: row => void updateNow([row.catalogId]),
    stop: row => void cancelNow(row),
    reload: registry.reload,
    reinsert:
      reinsert.available || reinsert.swapAvailable
        ? {
            offers: reinsert.offers,
            blockerOf: reinsert.blockerOf,
            stateOf: reinsert.stateOf,
            // A catalog whose video is being swapped opens the window on that swap.
            open: row => {
              const swap = reinsert.swapTargetOf(row);
              if (swap) setReinsertWindow({ targets: [swap], focus: swap.catalogId });
              else openReinsert([row], row.videoId);
            },
            swapAvailable: reinsert.swapAvailable,
            swapOffers: reinsert.swapOffers,
            previousVideoOf: reinsert.previousVideoOf,
            insertsChangeOf: reinsert.insertsChangeOf,
            // Not `openReinsert`: going back needs no app on this computer.
            openInserts: ({ videoId, videoName, catalogId }) =>
              setReinsertWindow({ targets: [{ videoId, videoName, catalogId }], focus: videoId }),
            openSwap
          }
        : undefined
  };
  const resetView = () => {
    setQuery('');
    setStatusFilter('all');
    setCreatedRange({ from: '', to: '' });
  };
  // 091: an address with `catalog=<id>` opens on that catalog — every chip off, the search empty,
  // the row scrolled to and focused. An id nobody knows leaves the manager as it opens.
  const [addressId, setAddressId] = useState<string | null>(null);
  // Read as the manager opens, and again whenever the address changes under the open manager
  // («Open in manager» from the video's window): the parameter is taken out each time it is read.
  const browserRoute = useBrowserRoute();
  useEffect(() => {
    const id = consumeCatalogAddress();
    if (id) setAddressId(id);
  }, [browserRoute]);
  useEffect(() => {
    if (!addressId || registry.rows === null) return;
    if (!registry.rows.some(row => row.catalogId === addressId)) {
      // A cached list may predate the catalog: wait for the fresh read before giving up.
      if (registry.lastLoadedAt !== null) setAddressId(null);
      return;
    }
    setAddressId(null);
    viewResetByAddress.current = true;
    resetView();
    // The address names a catalog: its card opens over the manager (091).
    noteCatalogUi('card', { source: 'address' });
    setExpandedCatalogId(addressId);
    // Where the row stands with every chip off, in the order the list is in now: a row past the
    // first page is drawn only once the page reaches it.
    const place = shownCatalogRows(
      rows,
      { query: '', status: 'all', sortBy, createdRange: { from: '', to: '' } },
      now
    ).findIndex(row => row.catalogId === addressId);
    // Frame one: the reset has drawn (and set the page back to 60). Frame two: the page that
    // holds the row has drawn. Not cancelled by the renders these cause.
    requestAnimationFrame(() => {
      if (!owner.current()) return;
      setVisibleCount(count => Math.max(60, count, place + 1));
      requestAnimationFrame(() => {
        if (!owner.current()) return;
        // The card the address opens takes the focus; the list only moves under it.
        const target = Array.from(
          listRef.current?.querySelectorAll<HTMLElement>('[data-catalog-id]') ?? []
        ).find(element => element.dataset.catalogId === addressId);
        if (!target) return;
        // Only the list moves: scrolling the row into view would carry the window with it.
        const list = target.closest<HTMLElement>('.team-updater-list');
        if (list)
          list.scrollTop +=
            target.getBoundingClientRect().top -
            list.getBoundingClientRect().top -
            list.clientHeight / 2;
      });
    });
  }, [registry.rows, registry.lastLoadedAt, addressId]);
  // A row that left the registry (deleted) takes its card and its history with it, so they do not
  // open again when the row comes back; the focus goes to the list, not to nothing.
  useEffect(() => {
    if (registry.rows === null) return;
    const present = (id: string | null) => !id || registry.rows!.some(row => row.catalogId === id);
    const gone = !present(expandedCatalogId) || !present(historyCatalogId);
    if (!gone) return;
    if (!present(expandedCatalogId)) setExpandedCatalogId(null);
    if (!present(historyCatalogId)) setHistoryCatalogId(null);
    requestAnimationFrame(() => {
      if (!owner.current()) return;
      listRef.current
        ?.querySelector<HTMLElement>('[data-catalog-id]')
        ?.focus({ preventScroll: true });
    });
  }, [registry.rows, expandedCatalogId, historyCatalogId]);
  const chipCounts = useMemo(() => catalogChipCounts(rows, now), [rows, now]);

  /*
   * The layers of Escape, innermost first: a menu, a popover or a window over this one, a search
   * with words in it, the selection, and last the manager. The first three answer before the key
   * gets here; this is the fourth. A key from outside the window's own elements (a menu in a
   * portal) is not ours to take.
   */
  const releaseSelectionOnEscape = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || shownChosen === 0) return;
    const target = event.target as HTMLElement;
    if (!event.currentTarget.contains(target)) return;
    if (target.id === searchId && query !== '') return;
    event.preventDefault();
    event.stopPropagation();
    const chosen = Array.from(
      listRef.current?.querySelectorAll<HTMLElement>('[data-catalog-id]') ?? []
    ).filter(element => selected.has(element.dataset.catalogId ?? ''));
    const inList = target.closest('[data-catalog-id]') !== null || target.id === searchId;
    setSelected(new Set());
    // The bulk bar goes with the selection; a focus that was in it would fall to the page.
    if (!inList)
      requestAnimationFrame(() =>
        (
          chosen.at(-1)?.querySelector<HTMLElement>('button, input, a[href]') ??
          document.getElementById(searchId)
        )?.focus()
      );
  };

  return (
    <Modal
      bare
      knowledgePlace="catalogs"
      labelledBy={titleId}
      onClose={() => guard(onClose)}
      backdropClassName="team-updater-backdrop"
      className="team-updater-dialog catalog-manager-dialog"
      initialFocus={`[id="${searchId}"]`}
      returnFocus={returnFocus}
      onKeyDown={releaseSelectionOnEscape}
    >
      <CatalogUpdaterHeader
        titleId={titleId}
        searchId={searchId}
        loading={registry.rows === null}
        query={query}
        onQuery={setQuery}
        status={asCatalogStatusFilter(statusFilter)}
        onStatus={setStatusFilter}
        counts={chipCounts}
        sortBy={sortBy}
        onSortBy={setSortBy}
        createdRange={createdRange}
        onCreatedRange={setCreatedRange}
        onSettings={() =>
          guard(() =>
            navigateTo(spaceRouteFor(teamId, { kind: 'settings', tab: 'product-catalog' }))
          )
        }
        onClose={() => guard(onClose)}
      />

      {notice}
      {mayRun && restitchSettings.state === 'missing' && scheduledRestitchCount > 0 && (
        <Alert
          color="warning"
          className="catalog-restitch-off-notice"
          title={t('catalogRestitchOffTitle')}
          action={
            <Button size="sm" color="neutral" onClick={ctx.openRestitchSettings}>
              {t('catalogOpenRestitchSettings')}
            </Button>
          }
        >
          {t('catalogRestitchOffScheduled', { count: scheduledRestitchCount })}
        </Alert>
      )}

      <span className="sr-only" role="status">
        {changeNotice}
      </span>
      <CatalogCommandNotices
        titleId={titleId}
        commands={commands}
        rowsById={rowsById}
        mayRun={mayRun}
        owner={owner}
        push={push}
        stale={Boolean(registry.error) && registry.rows !== null}
        lastLoadedAt={registry.lastLoadedAt}
        invalidRowCount={registry.invalidRowCount}
        when={when}
        onReload={registry.reload}
      />

      <CatalogUpdaterList
        rows={rows}
        shown={shown}
        rowsById={rowsById}
        ctx={ctx}
        selected={selected}
        duplicateNames={duplicateNames}
        visibleCount={visibleCount}
        loading={registry.rows === null}
        failed={Boolean(registry.error)}
        invalidRowCount={registry.invalidRowCount}
        listRef={listRef}
        onToggle={toggle}
        onShowMore={() => setVisibleCount(count => count + 60)}
        onReload={registry.reload}
        onBrowseFiles={() => guard(onClose)}
        hasQuery={query.trim() !== ''}
        onClearSearch={() => setQuery('')}
        onClearFilters={resetView}
        selectAll={
          mayRun
            ? {
                checked: allShownChosen,
                indeterminate: shownChosen > 0 && !allShownChosen,
                disabled: shown.length === 0,
                onToggle: toggleShown
              }
            : undefined
        }
      />

      <CatalogUpdaterSideDialogs
        busyIds={busyIds}
        closeUncertain={closeUncertain}
        confirmDelete={confirmDelete}
        deleteSelected={deleteSelected}
        discardAction={discardAction}
        excludedRuns={excludedRuns}
        inline={inline}
        mayRun={mayRun}
        onChanged={onChanged}
        permissions={permissions}
        publicationCatalogId={publicationCatalogId}
        registry={registry}
        renameOpen={renameOpen}
        renameRow={renameRow}
        replaceVideoCatalogId={replaceVideoCatalogId}
        rowsById={rowsById}
        setConfirmDelete={setConfirmDelete}
        setDiscardAction={setDiscardAction}
        setEditorDirty={setEditorDirty}
        setExcludedRuns={setExcludedRuns}
        setPublicationCatalogId={setPublicationCatalogId}
        setRenameOpen={setRenameOpen}
        setRenameRow={setRenameRow}
        setReplaceVideoCatalogId={setReplaceVideoCatalogId}
        setVideoCatalogsRow={setVideoCatalogsRow}
        teamId={teamId}
        updateNow={updateNow}
        clockOffsetMs={updater.offsetMs}
        videoCatalogsRow={videoCatalogsRow}
        videoR2={videoR2}
      />
      {reinsertWindow && (
        <LazyCatalogReinsertWindow
          teamId={teamId}
          targets={reinsertWindow.targets}
          focus={reinsertWindow.focus}
          catalogName={catalogId => rowsById.get(catalogId)?.name}
          // A swapped catalog is another video's row from now on.
          onChanged={() => registry.reload()}
          onClose={() => {
            setReinsertWindow(null);
            registry.reload();
          }}
        />
      )}
      {contentWindow && (
        <ContentWindowHost
          teamId={teamId}
          ids={contentWindow.ids}
          source={contentWindow.source}
          rowsById={rowsById}
          store={contentStore}
          reinsert={ctx.reinsert}
          busyOf={row => {
            const word = catalogRowWord(row, Date.now() + updater.offsetMs, {
              queued: ctx.queuedIds.has(row.catalogId)
            }).word;
            return word === 'updating' || word === 'queued' ? word : null;
          }}
          onClose={() => setContentWindow(null)}
        />
      )}
      <CatalogUpdaterFooter
        selected={shownChosen}
        hidden={liveSelected.length - shownChosen}
        mayRun={mayRun}
        canConfigure={
          Boolean(client.patchCatalogUpdateProfile) && shownSelected.every(row => row.profile)
        }
        pending={inline.hasPending || editorPending || editorUncertain}
        onConfigure={mode => {
          setBulkIds(new Set(shownSelected.map(row => row.catalogId)));
          setBulkReceipts(left => left.filter(receipt => !bulkRestored.current.has(receipt)));
          setBulkMode(mode);
          setBulkOpen(true);
        }}
        onRunNow={() => void updateNow(shownSelected.map(row => row.catalogId))}
        onContent={
          contentAllowed && shownChosen > 0
            ? () => openContent(shownSelected, 'selection')
            : undefined
        }
        content={contentStrip}
        onReinsert={
          shownSelected.some(reinsert.offers) ? () => openReinsert(shownSelected) : undefined
        }
        onDelete={
          can('delete')
            ? () => setConfirmDelete(shownSelected.map(row => row.catalogId))
            : undefined
        }
        onClear={() => setSelected(new Set())}
        bulkUndo={
          bulkReceipts.length > 0 && !bulkOpen && mayRun && client.patchCatalogUpdateProfile ? (
            <CatalogBulkUndoStrip
              receipts={bulkReceipts}
              allowedIds={rows.map(row => row.catalogId)}
              read={(id, options) => readCatalogSnapshot(client, teamId, id, options?.signal)}
              save={(id, version, patch) =>
                client.patchCatalogUpdateProfile!(teamId, id, version, patch, owner.options())
              }
              disabled={false}
              onSaved={() => {
                if (!owner.current()) return;
                registry.reload();
                onChanged?.();
              }}
              onConfirmed={receipt => bulkRestored.current.add(receipt)}
              onActivityChange={noteBulkUndo}
              onDismiss={() => setBulkReceipts([])}
            />
          ) : null
        }
        undo={
          undoToast
            ? {
                name: rowsById.get(undoToast.catalogId)?.name ?? '',
                detail:
                  undoToast.along && typeof undoToast.after === 'boolean'
                    ? catalogSwitchLine(
                        [{ field: undoToast.field, after: undoToast.after }, ...undoToast.along],
                        t
                      )
                    : undefined,
                disabled:
                  !mayRun ||
                  inline.blocked(undoToast.catalogId) ||
                  inline.snapshotFor(undoToast.catalogId)?.profile.version !== undoToast.version,
                saving: inline.states[undoToast.catalogId]?.phase === 'pending',
                more: inline.undo.length - 1,
                onUndo: () => {
                  const entry = undoToast;
                  // The strip goes with the change: focus goes back to where it was made.
                  void inline.undoChange(entry).then(() =>
                    requestAnimationFrame(() => {
                      if (!owner.current()) return;
                      const field = entry.field === 'updateInterval' ? 'schedule' : entry.field;
                      const control = Array.from(
                        listRef.current?.querySelectorAll<HTMLElement>('[data-catalog-id]') ?? []
                      )
                        .find(element => element.dataset.catalogId === entry.catalogId)
                        ?.querySelector<HTMLElement>(`[data-catalog-field="${field}"]`);
                      (control ?? document.getElementById(searchId))?.focus();
                    })
                  );
                },
                onHold: setUndoHeld,
                onMore: () => setRecentOpen(true)
              }
            : null
        }
      />
      <CatalogUpdaterWindows
        teamId={teamId}
        client={client}
        ctx={ctx}
        rows={rows}
        rowsById={rowsById}
        bulkRows={rows.filter(row => bulkIds.has(row.catalogId))}
        onBulkReceipts={setBulkReceipts}
        mayRun={mayRun}
        permissions={permissions}
        clockOffsetMs={updater.offsetMs}
        busyIds={busyIds}
        busyRef={busyRef}
        inline={inline}
        commands={commands}
        owner={owner}
        when={when}
        shortWhen={shortWhen}
        guard={guard}
        expandedCatalogId={expandedCatalogId}
        setExpandedCatalogId={setExpandedCatalogId}
        historyCatalogId={historyCatalogId}
        setHistoryCatalogId={setHistoryCatalogId}
        bulkOpen={bulkOpen}
        setBulkOpen={setBulkOpen}
        bulkMode={bulkMode}
        recentOpen={recentOpen}
        setRecentOpen={setRecentOpen}
        recentReturnTarget={recentReturnTarget}
        setEditorDirty={setEditorDirty}
        setEditorPending={setEditorPending}
        setEditorUncertain={setEditorUncertain}
        setReplaceVideoCatalogId={setReplaceVideoCatalogId}
        listRef={listRef}
        registryReload={registry.reload}
        onChanged={onChanged}
        refuseWithoutRestitch={refuseWithoutRestitch}
        stopRow={row => void cancelNow(row)}
      />
      {/* In the space's corner stack, which sits above dialogs: inside the
          dialog it was a second copy of the same panel, in the wrong corner. */}
      {managerTrash &&
        receipts.length > 0 &&
        createPortal(
          space?.stack ? trashPanels : <div className="team-process-stack">{trashPanels}</div>,
          space?.stack ?? layerHost()
        )}
    </Modal>
  );
}

/** The rows the window is for, as the manager lists them now; it goes when none of them is left. */
function ContentWindowHost({
  teamId,
  ids,
  source,
  rowsById,
  store,
  reinsert,
  busyOf,
  onClose
}: {
  teamId: string;
  ids: readonly string[];
  source: 'menu' | 'selection' | 'card';
  rowsById: ReadonlyMap<string, CatalogRegistryRow>;
  store: ReturnType<typeof catalogContentStoreFor>;
  reinsert: CatalogRowContext['reinsert'];
  busyOf: (row: CatalogRegistryRow) => 'updating' | 'queued' | null;
  onClose: () => void;
}) {
  const rows = ids.flatMap(id => rowsById.get(id) ?? []);
  if (rows.length === 0) return null;
  return (
    <LazyCatalogContentWindow
      teamId={teamId}
      rows={rows}
      store={store}
      reinsert={reinsert}
      busyOf={busyOf}
      source={source}
      onClose={onClose}
    />
  );
}
