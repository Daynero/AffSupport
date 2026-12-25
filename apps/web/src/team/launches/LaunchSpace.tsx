import { privateCacheActorEpoch } from '../private-cache-scope.js';
import type { LaunchBatch } from './LaunchBatch.js';
import { onLaunchesChanged, registerLaunchRunner } from '../assistant/bridge.js';
import { launchCardState, launchDeleteLocked } from './launchPresentation.js';
import { batchEligible } from './batchModel.js';
import { ensureBackgroundRecovery } from '../../api/recovery.js';
import {
  observeBackgroundRetry,
  observeBackgroundSetup
} from '../catalog-updater/backgroundSetupAnalytics.js';
import { recoveryInstallation } from '../../api/recovery-installation.js';
import { useLaunchListSelection } from './useLaunchListSelection.js';
import { useOptionalToasts } from '../../components/toast';
import { observeLaunchDefaults } from '../../analytics/launch-defaults';
import { launchBatchLoading, launchMutation } from './analytics';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode
} from 'react';
import { readLaunchSeed, type LaunchSeed } from './launchSeed';
import { launchChipLabel, launchUrl, rememberLaunchChipNames } from '../tasks/taskLaunchLinks';
import {
  ChevronDown,
  Copy,
  Link2,
  ListChecks,
  ListTodo,
  MoreHorizontal,
  Play,
  Plus,
  Settings2,
  Trash2,
  type LucideIcon
} from 'lucide-react';
import {
  LAUNCH_BATCH_MAX_ITEMS,
  TEAM_TASK_NOTE_MAX,
  type LaunchDetail,
  type DurableLaunchBatch,
  type LaunchBatchCommand,
  type TeamAccountSummary,
  type TeamWorkTask
} from '@video-compressor/shared';
import { launchApi, teamApi, TeamApiError } from '../../api/team';
import type { LaunchDictionaryItem } from '../../api/launches';
import {
  Button,
  Checkbox,
  DropdownMenu,
  EmptyState,
  ErrorState,
  IconButton,
  Modal,
  PermissionState,
  SearchField,
  SelectionBar,
  LoadingState,
  Reveal,
  Skeleton
} from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { useTeam } from '../TeamContext';
import { teamErrorMessageFor } from '../errors';
import {
  buildTeamRoute,
  emptyTeamRouteQuery,
  type TeamRouteQuery,
  type TeamSection
} from '../routes';
import { crossfadeLayout, leaveTo, navigateTo } from '../../lib/navigation';
import { TaskDateFilterControl } from '../tasks/TaskDateFilter';
import { trackTaskCreated } from '../tasks/taskAnalytics';
import { useCreateTaskForThing } from '../tasks/useCreateTaskForThing';
import { TaskFiltersButton } from '../tasks/TaskFiltersButton';
import { encodeDateFilter, parseStoredDateFilter, type TaskDateFilter } from '../tasks/useTasks';
import { boundedText, persistedViewKey, usePersistedState } from '../persistedView';
import { DeferredQuickCatalogs, preloadQuickCatalogs } from './DeferredQuickCatalogs';
import { useQuickCatalogCancellation } from './quickCatalogCancel';
import { QuickCatalogList } from './QuickCatalogList';
import { DeferredLaunchNameSettings } from './DeferredLaunchNameSettings';
import { keepUnchangedLaunches, LaunchGridCard, type LaunchGridActions } from './LaunchGridCard';
import { useLaunchCardFacts } from './creativePictures';
import { useLaunchMarqueeSelection } from './useLaunchMarqueeSelection';
import { useOptionalAuth } from '../../auth/AuthContext';
import { LaunchListFilter } from './LaunchListFilter';
import { useLaunchFold } from './launchMorph';
import { ListBesidePanel } from '../workspace/ListBesidePanel';

import {
  creativesCarried,
  creativesSettled,
  onCreativeDelivery,
  watchCarriedCreatives,
  type CreativeDelivery
} from './creativeDelivery';
import { creativeErrorText } from './creativeErrorText';
import { DeferredLaunchSession, preloadLaunchSession } from './DeferredLaunchSession';
import { prefetchCatalogVideoR2Availability } from '../product-catalog/useCatalogVideoR2Availability';
import {
  catalogPreferenceKey,
  personalCatalogTemplateFor,
  readPersonalCatalogTemplate
} from '../product-catalog/catalogPreferences';
import { searchWithLayoutFallback } from '../../lib/layoutFallback';

// The space opens the quick launch over a file or a task from here, so the launch code keeps one
// way in and stays out of what every section shares (WorkspaceShell, `quickLaunchChunk`).
export { QuickLaunchLayer } from './QuickLaunchLayer';

function isOlderLaunchDetail(next: LaunchDetail, current: LaunchDetail | null): boolean {
  if (!current || current.id !== next.id) return false;
  return (
    BigInt(next.version) < BigInt(current.version) ||
    Boolean(
      next.generation &&
      current.generation &&
      next.generation.id === current.generation.id &&
      BigInt(next.generation.stateVersion) < BigInt(current.generation.stateVersion)
    )
  );
}
type ArchiveCandidate = {
  id: string;
  version: string;
  requestKey: string;
  hasCatalog: boolean;
  hasRestitch: boolean;
  suppressed: boolean;
};
type ArchiveTarget = { items: ArchiveCandidate[]; suppress?: boolean };
const BATCH_READ_WAIT_MS = 4_000;
/** How long typing pauses before the list is asked with the words. */
const SEARCH_PAUSE_MS = 150;
/** A page of the list, as the server gives it. */
const LIST_PAGE = 50;
/** How long a launch read ahead of its press is good for. */
const DETAIL_WARM_MS = 8_000;
/** How long the pointer rests on a card before its launch is read ahead. */
const DETAIL_DWELL_MS = 110;
/** The smallest card and the gap between cards (`--launch-card-min-width`, `.team-task-grid`). */
const LAUNCH_TILE = { min: 280, gap: 12 };
/** The batch block's code: read on entry to restore server-owned batches, and again to start one. */
const loadBatch = () => import('./LaunchBatch.js');
export function LaunchSpace({
  teamId,
  query,
  shown = true,
  onNotFound
}: {
  teamId: string;
  query: TeamRouteQuery;
  /** False while the section is kept mounted but another one is on screen (058). */
  shown?: boolean;
  /** The launch in the address is not there (deleted, or never was): the shell says so (096). */
  onNotFound?: () => void;
}) {
  const actorId = useOptionalAuth()?.user?.id ?? null;
  const { can } = useTeam();
  const { t } = useI18n();
  if (!can('view')) return <PermissionState message={t('teamErrorPermissionDenied')} />;
  return (
    <LaunchSpaceContent
      key={`${teamId}:${actorId ?? 'preview'}`}
      teamId={teamId}
      query={query}
      actorId={actorId}
      shown={shown}
      onNotFound={onNotFound}
    />
  );
}
function LaunchSpaceContent({
  teamId,
  query,
  actorId,
  shown,
  onNotFound
}: {
  teamId: string;
  query: TeamRouteQuery;
  actorId: string | null;
  shown: boolean;
  onNotFound?: () => void;
}) {
  const { t } = useI18n();
  const { revision, accountsRevision, can } = useTeam();
  const toasts = useOptionalToasts();
  const [batch, setBatch] = useState<LaunchBatchCommand | null>(null);
  const [batches, setBatches] = useState<DurableLaunchBatch[]>([]);
  const [batchPending, setBatchPending] = useState(false);
  const [batchSubmissionPending, setBatchSubmissionPending] = useState(false);
  const [batchPulse, setBatchPulse] = useState(0);
  const batchRunning = useRef(false);
  const [BatchComponent, setBatchComponent] = useState<typeof LaunchBatch | null>(null);
  const [batchLoading, setBatchLoading] = useState(false);
  const [accounts, setAccounts] = useState<TeamAccountSummary[]>([]);
  const [offers, setOffers] = useState<LaunchDictionaryItem[]>([]);
  const [buyers, setBuyers] = useState<LaunchDictionaryItem[]>([]);
  const [defaults, setDefaults] = useState<Awaited<ReturnType<typeof launchApi.defaults>>>(null);
  const [ready, setReady] = useState(false);
  // The first page of the list has been read (or failed). Until then "no launches yet" would be
  // a lie that flashes before the cards (058, beta feedback).
  const [listLoaded, setListLoaded] = useState(false);
  // The last read of the list failed: what is on screen is not "an empty list".
  const [listFailed, setListFailed] = useState(false);
  // The batch block has read what it shows: it sits above the cards, and arriving later it
  // pushed the whole grid down.
  const [batchesRead, setBatchesRead] = useState(actorId === null);
  // The quick batches stand above the cards too: until read, «no launches yet» flashed and then
  // the block dropped in over the grid (096).
  const [quickRead, setQuickRead] = useState(actorId === null);
  const markQuickRead = useCallback(() => setQuickRead(true), []);
  // The batch reads have their own deadlines and retries; the board does not wait past this.
  useEffect(() => {
    if (batchesRead && quickRead) return;
    const timer = window.setTimeout(() => {
      setBatchesRead(true);
      setQuickRead(true);
    }, BATCH_READ_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [batchesRead, quickRead]);
  const [setupRetry, setSetupRetry] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // The list's own failure: gone with the next read that answers, unlike an action's error —
  // a red line left over a list that had long since come back pushed the board down for good.
  const [listError, setListError] = useState<string | null>(null);
  const [items, setItems] = useState<Awaited<ReturnType<typeof launchApi.list>>['items']>([]);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const launchMarquee = useLaunchMarqueeSelection(items, selectedIds, setSelectedIds);
  // The cards' pictures of an R2 space: the files' content read once for the page, not per card.
  useLaunchCardFacts(teamId, items);
  useQuickCatalogCancellation(teamId, actorId);
  const createAnchor = useRef<HTMLButtonElement>(null);
  const [createOpen, setCreateOpen] = useState(false);
  /** `true`: the remembered or a new batch; a key: that batch, opened from the list. */
  /** Which batch the quick window shows: `true` the remembered or a new one, a key that one. */
  const [quickTarget, setQuickTarget] = useState<true | string>(true);
  /** Explorer's selection for the quick form, kept while that form is open. */
  const [quickSeed, setQuickSeed] = useState<{ key: string; seed: LaunchSeed } | null>(null);
  const [quickListEpoch, setQuickListEpoch] = useState(0);
  /** Quick catalog batches above the grid: with any, the list is not «no launches yet». */
  const [quickCount, setQuickCount] = useState(0);
  const [nameTemplateRevision, setNameTemplateRevision] = useState(0);
  const [showNameSettings, setShowNameSettings] = useState<'campaign' | 'catalog' | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<ArchiveTarget | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const archiveRunning = useRef(false);
  const [archiveSuppress, setArchiveSuppress] = useState(false);
  const bulkAnchor = useRef<HTMLDivElement>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [cursor, setCursor] = useState<{
    id: string;
    date: string | null;
    createdAt?: string;
  } | null>(null);
  const viewKey = (name: string) =>
    persistedViewKey(teamId, `launches.${actorId ?? 'preview'}.${name}`);
  const [search, setSearch] = usePersistedState(viewKey('search'), '', boundedText());
  const [accountFilter, setAccountFilter] = usePersistedState(
    viewKey('account'),
    '',
    boundedText()
  );
  const [offerFilter, setOfferFilter] = usePersistedState(viewKey('offer'), '', boundedText());
  const [dates, setDates] = usePersistedState<TaskDateFilter>(
    viewKey('date'),
    { kind: 'all' },
    parseStoredDateFilter,
    encodeDateFilter
  );
  const filterHeadingId = useId();
  const activeListFilterCount = Number(Boolean(accountFilter)) + Number(Boolean(offerFilter));
  const resetListCursor = () => {
    listRequest.current++;
    setCursor(null);
  };
  /*
   * A filter changes three things — the toolbar gains or loses a chip, the finished batches
   * step aside, and then the list answers — and each used to land in its own frame: the board
   * jerked up, sideways and then collapsed (owner, beta). They are one move now: the old board
   * stays until the list has answered and the two crossfade.
   */
  const listAnswered = useRef<(() => void) | null>(null);
  const changeFilters = (apply: () => void) => {
    listAnswered.current?.();
    const answered = new Promise<void>(resolve => {
      listAnswered.current = resolve;
    });
    crossfadeLayout(() => {
      resetListCursor();
      apply();
    }, answered);
  };
  // The list asks with the words once typing pauses: each letter used to ask on its own, and the
  // half-typed words' empty answers blanked the board between keys (096).
  const [listSearch, setListSearch] = useState(search);
  useEffect(() => {
    if (search === listSearch) return;
    const timer = window.setTimeout(() => setListSearch(search), SEARCH_PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [search, listSearch]);
  const otherFiltersActive = Boolean(search.trim() || accountFilter || offerFilter);
  const filtersActive = otherFiltersActive || dates.kind !== 'all';
  const [detail, setDetail] = useState<LaunchDetail | null>(null);
  const detailRead = useRef<{ id: string; revisionId: string | null } | null>(null);
  const [detailRetry, setDetailRetry] = useState(0);
  const sessionRequest = useRef(0);
  const listRequest = useRef(0);
  const open = query.launchId ?? null;
  /*
   * The card and its window are one surface (096, launchMorph.ts). The card it folded into is
   * marked until another window closes, the filters change or the section is left.
   */
  const grid = useRef<HTMLDivElement>(null);
  const modalClass = useRef('');
  const modalBody = useRef<ReactNode>(null);
  const [recentId, setRecentId] = useState<string | null>(null);
  const tileFor = (id: string) => grid.current?.querySelector(`[data-launch-id="${id}"]`) ?? null;
  // In the panel the board stays in use beside the launch: nothing grows out of the card.
  const fold = useLaunchFold(import.meta.env.VITE_SIDE_PANEL ? null : open, tileFor, setRecentId);
  const modalShown = open ?? fold.leaving;
  /*
   * «Створити запуск» from Explorer's selection: the full form opens on `launch=new` with the
   * selection as its creatives; the quick form opens over the list with it in its first row.
   * One file from the preview's «Запустити» arrives the older way, by id and name.
   */
  const seed = useMemo(() => readLaunchSeed(teamId, query.launchSeed), [teamId, query.launchSeed]);
  const initialSeed = useMemo(
    () =>
      open !== 'new'
        ? null
        : seed?.mode === 'full'
          ? seed
          : query.launchMaterialId
            ? { materials: [{ id: query.launchMaterialId, name: query.launchMaterialName ?? '' }] }
            : null,
    [open, seed, query.launchMaterialId, query.launchMaterialName]
  );
  const [campaignTemplate, setCampaignTemplate] =
    useState<NonNullable<Awaited<ReturnType<typeof launchApi.nameTemplates>>>['campaign']>(null);
  const [catalogTemplate, setCatalogTemplate] =
    useState<NonNullable<Awaited<ReturnType<typeof launchApi.nameTemplates>>>['catalog']>(null);
  const nameRead = useRef(0);
  // The member's own catalog template names their launches' catalogs (1.8.2); read again
  // whenever the name settings were applied.
  const personalCatalogTemplate = useMemo(
    () => readPersonalCatalogTemplate(catalogPreferenceKey('name', actorId, teamId)),
    [actorId, teamId, nameTemplateRevision]
  );
  const [templateReadError, setTemplateReadError] = useState<unknown>();
  useEffect(() => {
    const read = ++nameRead.current;
    setCampaignTemplate(null);
    setCatalogTemplate(null);
    setTemplateReadError(undefined);
    if (!open) return;
    const observation = observeLaunchDefaults('read', 'workspace_names');
    void launchApi
      .nameTemplates(teamId)
      .then(value => {
        observation.finish('success');
        if (read === nameRead.current) {
          setCampaignTemplate(value?.campaign ?? null);
          setCatalogTemplate(value?.catalog ?? null);
        }
      })
      .catch(cause => {
        observation.finish('failure', cause);
        if (read === nameRead.current) setTemplateReadError(cause);
      });
    return () => {
      observation.finish('cancelled');
      nameRead.current++;
    };
  }, [open, teamId]);
  const sessionIdentity = useRef({ open, key: crypto.randomUUID() });
  if (sessionIdentity.current.open !== open)
    sessionIdentity.current = { open, key: crypto.randomUUID() };
  const scope = useRef({
    mounted: true,
    teamId,
    actorId,
    open,
    canDelete: can('delete'),
    canEdit: can('edit')
  });
  /** The open session's own way out, which saves first; none until there is a session to ask. */
  const closeRequestRef = useRef<(() => void) | null>(null);
  scope.current.teamId = teamId;
  scope.current.actorId = actorId;
  scope.current.open = open;
  scope.current.canDelete = can('delete');
  scope.current.canEdit = can('edit');
  useEffect(() => {
    scope.current.mounted = true;
    return () => {
      scope.current.mounted = false;
      sessionRequest.current++;
      listRequest.current++;
    };
  }, []);
  /** An address in this space: the launches list unless another section is named. */
  const listPath = (query?: Partial<TeamRouteQuery>, section: TeamSection = 'launches') =>
    buildTeamRoute({ spaceId: teamId, section, query: { ...emptyTeamRouteQuery(), ...query } });
  const route = (
    id: string | null,
    tab?: 'result' | 'settings',
    revisionId?: string,
    replace = false
  ) =>
    navigateTo(
      listPath({ launchId: id, launchTab: tab ?? null, revisionId: revisionId ?? null }),
      replace,
      false
    );
  /*
   * Closing a launch — or the quick window — is a step back to the list it was opened from, not
   * a new entry: «Назад» after closing opened the closed launch again (096, shell 092). Opened by
   * a direct link, the address is replaced instead.
   */
  const backToList = (opened: 'launch' | 'quick') => {
    const list = new URL(listPath(), window.location.origin);
    leaveTo(listPath(), {
      motion: 'none',
      cameFrom: previous => {
        const from = new URL(previous, window.location.origin);
        return from.pathname === list.pathname && !from.searchParams.has(opened);
      }
    });
  };
  const closeLaunch = () => {
    if (closeRequestRef.current) closeRequestRef.current();
    else backToList('launch');
  };
  /** The accounts, dictionaries and defaults again: without them no launch can be drawn. */
  const retrySetup = () => {
    setError(null);
    setSetupRetry(n => n + 1);
  };
  const notFound = useRef(onNotFound);
  notFound.current = onNotFound;
  /*
   * The quick window is in the address (`quick=1`, 096): «Назад» closes it rather than leaving
   * the space, and ⌘K opens it by its address. Opening is an entry; closing steps back.
   */
  const mayQuick = Boolean(actorId) && can('upload');
  const quickPath = () => listPath({ quick: true });
  const openQuick = (target: true | string) => {
    setQuickTarget(target);
    navigateTo(quickPath(), { motion: 'none' });
  };
  const quickShown = Boolean(query.quick) && !open && mayQuick;
  // The right taken away under an open window: it closes, and that is said.
  const couldQuick = useRef(mayQuick);
  useEffect(() => {
    if (couldQuick.current && !mayQuick && query.quick)
      toasts?.push({ tone: 'info', text: t('quickCatalogsClosedNoRight'), sticky: true });
    couldQuick.current = mayQuick;
  }, [mayQuick, query.quick, t, toasts]);
  // Someone who may not make catalogs reached the address: it is taken away quietly.
  useEffect(() => {
    if (query.quick && !mayQuick) navigateTo(listPath(), { replace: true, motion: 'none' });
  }, [query.quick, mayQuick]);
  // Closed by any way — the window's own close, «Назад», another address: what it held goes.
  const wasQuickShown = useRef(quickShown);
  useEffect(() => {
    if (wasQuickShown.current && !quickShown) {
      setQuickTarget(true);
      setQuickSeed(null);
      setQuickListEpoch(value => value + 1);
    }
    wasQuickShown.current = quickShown;
  }, [quickShown]);
  // Explorer's selection arrives under a key that opens the quick window once: the key leaves
  // the address for `quick=1`, so a later reload or «Назад» does not open it again with it.
  useEffect(() => {
    if (seed?.mode !== 'quick' || open || !query.launchSeed) return;
    if (mayQuick) {
      setQuickSeed({ key: query.launchSeed, seed });
      setQuickTarget(true);
      navigateTo(quickPath(), { replace: true, motion: 'none' });
    } else route(null, undefined, undefined, true);
    // Once per key: `route` and the rights are read as they are then.
  }, [seed, open, query.launchSeed]);
  /*
   * A launch that is about to be opened, read ahead (058).
   *
   * The dialog shows only once the launch is read, so a press on a card was a quarter of a
   * second with nothing on screen. The pointer rests on a card before it presses it; the read
   * starts then, and the press finds it done or nearly. One read, used once: whatever opens
   * later reads again.
   */
  const warmDetails = useRef(new Map<string, { at: number; promise: Promise<LaunchDetail> }>());
  const warmDetail = (id: string) => {
    const now = Date.now();
    const hit = warmDetails.current.get(id);
    if (hit && now - hit.at < DETAIL_WARM_MS) return;
    const promise = launchApi.detail(teamId, id, null);
    promise.catch(() => {
      if (warmDetails.current.get(id)?.promise === promise) warmDetails.current.delete(id);
    });
    warmDetails.current.set(id, { at: now, promise });
    for (const [key, value] of warmDetails.current) {
      if (now - value.at >= DETAIL_WARM_MS) warmDetails.current.delete(key);
    }
  };
  const readDetail = (id: string, revisionId: string | null) => {
    const warm = revisionId ? undefined : warmDetails.current.get(id);
    if (warm) {
      warmDetails.current.delete(id);
      if (Date.now() - warm.at < DETAIL_WARM_MS) return warm.promise;
    }
    return launchApi.detail(teamId, id, revisionId);
  };
  const dwell = useRef<number | null>(null);
  const cardUnder = (target: EventTarget | null) =>
    target instanceof Element
      ? (target.closest<HTMLElement>('[data-launch-id]')?.dataset.launchId ?? null)
      : null;
  useEffect(() => setRecentId(null), [search, accountFilter, offerFilter, dates, shown]);
  const usedSearch = useRef('');
  const readFilterKey = useRef('');
  const shownItems = useRef(items);
  shownItems.current = items;
  // The editor's code arrives while the board is read, not when a card is opened — and so
  // does the answer the catalog shelf's R2 switch waits for, which otherwise appeared a beat
  // after the shelf (next QA 2026-11-21).
  useEffect(() => {
    // Opened straight onto a launch, there is no board to read first.
    if (open) preloadLaunchSession();
    const timer = window.setTimeout(() => {
      preloadLaunchSession();
      preloadQuickCatalogs();
      prefetchCatalogVideoR2Availability(teamId, teamApi.catalogVideoR2);
    }, 1_500);
    return () => window.clearTimeout(timer);
  }, [teamId]);
  const readList = useCallback(
    async (next: { id: string; date: string | null; createdAt?: string } | null = null) => {
      const f: {
        search: string;
        accountId?: string;
        offerId?: string;
        from?: string;
        to?: string;
        cursorId?: string;
        cursorDate?: string | null;
        cursorCreatedAt?: string;
        sort: string;
      } = { search: listSearch, sort: 'created' };
      if (accountFilter) f.accountId = accountFilter;
      if (offerFilter) f.offerId = offerFilter;
      if (dates.kind === 'range') {
        f.from = dates.from;
        f.to = dates.to;
      }
      if (next) {
        f.cursorId = next.id;
        f.cursorDate = next.date;
        if (next.createdAt) f.cursorCreatedAt = next.createdAt;
      }
      const seq = ++listRequest.current;
      // The first page decides the layout; later pages keep the words that found it.
      if (!next) usedSearch.current = listSearch;
      // Read again under the same filters, the list keeps the pages «Ще» already brought: the
      // ten-second look cut it back to fifty cards under the reader's eyes (096).
      const filterKey = JSON.stringify({ ...f, search: listSearch });
      const again = !next && filterKey === readFilterKey.current;
      if (!next) readFilterKey.current = filterKey;
      const result = next
        ? await launchApi.list(teamId, { ...f, search: usedSearch.current })
        : await searchWithLayoutFallback(listSearch, async query => {
            const page = await launchApi.list(teamId, { ...f, search: query });
            if (page.items.length > 0) usedSearch.current = query;
            return page;
          });
      if (seq !== listRequest.current) return;
      const fresh = new Set(result.items.map(item => item.id));
      const tail = again ? shownItems.current.slice(LIST_PAGE).filter(i => !fresh.has(i.id)) : [];
      setItems(old =>
        next ? [...old, ...result.items] : keepUnchangedLaunches(old, [...result.items, ...tail])
      );
      if (!tail.length) setCursor(result.nextCursor);
    },
    [teamId, listSearch, accountFilter, offerFilter, dates]
  );
  const refresh = useCallback(async () => {
    await readList();
  }, [readList]);
  /** An action's failure, said over the board. */
  const fail = (cause: unknown) => setError(teamErrorMessageFor(cause, t));
  const refreshOrFail = () => void refresh().catch(fail);
  // Two effects read the accounts: an answer older than the one on screen is dropped.
  const accountsRead = useRef({ asked: 0, shown: 0 });
  const readAccounts = useCallback(async () => {
    const read = ++accountsRead.current.asked;
    const next = await launchApi.accounts(teamId);
    return () => {
      if (read < accountsRead.current.shown) return;
      accountsRead.current.shown = read;
      setAccounts(next);
    };
  }, [teamId]);
  useEffect(() => {
    let active = true;
    void Promise.all([readAccounts(), launchApi.dictionaries(teamId), launchApi.defaults(teamId)])
      .then(([showAccounts, d, defs]) => {
        if (!active) return;
        showAccounts();
        setOffers(d.offers);
        setBuyers(d.buyers);
        setDefaults(defs);
        setReady(true);
      })
      .catch(e => {
        if (active) setError(teamErrorMessageFor(e, t));
      });
    return () => {
      active = false;
    };
  }, [teamId, t, revision, setupRetry, readAccounts]);
  // A social or an ad account added, renamed or deleted in «Акаунти» moves only its own revision,
  // and this section stays mounted meanwhile: the picker kept the old list until a page reload.
  // Coming back reads too, for a signal that was missed. The first read is the setup's above; a
  // failed one leaves the list on screen as it is.
  const accountsSeen = useRef({ accountsRevision, shown });
  useEffect(() => {
    const seen = accountsSeen.current;
    accountsSeen.current = { accountsRevision, shown };
    if (seen.accountsRevision === accountsRevision && (seen.shown || !shown)) return;
    void readAccounts().then(
      showAccounts => showAccounts(),
      () => undefined
    );
  }, [accountsRevision, shown, readAccounts]);
  useEffect(() => {
    // The read that answers the filter change waiting on it — not one already under way.
    const waiting = listAnswered.current;
    void refresh()
      .then(() => {
        setListFailed(false);
        setListError(null);
      })
      .catch(e => {
        setListFailed(true);
        setListError(teamErrorMessageFor(e, t));
      })
      .finally(() => {
        setListLoaded(true);
        if (waiting && listAnswered.current === waiting) {
          listAnswered.current = null;
          waiting();
        }
      });
  }, [refresh, revision, t]);
  const hasRunningLaunch =
    batchPending || items.some(item => ['running', 'queued'].includes(launchCardState(item)));
  useEffect(() => {
    // Out of sight the board is not watched on a clock; live signals still reach it, and the
    // clock starts again when it is shown.
    if (!hasRunningLaunch || !shown) return;
    let last = 0;
    const reconcile = () => {
      // Coming back — «focus» and «visibilitychange» both fire for one return — reads once,
      // not twice (096: the board flickered on every return).
      if (Date.now() - last < 1_000) return;
      last = Date.now();
      // Observe durable work with the existing workspace cadence, independent of list filters.
      setBatchPulse(value => value + 1);
      if (document.visibilityState === 'visible')
        void refresh()
          .then(() => setListError(null))
          .catch(() => undefined);
    };
    const timer = window.setInterval(reconcile, 10_000);
    document.addEventListener('visibilitychange', reconcile);
    window.addEventListener('focus', reconcile);
    window.addEventListener('online', reconcile);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', reconcile);
      window.removeEventListener('focus', reconcile);
      window.removeEventListener('online', reconcile);
    };
  }, [hasRunningLaunch, refresh, shown]);
  useEffect(() => {
    const seq = ++sessionRequest.current;
    if (!open || open === 'new') {
      detailRead.current = null;
      setDetail(null);
      return;
    }
    void readDetail(open, query.revisionId ?? null)
      .then(d => {
        if (seq === sessionRequest.current) {
          const sameRevision = detailRead.current?.revisionId === (query.revisionId ?? null);
          detailRead.current = { id: open, revisionId: query.revisionId ?? null };
          setDetail(current => (sameRevision && isOlderLaunchDetail(d, current) ? current : d));
        }
      })
      .catch(e => {
        if (seq === sessionRequest.current) {
          // Only a permanent refusal closes the open Launch. A slow or overloaded
          // server keeps the dialog (and its running generation) on screen (1.4.3).
          if (e instanceof TeamApiError && !e.retryable) {
            detailRead.current = null;
            setDetail(null);
            // The window was already open over the list: it closes, and the address with it,
            // or a press on the same card later found «the same address» and did nothing.
            navigateTo(listPath(), { replace: true, motion: 'none' });
            if (e.code === 'NOT_FOUND' && notFound.current) {
              notFound.current();
              return;
            }
          }
          setError(
            e instanceof TeamApiError && e.retryable && e.code === 'TEAM_TRANSPORT_UNAVAILABLE'
              ? t('catalogServerSlow')
              : teamErrorMessageFor(e, t)
          );
        }
      });
  }, [teamId, open, query.revisionId, revision, t, detailRetry]);
  const changed = (next: LaunchDetail, tab?: 'result' | 'settings') => {
    if (
      !scope.current.mounted ||
      scope.current.teamId !== teamId ||
      scope.current.actorId !== actorId ||
      scope.current.open !== open
    )
      return;
    // Adopting our just-saved draft is the same editing session. Copying or
    // opening another existing Launch gets a new session and fresh RAM state.
    if (open === 'new') {
      sessionIdentity.current.open = next.id;
      // A launch started from a task's file is that task's result (089).
      if (seed?.mode === 'full' && seed.taskId) {
        void teamApi
          .linkTaskWork(teamId, seed.taskId, { launchId: next.id })
          .catch(() => undefined);
      }
    }
    sessionRequest.current++;
    detailRead.current = { id: next.id, revisionId: null };
    setDetail(current => (isOlderLaunchDetail(next, current) ? current : next));
    // A new launch takes its id in place of «new»: «Назад» does not lead to an empty form (096).
    if (open !== next.id || tab)
      route(
        next.id,
        tab ?? (next.activeRevision ? 'result' : 'settings'),
        undefined,
        open === 'new'
      );
    void refresh();
  };
  const executeArchive = (target: ArchiveTarget, suppressWarning: boolean) => {
    if (archiveRunning.current || !scope.current.mounted || !scope.current.canDelete) return;
    archiveRunning.current = true;
    const suppress = target.suppress ?? suppressWarning;
    if (archiveTarget) setArchiveTarget({ ...target, suppress });
    setArchiveBusy(true);
    void (async () => {
      for (const item of target.items) {
        await launchMutation({ flowId: item.requestKey, launchId: item.id }, 'archive_launch', () =>
          launchApi.archive(teamId, item.id, item.version, item.requestKey, suppress)
        );
      }
    })()
      .then(() => {
        if (!scope.current.mounted) return;
        setArchiveTarget(null);
        setSelectedIds(previous => {
          const next = new Set(previous);
          for (const item of target.items) next.delete(item.id);
          return next;
        });
        // Beside its board the open launch can be archived from its own card.
        if (import.meta.env.VITE_SIDE_PANEL && target.items.some(item => item.id === open))
          backToList('launch');
        void refresh().catch(e => {
          if (scope.current.mounted) fail(e);
        });
      })
      .catch(e => {
        if (!scope.current.mounted) return;
        setArchiveTarget({ ...target, suppress });
        fail(e);
      })
      .finally(() => {
        archiveRunning.current = false;
        if (scope.current.mounted) setArchiveBusy(false);
      });
  };
  const requestArchive = (targets: ArchiveCandidate[]) => {
    if (!targets.length || !scope.current.mounted || !scope.current.canDelete) return;
    if (targets.every(item => item.suppressed)) executeArchive({ items: targets }, true);
    else {
      setArchiveSuppress(false);
      setArchiveTarget({ items: targets });
    }
  };
  /*
   * «Створити завдання» from the selected launches (owner, 2026-12-05): a new task whose brief
   * names them, one a line, each read as its chip; the task opens. A brief holds 2 000 letters,
   * so a selection longer than that keeps the launches that fit and says how many.
   */
  const [creatingTask, setCreatingTask] = useState(false);
  /** A launch's name as its chip in a task reads it. */
  const chipName = (launch: { offer: string; social: string; creativeAlias: string }) =>
    launchChipLabel(
      { offer: launch.offer, social: launch.social, alias: launch.creativeAlias },
      t('taskLaunchChip')
    );
  const { create: createTaskForLaunch } = useCreateTaskForThing(teamId, 'launch');
  const createTaskFromSelected = async () => {
    const chosen = items.filter(item => selectedIds.has(item.id));
    if (!chosen.length || creatingTask) return;
    rememberLaunchChipNames(teamId, chosen);
    let note = '';
    let fitted = 0;
    for (const launch of chosen) {
      const next = note ? `${note}\n${launchUrl(teamId, launch.id)}` : launchUrl(teamId, launch.id);
      if (next.length > TEAM_TASK_NOTE_MAX) break;
      note = next;
      fitted += 1;
    }
    const first = chipName(chosen[0]!);
    const title = (
      fitted > 1 ? t('launchesTaskTitleMany', { first, count: fitted - 1 }) : first
    ).slice(0, 160);
    setCreatingTask(true);
    try {
      const created = await teamApi.createTask({ teamId, title, note });
      trackTaskCreated('launch');
      if (fitted < chosen.length)
        toasts?.push({
          tone: 'warning',
          text: t('launchesTaskNoteCut', { count: fitted, total: chosen.length })
        });
      setSelectedIds(new Set());
      navigateTo(
        buildTeamRoute({
          spaceId: teamId,
          section: 'tasks',
          query: { ...emptyTeamRouteQuery(), taskId: created.id }
        })
      );
    } catch (cause) {
      fail(cause);
    } finally {
      setCreatingTask(false);
    }
  };

  /** A launch to archive, with what archiving it would take away (its catalog, its video). */
  const archiveCandidate = async (item: {
    id: string;
    version: string;
  }): Promise<ArchiveCandidate> => ({
    id: item.id,
    version: item.version,
    requestKey: crypto.randomUUID(),
    ...(await launchApi.archiveWarning(teamId, item.id))
  });
  const deleteSelected = () => {
    if (!can('delete') || archiveBusy) return;
    const rows = items.filter(i => selectedIds.has(i.id));
    if (rows.some(i => launchDeleteLocked(i.generationState)) || rows.length === 0) return;
    void Promise.all(rows.map(archiveCandidate)).then(requestArchive).catch(fail);
  };
  const selection = useLaunchListSelection({
    teamId,
    items,
    selected: selectedIds,
    setSelected: setSelectedIds,
    open: Boolean(open),
    editable: can('edit'),
    onDelete: deleteSelected,
    onChanged: refreshOrFail,
    onError: fail,
    onCopied: () => toasts?.push({ tone: 'success', text: t('launchesBulkSelectedCopied') }),
    settled: ids => {
      const settled = !ids.some(id => creativesCarried(teamId, id));
      if (!settled) toasts?.push({ tone: 'info', text: t('launchesCopySavedNotice') });
      return settled;
    }
  });
  const eligible = items.filter(i => selectedIds.has(i.id) && batchEligible(i));
  // A creative still on its way belongs to the launch: generating waits for it.
  const awaited = useSyncExternalStore(watchCarriedCreatives, () =>
    eligible.some(row => creativesCarried(teamId, row.id))
  );
  // Restore server-owned batches on re-entry, even before the next Generate click.
  useEffect(() => {
    if (!actorId) return;
    let live = true;
    const epoch = privateCacheActorEpoch();
    void loadBatch()
      .then(module => {
        if (live && scope.current.mounted && epoch === privateCacheActorEpoch())
          setBatchComponent(() => module.LaunchBatch);
      })
      .catch(() => {
        if (live) setError(t('genericError'));
      });
    return () => {
      live = false;
    };
  }, [actorId, t]);
  const startBatch = async () => {
    if (eligible.length > LAUNCH_BATCH_MAX_ITEMS) {
      setError(t('launchesBulkLimit'));
      return;
    }
    if (!eligible.length) return;
    const selected = [...eligible].sort((a, b) =>
      (a.sourceMaterialId ?? a.id).localeCompare(b.sourceMaterialId ?? b.id)
    );
    await submitBatch(
      selected.map(row => ({ id: row.id, version: row.version, method: row.method })),
      crypto.randomUUID()
    );
  };
  /**
   * The one way a batch starts: the selection's «Згенерувати» and the assistant's «Запустити N»
   * (064) both hand over exact rows with the versions they showed; the batch refuses a changed one.
   * Answers whether the batch was handed over.
   */
  const submitBatch = async (
    selected: Array<{ id: string; version: string; method: 'catalog' | 'other' }>,
    id: string
  ): Promise<boolean> => {
    if (batchRunning.current || batchSubmissionPending || !can('edit') || !actorId) return false;
    const ownerEpoch = privateCacheActorEpoch();
    const current = () =>
      scope.current.mounted && scope.current.canEdit && ownerEpoch === privateCacheActorEpoch();
    batchRunning.current = true;
    setBatchLoading(true);
    launchBatchLoading(id, 'started');
    try {
      // A creative written in meanwhile moves its launch on: that version is the one to start.
      const rows = await Promise.all(
        selected.map(async row => {
          if (!creativesCarried(teamId, row.id)) return row;
          await creativesSettled(teamId, [row.id]);
          return { ...row, version: (await launchApi.detail(teamId, row.id)).version };
        })
      );
      let executorId = recoveryInstallation();
      if (selected.some(row => row.method === 'catalog')) {
        try {
          const status = await ensureBackgroundRecovery(teamId, {
            actorId,
            isCurrent: current,
            resumeBlockedWork: true,
            onSetupStage: observeBackgroundSetup,
            onRetry: observeBackgroundRetry
          });
          if (status.enabled) executorId = status.installationId;
        } catch {
          // Existing authorized background ownership may outlive this connection.
          // The server validates it independently and retains affected items for recovery.
        }
      }
      const module = await loadBatch();
      if (!current()) {
        launchBatchLoading(id, 'cancelled');
        batchRunning.current = false;
        return false;
      }
      setBatchComponent(() => module.LaunchBatch);
      const command: LaunchBatchCommand = {
        teamId,
        expectedActorId: actorId,
        requestKey: id,
        items: rows.map(row => ({
          launchId: row.id,
          expectedVersion: row.version,
          childRequestKey: crypto.randomUUID()
        })),
        ...(executorId ? { expectedExecutorId: executorId } : {})
      };
      // The member's own catalog name template, chosen once with the batch (1.8.2).
      setBatch({ ...command, ...personalCatalogTemplateFor(actorId, teamId) });
      launchBatchLoading(id, 'loaded');
      return true;
    } catch {
      launchBatchLoading(id, 'failed');
      batchRunning.current = false;
      if (current()) setError(t('genericError'));
      return false;
    } finally {
      if (scope.current.mounted) setBatchLoading(false);
    }
  };
  // Creatives whose window was gone before they were up: what came of them is said here.
  // It goes on being said after this section is left, for as long as the space can show it.
  const delivered = useRef<(delivery: CreativeDelivery) => boolean>(() => false);
  delivered.current = ({ launchId, added, error: failure }) => {
    const here = scope.current.mounted;
    const openHere = here && launchId !== null && launchId === open;
    const action =
      launchId && !(openHere && !query.revisionId)
        ? { action: { label: t('materialActionOpen'), run: () => route(launchId, 'settings') } }
        : {};
    let said: number | undefined;
    if (failure)
      said = toasts?.push({
        tone: 'error',
        sticky: true,
        text: t('launchCreativeUploadFailed', { reason: creativeErrorText(failure, t) }),
        ...action
      });
    else if (added)
      said = toasts?.push({
        tone: 'success',
        text: t('launchCreativesDelivered', { count: added }),
        ...action
      });
    if (added && here) {
      if (openHere) setDetailRetry(n => n + 1);
      refreshOrFail();
    }
    return said !== 0;
  };
  useEffect(() => {
    onCreativeDelivery(teamId, delivery => delivered.current(delivery));
  }, [teamId]);
  const batchItemFor = (id: string) =>
    batches.flatMap(value => value.items).find(item => item.launchId === id);
  const visibleDetail =
    detail?.id === open &&
    detailRead.current?.id === open &&
    detailRead.current.revisionId === (query.revisionId ?? null)
      ? detail
      : null;
  // 064: the space's assistant starts batches here and asks the list to read again after a change.
  const assistantRun = useRef<
    (rows: Array<{ launchId: string; version: string }>, key: string) => Promise<void>
  >(async () => {});
  assistantRun.current = async (rows, batchKey) => {
    const known = new Map(items.map(item => [item.id, item.method]));
    const accepted = await submitBatch(
      rows.map(row => ({
        id: row.launchId,
        version: row.version,
        method: known.get(row.launchId) ?? 'catalog'
      })),
      batchKey
    );
    // Its card says «handed over» only of a batch that was.
    if (!accepted) throw new Error('LAUNCH_BATCH_NOT_STARTED');
  };
  useEffect(
    () => registerLaunchRunner(teamId, (rows, key) => assistantRun.current(rows, key)),
    [teamId]
  );
  useEffect(
    () =>
      onLaunchesChanged(changed => {
        if (changed === teamId) refreshOrFail();
      }),
    [teamId, refresh, t]
  );
  // The task each launch was made from (096): one read for the launches on the board.
  const [tasks, setTasks] = useState<ReadonlyMap<string, TeamWorkTask>>(new Map());
  const launchIds = items.map(item => item.id).join(',');
  useEffect(() => {
    if (!launchIds) return;
    const controller = new AbortController();
    void teamApi
      .listWorkTasks(teamId, { launchIds: launchIds.split(',') }, controller.signal)
      .then(found => setTasks(new Map(found.map(task => [task.launchId ?? '', task]))))
      .catch(() => undefined);
    return () => controller.abort();
  }, [teamId, launchIds]);
  // The cards ask the board through this, so a card that did not change is not drawn again.
  const cardActions = useRef<LaunchGridActions>(null);
  cardActions.current = {
    open: id => route(id),
    select: (id, selected, shiftKey) => selection.select(id, selected, shiftKey),
    copyLink: id => {
      void navigator.clipboard
        .writeText(launchUrl(teamId, id))
        .catch(() => setError(t('launchesCopyFailed')));
    },
    createTask: value =>
      void createTaskForLaunch({
        name: chipName(value),
        address: launchUrl(teamId, value.id)
      }),
    openTask: id => navigateTo(listPath({ taskId: tasks.get(id)?.taskId ?? null }, 'tasks')),
    showInFolder: value => {
      // The list holds no folder; the catalogue knows each file's parent, as for a task's file.
      const q = value.creativeAlias;
      void teamApi
        .searchCatalog(teamId, { query: q })
        .then(r => r.items.find(i => i.id === value.creativeMaterialIds?.[0]))
        .catch(() => undefined)
        .then(hit =>
          navigateTo(
            listPath(hit ? { folderId: hit.parentFolderId, itemId: hit.id } : { q }, 'explorer')
          )
        );
    },
    remove: value => {
      void archiveCandidate(value)
        .then(item => requestArchive([item]))
        .catch(fail);
    }
  };
  /** One act of the selection bar: its word hides on a narrow bar (CSS only); the name stays. */
  const selectionAct = (
    label: string,
    Icon: LucideIcon,
    onClick: () => void,
    disabled: boolean,
    props: Partial<ComponentProps<typeof Button>>
  ) => (
    <Button
      size="sm"
      variant="ghost"
      className="team-board-selection-act"
      aria-label={label}
      disabled={disabled}
      leading={<Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      onClick={onClick}
      {...props}
    >
      <span className="team-board-selection-act-label ui-selection-act-label">{label}</span>
    </Button>
  );
  // Everything the board shows first, read before any of it is shown (058): the cards, the
  // dictionaries their labels come from, and the batch block above them.
  const busy =
    !error &&
    !listError &&
    (!ready || !listLoaded || (Boolean(actorId) && (!batchesRead || !quickRead)));
  // The open launch itself; the window or the side panel is what it stands in.
  const launchBody = (open: string) =>
    !ready || (open !== 'new' && !visibleDetail) ? (
      /*
       * The window answers the press at once (096): it stood unopened until the launch was
       * read, so a press looked dead for as long as the server took. Until then it holds
       * the shape the session's own code-loading state has.
       */
      <div className="flex flex-col gap-3">
        {error && (!ready || !visibleDetail) ? (
          <ErrorState
            title={t('launchesTitle')}
            message={error}
            retryLabel={t('retry')}
            onRetry={() => {
              if (!ready) retrySetup();
              setError(null);
              setDetailRetry(n => n + 1);
            }}
          />
        ) : (
          <LoadingState shape="row" count={6} label={t('launchesBusy')} />
        )}
      </div>
    ) : (
      <DeferredLaunchSession
        key={`${teamId}:${actorId ?? 'preview'}:${sessionIdentity.current.key}`}
        teamId={teamId}
        detail={open === 'new' ? null : visibleDetail}
        initialSeed={initialSeed}
        defaults={defaults}
        accounts={accounts}
        offers={offers}
        buyers={buyers}
        editable={can('edit')}
        manage={can('manage_metadata')}
        deletable={can('delete')}
        tab={
          query.launchTab ??
          (visibleDetail?.activeRevision || visibleDetail?.generation ? 'result' : 'settings')
        }
        revisionId={query.revisionId ?? null}
        onTab={(tab, replace) => route(open, tab, undefined, replace)}
        refusedCode={
          open === 'new'
            ? null
            : batchItemFor(open)?.admission === 'refused'
              ? (batchItemFor(open)?.errorCode ?? 'UNKNOWN')
              : null
        }
        onRevision={id => route(open, 'result', id)}
        historical={Boolean(query.revisionId)}
        onChange={changed}
        onClose={() => backToList('launch')}
        templateReadError={templateReadError}
        campaignTemplate={campaignTemplate}
        catalogTemplate={personalCatalogTemplate ?? catalogTemplate}
        onNameTemplate={() => setShowNameSettings('campaign')}
        closeRequestRef={closeRequestRef}
        onDictionaries={async () => {
          const d = await launchApi.dictionaries(teamId);
          if (
            !scope.current.mounted ||
            scope.current.teamId !== teamId ||
            scope.current.actorId !== actorId
          )
            return;
          setOffers(d.offers);
          setBuyers(d.buyers);
        }}
      />
    );
  // By its address a launch is open before, or without, its card in the list.
  const openRow = import.meta.env.VITE_SIDE_PANEL && items.find(value => value.id === open);
  const openSources =
    visibleDetail?.activeRevision?.sources ?? visibleDetail?.expectedSourceSnapshot;
  const openName = openRow
    ? chipName(openRow)
    : visibleDetail
      ? chipName({
          offer: openSources?.offer ?? '',
          social: openSources?.social ?? '',
          creativeAlias:
            visibleDetail.activeRevision?.config.creativeAlias ??
            visibleDetail.draft.creativeAlias ??
            ''
        })
      : '';
  const board = (
    <Reveal
      busy={busy}
      className="flex min-w-0 flex-col gap-4"
      placeholder={
        // The line over the cards is there from the start, so the cards land where these stand.
        <div className="flex min-w-0 flex-col gap-4">
          <div className="text-label text-ink-muted">{t('launchesBulkNewest')}</div>
          <Skeleton
            shape="tile"
            count={8}
            label={t('launchesBusy')}
            className="team-task-grid launch-grid"
          />
        </div>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-label text-ink-muted">
        <span>{t('launchesBulkNewest')}</span>
        {selection.canPaste && can('edit') && (
          <Button
            size="sm"
            variant="outline"
            disabled={selection.busy}
            onClick={() => void selection.paste()}
          >
            {t('launchesBulkPaste', { count: selection.pasteCount })}
          </Button>
        )}
      </div>
      {batchLoading && <LoadingState shape="block" count={1} label={t('launchesBusy')} />}
      {actorId && BatchComponent && (
        <BatchComponent
          key={`${teamId}:${actorId}:${privateCacheActorEpoch()}`}
          teamId={teamId}
          actorId={actorId}
          command={batch}
          reconcileEpoch={batchPulse + revision}
          enabled={can('edit')}
          onBatches={setBatches}
          onInitialRead={() => setBatchesRead(true)}
          showSettled={!filtersActive}
          onPendingChange={setBatchPending}
          onSubmissionPendingChange={pending => {
            setBatchSubmissionPending(pending);
            batchRunning.current = pending;
          }}
          onSubmitted={key => {
            setBatch(current => (current?.requestKey === key ? null : current));
            batchRunning.current = false;
          }}
          onChange={refreshOrFail}
          onOpen={id => route(id, 'result')}
        />
      )}
      {actorId && !accountFilter && !offerFilter && (
        <QuickCatalogList
          teamId={teamId}
          actorId={actorId}
          dates={dates}
          search={search}
          epoch={quickListEpoch}
          onOpen={key => openQuick(key)}
          onCount={setQuickCount}
          onRead={markQuickRead}
        />
      )}
      <div
        className="team-task-grid launch-grid"
        ref={grid}
        onPointerDown={event => {
          const id = cardUnder(event.target);
          if (id) warmDetail(id);
        }}
        onPointerOver={event => {
          const id = cardUnder(event.target);
          if (dwell.current !== null) window.clearTimeout(dwell.current);
          dwell.current = id ? window.setTimeout(() => warmDetail(id), DETAIL_DWELL_MS) : null;
        }}
        onPointerLeave={() => {
          if (dwell.current !== null) window.clearTimeout(dwell.current);
          dwell.current = null;
        }}
      >
        {items.map(value => (
          <LaunchGridCard
            key={value.id}
            teamId={teamId}
            value={value}
            batchItem={batchItemFor(value.id)}
            selected={selectedIds.has(value.id)}
            recent={!modalShown && recentId === value.id}
            actions={cardActions}
            canEdit={can('edit')}
            canDelete={can('delete')}
            archiveBusy={archiveBusy}
            deleteLocked={launchDeleteLocked(value.generationState)}
            deleteNote={t('launchesArchiveLockedNote')}
            taskTitle={tasks.get(value.id)?.title}
          />
        ))}
      </div>
      {archiveTarget && (
        <Modal title={t('launchesArchive')} onClose={() => setArchiveTarget(null)}>
          <div className="flex flex-col gap-3 p-4">
            {archiveTarget.items.some(item => item.hasCatalog || item.hasRestitch) && (
              <p>
                {t(
                  archiveTarget.items.some(item => item.hasRestitch)
                    ? 'launchesRetentionVideo'
                    : 'launchesRetention'
                )}
              </p>
            )}
            <Checkbox
              label={t('launchesSuppress')}
              checked={archiveSuppress}
              onChange={setArchiveSuppress}
              disabled={archiveBusy || archiveTarget.suppress !== undefined}
            />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" disabled={archiveBusy} onClick={() => setArchiveTarget(null)}>
                {t('teamCancel')}
              </Button>
              <Button
                variant="danger"
                disabled={archiveBusy}
                onClick={() => {
                  executeArchive(archiveTarget, archiveSuppress);
                }}
              >
                {t('launchesArchive')}
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {/* Not under an error: "no launches yet" below "the server answered unexpectedly"
            said the list was read and empty when it had not been read at all. */}
      {ready && quickRead && !items.length && !listFailed && !quickCount && (
        /* The empty pattern (070, T080): one sentence, and the way out of it as the action. */
        <EmptyState
          size="sm"
          title={t(filtersActive ? 'launchesFilterEmpty' : 'launchesEmpty')}
          action={
            filtersActive && (
              <Button
                variant="ghost"
                onClick={() =>
                  changeFilters(() => {
                    setSearch('');
                    setAccountFilter('');
                    setOfferFilter('');
                    setDates({ kind: 'all' });
                  })
                }
              >
                {t('launchesFiltersClearAll')}
              </Button>
            )
          }
        />
      )}
      {cursor && (
        <Button color="neutral" onClick={() => void readList(cursor).catch(fail)}>
          {t('teamExplorerLoadMore')}
        </Button>
      )}
    </Reveal>
  );
  return (
    <section
      className="team-panel team-launch-space flex min-w-0 flex-col gap-4"
      aria-label={t('launchesTitle')}
      onPointerDown={launchMarquee.onPointerDown}
    >
      {/*
       * The list's toolbar (070, T080): search, the date, «Фільтри», and the one primary. On a
       * phone it is two rows and no more — the search, then the date, «Фільтри» and «Новий
       * запуск» — with "Вчора / Сьогодні / Завтра" folded into the calendar's presets, where the
       * calendar glyph used to stand alone on a row of its own.
       */}
      {/* The selection bar takes this row's place while launches are selected — the explorer's
          way (070, phase 9ж). The row stays laid out under it, unseen and inert, so the bar has
          exactly its height and a rectangle's launch is never pushed out from under it. */}
      <div className={`team-board-controls${selectedIds.size > 0 ? ' is-selecting' : ''}`}>
        <div className="launch-list-toolbar" inert={selectedIds.size > 0 ? true : undefined}>
          <SearchField
            className="launch-list-search"
            aria-label={t('launchesSearch')}
            placeholder={t('launchesSearch')}
            clearLabel={t('teamSearchClear')}
            value={search}
            // Typed text lands at once, never inside a crossfade: the view transition runs its
            // update a frame later, so a fast «qa-percy» was overwritten by a stale «qa»
            // (1.8.2 click test). The list still answers the newest words only.
            onChange={next => {
              resetListCursor();
              setSearch(next);
            }}
          />
          <TaskDateFilterControl
            value={dates}
            onChange={next => changeFilters(() => setDates(next))}
            status="all"
            onStatusChange={() => {}}
            showStatus={false}
            inlineDays
            inlineTomorrow
            size="sm"
          >
            <TaskFiltersButton count={activeListFilterCount} size="sm">
              <div
                className="task-filter-section"
                role="group"
                aria-labelledby={`${filterHeadingId}-show`}
              >
                <span id={`${filterHeadingId}-show`} className="task-filter-heading">
                  {t('teamTasksFilterGroup')}
                </span>
                <LaunchListFilter
                  label={t('launchesFilterAccount')}
                  allLabel={t('launchesFilterAllAccounts')}
                  value={accountFilter}
                  onChange={next => changeFilters(() => setAccountFilter(next))}
                  options={accounts
                    .map(account => ({ value: account.id, label: account.name }))
                    .sort((a, b) => a.label.localeCompare(b.label))}
                />
                <LaunchListFilter
                  label={t('launchesOffer')}
                  allLabel={t('launchesAllOffers')}
                  value={offerFilter}
                  onChange={next => changeFilters(() => setOfferFilter(next))}
                  options={offers
                    .map(offer => ({ value: offer.id, label: offer.value }))
                    .sort((a, b) => a.label.localeCompare(b.label))}
                />
              </div>
            </TaskFiltersButton>
          </TaskDateFilterControl>
          <div className="ms-auto flex flex-wrap items-center gap-2">
            <IconButton
              label={t('launchNameSettings')}
              onClick={() => setShowNameSettings('campaign')}
            >
              <Settings2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </IconButton>
            {actorId && can('upload') ? (
              <>
                <Button
                  ref={createAnchor}
                  type="button"
                  variant="primary"
                  aria-haspopup="menu"
                  aria-expanded={createOpen}
                  onClick={() => setCreateOpen(value => !value)}
                >
                  <Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  {t('launchesNew')}
                  <ChevronDown size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </Button>
                <DropdownMenu
                  open={createOpen}
                  onClose={() => setCreateOpen(false)}
                  anchor={createAnchor}
                  placement="bottom-end"
                  label={t('launchesNew')}
                  items={[
                    ...(can('edit')
                      ? [
                          {
                            id: 'full',
                            label: t('launchesFull'),
                            onSelect: () => route('new', 'settings')
                          }
                        ]
                      : []),
                    {
                      id: 'quick',
                      label: t('quickCatalogs'),
                      onSelect: () => openQuick(true)
                    }
                  ]}
                />
              </>
            ) : (
              can('edit') && (
                <Button type="button" variant="primary" onClick={() => route('new', 'settings')}>
                  <Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  {t('launchesNew')}
                </Button>
              )
            )}
          </div>
        </div>
        {selectedIds.size > 0 && (
          <SelectionBar
            className="team-board-selection-bar"
            count={selectedIds.size}
            label={t('teamTaskSelectedCount', { count: selectedIds.size })}
            clearLabel={t('teamTaskClearSelection', { count: selectedIds.size })}
            onClear={() => setSelectedIds(new Set())}
            actions={
              /* The batch's three acts on the bar, the rarer ones under "…" — the explorer's
                 way. The words go on a narrow bar (CSS only); the names stay. */
              <div ref={bulkAnchor} className="team-task-bulk">
                {can('edit') &&
                  selectionAct(
                    t('launchesBulkGenerate', { count: eligible.length }),
                    Play,
                    () => void startBatch(),
                    !eligible.length || batchSubmissionPending || batchLoading || awaited,
                    {
                      variant: 'primary',
                      title: !eligible.length ? t('launchesBulkDraftsOnly') : undefined,
                      loading: batchLoading || awaited
                    }
                  )}
                {selectionAct(
                  t('launchesBulkCopy', { count: selectedIds.size }),
                  Copy,
                  selection.copySelected,
                  selection.busy,
                  { color: 'neutral' }
                )}
                {can('delete') &&
                  selectionAct(
                    t('launchesArchiveSelected', { count: selectedIds.size }),
                    Trash2,
                    deleteSelected,
                    archiveBusy ||
                      items.some(
                        i => selectedIds.has(i.id) && launchDeleteLocked(i.generationState)
                      ),
                    { color: 'error' }
                  )}
                <IconButton
                  size="sm"
                  variant="ghost"
                  label={t('teamTaskBulkActions')}
                  title=""
                  aria-haspopup="menu"
                  aria-expanded={bulkOpen}
                  onClick={() => setBulkOpen(current => !current)}
                >
                  <MoreHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </IconButton>
                <DropdownMenu
                  open={bulkOpen}
                  onClose={() => setBulkOpen(false)}
                  anchor={bulkAnchor}
                  placement="bottom-end"
                  label={t('teamTaskBulkActions')}
                  items={[
                    /* "All loaded" belongs to a selection that has begun (070 T069). */
                    ...(selectedIds.size < items.length
                      ? [
                          {
                            id: 'select-loaded',
                            label: t('launchesBulkSelectAll'),
                            icon: (
                              <ListChecks
                                size={ICON_SIZE}
                                strokeWidth={ICON_STROKE}
                                aria-hidden="true"
                              />
                            ),
                            onSelect: () => {
                              setSelectedIds(new Set(items.map(i => i.id)));
                              setBulkOpen(false);
                            }
                          }
                        ]
                      : []),
                    ...(can('edit')
                      ? [
                          {
                            id: 'create-task',
                            label: t('launchesCreateTask'),
                            icon: (
                              <ListTodo
                                size={ICON_SIZE}
                                strokeWidth={ICON_STROKE}
                                aria-hidden="true"
                              />
                            ),
                            disabled: creatingTask,
                            onSelect: () => {
                              setBulkOpen(false);
                              void createTaskFromSelected();
                            }
                          }
                        ]
                      : []),
                    {
                      id: 'copy-links',
                      label: t('launchesCopySelectedLinks'),
                      icon: <Link2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
                      onSelect: () => {
                        const links = items
                          .filter(item => selectedIds.has(item.id))
                          .map(item => launchUrl(teamId, item.id));
                        void navigator.clipboard.writeText(links.join('\n')).catch(() => {
                          setError(t('launchesCopyFailed'));
                        });
                        setBulkOpen(false);
                      }
                    }
                  ]}
                />
              </div>
            }
          />
        )}
      </div>
      {/* The error pattern (070, T080): the sentence, and — when the list could not even be set
          up — the retry inside it rather than a loose button under it. */}
      {(error ?? listError) && (
        <ErrorState
          className="team-inline-error"
          message={(error ?? listError)!}
          onRetry={!ready ? retrySetup : undefined}
          retryLabel={t('retry')}
        />
      )}
      {import.meta.env.VITE_SIDE_PANEL ? (
        <ListBesidePanel
          section="launches"
          item="data-launch-id"
          tile={LAUNCH_TILE}
          usual={480}
          panel={
            open
              ? {
                  id: open,
                  label: t('launchesTitle'),
                  title: openName || t(open === 'new' ? 'launchesNew' : 'launchesTitle'),
                  onClose: closeLaunch,
                  content: launchBody(open)
                }
              : null
          }
          onStep={id => route(id)}
        >
          {board}
        </ListBesidePanel>
      ) : (
        board
      )}
      {quickShown && actorId && (
        <DeferredQuickCatalogs
          key={
            typeof quickTarget === 'string'
              ? quickTarget
              : quickSeed
                ? `seed:${quickSeed.key}`
                : 'current'
          }
          openAttempt={typeof quickTarget === 'string' ? quickTarget : undefined}
          seed={typeof quickTarget === 'string' ? undefined : quickSeed?.seed}
          teamId={teamId}
          actorId={actorId}
          defaults={defaults?.config.catalog}
          onNameTemplate={() => setShowNameSettings('catalog')}
          templateRevision={nameTemplateRevision}
          canRename={can('edit')}
          onClose={({ unsent }) => {
            // Opened by Explorer's «Швидкий запуск» and closed before sending: back where the
            // user came from. A sent batch, or a form opened here, stays on the list.
            // A batch sent from a task's file goes back to the task too: its catalogs are there.
            const returnTo =
              (unsent || quickSeed?.seed.taskId) && quickTarget === true
                ? quickSeed?.seed.returnTo
                : undefined;
            if (returnTo) navigateTo(returnTo);
            else backToList('quick');
          }}
        />
      )}
      {!import.meta.env.VITE_SIDE_PANEL && modalShown && (
        <Modal
          key={fold.epoch}
          labelledBy="team-launch-dialog-title"
          size="xl"
          onClose={() => open && closeLaunch()}
          // Folding away it shows what it last showed: the same element draws nothing anew.
          className={
            open
              ? (modalClass.current = `team-launch-modal${
                  (query.launchTab ??
                    (visibleDetail?.activeRevision || visibleDetail?.generation
                      ? 'result'
                      : 'settings')) === 'result'
                    ? ' team-launch-modal--result'
                    : ''
                }`)
              : modalClass.current
          }
        >
          {open
            ? (modalBody.current = (
                <>
                  <h2 id="team-launch-dialog-title" className="visually-hidden">
                    {t('launchesTitle')}
                  </h2>
                  {launchBody(open)}
                </>
              ))
            : modalBody.current}
        </Modal>
      )}
      {showNameSettings && (
        <DeferredLaunchNameSettings
          initialTab={showNameSettings}
          onApplied={campaign => {
            setNameTemplateRevision(revision => revision + 1);
            nameRead.current++;
            setTemplateReadError(undefined);
            setCampaignTemplate(campaign);
          }}
          teamId={teamId}
          actorId={actorId}
          editable={can('manage_metadata')}
          onClose={() => setShowNameSettings(null)}
        />
      )}
    </section>
  );
}
