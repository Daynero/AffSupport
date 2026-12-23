import { useCallback, useMemo, useRef, useState } from 'react';
import type {
  TeamAnalyticsStorage,
  TeamMaterialRow,
  TeamPermissions
} from '@video-compressor/shared';
import type { DriveCatalogResyncResult, TeamMaterialSummary } from '../../api/team';
import { Button, type FileTriggerHandle } from '../../components/ui/index';
import { usePaneArrival } from './usePaneArrival';
import { crossfadePart } from '../../lib/auto-crossfade';
import { BeforeChange } from '../../lib/before-change';
import { useI18n } from '../../i18n';
import { useTeam } from '../TeamContext';
import { useOptionalAgent } from '../../AgentContext';
import type { TeamCatalogClient } from '../catalog/TeamCatalog';
import { LazyTrashView } from './lazyTrashView';
import type { FolderPickerClient } from '../catalog/FolderPicker';
import {
  defaultMaterialActionsClient,
  type MaterialActionsClient
} from '../catalog/material-actions-client';
import type { TeamRouteQuery, ExplorerView } from '../routes';
import type { ContentGridClient } from './ContentGrid';
import { ExplorerContent } from './ExplorerContent';
import { useCreativeRanks, type CreativeRanksClient } from '../ranks/useCreativeRanks';
import { carriesRank } from '../ranks/creativeRanks';
import { ExplorerProvider, useExplorer, type ExplorerClient } from './ExplorerProvider';
import {
  readRememberedSort,
  readRememberedView,
  rememberSort,
  rememberView,
  sortRows,
  type ExplorerSort
} from './sort';
import { ExplorerFolderPane } from './ExplorerFolderPane';
import { ExplorerSidePane } from './ExplorerSidePane';
import { useExplorerRoom, useExplorerSidePanel } from './useExplorerSidePanel';
import {
  NO_DETAILS,
  useExplorerDetails,
  useDetailsState,
  ExplorerDetailsContext
} from './detailsPane';
import { useAgentQueue } from './useAgentQueue';
import { useOptionalSpaceAgentQueue } from '../processing/AgentQueueProvider';
import { useOptionalAddToTask } from '../tasks/AddToTask';
import { useExplorerClipboard } from './useExplorerClipboard';
import { type FolderSubtreeClient, type ProcessOrigin } from '../processing/processScope';
import { useCompanionFold } from './useCompanionFold';
import { useFolderPage } from './useFolderPage';
import { useVisibleRowAnchor } from './useVisibleRowAnchor';
import { useMarqueeSelection } from './useSelectionGestures';
import type { FolderResyncClient } from './useFolderResync';
import { usePosterFrames } from './usePosterFrames';
import { useOptionalWorkspaceOperations } from './WorkspaceOperationsProvider';
import { useExplorerRestitch } from './useExplorerRestitch';
import { useExplorerResync } from './useExplorerResync';
import { useExplorerReveal } from './useExplorerReveal';
import { expectedFolderCount, usePreparedIds, useStorageKind } from './useExplorerRowFacts';
import { useExplorerFileOps } from './useExplorerFileOps';
import { useExplorerUploads } from './useExplorerUploads';
import { useExplorerKeyboard } from './useExplorerKeyboard';
import { useExplorerMeasure } from './useExplorerMeasure';
import { explorerRowActions } from './explorerRowActions';
import { ExplorerResults } from './ExplorerResults';
import { useExplorerSearch } from './useExplorerSearch';
import { ExplorerHeader } from './ExplorerHeader';
import { KIND_LABEL } from './rowKinds';
import { LazySelection } from './lazySelection';
import type { SelectedMaterial, SelectionActs } from './ExplorerSelection';
import { useWarmExplorerChunks } from './useWarmExplorerChunks';
import { ExplorerDropZone } from './ExplorerDropZone';
import { useCanTrimUpload } from './uploadVideoChoice';
import { ExplorerListArrangement, ExplorerListStrip, ExplorerNotices } from './ExplorerNotices';
import { useExplorerTreePane } from './ExplorerTreePane';
import { ExplorerProcessStack } from './ExplorerProcessStack';
import { ExplorerDialogs } from './ExplorerDialogs';
import type { BackgroundMenuActs } from './ExplorerBackgroundMenu';
import { LazyBackgroundMenu } from './lazyBackgroundMenu';
import { backgroundHasActs, useExplorerContextRouting } from './explorerContextRouting';
import { folderContentsState } from './folderContentsState';
import { useExplorerTrashAsk } from './useExplorerTrashAsk';

export type ExplorerShellClient = ExplorerClient &
  FolderResyncClient &
  CreativeRanksClient &
  ContentGridClient &
  TeamCatalogClient &
  FolderPickerClient &
  FolderSubtreeClient & {
    getConnectionStatus?: (teamId: string) => Promise<{ driveKind?: TeamAnalyticsStorage | null }>;
    resyncDrive?: (
      teamId: string,
      options?: { signal?: AbortSignal }
    ) => Promise<DriveCatalogResyncResult>;
  };

export type { ExplorerView };

/**
 * The explorer (011, US3): one screen for everything the old Files, Landings
 * and Creatives tabs did. Tree on the left, the open folder (or a search, or
 * the trash) in the middle, the selected row on the right. Every piece of view
 * state lives in the address, so a refresh and a pasted link land on the same
 * screen.
 */

export type ExplorerShellProps = {
  teamId: string;
  retryGroupId?: string | null;
  onRetryComplete?: () => void;
  client: ExplorerShellClient;
  revision?: number;
  query: TeamRouteQuery;
  onQueryChange: (patch: Partial<TeamRouteQuery>) => void;
  onFolderChange: (folderId: string | null) => void;
  onSearched: (state: { query: string; filters: TeamRouteQuery['filters'] }) => void;
  onPreview?: (material: TeamMaterialSummary) => void;
  onCreateTask?: (asset: { id: string; name: string }) => void;
  onCreateTaskFromSelection?: (assets: Array<{ id: string; name: string }>) => void;
  /** Opens the one processing dialog on the scope the door names (070, T062). */
  onProcess?: (origin: ProcessOrigin) => void;
  /**
   * The address named a folder or a file that is not in the space any more. The shell says so
   * and clears the address (092); the explorer only knows the fact.
   */
  onNotFound?: (kind: 'folder' | 'file') => void;
  onChanged?: () => void;
  onReset?: () => void;
  actionsClient?: MaterialActionsClient;
  /** Storage needs a person (011, FR-033): browse and preview only. */
  readOnly?: boolean;
  /**
   * Where leaving the trash goes, named, when that is not the files (024,
   * FR-046): a trash opened from Tasks returns to Tasks, and a button promising
   * "back to files" would be a small lie about where it goes.
   */
  trashReturnLabel?: string;
};

export function ExplorerShell(props: ExplorerShellProps) {
  const {
    teamId,
    client,
    revision = 0,
    query,
    onFolderChange,
    actionsClient = defaultMaterialActionsClient,
    readOnly = false
  } = props;
  /* The pane's switch is the shell's, above the explorer's provider: the toolbar draws its
     button and the body its pane from the same one. */
  const details = useDetailsState();
  return (
    <ExplorerDetailsContext.Provider value={details}>
      <ExplorerProvider
        teamId={teamId}
        client={client}
        revision={revision}
        folderId={query.folderId}
        onFolderChange={onFolderChange}
      >
        <ExplorerBody
          {...props}
          revision={revision}
          actionsClient={actionsClient}
          readOnly={readOnly}
        />
      </ExplorerProvider>
    </ExplorerDetailsContext.Provider>
  );
}

function ExplorerBody({
  teamId,
  retryGroupId,
  onRetryComplete,
  client,
  revision,
  query,
  onQueryChange,
  onSearched,
  onPreview,
  onCreateTask,
  onCreateTaskFromSelection,
  onProcess,
  onChanged,
  onReset,
  onNotFound,
  actionsClient,
  readOnly,
  trashReturnLabel
}: ExplorerShellProps & {
  revision: number;
  actionsClient: MaterialActionsClient;
  readOnly: boolean;
}) {
  const { t } = useI18n();
  /* 015 — one running re-stitched delivery per material, held here rather than in the row:
     a delivery outlives the menu that started it and the row that scrolled past. */
  const { restitch, deliveringMaterial, deliverRestitched } = useExplorerRestitch(
    teamId,
    query?.settings === true
  );
  const {
    permissions: loadedPermissions,
    activeTeam,
    notifyStateChanged,
    ranksRevision = 0
  } = useTeam();
  // Every write goes dark while storage needs a person (FR-033); nothing is lost.
  const permissions = readOnly ? null : loadedPermissions;
  const explorer = useExplorer();
  const {
    currentFolderId,
    openFolder,
    selectedId,
    select,
    selectedRows: selectedRowsMap,
    clearSelection,
    pathTo,
    nodeOf
  } = explorer;
  const [processing, setProcessing] = useState<{ row: TeamMaterialRow } | null>(null);
  const agentCtx = useOptionalAgent();
  const workspaceOperations = useOptionalWorkspaceOperations();
  const addMenuAnchor = useRef<HTMLButtonElement | null>(null);
  /* The toolbar's file picker: the empty place's «Завантажити файли…» opens this very one. */
  const filePickerRef = useRef<FileTriggerHandle>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const closeCreateFolder = useCallback(() => setCreatingFolder(false), []);
  const view: ExplorerView = query.view ?? readRememberedView();
  const [sort, setSortState] = useState<ExplorerSort>(() => readRememberedSort());
  const setSort = (next: ExplorerSort) => {
    rememberSort(next);
    setSortState(next);
  };
  const changeSort = (next: ExplorerSort) => {
    // Another order is the same folder: only the list dissolves (058).
    crossfadePart(mainRef.current);
    setSort(next);
  };
  /* Tags are put on by whoever may edit (081); a read-only space has no permissions here. */
  const canTag = Boolean(permissions?.edit);
  const search = useExplorerSearch({ query, onQueryChange, onSearched });
  const searching = search.searching;
  /* Where the results draw outside the list (070, US3): the strip above it and the pane. */
  const [stripHost, setStripHost] = useState<HTMLDivElement | null>(null);
  const [paneHost, setPaneHost] = useState<HTMLDivElement | null>(null);
  const [resultPane, setResultPane] = useState(false);
  const openSearchBox = useRef<(() => void) | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const explorerSurfaceRef = useRef<HTMLDivElement>(null);
  useWarmExplorerChunks(explorerSurfaceRef);
  const explorerHeaderRef = useRef<HTMLDivElement>(null);
  const explorerListHeaderRef = useRef<HTMLDivElement>(null);
  useExplorerMeasure(explorerSurfaceRef, explorerHeaderRef, explorerListHeaderRef);
  const captureAnchorRef = useRef<() => void>(() => {});
  const { canResync, folderResync, syncScopeName, uploadingThisFolder } = useExplorerResync({
    teamId,
    client,
    currentFolderId,
    pathTo,
    nodeOf,
    readOnly,
    role: activeTeam?.role,
    workspaceOperations,
    notifyStateChanged,
    onComplete: async () => {
      await Promise.all([page.reloadStrict(), explorer.refreshStrict()]);
    }
  });
  const unindexedFolder = Boolean(currentFolderId && nodeOf(currentFolderId)?.indexedAt === null);
  const expectedCount = expectedFolderCount(currentFolderId ? nodeOf(currentFolderId) : null);
  const { contentsPending, emptyState } = folderContentsState({
    syncRunning: folderResync.running,
    uploadingThisFolder,
    unindexed: unindexedFolder
  });
  const page = useFolderPage({
    teamId,
    client,
    parentFolderId: currentFolderId,
    kinds: query.kinds,
    revision,
    preserveOnEmpty: contentsPending,
    beforeRowsReplace: () => captureAnchorRef.current()
  });
  // 059 — the honey leagues of the videos and images on this page: one read, again when a rank
  // changes; the sort by rank reads them too.
  const rankedIds = useMemo(() => page.rows.filter(carriesRank).map(row => row.id), [page.rows]);
  const ranks = useCreativeRanks(teamId, rankedIds, ranksRevision, client);
  const allRows = useMemo(
    () => sortRows(page.rows, sort, ranks.ranks, kind => t(KIND_LABEL[kind])),
    [page.rows, sort, ranks.ranks, t]
  );
  const companions = useCompanionFold(allRows, view, currentFolderId, page, query);
  const { folded, held, openedCompanions, toggleCompanions } = companions;
  const sortedRows = folded.rows;
  const rowIds = useMemo(() => sortedRows.map(row => row.id), [sortedRows]);
  captureAnchorRef.current = useVisibleRowAnchor(
    contentRef,
    rowIds,
    `${teamId}|${currentFolderId ?? ''}|${view}|${query.kinds.join(',')}`
  );
  /* Drag a rectangle over empty space to check what it touches (Finder's rubber band). */
  const marquee = useMarqueeSelection({
    containerRef: contentRef,
    zoneRef: explorerSurfaceRef,
    rows: sortedRows,
    resetKey: `${teamId}|${currentFolderId ?? ''}|${view}|${query.kinds.join(',')}`
  });

  const { revealMaterial, openFolderResult, pathFor } = useExplorerReveal({
    query,
    searching,
    explorer,
    currentFolderId,
    page,
    held,
    onPreview,
    onQueryChange,
    onNotFound
  });
  const preparedIds = usePreparedIds(teamId, page.rows);
  // Drive has no picture for some videos and never will. The paired app makes
  // one, for what is on screen, one at a time.
  usePosterFrames({
    teamId,
    rows: page.rows,
    enabled: agentCtx?.teamWorkspaceAvailable === true && !readOnly,
    onRendered: () => void page.reload()
  });
  const storageKind = useStorageKind(client, teamId);

  const changed = useCallback(() => {
    onChanged?.();
    void page.reload();
  }, [onChanged, page]);

  /*
   * One queue for the work that runs on the local app: the card's Transcribe
   * enqueues, the folder batch enqueues, and everything runs one after another
   * while a corner panel shows the progress. It lives in its own file now
   * (024, FR-095): 250 lines of it were in here.
   */
  const localQueue = useAgentQueue({ teamId, actionsClient, onChanged: changed });
  // The space owns the queue (024, FR-077); a Files shell mounted on its own —
  // a test, a preview — keeps one of its own, idle unless it is the one used.
  const space = useOptionalSpaceAgentQueue();
  const addToTask = useOptionalAddToTask();
  const queue = space?.queue ?? localQueue;

  const { tailClient, dropMaterials, downloadOriginal, trashRows } = useExplorerFileOps({
    teamId,
    actionsClient,
    page,
    currentFolderId,
    permissions,
    workspaceOperations,
    changed,
    clearSelection,
    select,
    nodeOf,
    pathTo
  });

  const { askTrash, dialog: trashDialog } = useExplorerTrashAsk({
    teamId,
    permissions,
    inTrash: query.trash,
    trashRows
  });

  /* Copy, cut and paste, in their own file for the same reason (024). */
  const clipboard = useExplorerClipboard({
    teamId,
    currentFolderId: currentFolderId ?? null,
    permissions,
    tailClient,
    onChanged: changed,
    clearSelection
  });

  const setView = (next: ExplorerView) => {
    rememberView(next);
    onQueryChange({ view: next });
  };

  const canTrim = useCanTrimUpload(permissions);
  const {
    upload,
    uploadDrop,
    pickFolder,
    createFolder,
    uploading,
    conflict,
    videoQuestion,
    pending
  } = useExplorerUploads({
    teamId,
    client,
    currentFolderId,
    nodeOf,
    explorer,
    page,
    permissions,
    workspaceOperations,
    retryGroupId,
    onRetryComplete,
    onChanged,
    changed,
    onFolderCreated: closeCreateFolder,
    canTrim
  });

  const actions = explorerRowActions({
    teamId,
    permissions,
    clipboard,
    currentFolderId,
    openFolder,
    client,
    actionsClient,
    storageKind,
    changed,
    preparedIds,
    explorer,
    onPreview,
    onCreateTaskFromSelection,
    deliverRestitched,
    setProcessing,
    onProcessScope: onProcess,
    onTranscribe: row =>
      queue.enqueueTranscriptions([
        { id: row.id, name: row.name, folderId: row.parentFolderId ?? currentFolderId ?? null }
      ])
  });

  // The batch spans folders, so it comes from the accumulated selection map
  // rather than only the rows on the current page.
  const selectedRows = useMemo(() => Array.from(selectedRowsMap.values()), [selectedRowsMap]);
  const focused = page.rows.find(row => row.id === selectedId) ?? null;
  const mainRef = useRef<HTMLDivElement | null>(null);
  /* The details pane is opened by its button or `I`, never by a click (090, FR-021); what a
     search's results show beside them is still theirs, and arrives with a selection. */
  const { open: detailsOpen, toggle: toggleDetails } = useExplorerDetails() ?? NO_DETAILS;
  const resultPaneShown = usePaneArrival(!query.trash && searching && resultPane);
  const letGoOfResult = useRef<(() => void) | null>(null);
  const paneShown = searching ? resultPaneShown : !query.trash && detailsOpen;
  /* What the open pane describes: one file in full; several as a summary; none, the folder. */
  const described =
    selectedRows.length > 1
      ? selectedRows
      : focused
        ? [focused]
        : selectedRows.length === 1
          ? selectedRows
          : [];
  const room = useExplorerRoom(explorerSurfaceRef, view);
  const treePane = useExplorerTreePane({
    crowdedBy: paneShown ? room : null,
    teamId,
    currentFolderId,
    elsewhere: query.trash || searching,
    inTrash: query.trash,
    onOpenTrash: () => onQueryChange({ trash: true }),
    onDropMaterials: dropMaterials,
    onReset
  });
  // The pane narrows the list: every tile and row is somewhere else in the next frame. They
  // travel there (058), and the file the eye is on keeps its height.
  const sidePanel = useExplorerSidePanel({
    room,
    mainRef,
    shown: paneShown,
    view,
    treePane,
    selectedId
  });

  /* What a selection can be handed to, the same in the folder and in the results (T024). */
  const selectionActs: SelectionActs<SelectedMaterial> = {
    permissions,
    onCreateTask: onCreateTaskFromSelection,
    addToTask,
    onProcess,
    onDownloadRestitched: rows => void deliverRestitched(rows),
    onTrash: askTrash,
    onMove: dropMaterials,
    browseClient: client,
    clipboard,
    currentFolderId,
    currentFolder: currentFolderId ? explorer.nodeOf(currentFolderId) : null
  };
  const shownIds = useMemo(() => new Set(page.rows.map(row => row.id)), [page.rows]);

  const trash = query.trash;
  /*
   * What the empty place of the open folder can do (090, FR-007), and where a right-click goes:
   * the selection's menu, the empty place's, or the row's own. Neither of the first two exists
   * in the trash or in a search.
   */
  const backgroundActs: BackgroundMenuActs = {
    canUpload: Boolean(permissions?.upload),
    canPaste: clipboard.has() && Boolean(permissions?.upload || permissions?.edit),
    canSelectAll: sortedRows.some(row => !selectedRowsMap.has(row.id)),
    onCreateFolder: () => setCreatingFolder(true),
    onUploadFiles: () => filePickerRef.current?.open(),
    onUploadFolder: () => void pickFolder(),
    onPaste: () => void clipboard.paste(),
    onSelectAll: () => explorer.selectRows(sortedRows)
  };
  const contextMenus = useExplorerContextRouting({
    zoneRef: mainRef,
    contentRef,
    enabled: !trash && !searching,
    rows: page.rows,
    checked: selectedRowsMap,
    replaceSelection: explorer.replaceSelection,
    background: () => backgroundHasActs(backgroundActs)
  });
  /*
   * An empty folder is resolved by putting something in it, so the empty state
   * offers the same control the toolbar does rather than describing it. A
   * member who may not upload gets the sentence without a door, which is the
   * permission rule: absent or explained, never present and dead.
   */
  const emptyUploadAction =
    permissions?.upload && !trash ? (
      <Button
        type="button"
        variant="secondary"
        onClick={event => {
          addMenuAnchor.current = event.currentTarget;
          setAddMenuOpen(true);
        }}
      >
        {t('teamExplorerUpload')}
      </Button>
    ) : undefined;

  const onContentKeyDown = useExplorerKeyboard({
    surfaceRef: explorerSurfaceRef,
    sortedRows,
    selectedId,
    select,
    clearSelection,
    focused,
    view,
    explorer,
    onPreview,
    selectedRows,
    permissions,
    trashRows: async rows => askTrash(rows),
    searching,
    inlineSearch: search.inline,
    openSearchBox,
    trash,
    readOnly,
    onQueryChange,
    clipboard,
    currentFolderId,
    onToggleDetails: toggleDetails
  });

  return (
    /* `team-panel`, like Accounts and Tasks: this was the one tab in the space with no card under
      it, so the marketing honeycomb showed through every gutter — and then a card appeared out of
      nowhere the moment somebody pressed Search, because that view brought its own. One card now,
      and the views inside it no longer carry their own. */
    <div
      ref={explorerSurfaceRef}
      /* A rectangle starts anywhere in the panel's empty space — the gutters around the tiles
         and below them are where people start one, not the few pixels between two tiles. */
      onPointerDown={marquee.onPointerDown}
      /* The detail pane arrives with a selection (024, FR-091) — a folder row's, or a search
         result's (070, T023); at rest it is not there to say "choose a file". */
      className={`team-panel team-explorer${sidePanel.className}${
        treePane.asDrawer ? ' has-tree-drawer' : ''
      }`}
      style={sidePanel.style}
    >
      {treePane.tree}
      <BeforeChange of={sidePanel.flow} run={sidePanel.beforeFlow} />
      <ExplorerHeader
        headerRef={explorerHeaderRef}
        surfaceRef={explorerSurfaceRef}
        openSearchBox={openSearchBox}
        teamId={teamId}
        client={client}
        treePane={treePane}
        explorer={explorer}
        currentFolderId={currentFolderId}
        permissions={permissions}
        trash={trash}
        trashReturnLabel={trashReturnLabel}
        query={query}
        onQueryChange={onQueryChange}
        onProcess={onProcess}
        searching={searching}
        search={search}
        selectedRows={selectedRows}
        uploadDrop={uploadDrop}
        filePickerRef={filePickerRef}
        pickFolder={pickFolder}
        addMenu={{ open: addMenuOpen, anchor: addMenuAnchor, setOpen: setAddMenuOpen }}
        setCreatingFolder={setCreatingFolder}
        canResync={canResync}
        folderResync={folderResync}
        uploadingThisFolder={uploadingThisFolder}
        syncScopeName={syncScopeName}
        view={view}
        setView={setView}
      />
      <ExplorerDropZone
        zoneRef={mainRef}
        uploading={uploading}
        canUpload={Boolean(permissions?.upload)}
        onDropSources={workspaceOperations ? sources => void uploadDrop(sources) : undefined}
        onDropFiles={files => void upload(files)}
        destinationName={
          currentFolderId
            ? (nodeOf(currentFolderId)?.name ?? t('teamExplorerRootLabel'))
            : t('teamExplorerRootLabel')
        }
      >
        <ExplorerNotices
          headerRef={explorerListHeaderRef}
          retrying={Boolean(retryGroupId)}
          canUpload={Boolean(permissions?.upload)}
          chooseOpen={addMenuOpen}
          onChooseAgain={anchor => {
            addMenuAnchor.current = anchor;
            setAddMenuOpen(true);
          }}
          onCloseRetry={onRetryComplete}
          videoQuestion={videoQuestion}
        >
          {/* The strip on the list (070): what arranges it, or — with something checked — what
              to do with that, in the same place and the same height, so nothing moves (T024).
              The results draw theirs into it. */}
          {!trash && (
            <ExplorerListStrip hostRef={setStripHost}>
              {searching ? null : selectedRows.length > 0 ? (
                <LazySelection
                  items={selectedRows}
                  shownIds={shownIds}
                  selectable={sortedRows}
                  elsewhereKey="teamExplorerSelectedElsewhere"
                  onClear={clearSelection}
                  onSelectAll={() => explorer.selectRows(sortedRows)}
                  acts={selectionActs}
                  menuAt={contextMenus.selectionAt}
                  onMenuClose={contextMenus.closeSelection}
                />
              ) : (
                <ExplorerListArrangement
                  kinds={query.kinds}
                  onKinds={kinds => onQueryChange({ kinds })}
                  sortMenu={view === 'grid' || sort.key === 'rank'}
                  sort={sort}
                  onSort={changeSort}
                />
              )}
            </ExplorerListStrip>
          )}
        </ExplorerNotices>
        {trash ? (
          <LazyTrashView key={`trash:${teamId}`} teamId={teamId} pictures={client} />
        ) : searching ? (
          <ExplorerResults
            key={`search:${teamId}`}
            teamId={teamId}
            client={client}
            query={query}
            currentFolderId={currentFolderId}
            search={search}
            hosts={{ strip: stripHost, pane: paneShown ? paneHost : null, letGo: letGoOfResult }}
            onPaneShown={setResultPane}
            acts={selectionActs}
            revision={revision}
            onOpenFolder={openFolderResult}
            onCreateTask={onCreateTask}
            onReveal={revealMaterial}
            onSearched={onSearched}
            onQueryChange={onQueryChange}
            pathFor={pathFor}
            canTag={canTag}
            layout={view}
          />
        ) : (
          <ExplorerContent
            contentRef={contentRef}
            onKeyDown={onContentKeyDown}
            selectedId={selectedId}
            view={view}
            shared={{
              onDropMaterials: dropMaterials,
              client,
              page,
              onPreview,
              actions,
              rows: sortedRows,
              ranks,
              canTag,
              emptyAction: emptyUploadAction,
              emptyState,
              expectedCount
            }}
            pending={pending}
            browseClient={client}
            onStepItem={itemId => onQueryChange({ itemId })}
            grid={{ companionRows: folded.children, partialId: folded.partial }}
            list={{
              companionCounts: folded.counts,
              partialId: folded.partial,
              openedCompanions,
              onToggleCompanions: toggleCompanions,
              sort,
              onSortChange: changeSort
            }}
          />
        )}
      </ExplorerDropZone>
      <ExplorerSidePane
        shown={paneShown}
        searching={searching}
        described={described}
        folderName={
          currentFolderId ? (nodeOf(currentFolderId)?.name ?? '') : t('teamExplorerRootLabel')
        }
        folderCount={page.total ?? page.rows.length}
        size={sidePanel.size}
        setHost={setPaneHost}
        list={() => mainRef.current?.querySelector<HTMLElement>('.team-explorer-content-keys')}
        onClose={() => (searching ? letGoOfResult.current?.() : toggleDetails())}
        renderFile={row => (
          <ExplorerFolderPane
            row={row}
            client={client}
            revision={revision}
            permissions={permissions}
            currentFolderId={currentFolderId}
            queue={queue}
            onChanged={changed}
            onPreview={onPreview}
            onCreateTask={onCreateTask}
            onDownload={file => void downloadOriginal(file)}
            onDeliverRestitched={rows => void deliverRestitched(rows)}
            onTrash={askTrash}
            onClose={toggleDetails}
          />
        )}
      />
      {/* One corner, one stack: both panels are reachable from the same
          selection, and pinned to the same pixel the second hid the first. */}
      <ExplorerProcessStack
        stack={space?.stack}
        bulkTrash={workspaceOperations?.bulkTrash}
        rows={page.rows}
        canDelete={Boolean(permissions?.delete)}
        tailClient={tailClient}
        onChanged={changed}
        showQueue={!space}
        queue={queue}
        delivering={deliveringMaterial}
        onCancelDelivery={materialId => restitch.cancel(materialId)}
      />
      {trashDialog}
      <LazyBackgroundMenu
        at={contextMenus.backgroundAt}
        onClose={contextMenus.closeBackground}
        acts={backgroundActs}
      />
      <ExplorerDialogs
        teamId={teamId}
        client={client}
        query={query}
        currentFolderId={currentFolderId}
        conflict={conflict}
        creatingFolder={creatingFolder}
        onCreateFolder={createFolder}
        onCloseCreateFolder={closeCreateFolder}
        restitchStates={restitch.states}
        processing={processing}
        onCloseProcessing={() => {
          setProcessing(null);
          changed();
        }}
      />
    </div>
  );
}

// Keeps the unused-permissions typing honest for callers that pass a partial set.
export type ExplorerPermissions = TeamPermissions;
