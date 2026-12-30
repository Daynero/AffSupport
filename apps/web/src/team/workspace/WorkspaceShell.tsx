import {
  Suspense,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode
} from 'react';
import { flushSync } from 'react-dom';
import { useI18n, type TranslationKey } from '../../i18n';
import {
  internalLink,
  leaveTo,
  navigateTo,
  registerRoutePreparer,
  registerScrollPlaces,
  scrollPageToTop
} from '../../lib/navigation';
import { crossfadePart } from '../../lib/auto-crossfade';
import { screenOf, type MotionKind, type ScreenKind } from '../../lib/motion-registry';
import { recoverableLazy } from '../../lib/recoverable-lazy';
import { useRootMark } from '../../lib/root-mark';
import type { PaletteOpenedBy } from '../palette/PaletteHost';
import { SpaceHistory } from './HistoryDialog';
import { LazyCrewNotices } from '../inserts/lazyCrewNotices';
import {
  LazyProcessScopeDialog as ProcessScopeDialog,
  preloadProcessScopeDialog
} from '../processing/LazyProcessScopeDialog';
import { rememberRecent } from '../palette/recent';
import {
  PALETTE_KEYS,
  SHEET_KEYS,
  isSheetQuestion,
  matches,
  sectionSequence,
  type SpaceSurfaceKey
} from '../palette/keys';
import { ChevronRight } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { analytics, trackTeamWorkspaceSession } from '../../analytics/service';
import { useTeam } from '../TeamContext';
import { useOptionalAgent } from '../../AgentContext';
import { teamApi, type TeamMaterialSummary } from '../../api/team';
import { useToasts } from '../../components/toast';
import { useMyOpenTasks } from '../tasks/useMyOpenTasks';
import { useNotFoundNotice } from '../notFoundNotice';
import { teamErrorMessageFor, useAmbientStorage } from '../errors';
import { attachTaskMaterialsInChunks } from '../tasks/TaskAttachmentPicker';
import type { TeamCatalogClient } from '../catalog/TeamCatalog';
import { MaterialPreview } from '../preview/MaterialPreview';
import { LandingFullView } from '../landings/LandingFullView';
import type { CatalogMaterialItem } from '@video-compressor/shared';
import type { TaskAccountScope } from '../tasks/useTasks';
import type { StorageChipClient } from '../storage/StorageChip';
import { useStorageHealth, type StorageHealthClient } from '../storage/useStorageHealth';
import type { SpaceFolderMenu } from '../space-folder/folder-menu';
import { LazySpaceFolderEntry } from '../space-folder/LazySpaceFolderEntry';
import { spaceOnR2 } from '../storage/spaceSignals';
import { useSpriteRebuilder } from '../storage/useSpriteRebuilder';
import type { SpaceSettingsClient } from './SpaceSettings';
import { useGivenInserts } from '../inserts/givenStore';
import { useInsertsKeeper } from '../inserts/useInsertsKeeper';
import { SettingsDialog } from './SettingsDialog';
import { LazyCatalogUpdaterDialog } from '../catalog-updater/LazyCatalogUpdaterDialog';
import { useCatalogUpdater } from '../catalog-updater/useCatalogUpdater';
import { TariffBanner } from '../tariffs/TariffBanner';
import { DriveSpaceMovedBanner } from './DriveSpaceMovedBanner';
import { UpdaterResumeNotice } from '../tariffs/UpdaterResumeNotice';
import { useRestitchPreparer } from '../catalog-updater/useRestitchPreparer';
import { MembersSection } from './MembersSection';
import { SpaceHeader } from './SpaceHeader';
import type { LaunchSeed } from '../launches/launchSeed';
import { hostQuickLaunch } from '../launches/quickLaunchHost';
import { LibraryProcessingProvider } from '../library/LibraryProcessingProvider';
import { AgentQueueProvider } from '../processing/AgentQueueProvider';
import { AddToTaskProvider } from '../tasks/AddToTask';
import { announceTaskAttachmentsChanged } from '../tasks/taskAttachmentEvents';
import { trackTaskCreated } from '../tasks/taskAnalytics';
import { useAnnounceCreatedTask } from '../tasks/useCreateTaskForThing';
import type { LibraryBatchScope } from '../library/ProcessLibraryDialog';
import type { ProcessOrigin } from '../processing/processScope';
import { SpaceStatePanel, spaceFilesBrowsable } from './SpaceStatePanel';
import type { ExplorerShellClient } from '../explorer/ExplorerShell';
import { BackgroundRenderProvider } from '../explorer/BackgroundRenderProvider';
import { explorerListAtRest } from '../explorer/listPart';
import { WorkspaceOperationsProvider } from '../explorer/WorkspaceOperationsProvider';
import { useOptionalAuth } from '../../auth/AuthContext';
import { askToUnlock, isLocked, useFeatureLock } from '../../lib/feature-flags';
import { useStudioActivity } from '../../studio/activity';
import type { LandingEditorSlot } from '../../studio/StudioSection';
import { STUDIO_TOOLS, studioToolById } from '../../studio/tools';
import { privateCacheActorEpoch, usePrivateCacheEpoch } from '../private-cache-scope.js';
import { observeBackgroundSetup } from '../catalog-updater/backgroundSetupAnalytics.js';
import { SotyUpdateNotice } from '../catalog-updater/SotyUpdateNotice.js';
import { renderTeamLanding } from '../../api/client';
import {
  buildTeamRoute,
  emptyTeamRouteQuery,
  LANDING_TOOL,
  parseTeamRoute,
  type TeamRouteQuery,
  type TeamSection
} from '../routes';
import { closedParts, spaceHistoryMove, steppedBackTo } from './history-rules';
import type { CatalogSearchFilters } from '@video-compressor/shared';
import {
  Badge,
  IconButton,
  Button,
  PermissionState,
  Progress,
  RouteSkeleton,
  Spinner,
  Tabs
} from '../../components/ui/index';
import { ASSISTANT_UI_ENABLED } from '../../lib/assistant-flag';

/**
 * The sections loaded on demand (024, 058).
 *
 * Each is drawn at once when its code is already here, and its code is
 * fetched in the background once the space is up, so a first visit does not
 * wait on a chunk. A tab press passes the section's `preload` to the router
 * as `prepare`: the current section stays on screen while the code finishes
 * arriving (up to the skeleton delay), and only then do the two crossfade. A
 * chunk that will not load says so and offers to try again instead of leaving
 * the body empty.
 */
// The assistant draws nothing until its own read answers, so its code need not block the first screen.
const assistantWidget = recoverableLazy(
  () => import('../assistant/AssistantWidget'),
  module => module.AssistantWidget
);
const AssistantWidget = assistantWidget.Component;
const taskSection = recoverableLazy(
  () => import('../tasks/TaskSpace'),
  module => module.TaskSpace
);
const accountSection = recoverableLazy(
  () => import('../accounts/AccountSpace'),
  module => module.AccountSpace
);
const launchSection = recoverableLazy(
  () => import('../launches/LaunchSpace'),
  module => module.LaunchSpace
);
const explorerSection = recoverableLazy(
  () => import('../explorer/ExplorerShell'),
  module => module.ExplorerShell
);
/* Meta uploads (087): an owner's section while the space is in the pilot. */
const uploadSection = recoverableLazy(
  () => import('../uploads/UploadSpace'),
  module => module.UploadSpace
);
/* The landing editor (097), a tab of a space. A build without VITE_LANDING_EDITOR=on does not
   carry its code at all: the literal comparisons here are what lets the bundler drop it. */
const landingEditorSection = recoverableLazy<
  { default: LandingEditorSlot },
  ComponentProps<LandingEditorSlot>
>(
  () =>
    import.meta.env.VITE_LANDING_EDITOR === 'on'
      ? import('../../landing-editor/LandingEditorPage')
      : Promise.resolve({ default: () => null }),
  module => module.default
);
/* The studio's list of tools. The list of what it has is here (studio/tools.ts); each
   tool is a chunk of its own, loaded when it is opened. */
const studioSection = recoverableLazy(
  () => import('../../studio/StudioSection'),
  module => module.StudioSection
);
/* ⌘K and the shortcut sheet (092, FR-007/008): one chunk, fetched in idle time once the space
   is up, so the shell holds only the keys that open them. */
const paletteChunk = recoverableLazy(
  () => import('../palette/PaletteHost'),
  module => module.PaletteHost
);
const sheetChunk = recoverableLazy(
  () => import('../palette/PaletteHost'),
  module => module.ShortcutSheet
);
/* The quick launch over a file or a task. Taken from the Launches section's module, not its own:
   a second way into the launch code would make all of it shared, and that module is warmed in
   idle time anyway, so the first press finds it here. */
const quickLaunchChunk = recoverableLazy(
  () => import('../launches/LaunchSpace'),
  module => module.QuickLaunchLayer
);
const QuickLaunchLayer = quickLaunchChunk.Component;
const PaletteHost = paletteChunk.Component;
const ShortcutSheet = sheetChunk.Component;
const TaskSpace = taskSection.Component;
const AccountSpace = accountSection.Component;
const LaunchSpace = launchSection.Component;
const ExplorerShell = explorerSection.Component;
const StudioSection = studioSection.Component;
const UploadSpace = uploadSection.Component;
const LandingEditorSection = landingEditorSection.Component;

const SECTION_PRELOAD: Partial<Record<TeamSection, () => Promise<unknown> | void>> = {
  explorer: explorerSection.preload,
  tasks: taskSection.preload,
  launches: launchSection.preload,
  studio: studioSection.preload,
  uploads: uploadSection.preload,
  accounts: accountSection.preload
};

const SCREEN_SECTION: Partial<Record<ScreenKind, TeamSection>> = {
  team_explorer: 'explorer',
  team_trash: 'explorer',
  team_tasks: 'tasks',
  team_launches: 'launches',
  team_studio: 'studio',
  team_uploads: 'uploads',
  team_accounts: 'accounts'
};

// Any way into a section — a tab, "Show in folder", a task chip, a palette
// result — waits for that section's code before the route changes.
registerRoutePreparer(path => {
  const section = SCREEN_SECTION[screenOf(path)];
  return section ? SECTION_PRELOAD[section]?.() : undefined;
});

/** How long after the space is up the other sections' code starts loading. */
const SECTION_PRELOAD_DELAY_MS = 600;
/** How long after the space is up the other sections start being built out of sight… */
const SECTION_WARM_DELAY_MS = 1_800;
/** …and the pause between one and the next, so they never arrive as one long task. */
const SECTION_WARM_STEP_MS = 700;
/** How long a tab press waits for its section to fill, out of sight, before going anyway. */
const PENDING_SECTION_MAX_MS = 1_200;
/**
 * Entering a folder is an entry in the browser's history (092, FR-005), so Back from a
 * folder walks up the folders before it leaves the space. One switch, here, so it can land
 * together with the explorer's arrows moving onto the same history (`useSpaceHistory`).
 */
const FOLDER_ENTRY_PUSHES = true;
const HISTORY_OPTIONS = { folderEntryPushes: FOLDER_ENTRY_PUSHES };
/** What a section that is still reading shows (Reveal, Skeleton, RouteSkeleton). */
const SECTION_BUSY = '[aria-busy="true"], .ui-skeleton, .ui-route-skeleton';

/**
 * Keeps a section's element as it was until `deps` change (058).
 *
 * Every section of a space stays mounted, and each change of address renders
 * the shell again. Handed a fresh element every time, React went through all
 * of them — four boards nobody was looking at, thousands of rows — inside the
 * one frame the press was waiting on: 165–270ms on a full space. An element
 * that is the same object as last time is skipped whole, so a section that is
 * not on screen costs a tab press nothing. Its own state, its context and its
 * live updates still reach it; only the shell's re-render does not.
 *
 * A section re-renders only when something it is handed changes: its deps are
 * its own props, and callbacks go through `useStable` so they keep one identity.
 * The render after it leaves the screen still goes through — its `shown`,
 * `openTaskId` or query change, and that tells it so — and from then on it is
 * kept.
 */
function Keep({ deps, children }: { deps: readonly unknown[]; children: ReactNode }) {
  const kept = useRef<{ deps: readonly unknown[]; node: ReactNode } | null>(null);
  const previous = kept.current;
  if (
    !previous ||
    previous.deps.length !== deps.length ||
    previous.deps.some((value, index) => !Object.is(value, deps[index]))
  )
    kept.current = { deps, node: children };
  return kept.current!.node;
}

/** A callback with one identity for the life of the shell that always calls the latest closure. */
function useStable<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  useLayoutEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: A) => latest.current(...args), []);
}

export type WorkspaceShellClient = TeamCatalogClient &
  SpaceSettingsClient &
  ExplorerShellClient &
  StorageHealthClient &
  StorageChipClient;

/**
 * The content tabs, in the order they appear. Settings and Trash are also
 * sections but are not tabs: they are utilities reached from the header and the
 * Files toolbar, and mixing them into the same row is what made the old header
 * a wall of six identical buttons.
 */
const CONTENT_TABS: { section: TeamSection; label: TranslationKey }[] = [
  { section: 'explorer', label: 'teamSectionExplorer' },
  { section: 'tasks', label: 'teamSectionTasks' },
  { section: 'launches', label: 'launchesTitle' },
  { section: 'studio', label: 'studioTitle' },
  { section: 'uploads', label: 'uploadsTitle' },
  { section: 'accounts', label: 'teamSectionAccounts' },
  { section: 'members', label: 'teamSectionMembers' }
];

/** The sections a content manager (100) is not shown; an address of one still opens. */
const NOT_CONTENT: ReadonlySet<TeamSection> = new Set(['launches', 'accounts']);

/** How often the listing re-reads itself while the catalogue is being written. */
const INDEXING_REFRESH_MS = 5_000;

/** The Explorer deliberately carries a small material shape; the cached landing
 * viewer only needs the identity and display fields when it fetches its saved render. */
function landingViewerMaterial(material: TeamMaterialSummary): CatalogMaterialItem {
  return {
    id: material.id,
    teamId: material.teamId,
    parentFolderId: material.parentFolderId ?? null,
    name: material.name,
    kind: 'file',
    category: 'landing',
    mimeType: material.mimeType ?? null,
    fileExtension: material.fileExtension ?? null,
    classificationVersion: 0,
    classificationSource: 'inspected_landing',
    sizeBytes: material.sizeBytes ?? null,
    modifiedAt: material.modifiedAt ?? null,
    geo: null,
    language: null,
    offer: null,
    tags: [],
    transcriptIngestState: 'not_applicable',
    transcriptTruncated: false,
    previewState: material.previewState ?? 'ready',
    lineage: { hasSource: false, hasDerivatives: false, isVersion: false }
  };
}

/**
 * Content-first workspace for a single entered space. The connected folder's
 * contents are the central, default element. Management (members, invitations,
 * drive, audit) lives behind one "Space settings" entry, and search + filters
 * are revealed on demand — the search affordance only appears once the space
 * has content, so an empty space shows neither filters nor side panels.
 */

/** The space menu's door: the whole space, nothing else to offer (070, T062). */
const SPACE_ORIGIN: ProcessOrigin = { intent: 'process', initial: 'space', space: true };

export function WorkspaceShell({
  teamId,
  client,
  directAddMode = 'disabled',
  section = 'explorer',
  query
}: {
  teamId: string;
  client: WorkspaceShellClient;
  directAddMode?: 'disabled' | 'testing';
  /** Which section the address names; the shell renders exactly this one. */
  section?: TeamSection;
  /** View state carried by the address (search, filters, open task, folder). */
  query?: TeamRouteQuery;
}) {
  const { t } = useI18n();
  const auth = useOptionalAuth();
  const user = auth?.user;
  usePrivateCacheEpoch();
  const { activeTeam, teams, revision, updaterRevision, can } = useTeam();
  const { push } = useToasts();
  const agent = useOptionalAgent();
  const [uploadsEnabled, setUploadsEnabled] = useState<string | null>(null);
  /** The team whose pilot check has answered, so the panel waits instead of refusing. */
  const [uploadsChecked, setUploadsChecked] = useState<string | null>(null);
  /** The «Uploads» tab is there: its key and its palette row follow it (092). */
  const uploadsShown = activeTeam?.role === 'owner' && uploadsEnabled === teamId;
  useEffect(() => {
    let active = true;
    setUploadsEnabled(null);
    setUploadsChecked(null);
    if (activeTeam?.role === 'owner' && activeTeam.id === teamId) {
      void import('../uploads/client')
        .then(({ available }) => available(teamId))
        .then(enabled => {
          if (active && enabled) setUploadsEnabled(teamId);
        })
        .catch(() => {
          /* Pilot is unavailable on older deployments. */
        })
        .finally(() => {
          if (active) setUploadsChecked(teamId);
        });
    }
    return () => {
      active = false;
    };
  }, [activeTeam?.role, activeTeam?.id, teamId]);
  const connectedToDrive = activeTeam?.connectionState === 'connected';
  const onSoty = activeTeam !== null && spaceOnR2(teamId, activeTeam);
  // Errors that name the storage say «Storage», not «Google Drive», in a space on Soty storage.
  useAmbientStorage(onSoty);
  /**
   * A catalog that was indexed once stays browsable even when the connection
   * needs a person (011, FR-033). Hiding the explorer behind the state panel
   * would take away the one thing the member came for and make an expired
   * token look like data loss; the chip explains it and offers the fix. The
   * list is exactly the states the chip reports as `attention`, so the two
   * never disagree — `unavailable` reads as disconnected and keeps the panel.
   */
  const browsable = spaceFilesBrowsable(activeTeam);
  const connectionNeedsPerson =
    activeTeam !== null && ['needs_reauth', 'root_missing'].includes(activeTeam.connectionState);
  // One storage state for the whole space (011, FR-031): the chip in the header
  // replaces the old sync banner, and an attention state makes the explorer
  // read-only rather than letting writes fail one by one.
  const {
    health,
    refresh: refreshHealth,
    staleSince: healthStaleSince
  } = useStorageHealth({
    teamId,
    client,
    enabled:
      activeTeam !== null &&
      activeTeam.connectionState !== 'none' &&
      activeTeam.connectionState !== 'detached'
  });
  /**
   * Only the reasons that actually stop a write make the space read-only. A
   * scan that failed is not one of them: the catalog is there and the folder
   * still accepts uploads, so taking the buttons away would punish everyone
   * for a background job. The connection state is authoritative the moment it
   * changes; the health read confirms it a beat later.
   */
  const storageAttention =
    connectionNeedsPerson || (health?.kind === 'attention' && health.reason !== 'sync_failed');
  const [browserRevision, setBrowserRevision] = useState(0);

  /*
   * Keep the explorer in step with a scan that is still running.
   *
   * The chip counts upwards while the catalogue fills, but the folder listing is read once
   * and then only when something the person did changes it — so a space being indexed for the
   * first time said "76 files so far" above a listing that said "this folder is empty". The
   * rows existed; nothing had asked for them again.
   *
   * Only while indexing, and only then: the catalogue is being written to by somebody else,
   * which is the one situation where re-reading on a timer is the honest thing to do rather
   * than a poll for its own sake.
   */
  useEffect(() => {
    if (health?.kind !== 'indexing') return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (section === 'explorer') setBrowserRevision(current => current + 1);
    }, INDEXING_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [health?.kind, section]);
  /* The one processing dialog (070, T061): the door it was opened from. The
     whole space is in the address instead (024, FR-050). */
  const [processOrigin, setProcessOrigin] = useState<ProcessOrigin | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  /** Which materials the batch is about; empty is the whole space. */
  const [batchSources, setBatchSources] = useState<string[]>([]);
  /* The same set said in words, for the window's title. The explorer knows
     whether a set came from a folder or from picking files; the shell only
     passes that description along. */
  const [batchScope, setBatchScope] = useState<LibraryBatchScope>({ kind: 'space' });
  const [previewing, setPreviewing] = useState<TeamMaterialSummary | null>(null);
  const sessionTeam = useRef<string | null>(null);

  useEffect(() => {
    setPreviewing(null);
  }, [teamId]);

  useEffect(() => {
    if (sessionTeam.current === teamId) return;
    sessionTeam.current = teamId;
    trackTeamWorkspaceSession();
  }, [teamId]);

  // The last place the explorer was — folder, kinds, view — so the "Провідник"
  // tab returns there instead of the root, and the shell can stay mounted.
  const [explorerQuery, setExplorerQuery] = useState<TeamRouteQuery>(
    () => query ?? emptyTeamRouteQuery()
  );
  // Remembered in the render that shows it, not in an effect after it: one shell commit fewer
  // per arrival (092, W1C).
  if (section === 'explorer' && query && explorerQuery !== query) setExplorerQuery(query);

  // The same memory for the task list: its account scope and open task live in
  // the address, so leaving the section used to drop the filter somebody had
  // just set. Remembered here, the tab link rebuilds it on the way back.
  const [tasksQuery, setTasksQuery] = useState<TeamRouteQuery>(
    () => query ?? emptyTeamRouteQuery()
  );
  if (section === 'tasks' && query && tasksQuery !== query) setTasksQuery(query);

  // And for the launch open beside its board: a tab away and back leaves it open, as a task is.
  const [openLaunch, setOpenLaunch] = useState<string | null>(null);
  if (import.meta.env.VITE_SIDE_PANEL && section === 'launches') {
    // A new one is saved as it is left and has its own card then: the empty form is not returned to.
    const shown = query?.launchId === 'new' ? null : (query?.launchId ?? null);
    if (openLaunch !== shown) setOpenLaunch(shown);
  }

  /*
   * While the studio is closed (feature-flags.ts), its tab asks first until this browser has said
   * it knows, as a locked tool's card does, and so does its address (ProtectedSoty); its code is
   * not fetched before that. The tool open in it is remembered
   * like the explorer's folder, so the tab returns to it; while the studio is on screen the
   * address is the truth. A tool the studio does not have is none.
   */
  const studioActivity = useStudioActivity(teamId);
  // 089: what is on me goes on the Tasks tab, and a task given to me is said once — the person
  // the work is given to used to learn of it from a messenger.
  const myOpenTasks = useMyOpenTasks({
    teamId,
    userId: user?.id ?? null,
    client: teamApi,
    onArrived: task =>
      push({
        tone: 'info',
        text: task.assignedByLabel
          ? t('teamTaskGivenToYouBy', { who: task.assignedByLabel, name: task.title })
          : t('teamTaskGivenToYou', { name: task.title }),
        action: {
          label: t('teamTaskOpenCreated'),
          run: () =>
            navigateTo(
              buildTeamRoute({ spaceId: teamId, section: 'tasks', query: { taskId: task.id } })
            )
        }
      })
  });
  const studioLocked = useFeatureLock('studio');
  // A project is named by its tool as well: a tool with no project is the home.
  // The landing editor lives in the Studio (097), and asks nothing before it opens.
  const landings = import.meta.env.VITE_LANDING_EDITOR === 'on';
  const addressedTool =
    landings && query?.studioTool === LANDING_TOOL
      ? LANDING_TOOL
      : (studioToolById(query?.studioTool)?.id ?? null);
  const addressedProject = addressedTool ? (query?.studioProject ?? null) : null;
  const addressedShelf = addressedTool ? null : (query?.studioShelf ?? null);
  const [studioOpen, setStudioOpen] = useState({
    tool: addressedTool,
    project: addressedProject,
    shelf: addressedShelf
  });
  useEffect(() => {
    if (section === 'studio')
      setStudioOpen(current =>
        current.tool === addressedTool &&
        current.project === addressedProject &&
        current.shelf === addressedShelf
          ? current
          : { tool: addressedTool, project: addressedProject, shelf: addressedShelf }
      );
  }, [section, addressedTool, addressedProject, addressedShelf]);
  const shownTool = section === 'studio' ? addressedTool : studioOpen.tool;
  const shownProject = section === 'studio' ? addressedProject : studioOpen.project;
  const shownShelf = section === 'studio' ? addressedShelf : studioOpen.shelf;
  // A video waiting for the tool (studio/seed.ts) is read only while the address carries it.
  const shownSeed = section === 'studio' && addressedTool ? (query?.studioSeed ?? null) : null;

  /**
   * Which sections have been opened at least once.
   *
   * A section stays mounted after its first visit — hidden, not unmounted — so
   * a filter, a search, a scroll position and a half-finished edit are all
   * still there when somebody comes back. Nothing but the section asked for is
   * built with the space; the rest follow in idle time (below), so a press on a
   * tab finds its board already there.
   */
  useInsertsKeeper(teamId);
  // A content manager works with files and tasks: launches and accounts are not theirs.
  const content = useGivenInserts(teamId)?.content === true;
  const contentNow = useRef(content);
  contentNow.current = content;
  const [remembered, setVisited] = useState<ReadonlySet<TeamSection>>(() => new Set([section]));
  useEffect(() => {
    setVisited(previous => (previous.has(section) ? previous : new Set(previous).add(section)));
  }, [section]);
  /*
   * The section being opened counts as visited in the very render that opens it (024). Read
   * from state alone, the first frame after a tab press had the old section hidden and the new
   * one not yet mounted — an empty page, with the honeycomb behind it flashing through.
   */
  /*
   * The section a tab press is heading for (058). The press is answered at once — the tab's
   * mark travels to it — while the section itself is mounted out of sight and reads what it
   * shows first; the screen changes when that is ready, already filled. The page stays live
   * meanwhile, which a transition holding the old picture could not offer.
   */
  const [pendingSection, setPendingSection] = useState<TeamSection | null>(null);
  /* Arrived: the press is over in the render that shows the section, not in an effect after it —
     that was a third render and commit of the whole shell on every tab press (092, W1C). */
  /* The section whose code is still arriving. The router goes on after the skeleton delay
     (300 ms) whether the chunk is here or not, so the mark must outlive that move: it stays on
     the pressed tab until the code is in, which is when the mark first becomes visible at all
     (its own delay is the same 300 ms). */
  const [loadingSection, setLoadingSection] = useState<TeamSection | null>(null);
  const [pendingFrom, setPendingFrom] = useState(section);
  if (pendingFrom !== section) {
    setPendingFrom(section);
    if (pendingSection !== null && !(pendingSection === section && loadingSection === section))
      setPendingSection(null);
  } else if (pendingSection !== null && pendingSection === section && loadingSection === null) {
    setPendingSection(null);
  }
  useEffect(() => {
    if (!pendingSection || loadingSection === pendingSection) return;
    // A navigation that was refused (unsaved work) leaves the mark where the screen is.
    const timer = window.setTimeout(() => setPendingSection(null), PENDING_SECTION_MAX_MS);
    return () => window.clearTimeout(timer);
  }, [pendingSection, loadingSection]);
  const visited = new Set(remembered).add(section);
  if (pendingSection) visited.add(pendingSection);
  const explorerWanted = section !== 'studio' || visited.has('explorer') || Boolean(query?.trash);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  /**
   * The waits for a section to finish its first read, each as the function that ends it.
   *
   * A wait polls on a timer, and a timer outlives the screen that set it: left alone it keeps
   * asking a workspace that is gone whether its section has arrived, for up to
   * `PENDING_SECTION_MAX_MS`. Ending them on the way out lets the navigation that was waiting
   * go, and leaves nothing running behind a closed workspace.
   */
  const sectionWaits = useRef<Set<() => void> | null>(new Set());
  useEffect(() => {
    sectionWaits.current ??= new Set();
    return () => {
      const waits = sectionWaits.current;
      sectionWaits.current = null;
      waits?.forEach(end => end());
    };
  }, []);
  const openSection = useCallback(
    (next: TeamSection, route: string) => {
      if (next === section) {
        // The tab you are on, pressed again: back to the top of it.
        scrollPageToTop();
        return;
      }
      // Mounted before the navigation asks whether it is ready — and remembered from now on:
      // a second tab pressed before this one arrived must not throw away what it has built.
      flushSync(() => {
        setPendingSection(next);
        setVisited(previous => (previous.has(next) ? previous : new Set(previous).add(next)));
      });
      navigateTo(route, {
        motion: 'section',
        prepare: () => {
          const code = SECTION_PRELOAD[next]?.();
          if (code) {
            setLoadingSection(next);
            const done = () => {
              // Nobody is left to tell once the workspace has closed.
              if (!sectionWaits.current) return;
              setLoadingSection(current => (current === next ? null : current));
            };
            Promise.resolve(code).then(done, done);
          }
          const panel = () =>
            bodyRef.current?.querySelector<HTMLElement>(`[data-section-panel="${next}"]`) ?? null;
          const mounted = panel();
          // Seen before and at rest: nothing to wait for, the move happens now.
          if (!code && mounted && !mounted.querySelector(SECTION_BUSY)) return;
          return Promise.resolve(code).then(
            () =>
              new Promise<void>(resolve => {
                const waits = sectionWaits.current;
                // The workspace closed while the section's code was still arriving.
                if (!waits) return resolve();
                const startedAt = Date.now();
                let timer = 0;
                const end = () => {
                  window.clearTimeout(timer);
                  waits.delete(end);
                  resolve();
                };
                const check = () => {
                  const node = panel();
                  if (
                    (node && !node.querySelector(SECTION_BUSY)) ||
                    Date.now() - startedAt > PENDING_SECTION_MAX_MS
                  )
                    end();
                  else timer = window.setTimeout(check, 16);
                };
                waits.add(end);
                timer = window.setTimeout(check, 16);
              })
          );
        }
      });
    },
    [section]
  );
  // The page remembers where each section stood, for the way back by its tab (092, US5).
  useEffect(
    () =>
      registerScrollPlaces(route => {
        const parsed = parseTeamRoute(route);
        if (parsed?.kind !== 'space' || parsed.spaceId !== teamId || parsed.query.itemId)
          return null;
        const folder = parsed.section === 'explorer' ? (parsed.query.folderId ?? '') : '';
        return `${teamId}|${parsed.section}|${folder}`;
      }),
    [teamId]
  );
  // The other sections' code, fetched once the explorer is up, so a first visit does not wait on
  // a chunk with nothing on screen.
  useEffect(() => {
    const idle = window.setTimeout(() => {
      for (const [target, preload] of Object.entries(SECTION_PRELOAD)) {
        // Not the uploads (an owner's pilot) or the landing editor (heavy, seldom opened): each
        // is fetched when its tab is pressed.
        if (target === 'uploads') continue;
        if (target !== 'studio' || !isLocked('studio')) void preload?.();
      }
      void paletteChunk.preload();
      void quickLaunchChunk.preload();
      preloadProcessScopeDialog();
    }, SECTION_PRELOAD_DELAY_MS);
    return () => window.clearTimeout(idle);
  }, []);
  /*
   * And the sections themselves, built out of sight while the space is idle (058).
   *
   * A first visit used to start from nothing at the press — code, then the first read, then
   * the render — and on a full space that was most of a second with only the tab's mark to
   * show for it. Now, a moment after the space is up, the other sections are mounted one at a
   * time, hidden, each as a transition React may interrupt for anything the reader does; by
   * the time a tab is pressed its board is already there. Not on a metered connection, and
   * not in a background tab: there the old bargain holds, and a section costs nothing until
   * it is asked for.
   */
  const onScreen = useRef(section);
  onScreen.current = section;
  useEffect(() => {
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } })
      .connection;
    if (connection?.saveData) return;
    let cancelled = false;
    let timer: number | null = null;
    // Not the studio: it is opened on purpose, and its tools load when they are opened. And not
    // while it is on screen: a montage plays there, and building a board behind it is a stutter.
    // Nor the uploads (087, an owner's pilot) or the landing editor (097, which looks for the
    // local app as it opens): built when they are opened.
    const queue = CONTENT_TABS.map(tab => tab.section).filter(
      target => target !== 'studio' && target !== 'uploads'
    );
    const next = () => {
      if (cancelled) return;
      const target = queue.shift();
      if (!target) return;
      if (contentNow.current && NOT_CONTENT.has(target)) return next();
      const mount = () => {
        if (cancelled) return;
        if (document.visibilityState === 'hidden' || onScreen.current === 'studio') {
          timer = window.setTimeout(mount, SECTION_WARM_STEP_MS);
          return;
        }
        void Promise.resolve(SECTION_PRELOAD[target]?.()).then(
          () => {
            if (cancelled) return;
            startTransition(() =>
              setVisited(previous =>
                previous.has(target) ? previous : new Set(previous).add(target)
              )
            );
            timer = window.setTimeout(next, SECTION_WARM_STEP_MS);
          },
          () => {
            timer = window.setTimeout(next, SECTION_WARM_STEP_MS);
          }
        );
      };
      if (typeof window.requestIdleCallback === 'function')
        window.requestIdleCallback(mount, { timeout: 2_000 });
      else mount();
    };
    timer = window.setTimeout(next, SECTION_WARM_DELAY_MS);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);
  // Switching spaces needs no reset here: TeamSpace keys this shell on the
  // team, so another space arrives as a new shell with an empty memory.

  const sectionRoute = useCallback(
    (target: TeamSection) =>
      buildTeamRoute({
        spaceId: teamId,
        section: target,
        query:
          target === 'explorer'
            ? {
                folderId: explorerQuery.folderId ?? null,
                kinds: explorerQuery.kinds ?? [],
                view: explorerQuery.view ?? null
              }
            : target === 'tasks'
              ? {
                  taskId: tasksQuery.taskId ?? null,
                  agentId: tasksQuery.agentId ?? null,
                  accountId: tasksQuery.accountId ?? null
                }
              : target === 'studio'
                ? studioActivity.projectId && shownTool !== LANDING_TOOL
                  ? {
                      studioTool: studioActivity.tool,
                      studioProject: studioActivity.projectId
                    }
                  : {
                      studioTool: shownTool,
                      studioProject: shownProject,
                      studioShelf: shownShelf
                    }
                : import.meta.env.VITE_SIDE_PANEL && target === 'launches'
                  ? { launchId: openLaunch }
                  : undefined
      }),
    [
      explorerQuery,
      openLaunch,
      shownProject,
      shownShelf,
      shownTool,
      studioActivity.projectId,
      studioActivity.tool,
      tasksQuery,
      teamId
    ]
  );
  // A tab pressed, or chosen from the keyboard. A locked studio asks first, over the app
  // (askToUnlock): going on opens it, «Не зараз» stays where the reader is.
  const goToSection = (next: TeamSection) => {
    const open = () => openSection(next, sectionRoute(next));
    if (next === 'studio' && studioLocked && !landings) askToUnlock('studio', open);
    else open();
  };
  /** The section of an address that is not a content manager's: whose word opens it, and the way on. */
  const notTheirs = (section: TranslationKey) => (
    <div className="team-members-stack">
      <PermissionState message={t('teamSectionRestricted', { section: t(section) })} />
      <div>
        <Button variant="soft" color="neutral" onClick={() => goToSection('explorer')}>
          {t('teamSectionExplorer')}
        </Button>
      </div>
    </div>
  );
  const studioRoute = useCallback(
    (tool: string | null, project: string | null = null, shelf: 'ready' | null = null) =>
      buildTeamRoute({
        spaceId: teamId,
        section: 'studio',
        query: { studioTool: tool, studioProject: project, studioShelf: shelf }
      }),
    [teamId]
  );

  // The editor by name (⌘K, `G D`): back to the landing that is open in it, else its start.
  const landingRoute = () =>
    studioRoute(LANDING_TOOL, shownTool === LANDING_TOOL ? shownProject : null);

  /*
   * «Швидкий запуск» on a file opens over the screen it was pressed on. It belongs to that
   * screen: gone from it (a link inside the form, «Назад»), the form is gone too. The settings
   * open over the form («Налаштування перезашивки») and closing them returns to it.
   */
  const [quickLaunch, setQuickLaunch] = useState<{ n: number; seed: LaunchSeed | null }>();
  const mayQuickLaunch = Boolean(user) && can('upload');
  useEffect(() => {
    if (!mayQuickLaunch) return;
    return hostQuickLaunch(teamId, seed =>
      setQuickLaunch(current => ({ n: (current?.n ?? 0) + 1, seed }))
    );
  }, [teamId, mayQuickLaunch]);
  const closeQuickLaunch = useCallback(
    () => setQuickLaunch(current => current && { ...current, seed: null }),
    []
  );
  useEffect(
    () => closeQuickLaunch,
    [teamId, section, query?.taskId, query?.folderId, query?.updater, closeQuickLaunch]
  );

  /** Back to a clean explorer: root, nothing selected, no search or filter. */
  const resetExplorer = useCallback(() => {
    navigateTo(buildTeamRoute({ spaceId: teamId, section: 'explorer' }), true, false);
    setBrowserRevision(value => value + 1);
  }, [teamId]);

  // The updater's state for the chip beside the settings link (023); the dialog reads its own.
  const catalogUpdater = useCatalogUpdater(teamId);
  // One workspace owner enables durable background execution on authenticated connection.
  const restitchPreparer = useRestitchPreparer({
    teamId,
    onR2: spaceOnR2(teamId, activeTeam),
    automatic:
      auth?.status === 'authenticated' && user && can('process')
        ? { actorId: user.id, sessionKey: String(privateCacheActorEpoch()) }
        : undefined,
    onSetupStage: observeBackgroundSetup,
    wake: updaterRevision,
    enabled:
      catalogUpdater.state?.state === 'running' &&
      catalogUpdater.state.restitch &&
      can('process') &&
      agent?.teamWorkspaceAvailable === true,
    // A page older than the space's re-stitch settings is told so once and stops claiming (030).
    onOutdated: () => push({ tone: 'error', text: t('teamRestitchClientOutdated') }),
    onAgentOutdated: () => push({ tone: 'error', text: t('teamRestitchAgentTooOld') })
  });

  // Owner, 2026-12-05: an R2 video whose hover frames came out as two pictures has them made
  // again by this page while the space is open.
  useSpriteRebuilder(teamId, spaceOnR2(teamId, activeTeam) && can('download'));

  /** An explorer address that keeps the current folder and view. */
  /*
   * The keystrokes the whole space answers (024, FR-099; 092, FR-008): ⌘K, ⌘/, and `G` then a
   * section's letter. Read from `palette/keys.ts`, which the shortcut registry reads too, so the
   * sheet that lists them and the handler that serves them cannot disagree.
   *
   * The sequence is read before the page sees the key (capture on the window), so a section's own
   * letter keys never get the second key of a `G` sequence. Not in the Studio's montage editor,
   * whose letters are its own (studio/timeline/keys.ts).
   */
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (matches(event, PALETTE_KEYS)) {
        event.preventDefault();
        openPaletteRef.current('key');
        return;
      }
      // `?` too, where a plain key is free and the Studio's editor does not own the letters.
      if (
        matches(event, SHEET_KEYS) ||
        (!sectionKeysRef.current.blocked && isSheetQuestion(event))
      ) {
        event.preventDefault();
        setShortcutsOpen(current => !current);
      }
    };
    const sequence = sectionSequence();
    const onSequence = (event: globalThis.KeyboardEvent) => {
      if (sectionKeysRef.current.blocked) return;
      const target = sequence(event);
      if (!target || (target === 'uploads' && !sectionKeysRef.current.uploads)) return;
      // `G C` and `G ,` open the space's two windows, the doors the header already has (092).
      const surface = target === 'catalogs' || target === 'settings' ? target : null;
      event.preventDefault();
      event.stopPropagation();
      try {
        analytics.track('team_section_shortcut', { source_kind: target });
      } catch {
        /* Telemetry is never what moves the person. */
      }
      if (surface) sectionKeysRef.current.open(surface);
      else sectionKeysRef.current.go(target as TeamSection);
    };
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('keydown', onSequence, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keydown', onSequence, true);
    };
  }, []);

  /**
   * An address for one of the space's own surfaces, over wherever you are.
   *
   * It used to force `section: 'explorer'`, so opening the settings, the
   * updater or the trash from Tasks threw you into Files — and closing one
   * left you there, looking at a folder you had not asked for (024, FR-045).
   * The section is whatever is open; the surface rides on top of it.
   */
  const explorerRoute = useCallback(
    (patch: Partial<TeamRouteQuery>) =>
      buildTeamRoute({
        spaceId: teamId,
        section,
        query: {
          folderId: query?.folderId ?? null,
          kinds: query?.kinds ?? [],
          view: query?.view ?? null,
          taskId: query?.taskId ?? null,
          agentId: query?.agentId ?? null,
          accountId: query?.accountId ?? null,
          studioTool: query?.studioTool ?? null,
          studioProject: query?.studioProject ?? null,
          ...patch
        }
      }),
    [
      query?.accountId,
      query?.agentId,
      query?.folderId,
      query?.kinds,
      query?.studioTool,
      query?.studioProject,
      query?.taskId,
      query?.view,
      section,
      teamId
    ]
  );
  /** The trash, opened over a section other than Files, stands in for it. */
  const trashOver = Boolean(query?.trash) && section !== 'explorer';
  // The editor's sheet gives its tab the window's height only while the tab is shown (097).
  useRootMark('landingTab', section === 'studio' && shownTool === LANDING_TOOL && !trashOver);

  /*
   * The tab says where you are (024). The workspace never set a title, so the
   * tab kept whatever the last page wrote — "Soty — Tools" from the home page,
   * read as the name of a folder that happened to be called Tools.
   */
  const spaceName = activeTeam?.name ?? null;
  useEffect(() => {
    if (!spaceName) return;
    const where = query?.trash
      ? t('teamTrashEntry')
      : t(CONTENT_TABS.find(tab => tab.section === section)?.label ?? 'teamSectionExplorer');
    document.title = `${where} · ${spaceName} — Soty`;
  }, [query?.trash, section, spaceName, t]);

  /**
   * The address you are on, with one surface opened or closed over it (024,
   * FR-050).
   *
   * Unlike `explorerRoute`, which builds a fresh explorer address, this keeps
   * the whole query — the search, the selected file — because these surfaces
   * are about what you are looking at, and closing one must leave it as it was.
   * Pushed, so Back closes the surface rather than leaving the space.
   */
  const hereRoute = useCallback(
    (patch: Partial<TeamRouteQuery>) =>
      buildTeamRoute({ spaceId: teamId, section, query: { ...query, ...patch } }),
    [query, section, teamId]
  );

  /**
   * Every move within the space goes through here, and the history it writes is read from
   * one table (history-rules.ts): a folder or a thing opened is an entry, a view of the same
   * place replaces the address, and a surface or thing closed steps back to the entry it was
   * opened over — or, opened by a deep link, replaces the address. Never an entry on close:
   * Back would open again what was just closed.
   */
  const moveTo = useCallback(
    (route: string, motion?: MotionKind) => {
      const target = parseTeamRoute(route);
      const motionOption = motion ? { motion } : {};
      if (target?.kind !== 'space') {
        navigateTo(route, motionOption);
        return;
      }
      const here = { spaceId: teamId, section, query: query ?? emptyTeamRouteQuery() };
      const move = spaceHistoryMove(here, target, HISTORY_OPTIONS);
      if (move === 'close') {
        const closing = closedParts(here.query, target.query, HISTORY_OPTIONS);
        leaveTo(route, {
          ...motionOption,
          cameFrom: previous => steppedBackTo(parseTeamRoute(previous), here, closing)
        });
        return;
      }
      navigateTo(route, { replace: move === 'replace', ...motionOption });
    },
    [query, section, teamId]
  );
  const [folderMenu, setFolderMenu] = useState<SpaceFolderMenu>();

  /*
   * The preview is in the address too (024, FR-050): `item` names the file and
   * `open` says it is being looked at, so a reload or a pasted link reopens it.
   * The explorer restores it — it is the one that can find the row — and
   * reports it through `onPreview` like any other open, which is why an open
   * the address already describes does not push a second copy of itself.
   */
  const openPreview = useCallback(
    (material: TeamMaterialSummary) => {
      setPreviewing(material);
      rememberRecent(teamId, {
        kind: 'material',
        id: material.id,
        name: material.name,
        parentFolderId: material.parentFolderId ?? null
      });
      if (query?.open && query.itemId === material.id) return;
      // The entry the preview opens over has the file selected, so closing it (a step back)
      // leaves the file selected where it was opened.
      if (!query?.open && query?.itemId !== material.id)
        navigateTo(hereRoute({ itemId: material.id, open: false }), {
          replace: true,
          motion: 'none'
        });
      moveTo(hereRoute({ itemId: material.id, open: true }));
    },
    [hereRoute, moveTo, query?.itemId, query?.open, teamId]
  );
  // A close (moveTo): Back after closing goes to where the file was opened from,
  // not to the preview that was just closed.
  const closePreview = useCallback(() => {
    setPreviewing(null);
    moveTo(hereRoute({ open: false }));
  }, [hereRoute, moveTo]);
  // Back out of an open preview closes it.
  useEffect(() => {
    if (!query?.open) setPreviewing(null);
  }, [query?.open]);

  /* ⌘K is a layer over wherever you are (092): what is open under it stays in the address, and
     Esc steps back to exactly that. The document-level handler is bound once and reads it
     through a ref. */
  const paletteOpenedBy = useRef<PaletteOpenedBy>('address');
  const openPalette = useStable((by: PaletteOpenedBy) => {
    paletteOpenedBy.current = by;
    moveTo(hereRoute({ palette: true }));
  });
  const openPaletteRef = useRef(openPalette);
  const findFromHeader = useStable(() => openPalette('button'));
  const sectionKeysRef = useRef({
    go: goToSection,
    open: (_surface: SpaceSurfaceKey) => {},
    blocked: false,
    uploads: false
  });
  sectionKeysRef.current = {
    go: goToSection,
    open: surface => {
      if (surface !== 'landing-editor')
        return moveTo(
          explorerRoute(surface === 'settings' ? { settings: true } : { updater: true })
        );
      if (import.meta.env.VITE_LANDING_EDITOR !== 'on') return;
      // Within the Studio it is a move among its screens, from elsewhere the tab's own.
      if (section === 'studio') navigateTo(landingRoute());
      else openSection('studio', landingRoute());
    },
    uploads: uploadsShown,
    blocked:
      section === 'studio' && shownTool !== LANDING_TOOL && Boolean(shownTool && shownProject)
  };
  /* What the palette needs from the shell, each with one identity (useStable). */
  const paletteSectionHref = useStable(sectionRoute);
  const paletteSurfaceHref = useStable(explorerRoute);
  const paletteLandingHref = useStable(landingRoute);
  const paletteHereHref = useStable((patch: Partial<TeamRouteQuery>) =>
    hereRoute({ ...patch, palette: false })
  );
  const openSheet = useStable(() => setShortcutsOpen(true));

  /**
   * Write a piece of view state into the address.
   *
   * Written as the history table says (moveTo, 092): refining a search or a
   * filter replaces the address — pushing each one would make Back a slow rewind
   * of your own typing (SC-003) — while a folder or a task opened is an entry.
   */
  const updateQuery = useCallback(
    (target: TeamSection, patch: Partial<TeamRouteQuery>, motion: MotionKind = 'none') => {
      // Sections stay mounted while hidden, so a stray report from one of them
      // must not move the address out from under the section being looked at.
      // Every caller reports its own state, so "only the visible one writes"
      // costs nothing and removes the whole class of surprise navigation.
      //
      // The trash is the explorer, and it is the visible one wherever it is
      // open (024, FR-046) — over Tasks too. Its reports are written under the
      // section it was opened over, so closing it lands back there; a folder
      // chosen from its tree is a trip to Files, because that is where
      // folders are.
      const visible = trashOver ? 'explorer' : section;
      if (target !== visible) return;
      const toFiles = trashOver && patch.trash !== false && 'folderId' in patch;
      moveTo(
        buildTeamRoute({
          spaceId: teamId,
          section: toFiles ? 'explorer' : section,
          query: { ...query, ...patch, ...(toFiles ? { trash: false } : {}) }
        }),
        // The trash is another place: it crossfades like a section. Tiles or rows, another
        // kind of file — those are pressed on a control, and the press already crossfades
        // what it changes (lib/auto-crossfade.ts) without holding the screen still (058).
        motion === 'none' && 'trash' in patch ? 'section' : motion
      );
    },
    [moveTo, query, section, teamId, trashOver]
  );

  const onExplorerFolderChange = useCallback(
    (folderId: string | null) =>
      // The way back to the task that sent you here stays through folder moves (024): picking
      // creatives means opening a folder or two, and the pill vanished on the first press, which
      // is what sent people to a second browser tab. Leaving Files, or the pill itself, ends it.
      // Another folder changes the list of files and nothing else, so only the list dissolves:
      // a copy of the old one stays over it until the new one is read, while the tree and the
      // path answer the press at once. As a transition of the whole section this dimmed the
      // tree, the toolbar and the panel under them on every folder (owner, beta: "everything
      // blinks; only the content should change"). Scrolled down the list, the new folder
      // opens from its top — that one is still the section's move.
      updateQuery(
        'explorer',
        { folderId, itemId: null },
        crossfadePart(explorerListAtRest()) ? 'none' : 'section'
      ),
    [updateQuery]
  );

  const onExplorerQuery = useCallback(
    (patch: Partial<TeamRouteQuery>) => updateQuery('explorer', patch),
    [updateQuery]
  );

  const onSearched = useCallback(
    (state: { query: string; filters: CatalogSearchFilters }) =>
      updateQuery('explorer', { q: state.query, filters: state.filters }),
    [updateQuery]
  );

  const onOpenTaskChange = useCallback(
    (taskId: string | null) => updateQuery('tasks', { taskId }),
    [updateQuery]
  );

  // The account scope of the task list (017) lives in the address too.
  // While tasks is the visible section the address is the truth; while it is
  // hidden the address describes somewhere else, so the remembered query is.
  const taskQuery = section === 'tasks' ? query : tasksQuery;
  /** The agent a task's chip opened the accounts on (070, T048). */
  const accountsFocus = section === 'accounts' ? (query?.agentId ?? null) : null;
  const taskScope: TaskAccountScope = taskQuery?.agentId
    ? { kind: 'agent', agentRowId: taskQuery.agentId }
    : taskQuery?.accountId
      ? { kind: 'account', accountId: taskQuery.accountId }
      : { kind: 'all' };
  const onTaskScopeChange = useCallback(
    (scope: TaskAccountScope) =>
      updateQuery('tasks', {
        agentId: scope.kind === 'agent' ? scope.agentRowId : null,
        accountId: scope.kind === 'account' ? scope.accountId : null
      }),
    [updateQuery]
  );

  /*
   * An address that names something that is gone (092, US5): said once, in one voice, and the
   * address is rewritten to the section without it — a replacement, never an entry, so Back
   * does not land on the dead link again.
   */
  const notFound = useNotFoundNotice();
  // LaunchSpace has already replaced the address with /launches; only the voice is ours.
  const onLaunchMissing = useStable(() => notFound('launch'));
  const onTaskMissing = useStable(() => {
    if (section !== 'tasks') return;
    notFound('task');
    navigateTo(
      buildTeamRoute({
        spaceId: teamId,
        section: 'tasks',
        query: { ...(query ?? {}), taskId: null }
      }),
      { replace: true, motion: 'none' }
    );
  });
  // The person Members asked the board for is answered once; the address then loses the
  // request by a replacement, so Back never lands on it again.
  const onAssigneeApplied = useStable(() => {
    if (section !== 'tasks' || !query?.assignee) return;
    navigateTo(
      buildTeamRoute({
        spaceId: teamId,
        section: 'tasks',
        query: { ...query, assignee: undefined }
      }),
      { replace: true, motion: 'none' }
    );
  });
  const onAccountMissing = useStable(() => {
    if (section !== 'accounts') return;
    notFound('account');
    navigateTo(
      buildTeamRoute({
        spaceId: teamId,
        section: 'accounts',
        query: { ...(query ?? {}), agentId: null }
      }),
      { replace: true, motion: 'none' }
    );
  });
  // A folder that is gone goes to the space's root; a file that is gone, to the folder it was in.
  const onExplorerMissing = useStable((kind: 'folder' | 'file') => {
    if (section !== 'explorer') return;
    notFound(kind);
    navigateTo(
      buildTeamRoute({
        spaceId: teamId,
        section: 'explorer',
        query: {
          ...(query ?? {}),
          folderId: kind === 'folder' ? null : (query?.folderId ?? null),
          itemId: null,
          open: false
        }
      }),
      { replace: true, motion: 'none' }
    );
  });
  // The widget's code loads lazily and listens only once it is there; an ask to open it that came
  // sooner is kept here and handed over as the widget's first state.
  const [assistantAsked, setAssistantAsked] = useState(false);
  useEffect(() => {
    const ask = () => setAssistantAsked(true);
    window.addEventListener('soty:open-assistant', ask);
    return () => window.removeEventListener('soty:open-assistant', ask);
  }, []);
  const stableOpenTask = useStable(onOpenTaskChange);
  const stableTaskScope = useStable(onTaskScopeChange);
  const openTaskId = section === 'tasks' ? (taskQuery?.taskId ?? null) : null;
  const scopeKey = `${taskScope.kind}:${
    taskScope.kind === 'agent'
      ? taskScope.agentRowId
      : taskScope.kind === 'account'
        ? taskScope.accountId
        : ''
  }`;
  const launchesShown = section === 'launches' && !trashOver;
  const idleLaunchesQuery = useMemo(() => emptyTeamRouteQuery(), []);
  const launchesQuery = section === 'launches' ? (query ?? idleLaunchesQuery) : idleLaunchesQuery;
  const addressedExplorerQuery =
    (section === 'explorer' || query?.trash) && query ? query : explorerQuery;
  /* The same query as before while it says the same thing (092, W1C): coming back to Files
     parses the address afresh, and a new object equal to the one it had re-drew the whole
     board — every tile — on the press, for nothing. */
  const explorerQueryKept = useRef(addressedExplorerQuery);
  if (
    explorerQueryKept.current !== addressedExplorerQuery &&
    JSON.stringify(explorerQueryKept.current) !== JSON.stringify(addressedExplorerQuery)
  )
    explorerQueryKept.current = addressedExplorerQuery;
  const explorerShownQuery = explorerQueryKept.current;
  const trashReturnLabel = trashOver
    ? t(CONTENT_TABS.find(tab => tab.section === section)!.label)
    : undefined;
  const announceCreatedTask = useAnnounceCreatedTask(teamId);

  /**
   * Sending an asset to the task editor is a section change, so it goes through
   * the address like every other one. The shell stays mounted across it, which
   * is what lets the staged asset survive the navigation.
   */
  /**
   * A task made from files, without leaving the files (024). It used to move the person to
   * Tasks and open the new task over the board, so a buyer choosing creatives lost the folder
   * and came back to find it again. The task is made here, the files attached, and the toast
   * offers the way to it.
   */
  const createTaskFrom = useCallback(
    async (asset: { ids: string[]; name: string }) => {
      const [first, ...rest] = asset.ids;
      if (!first || !can('edit')) return;
      try {
        const created = await teamApi.createTask({
          teamId,
          title: asset.name.slice(0, 160),
          note: null,
          initialMaterialId: first
        });
        if (rest.length > 0) {
          await attachTaskMaterialsInChunks({
            client: teamApi,
            teamId,
            taskId: created.id,
            materialIds: rest
          });
        }
        announceTaskAttachmentsChanged(created.id);
        trackTaskCreated(rest.length > 0 ? 'selection' : 'material');
        announceCreatedTask(created);
      } catch (cause) {
        push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
      }
    },
    [announceCreatedTask, can, push, t, teamId]
  );

  const stableCreateTask = useStable((asset: { id: string; name: string }) => {
    void createTaskFrom({ ids: [asset.id], name: taskTitleFor([asset], t) });
  });
  const stableCreateTaskFromSelection = useStable((assets: Array<{ id: string; name: string }>) => {
    if (assets.length === 0) return;
    void createTaskFrom({ ids: assets.map(asset => asset.id), name: taskTitleFor(assets, t) });
  });
  /* The explorer's reports, each with one identity (092, W1C): built on `updateQuery` and
     `hereRoute`, they were new with every address, so every tab press — even between two other
     sections — re-drew the hidden Files board in full, a third of the press. */
  const stableExplorerQuery = useStable(onExplorerQuery);
  const stableFolderChange = useStable(onExplorerFolderChange);
  const stableSearched = useStable(onSearched);
  const stableOpenPreview = useStable(openPreview);
  const onExplorerChanged = useCallback(() => setBrowserRevision(value => value + 1), []);

  /* The chrome sticks with only its tab strip showing: everything above the
     strip slides under the topbar, and each section's own sticky header sits
     below the strip. Both lengths are measured, since the header wraps. */
  const chromeObserver = useRef<ResizeObserver | null>(null);
  const sectionTabsRef = useRef<HTMLDivElement>(null);
  const [moreSections, setMoreSections] = useState(false);
  /* Sections scrolled past on the left (070, T078): the strip fades there too, so a tab cut at
     the start reads as "more this way", not as a broken word. */
  const [earlierSections, setEarlierSections] = useState(false);
  useEffect(() => {
    const tabs = sectionTabsRef.current?.querySelector<HTMLElement>('.team-space-tabs');
    if (!tabs) return;
    const measure = () => {
      /* Where the last tab ends, not `scrollWidth`: the strip's indicator is as wide as the
         content was when the strip last placed it, and this observer runs before the strip
         shrinks it — so a window made narrow kept «more» with nothing left to scroll to. */
      const last = [...tabs.querySelectorAll<HTMLElement>('.ui-tab')].at(-1);
      const end = last ? last.offsetLeft + last.offsetWidth : tabs.scrollWidth;
      setMoreSections(tabs.scrollLeft + tabs.clientWidth < end - 2);
      setEarlierSections(tabs.scrollLeft > 2);
    };
    measure();
    tabs.addEventListener('scroll', measure, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(tabs);
    return () => {
      tabs.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [teamId]);
  /* The open section is always in view on a strip that scrolls (070, T078): a link into
     Members on a phone opened the section with its tab past the edge. */
  const shownSection = pendingSection ?? section;
  useEffect(() => {
    const tabs = sectionTabsRef.current?.querySelector<HTMLElement>('.team-space-tabs');
    const tab = tabs?.querySelector<HTMLElement>('.ui-tab.is-selected');
    if (!tabs || !tab || tabs.scrollWidth <= tabs.clientWidth) return;
    const left =
      tab.getBoundingClientRect().left - tabs.getBoundingClientRect().left + tabs.scrollLeft;
    if (left < tabs.scrollLeft || left + tab.offsetWidth > tabs.scrollLeft + tabs.clientWidth)
      tabs.scrollLeft = Math.max(0, left - (tabs.clientWidth - tab.offsetWidth) / 2);
  }, [shownSection]);
  const chromeRef = useCallback((chrome: HTMLDivElement | null) => {
    chromeObserver.current?.disconnect();
    chromeObserver.current = null;
    const shell = chrome?.parentElement;
    const tabs = chrome?.querySelector<HTMLElement>('.team-space-tabs');
    if (!chrome || !shell || !tabs) return;
    const measure = () => {
      const hidden = tabs.offsetTop;
      shell.style.setProperty('--team-space-chrome-hidden', `${hidden}px`);
      shell.style.setProperty('--team-space-tabs-bar', `${chrome.offsetHeight - hidden}px`);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    chromeObserver.current = new ResizeObserver(measure);
    chromeObserver.current.observe(chrome);
  }, []);

  return (
    /* The batch belongs to the space, not to the window that started it: this
       provider is mounted for as long as the space is open, and only leaving it
       releases the lease (finding B1). */
    <LibraryProcessingProvider
      teamId={teamId}
      sourceMaterialIds={batchSources}
      scope={batchScope}
      agentAvailability={agent?.teamWorkspaceAvailability ?? 'disconnected'}
      toolContracts={agent?.toolContracts ?? {}}
      onChanged={() => setBrowserRevision(value => value + 1)}
    >
      {/* Landing renders prepared in the background while the space is open (011):
        one at a time, only on a paired local app that reports the contract, and
        only while this computer is not paused. */}
      <BackgroundRenderProvider
        teamId={teamId}
        client={client}
        agent={{
          paired: agent?.teamWorkspaceAvailable === true && connectedToDrive,
          toolContracts: agent?.toolContracts ?? {},
          render: renderTeamLanding
        }}
        revision={revision}
        onRendered={() => setBrowserRevision(value => value + 1)}
      >
        {/* The local app's queue is the space's (024, FR-077): a task can start a
            transcript as well as Files can, and the run outlives either. */}
        <WorkspaceOperationsProvider teamId={teamId} actorId={user?.id}>
          <AddToTaskProvider teamId={teamId}>
            <AgentQueueProvider
              teamId={teamId}
              onChanged={() => setBrowserRevision(value => value + 1)}
            >
              <section className="team-space-shell" aria-labelledby="team-space-shell-title">
                {/* The space's chrome on its own ground (024, US14): the name, the
                sections and the utilities sat straight on the hexagon field,
                and a lit cell swallowed whatever crossed it. */}
                <div ref={chromeRef} className="team-space-shell-chrome">
                  <SpaceHeader
                    activeTeam={activeTeam}
                    teams={teams}
                    catalogs={!content}
                    settingsOpen={Boolean(query?.settings)}
                    health={
                      activeTeam
                        ? {
                            teamId,
                            client,
                            storage: health,
                            staleSince: healthStaleSince,
                            onRefreshStorage: refreshHealth,
                            isOwner: activeTeam.role === 'owner',
                            canManage: activeTeam.role === 'owner' || activeTeam.role === 'admin',
                            settingsHref: explorerRoute({ settings: true }),
                            storageOpen: Boolean(query?.storage),
                            onStorageOpenChange: next => moveTo(hereRoute({ storage: next })),
                            updater: catalogUpdater.state,
                            updaterOffsetMs: catalogUpdater.offsetMs,
                            background: {
                              status: restitchPreparer.backgroundStatus,
                              errorCode: restitchPreparer.setupErrorCode
                            },
                            updaterHref: explorerRoute({ updater: true }),
                            onUpdaterNavigate: event =>
                              internalLink(event, explorerRoute({ updater: true })),
                            /* The chip only appears while a batch is running, so opening it
                               must show *that* batch: resetting the scope here retitled a
                               folder run "the whole space". */
                            onOpenProcess: () => moveTo(hereRoute({ process: true }))
                          }
                        : null
                    }
                    onFind={findFromHeader}
                    menu={{
                      onSettings: () => moveTo(explorerRoute({ settings: true })),
                      onUpdater: () => moveTo(explorerRoute({ updater: true })),
                      onProcessSpace:
                        can('process') && browsable
                          ? () => moveTo(hereRoute({ process: true }))
                          : undefined,
                      onHistory:
                        activeTeam?.role === 'owner' || activeTeam?.role === 'admin'
                          ? () => moveTo(explorerRoute({ history: true }))
                          : undefined,
                      onTrash: () => moveTo(explorerRoute({ trash: true })),
                      onShortcuts: () => setShortcutsOpen(true),
                      folder: folderMenu
                    }}
                  />

                  {/* Owner, 2026-12-05: an old Drive space says where the work went. */}
                  <DriveSpaceMovedBanner
                    teamId={teamId}
                    onDrive={
                      activeTeam?.storageBackend === 'drive' && !spaceOnR2(teamId, activeTeam)
                    }
                  />
                  {/* 034 — the term running out, and the updater the pause left off. */}
                  <TariffBanner teamId={teamId} />
                  <UpdaterResumeNotice teamId={teamId} onResumed={catalogUpdater.reload} />
                  {/* 100 — a team of spaces asks, or Soty put this one into a team. */}
                  {activeTeam?.role === 'owner' && (
                    <Suspense fallback={null}>
                      <LazyCrewNotices teamId={teamId} onSoty={spaceOnR2(teamId, activeTeam)} />
                    </Suspense>
                  )}
                  <SotyUpdateNotice
                    teamId={teamId}
                    status={restitchPreparer.backgroundStatus}
                    errorCode={restitchPreparer.setupErrorCode}
                    onR2={spaceOnR2(teamId, activeTeam)}
                  />
                  <LazySpaceFolderEntry
                    team={activeTeam?.id === teamId ? activeTeam : null}
                    person={user?.id ?? null}
                    open={Boolean(query?.spaceFolder)}
                    onOpenChange={next => moveTo(hereRoute({ spaceFolder: next }))}
                    onSpaceStorage={() => moveTo(hereRoute({ spaceFolder: false, storage: true }))}
                    onGo={moveTo}
                    onMenu={setFolderMenu}
                  />

                  {/* Real links, not toggles: middle-click, copy-link and Back all work,
          and the active one is announced rather than merely coloured. The strip
          is the inventory's (021, T082), which grew the address variant for
          exactly this. */}
                  <div
                    ref={sectionTabsRef}
                    className={`team-space-tabs-frame${moreSections ? ' has-more' : ''}${earlierSections ? ' has-before' : ''}`}
                    data-pending={pendingSection !== null || undefined}
                  >
                    <Tabs
                      className="team-space-tabs"
                      label={t('teamSectionsNavLabel')}
                      value={pendingSection ?? section}
                      /* A section move (058): the header and the tabs stay where they are
                     and only the body crossfades. The whole-page fade of 024 let the
                     honeycomb flash through, so sections had no motion at all; the
                     body crossfade is complementary and short. */
                      onChange={goToSection}
                      onNavigate={(event, tab) => {
                        // A modified click is the browser's: a new tab, a copied link.
                        if (
                          event.defaultPrevented ||
                          event.button !== 0 ||
                          event.metaKey ||
                          event.ctrlKey ||
                          event.shiftKey ||
                          event.altKey
                        )
                          return;
                        event.preventDefault();
                        goToSection(tab.id);
                      }}
                      items={CONTENT_TABS.filter(
                        tab =>
                          (tab.section !== 'uploads' || uploadsShown) &&
                          !(content && NOT_CONTENT.has(tab.section) && tab.section !== section)
                      ).map(tab => ({
                        id: tab.section,
                        label: t(tab.label),
                        // A montage that is still working, told without moving the other tabs.
                        badge:
                          tab.section === 'tasks' && myOpenTasks > 0 ? (
                            <Badge
                              size="xs"
                              color="secondary"
                              aria-label={t('teamTasksMineCount', { count: myOpenTasks })}
                            >
                              {myOpenTasks}
                            </Badge>
                          ) : tab.section !== 'studio' ||
                            section === 'studio' ||
                            !studioActivity.label ? undefined : studioActivity.percent === null ? (
                            <Spinner label={studioActivity.label} />
                          ) : (
                            <Progress
                              circular
                              size="sm"
                              color="secondary"
                              value={studioActivity.percent}
                              label={studioActivity.label}
                            />
                          ),
                        href: sectionRoute(tab.section)
                      }))}
                    />
                    {/* The way to the sections past the edge (070, T078): on a phone five
                        tabs are wider than the strip, and a cut «Ак…» was the only hint. */}
                    <IconButton
                      size="sm"
                      variant="ghost"
                      className={`team-space-tabs-next${moreSections ? '' : ' is-hidden'}`}
                      label={t('teamMoreSections')}
                      title=""
                      tabIndex={moreSections ? 0 : -1}
                      onClick={() =>
                        sectionTabsRef.current
                          ?.querySelector<HTMLElement>('.team-space-tabs')
                          ?.scrollBy({ left: 160, behavior: 'smooth' })
                      }
                    >
                      <ChevronRight size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    </IconButton>
                  </div>
                </div>

                <Suspense
                  fallback={
                    <div className="team-space-shell-body">
                      <RouteSkeleton variant="tiles" label={t('loading')} />
                    </div>
                  }
                >
                  <div
                    className="team-space-shell-body"
                    ref={bodyRef}
                    data-pending={pendingSection !== null || undefined}
                  >
                    {/* Every section behaves the way the explorer already did: mounted
            on its first visit and hidden afterwards, never unmounted. A filter
            in Tasks, a scroll position in Accounts, a half-typed invitation in
            Members — all of it is still there on the way back, because none of
            it was thrown away. */}
                    {visited.has('members') && (
                      <div hidden={section !== 'members' || trashOver} data-section-panel="members">
                        <Keep deps={[teamId, client, directAddMode]}>
                          <MembersSection
                            key={`members:${teamId}`}
                            teamId={teamId}
                            client={client}
                            directAddMode={directAddMode}
                          />
                        </Keep>
                      </div>
                    )}
                    {visited.has('tasks') && (
                      <div hidden={section !== 'tasks' || trashOver} data-section-panel="tasks">
                        <Suspense fallback={<RouteSkeleton variant="board" label={t('loading')} />}>
                          <Keep
                            deps={[
                              teamId,
                              openTaskId,
                              stableOpenTask,
                              onTaskMissing,
                              scopeKey,
                              stableTaskScope,
                              taskQuery?.assignee ?? null
                            ]}
                          >
                            <TaskSpace
                              key={`tasks:${teamId}`}
                              teamId={teamId}
                              /* The editor is a dialog, portalled to the page: while Tasks is
                      hidden it would float over whatever section is showing — "Show
                      in folder" opened Files under a task that stayed on top of it.
                      The open task is remembered either way, and comes back with
                      the tab or the way-back chip. */
                              openTaskId={openTaskId}
                              onOpenTaskChange={stableOpenTask}
                              onOpenMissing={onTaskMissing}
                              scope={taskScope}
                              onScopeChange={stableTaskScope}
                              assignee={taskQuery?.assignee ?? null}
                              onAssigneeApplied={onAssigneeApplied}
                            />
                          </Keep>
                        </Suspense>
                      </div>
                    )}
                    {/* Launches stays too (058): the board it drew is there at once on the
            way back. It is hidden like the others, not put to sleep — waking a
            board of fifty cards re-ran every effect on it and cost a 170ms frame
            on each visit; its own polling stops while it is not shown instead.
            Its query — an open launch is a dialog — is only passed while it is
            the section on screen. */}
                    {visited.has('launches') && (
                      <div
                        hidden={section !== 'launches' || trashOver}
                        data-section-panel="launches"
                      >
                        <Suspense fallback={<RouteSkeleton variant="list" label={t('loading')} />}>
                          <Keep deps={[teamId, launchesShown, launchesQuery, content]}>
                            {content ? (
                              notTheirs('launchesTitle')
                            ) : (
                              <LaunchSpace
                                key={`launches:${teamId}`}
                                teamId={teamId}
                                shown={launchesShown}
                                query={launchesQuery}
                                onNotFound={onLaunchMissing}
                              />
                            )}
                          </Keep>
                        </Suspense>
                      </div>
                    )}
                    {visited.has('studio') && (landings || !studioLocked) && (
                      <div hidden={section !== 'studio' || trashOver} data-section-panel="studio">
                        <Suspense fallback={<RouteSkeleton variant="tiles" label={t('loading')} />}>
                          <Keep
                            deps={[
                              teamId,
                              shownTool,
                              shownProject,
                              shownShelf,
                              shownSeed,
                              section,
                              trashOver,
                              studioRoute
                            ]}
                          >
                            <StudioSection
                              key={`studio:${teamId}`}
                              teamId={teamId}
                              tools={STUDIO_TOOLS}
                              Viewer={MaterialPreview}
                              tool={shownTool}
                              project={shownProject}
                              shelf={shownShelf}
                              seed={shownSeed}
                              shown={section === 'studio' && !trashOver}
                              routeFor={studioRoute}
                              Landing={landings ? LandingEditorSection : null}
                            />
                          </Keep>
                        </Suspense>
                      </div>
                    )}
                    {/* Uploads stays once opened, like the others (092): the form keeps what
                        was chosen when another tab is looked at. Never warmed — see above. */}
                    {visited.has('uploads') && (
                      <div hidden={section !== 'uploads' || trashOver} data-section-panel="uploads">
                        {activeTeam?.role === 'owner' && uploadsEnabled === teamId ? (
                          <Suspense
                            fallback={<RouteSkeleton variant="list" label={t('loading')} />}
                          >
                            <Keep deps={[teamId]}>
                              <UploadSpace key={`uploads:${teamId}`} teamId={teamId} />
                            </Keep>
                          </Suspense>
                        ) : activeTeam?.role === 'owner' && uploadsChecked !== teamId ? (
                          <RouteSkeleton variant="list" label={t('loading')} />
                        ) : (
                          <p role="status">{t('uploadsForbidden')}</p>
                        )}
                      </div>
                    )}
                    {visited.has('accounts') && (
                      <div
                        hidden={section !== 'accounts' || trashOver}
                        data-section-panel="accounts"
                      >
                        <Suspense fallback={<RouteSkeleton variant="list" label={t('loading')} />}>
                          <Keep deps={[teamId, accountsFocus, onAccountMissing, content]}>
                            {content ? (
                              notTheirs('teamSectionAccounts')
                            ) : (
                              <AccountSpace
                                key={`accounts:${teamId}`}
                                teamId={teamId}
                                focusAgentId={accountsFocus}
                                onFocusMissing={onAccountMissing}
                              />
                            )}
                          </Keep>
                        </Suspense>
                      </div>
                    )}
                    {/* Nothing was ever indexed, so the connection is genuinely the
            reason there are no files (finding I4). */}
                    {section === 'explorer' && !browsable && activeTeam && (
                      <SpaceStatePanel
                        space={activeTeam}
                        canManageDrive={activeTeam.role === 'owner'}
                      />
                    )}
                    {/* The explorer stays mounted across a trip to Tasks or Members —
            hidden, not unmounted — so the open folder and the selection are
            still there on return (a section change used to reset both). It
            reads its own remembered query while another section is showing. */}
                    {/* The trash is the explorer wearing a different list, so it is
            shown wherever it is asked for — including from Tasks or Accounts,
            which is where a file you deleted from a task actually went. */}
                    {/* A space opened straight in the studio has no files on screen and may
            have none for an hour: they are built when they are asked for, not behind a
            montage that plays. */}
                    {explorerWanted && (
                      <div
                        data-section-panel="explorer"
                        hidden={
                          (section !== 'explorer' && !query?.trash) ||
                          (!browsable && Boolean(activeTeam))
                        }
                      >
                        <Suspense fallback={<RouteSkeleton variant="tiles" label={t('loading')} />}>
                          {/* Out of sight it is still told when the space's files change — the
                              one thing it takes from this shell rather than from context — so
                              it is up to date when it is shown, not a moment after. */}
                          <Keep
                            deps={[
                              teamId,
                              client,
                              revision + browserRevision,
                              explorerShownQuery,
                              trashReturnLabel,
                              storageAttention,
                              stableExplorerQuery,
                              stableFolderChange,
                              stableSearched,
                              resetExplorer,
                              stableOpenPreview,
                              stableCreateTask,
                              stableCreateTaskFromSelection,
                              onExplorerChanged
                            ]}
                          >
                            <ExplorerShell
                              key={`explorer:${teamId}`}
                              teamId={teamId}
                              client={client}
                              revision={revision + browserRevision}
                              query={explorerShownQuery}
                              onQueryChange={stableExplorerQuery}
                              onFolderChange={stableFolderChange}
                              onNotFound={onExplorerMissing}
                              onSearched={stableSearched}
                              onReset={resetExplorer}
                              trashReturnLabel={trashReturnLabel}
                              onPreview={stableOpenPreview}
                              onCreateTask={stableCreateTask}
                              onCreateTaskFromSelection={stableCreateTaskFromSelection}
                              /* Every door to processing opens the one dialog, on the
                     scope it came from (070, T062). */
                              onProcess={setProcessOrigin}
                              onChanged={onExplorerChanged}
                              readOnly={storageAttention}
                            />
                          </Keep>
                        </Suspense>
                      </div>
                    )}
                  </div>
                </Suspense>

                {/*
                 * One way in, to anything (024, US6). In the address like the
                 * settings and the updater, so Back closes it — a surface the
                 * history does not know about is a surface Back throws you out of.
                 */}
                {query?.palette && (
                  <Suspense fallback={null}>
                    <PaletteHost
                      teamId={teamId}
                      openedBy={paletteOpenedBy.current}
                      space={{
                        sectionHref: paletteSectionHref,
                        surfaceHref: paletteSurfaceHref,
                        landingHref: paletteLandingHref,
                        hereHref: paletteHereHref,
                        browsable,
                        readOnly: storageAttention,
                        // An R2 space's storage is its own dialog, open whatever the chip says.
                        storage: Boolean(health) || activeTeam?.storageBackend === 'r2',
                        uploads: uploadsShown
                      }}
                      onClose={() => {
                        paletteOpenedBy.current = 'address';
                        moveTo(hereRoute({ palette: false }));
                      }}
                      onShortcuts={() => {
                        moveTo(hereRoute({ palette: false }));
                        setShortcutsOpen(true);
                      }}
                      onSheet={openSheet}
                    />
                  </Suspense>
                )}
                {shortcutsOpen && (
                  <Suspense fallback={null}>
                    <ShortcutSheet onClose={() => setShortcutsOpen(false)} uploads={uploadsShown} />
                  </Suspense>
                )}

                {query?.history && (
                  <SpaceHistory
                    allowed={
                      activeTeam?.id === teamId
                        ? activeTeam.role === 'owner' || activeTeam.role === 'admin'
                        : null
                    }
                    teamId={teamId}
                    client={client}
                    onClose={() => moveTo(explorerRoute({ history: false }))}
                  />
                )}
                {query?.updater && !content && (
                  <LazyCatalogUpdaterDialog
                    teamId={teamId}
                    preparing={restitchPreparer.preparing}
                    onClose={() => moveTo(explorerRoute({ updater: false }))}
                    onChanged={catalogUpdater.reload}
                    notice={
                      <UpdaterResumeNotice
                        teamId={teamId}
                        compact
                        onResumed={catalogUpdater.reload}
                      />
                    }
                    onReveal={row =>
                      navigateTo(
                        buildTeamRoute({
                          spaceId: teamId,
                          section: 'explorer',
                          query: { folderId: row.folderDriveId, itemId: row.catalogId }
                        })
                      )
                    }
                  />
                )}

                {/* Settings opened from the manager sit above its retained list and draft. */}
                {query?.settings && (
                  <SettingsDialog
                    teamId={teamId}
                    client={client}
                    health={health}
                    nested={Boolean(query.updater)}
                    initialTab={query.settingsTab}
                    /* «My settings» (092): a step back when this window was opened from there, else
                       the address is replaced — Back never opens the window again. */
                    onOpenAccount={() =>
                      leaveTo('/account', {
                        cameFrom: previous => previous.split(/[?#]/u)[0] === '/account'
                      })
                    }
                    onTabChange={tab =>
                      moveTo(hereRoute({ settings: true, settingsTab: tab }), 'none')
                    }
                    /* The address under them stays whole: rebuilt without `quick`, it closed
                       the quick launch these settings had been opened from. */
                    onClose={() => moveTo(hereRoute({ settings: false, settingsTab: null }))}
                  />
                )}

                {/* The whole space is in the address; a batch over picked files is
              not, because the pick is not (024, FR-050). */}
                {(processOrigin || query?.process) && (
                  <ProcessScopeDialog
                    teamId={teamId}
                    origin={processOrigin ?? SPACE_ORIGIN}
                    client={teamApi}
                    scope={batchScope}
                    onScope={(ids, scope) => {
                      setBatchSources(ids);
                      setBatchScope(scope);
                    }}
                    onClose={() => {
                      if (processOrigin) setProcessOrigin(null);
                      else moveTo(hereRoute({ process: false }));
                    }}
                  />
                )}
                {previewing &&
                  (previewing.category === 'landing' &&
                  previewing.landingRender?.state === 'ready' ? (
                    <LandingFullView
                      teamId={teamId}
                      material={landingViewerMaterial(previewing)}
                      artifact={{ preset: 'default' }}
                      artifactClient={teamApi}
                      onClose={closePreview}
                    />
                  ) : (
                    <MaterialPreview teamId={teamId} material={previewing} onClose={closePreview} />
                  ))}
                {quickLaunch && user && (
                  <Suspense fallback={null}>
                    <QuickLaunchLayer
                      key={`${teamId}:${quickLaunch.n}`}
                      teamId={teamId}
                      actorId={user.id}
                      seed={quickLaunch.seed}
                      canRename={can('edit')}
                      canNameSettings={can('manage_metadata')}
                      onClose={closeQuickLaunch}
                    />
                  </Suspense>
                )}
                {/* 064: the assistant belongs to the whole space, in the corner of every section. */}
                {ASSISTANT_UI_ENABLED && (
                  <Suspense fallback={null}>
                    <AssistantWidget
                      teamId={teamId}
                      canEdit={can('edit') && Boolean(user)}
                      openOnMount={assistantAsked}
                    />
                  </Suspense>
                )}
              </section>
            </AgentQueueProvider>
          </AddToTaskProvider>
        </WorkspaceOperationsProvider>
      </BackgroundRenderProvider>
    </LibraryProcessingProvider>
  );
}

/**
 * A task made from files is named after them: "Db3_2", or "Db3_2 та ще 2".
 * It was "Завдання: Файлів: 1" — the word the board already says on every
 * card, and a count instead of the thing a person would look for.
 */
function taskTitleFor(
  assets: ReadonlyArray<{ name: string }>,
  t: ReturnType<typeof useI18n>['t']
): string {
  const first = assets[0]?.name ?? '';
  const dot = first.lastIndexOf('.');
  const stem = dot > 0 ? first.slice(0, dot) : first;
  // "4" or "12" says nothing on a board; "4.MP4" at least says what the file was (024).
  const name = stem.length < 4 || /^\d+$/u.test(stem) ? first : stem;
  return assets.length > 1 ? t('teamTaskFromFilesTitle', { name, count: assets.length - 1 }) : name;
}
