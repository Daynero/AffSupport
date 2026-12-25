import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import { isTeamFolderNode } from '@video-compressor/shared';
import type { TeamFolderNode, TeamMaterialRow } from '@video-compressor/shared';
import { trackTeamIndexCompleted } from '../../analytics/service';
import { compareNames } from './sort';
import { useCatalogRead } from '../catalog/CatalogFreshness';
import { settleRead, type ReadResult } from './readSettle';
import { useOptionalAuth } from '../../auth/AuthContext';
import { useOptionalTeam } from '../TeamContext';
import { readSpaceCache, writeSpaceCache, type SpaceCacheAddress } from '../storage/spaceCache';
import { spaceOnR2, useSpaceStorageSignals } from '../storage/spaceSignals';

/**
 * The explorer's shared state (011): the one-call folder tree, the open
 * folder, and the paths between them. The tree is read from the index, never
 * from the provider, so opening a folder costs nothing on the click path
 * (FR-009); it is re-read when the space's realtime revision moves.
 */
export interface ExplorerClient {
  listFolderTree: (teamId: string) => Promise<TeamFolderNode[]>;
}

export interface ExplorerContextValue {
  teamId: string;
  /** Null until the first read lands; empty when the space has no folders. */
  nodes: TeamFolderNode[] | null;
  loading: boolean;
  error: boolean;
  /** Drive ids of the folders that sit directly under the root (or a picked folder). */
  topLevelIds: string[];
  /** The open folder's drive id; null is the root. */
  currentFolderId: string | null;
  openFolder: (folderId: string | null) => void;
  childrenOf: (folderId: string | null) => TeamFolderNode[];
  nodeOf: (folderId: string) => TeamFolderNode | null;
  /** Root-to-folder path, excluding the root itself. */
  pathTo: (folderId: string | null) => TeamFolderNode[];
  refresh: () => Promise<void>;
  refreshStrict: () => Promise<void>;
  /** The focused row's material id; the preview pane follows it (011). */
  selectedId: string | null;
  select: (materialId: string | null) => void;
  /** Multi-selection for batch actions (011, US3). Accumulates across folders. */
  selectedIds: ReadonlySet<string>;
  /** The selected rows themselves, kept so a batch can span several folders. */
  selectedRows: ReadonlyMap<string, TeamMaterialRow>;
  toggleSelected: (row: TeamMaterialRow) => void;
  selectRows: (rows: readonly TeamMaterialRow[]) => void;
  /** Makes these rows the whole multi-selection — a plain press or a drawn rectangle. */
  replaceSelection: (rows: readonly TeamMaterialRow[]) => void;
  clearSelection: () => void;
}

const ExplorerContext = createContext<ExplorerContextValue | null>(null);

const REFRESH_DEBOUNCE_MS = 500;

/** 057: the tree of an R2 space as IndexedDB keeps it; a record of another shape is not used. */
function parseCachedTree(value: unknown): TeamFolderNode[] | null {
  return Array.isArray(value) && value.every(isTeamFolderNode) ? value : null;
}

export function ExplorerProvider({
  teamId,
  client,
  revision = 0,
  folderId = null,
  onFolderChange,
  children
}: {
  teamId: string;
  client: ExplorerClient;
  /** The space's realtime revision; a bump re-reads the tree (debounced). */
  revision?: number;
  /** The folder the address names. */
  folderId?: string | null;
  onFolderChange?: (folderId: string | null) => void;
  children: ReactNode;
}) {
  const beginRead = useCatalogRead(teamId);
  /* 057 (FR-037): an R2 space's tree, with the counters on it, opens from IndexedDB and is
     read again underneath; its signals re-read it. A Drive space takes neither path. */
  const actor = useOptionalAuth()?.user?.id ?? null;
  const team = useOptionalTeam();
  const onR2 = spaceOnR2(
    teamId,
    team?.teams?.find(space => space.id === teamId) ?? team?.activeTeam ?? null
  );
  const cacheAddress = useMemo<SpaceCacheAddress | null>(
    () => (onR2 && actor ? { actorId: actor, teamId, kind: 'tree', scope: '' } : null),
    [onR2, actor, teamId]
  );
  const cacheAddressRef = useRef(cacheAddress);
  cacheAddressRef.current = cacheAddress;
  const [nodes, setNodes] = useState<TeamFolderNode[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(folderId);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedRows, setSelectedRows] = useState<ReadonlyMap<string, TeamMaterialRow>>(
    () => new Map()
  );
  const selectedIds = useMemo<ReadonlySet<string>>(
    () => new Set(selectedRows.keys()),
    [selectedRows]
  );
  const activeRef = useRef(true);
  const readSequence = useRef(0);
  /** The newest read in flight; a superseded strict read defers to it. */
  const latestRead = useRef<Promise<ReadResult> | null>(null);
  const indexingSince = useRef<number | null>(null);

  const read = useCallback(
    async (reportFailure = false) => {
      const status = beginRead();
      const sequence = ++readSequence.current;
      setLoading(true);
      const attempt = (async (): Promise<ReadResult> => {
        try {
          const value = await client.listFolderTree(teamId);
          if (!activeRef.current || sequence !== readSequence.current) return 'superseded';
          // The server orders by byte, the list beside the tree by the reader's language: in
          // Ukrainian "Вставки" came first in the list and last in the tree.
          setNodes([...value].sort((a, b) => compareNames(a.name, b.name)));
          if (cacheAddressRef.current) writeSpaceCache(cacheAddressRef.current, value);
          setError(false);
          status.succeed();
          // FR-035: the moment every folder is listed, once per indexing run.
          const unindexed = value.filter(node => node.indexedAt === null).length;
          if (unindexed > 0 && indexingSince.current === null) indexingSince.current = Date.now();
          if (unindexed === 0 && indexingSince.current !== null) {
            trackTeamIndexCompleted({
              folderCount: value.length,
              fileCount: value.reduce((sum, node) => sum + node.childFileCount, 0),
              durationMs: Date.now() - indexingSince.current
            });
            indexingSince.current = null;
          }
          return 'ok';
        } catch {
          status.fail();
          if (activeRef.current && sequence === readSequence.current) {
            setError(true);
          }
          return 'failed';
        } finally {
          if (activeRef.current && sequence === readSequence.current) setLoading(false);
        }
      })();
      latestRead.current = attempt;
      const result = await settleRead(attempt, latestRead);
      if (!reportFailure) return;
      // A sync that finished behind a Realtime refresh used to be reported as
      // a failure because this read lost the race to the one the event
      // started (028). The newer read answers for both.
      if (result === 'failed') throw new Error('FOLDER_TREE_REFRESH_FAILED');
      if (result === 'superseded') throw new Error('CATALOG_REFRESH_SUPERSEDED');
    },
    [client, teamId, beginRead]
  );

  useEffect(() => {
    activeRef.current = true;
    setNodes(null);
    const sequence = readSequence.current + 1;
    void read();
    // 057: a warm open paints the kept tree unless the read has already answered.
    const address = cacheAddressRef.current;
    if (address)
      void readSpaceCache(address, parseCachedTree).then(cached => {
        if (!cached || !activeRef.current || readSequence.current !== sequence) return;
        setNodes(current => current ?? [...cached].sort((a, b) => compareNames(a.name, b.name)));
      });
    return () => {
      activeRef.current = false;
      readSequence.current += 1;
    };
  }, [read]);

  /* 057 (R7): a change of folder contents can add, rename or recount a folder; the tree is one
     read, so a burst of signals is gathered into one. */
  const [signalled, setSignalled] = useState(0);
  useSpaceStorageSignals(teamId, onR2, signal => {
    if (signal.kind === 'content') setSignalled(value => value + 1);
  });
  useEffect(() => {
    if (signalled === 0) return;
    const timer = window.setTimeout(() => void read(), REFRESH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [read, signalled]);

  useEffect(() => {
    if (revision === 0) return;
    const timer = window.setTimeout(() => void read(), REFRESH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [read, revision]);

  useEffect(() => {
    setCurrentFolderId(folderId);
    setSelectedId(null);
    // The multi-selection is intentionally NOT cleared here: a batch can be
    // built up across folders — select a few, move on, select more.
  }, [folderId]);

  const byDriveId = useMemo(() => {
    const map = new Map<string, TeamFolderNode>();
    for (const node of nodes ?? []) map.set(node.driveFileId, node);
    return map;
  }, [nodes]);

  const childrenByParent = useMemo(() => {
    const map = new Map<string | null, TeamFolderNode[]>();
    for (const node of nodes ?? []) {
      // A parent that is not itself a folder row is the root or a picked folder.
      const key =
        node.parentFolderId && byDriveId.has(node.parentFolderId) ? node.parentFolderId : null;
      const list = map.get(key) ?? [];
      list.push(node);
      map.set(key, list);
    }
    return map;
  }, [byDriveId, nodes]);

  const topLevelIds = useMemo(
    () => (childrenByParent.get(null) ?? []).map(node => node.driveFileId),
    [childrenByParent]
  );

  // Letting go of the selection takes the details pane away, and the list widens by a third.
  // The pane sees itself out and dissolves that reflow as it goes (PreviewPane), whichever
  // way the selection was lost — so nothing here has to hold the screen for it.
  const select = useCallback((materialId: string | null) => setSelectedId(materialId), []);

  const openFolder = useCallback(
    (next: string | null) => {
      // With an address to write to, the folder changes through it: whoever writes the
      // address also keeps the old list on screen until the new one is read (058). Changed
      // here first, the explorer cut to a skeleton before anything could hold it.
      if (onFolderChange) onFolderChange(next);
      else setCurrentFolderId(next);
    },
    [onFolderChange]
  );

  const pathTo = useCallback(
    (target: string | null) => {
      const path: TeamFolderNode[] = [];
      let cursor = target ? byDriveId.get(target) : undefined;
      let guard = 0;
      while (cursor && guard < 128) {
        path.unshift(cursor);
        cursor = cursor.parentFolderId ? byDriveId.get(cursor.parentFolderId) : undefined;
        guard += 1;
      }
      return path;
    },
    [byDriveId]
  );

  const value = useMemo<ExplorerContextValue>(
    () => ({
      teamId,
      nodes,
      loading,
      error,
      topLevelIds,
      currentFolderId,
      openFolder,
      childrenOf: parent =>
        childrenByParent.get(parent && byDriveId.has(parent) ? parent : null) ?? [],
      nodeOf: id => byDriveId.get(id) ?? null,
      pathTo,
      refresh: read,
      refreshStrict: () => read(true),
      selectedId,
      select,
      selectedIds,
      selectedRows,
      toggleSelected: (row: TeamMaterialRow) =>
        setSelectedRows(current => {
          const next = new Map(current);
          if (next.has(row.id)) next.delete(row.id);
          else next.set(row.id, row);
          return next;
        }),
      selectRows: (rows: readonly TeamMaterialRow[]) =>
        setSelectedRows(current => {
          const next = new Map(current);
          for (const row of rows) next.set(row.id, row);
          return next;
        }),
      replaceSelection: (rows: readonly TeamMaterialRow[]) =>
        setSelectedRows(new Map(rows.map(row => [row.id, row]))),
      clearSelection: () => setSelectedRows(new Map())
    }),
    [
      byDriveId,
      childrenByParent,
      currentFolderId,
      error,
      loading,
      nodes,
      openFolder,
      pathTo,
      read,
      selectedId,
      selectedIds,
      selectedRows,
      teamId,
      topLevelIds
    ]
  );

  return <ExplorerContext.Provider value={value}>{children}</ExplorerContext.Provider>;
}

export function ExplorerContextOverride({
  value,
  children
}: {
  value: ExplorerContextValue;
  children: ReactNode;
}) {
  return <ExplorerContext.Provider value={value}>{children}</ExplorerContext.Provider>;
}

export function useExplorer(): ExplorerContextValue {
  const value = useContext(ExplorerContext);
  if (!value) throw new Error('useExplorer must be used within an ExplorerProvider');
  return value;
}

/** The same, for a window that also works outside an explorer (a test, a preview). */
export function useExplorerOptional(): ExplorerContextValue | null {
  return useContext(ExplorerContext);
}
