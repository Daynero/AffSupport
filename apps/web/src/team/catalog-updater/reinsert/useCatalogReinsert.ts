/**
 * «Replace inserts» as the catalog manager sees it (088): where the action is offered, what
 * stands in its way, and the word a row shows while a video of it is made, reviewed or replaced.
 * The window itself is a lazy chunk; this is the small part the list needs.
 *
 * The same for «Swap video» (specs/088-reinsert/video-swap.md), where a catalog is shown another
 * finished video of the space: it needs no app on this computer, so it is offered apart.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { reinsertSupported } from '@video-compressor/shared';
import type { TeamPermissions } from '@video-compressor/shared';
import { useOptionalAgentStatus } from '../../../AgentContext';
import { isR2Space, type CatalogReinsertBlocker } from '../../../api/space-storage';
import type { CatalogRegistryRow } from '../../../api/team';
import type { TranslationKey } from '../../../i18n';
import type { CatalogReinsertTarget } from './CatalogReinsertWindow';
import type { ReinsertSnapshot, ReinsertUndoAnswer } from './reinsertQueue';

/**
 * The queue is not part of the page a space opens with: the manager is, and the queue's code —
 * the runs, the server's reads, what this device remembers — is wanted only once the manager
 * has catalogs of videos to ask about. It comes in its own piece then; until it has, a row says
 * nothing of a new version, exactly as before the server's first answer.
 */
type QueueModule = typeof import('./reinsertQueue');
let queueModule: QueueModule | null = null;
let queueLoading: Promise<QueueModule> | null = null;
const loadQueue = (): Promise<QueueModule> =>
  (queueLoading ??= import('./reinsertQueue').then(
    loaded => (queueModule = loaded),
    error => {
      // A piece that did not arrive is asked for again by the next reader.
      queueLoading = null;
      throw error;
    }
  ));

const NOTHING_KNOWN: ReinsertSnapshot = {
  jobs: new Map(),
  videos: new Map(),
  deciding: new Set(),
  blocked: new Map(),
  decisionErrors: new Map(),
  swaps: new Map(),
  swapKnown: false
};
const nothingKnown = () => NOTHING_KNOWN;
const neverChanges = () => () => undefined;

/** Where a video's new version stands; null when nothing is going on. */
export type ReinsertVideoState = 'making' | 'review' | 'replacing' | null;
/** What a row shows: that, or `swapping` — its catalog is being shown another video. */
export type ReinsertRowState = ReinsertVideoState | 'swapping';
/** The video a catalog showed before its last swap, while that file is still there. */
export interface CatalogPreviousVideo {
  materialId: string;
  name: string;
  replacedAt: string;
}

export const REINSERT_BLOCKER_WORDS: Record<CatalogReinsertBlocker, TranslationKey> = {
  creating: 'catalogReinsertBlockedCreating',
  restitch: 'catalogReinsertBlockedRestitch',
  updating: 'catalogReinsertBlockedUpdating',
  publication: 'catalogReinsertBlockedPublication',
  several_creatives: 'catalogReinsertBlockedSeveralCreatives',
  renaming: 'catalogReinsertBlockedRenaming'
};

export const REINSERT_ROW_WORDS: Record<Exclude<ReinsertRowState, null>, TranslationKey> = {
  making: 'catalogReinsertRowMaking',
  review: 'catalogReinsertRowReview',
  replacing: 'catalogReinsertRowReplacing',
  swapping: 'catalogVideoSwapRowReplacing'
};

/** A catalog of videos, not of pictures. */
export const isVideoCatalog = (row: CatalogRegistryRow) => row.profile?.creativeKind !== 'image';

/** The videos of these catalogs, once each: two catalogs of one video are one line. */
export function reinsertTargetsOf(
  rows: readonly CatalogRegistryRow[],
  offers: (row: CatalogRegistryRow) => boolean
): { videoId: string; videoName: string; catalogId: string }[] {
  const targets: { videoId: string; videoName: string; catalogId: string }[] = [];
  for (const row of rows)
    if (offers(row) && !targets.some(target => target.videoId === row.videoId))
      targets.push({ videoId: row.videoId, videoName: row.videoName, catalogId: row.catalogId });
  return targets;
}

/** The state of one video, from the queue and from what the server last said. */
export function reinsertStateOf(snapshot: ReinsertSnapshot, videoId: string): ReinsertVideoState {
  const job = snapshot.jobs.get(videoId);
  if (job && job.phase !== 'failed') return 'making';
  if (snapshot.deciding.has(videoId)) return 'replacing';
  const candidate = snapshot.videos.get(videoId)?.candidate;
  if (candidate?.state === 'making') return 'making';
  if (candidate?.state === 'ready') return 'review';
  if (candidate?.state === 'accepted') return 'replacing';
  return null;
}

/** Why this catalog cannot take a new version now; the video's own reason first. */
export function reinsertBlockerOf(
  snapshot: ReinsertSnapshot,
  row: Pick<CatalogRegistryRow, 'catalogId' | 'videoId'>
): CatalogReinsertBlocker | null {
  const video = snapshot.videos.get(row.videoId);
  if (!video) return null;
  return (
    video.blocker ??
    video.catalogs.find(catalog => catalog.catalogId === row.catalogId)?.blocker ??
    null
  );
}

type RowOfCatalog = Pick<CatalogRegistryRow, 'catalogId' | 'videoId'>;

/** The catalog's last swap, as the server says it under the video the row shows. */
const swapOf = (snapshot: ReinsertSnapshot, row: RowOfCatalog) =>
  snapshot.videos.get(row.videoId)?.catalogs.find(catalog => catalog.catalogId === row.catalogId)
    ?.swap ?? null;

/**
 * This catalog is being shown another video: sent from this page (the row still names the old
 * video until the list is read again), or said by the server under the new one.
 */
export function videoSwapUnderWay(snapshot: ReinsertSnapshot, row: RowOfCatalog): boolean {
  const phase = snapshot.swaps.get(row.catalogId)?.phase;
  return (
    phase === 'sending' || phase === 'replacing' || swapOf(snapshot, row)?.state === 'accepted'
  );
}

/** The video to go back to: the one the catalog's last swap took it from, if it is still there. */
export function previousVideoOf(
  snapshot: ReinsertSnapshot,
  row: RowOfCatalog
): CatalogPreviousVideo | null {
  const swap = swapOf(snapshot, row);
  return swap?.fromMaterialId && swap.fromName !== null
    ? { materialId: swap.fromMaterialId, name: swap.fromName, replacedAt: swap.acceptedAt }
    : null;
}

/** The last replacement of a video's inserts, for the catalog's history. */
export interface CatalogInsertsChange {
  at: string;
  /** Taken back already, or — while the old version waits in the trash — can be. */
  undone: boolean;
}

/** The replacement a history line is about: one that can be taken back, or that was. */
export function insertsChangeOf(
  snapshot: ReinsertSnapshot,
  row: RowOfCatalog
): CatalogInsertsChange | null {
  const video = snapshot.videos.get(row.videoId);
  if (video?.undo) return { at: video.undo.acceptedAt, undone: false };
  const candidate = video?.candidate;
  return candidate?.undone ? { at: candidate.createdAt, undone: true } : null;
}

/**
 * The swap under way of this catalog as a target of the window, which then opens on it: what
 * this page sent, or what the server says once the page was loaded again.
 */
export function videoSwapTargetOf(
  snapshot: ReinsertSnapshot,
  row: Pick<CatalogRegistryRow, 'catalogId' | 'videoId' | 'videoName'>
): CatalogReinsertTarget | null {
  const job = snapshot.swaps.get(row.catalogId);
  if (job?.phase === 'sending' || job?.phase === 'replacing')
    return {
      videoId: job.videoId,
      videoName: job.videoName,
      catalogId: job.catalogId,
      replacement: job.replacement
    };
  const swap = swapOf(snapshot, row);
  return swap?.state === 'accepted' && swap.fromMaterialId && swap.fromName !== null
    ? {
        videoId: swap.fromMaterialId,
        videoName: swap.fromName,
        catalogId: row.catalogId,
        replacement: { materialId: row.videoId, name: row.videoName }
      }
    : null;
}

/**
 * What the space's queue knows, for the manager. With `wanted` false the queue's code is not
 * asked for: a manager with nothing to ask the queue about (no rights, no catalog of a video)
 * costs nothing.
 */
function useLazyReinsertSnapshot(teamId: string, wanted: boolean): ReinsertSnapshot {
  const [loaded, setLoaded] = useState(queueModule);
  useEffect(() => {
    if (loaded || !wanted) return;
    let live = true;
    void loadQueue().then(
      module => live && setLoaded(module),
      () => undefined
    );
    return () => {
      live = false;
    };
  }, [loaded, wanted]);
  const queue = loaded?.reinsertQueueOf(teamId) ?? null;
  return useSyncExternalStore(
    queue ? queue.subscribe : neverChanges,
    queue ? queue.snapshot : nothingKnown
  );
}

export interface CatalogReinsertModel {
  /** The action exists in this space for this person on this computer. */
  available: boolean;
  /**
   * «Swap video» exists in this space for this person: Soty storage, the same two rights, and a
   * server that can do it. No app on this computer is needed.
   */
  swapAvailable: boolean;
  /** This catalog can be offered the action (an R2 catalog of videos). */
  offers(row: CatalogRegistryRow): boolean;
  /** This catalog can be offered «Swap video» (an R2 catalog of videos). */
  swapOffers(row: CatalogRegistryRow): boolean;
  /** The same blocker holds both actions. */
  blockerOf(row: CatalogRegistryRow): CatalogReinsertBlocker | null;
  stateOf(row: CatalogRegistryRow): ReinsertRowState;
  previousVideoOf(row: CatalogRegistryRow): CatalogPreviousVideo | null;
  insertsChangeOf(row: CatalogRegistryRow): CatalogInsertsChange | null;
  /** «Back as it was» of the video's inserts; `previousName` as `ReinsertQueue.undo` says. */
  undoInserts(row: CatalogRegistryRow, previousName: string): Promise<ReinsertUndoAnswer>;
  /** The swap under way of this catalog, for the window to open on; null when there is none. */
  swapTargetOf(row: CatalogRegistryRow): CatalogReinsertTarget | null;
}

/**
 * The manager's side: offered in a space on Soty storage, to someone who may edit and run tools,
 * when this computer's Soty can make the version. The videos of the listed catalogs are read
 * once per set of videos, so each row knows its blocker and its state — with or without the app:
 * a swap needs none, and its state is the server's.
 */
export function useCatalogReinsert(
  teamId: string,
  rows: readonly CatalogRegistryRow[],
  permissions: TeamPermissions | null | undefined
): CatalogReinsertModel {
  const agent = useOptionalAgentStatus();
  const allowed = isR2Space(teamId) && Boolean(permissions?.edit && permissions.process);
  const available = allowed && reinsertSupported(agent?.toolContracts ?? null);
  const videoIds = useMemo(
    () =>
      allowed
        ? [...new Set(rows.filter(isVideoCatalog).map(row => row.videoId))].sort().join(',')
        : '',
    [allowed, rows]
  );
  const snapshot = useLazyReinsertSnapshot(teamId, Boolean(videoIds));
  const swapAvailable = allowed && snapshot.swapKnown;
  useEffect(() => {
    if (!videoIds) return;
    let live = true;
    void loadQueue().then(
      module => live && void module.reinsertQueueOf(teamId).refresh(videoIds.split(',')),
      () => undefined
    );
    return () => {
      live = false;
    };
  }, [teamId, videoIds]);
  /*
   * The list learned that a catalog was written while its row still says «replacing» or waits:
   * the server is asked at once, not at the poll's next turn, which may be half a minute off.
   */
  const written = useRef(new Map<string, string>());
  useEffect(() => {
    if (!allowed) return;
    const stale = new Set<string>();
    for (const row of rows) {
      const stamp = `${row.lastUpdatedAt ?? ''}|${row.updatePending}`;
      const before = written.current.get(row.catalogId);
      written.current.set(row.catalogId, stamp);
      if (before === undefined || before === stamp || !isVideoCatalog(row)) continue;
      if (
        !videoSwapUnderWay(snapshot, row) &&
        reinsertStateOf(snapshot, row.videoId) !== 'replacing' &&
        !reinsertBlockerOf(snapshot, row)
      )
        continue;
      stale.add(row.videoId);
      const swap = snapshot.swaps.get(row.catalogId);
      if (swap) stale.add(swap.videoId).add(swap.replacement.materialId);
    }
    if (stale.size) void queueModule?.reinsertQueueOf(teamId).refresh([...stale]);
  }, [allowed, rows, snapshot, teamId]);
  // The manager closed or another space opened: the space's queue asks the server nothing more
  // until it is read again. A video being made goes on.
  useEffect(() => () => queueModule?.reinsertQueueOf(teamId).rest(), [teamId]);
  return {
    available,
    swapAvailable,
    offers: row => available && isVideoCatalog(row),
    swapOffers: row => swapAvailable && isVideoCatalog(row),
    blockerOf: row => reinsertBlockerOf(snapshot, row),
    // The catalog leaves its video: that is said before anything of the video's own version.
    stateOf: row =>
      allowed && videoSwapUnderWay(snapshot, row)
        ? 'swapping'
        : available
          ? reinsertStateOf(snapshot, row.videoId)
          : null,
    previousVideoOf: row => previousVideoOf(snapshot, row),
    insertsChangeOf: row => insertsChangeOf(snapshot, row),
    undoInserts: async (row, previousName) =>
      (await loadQueue()).reinsertQueueOf(teamId).undo(row.videoId, previousName),
    swapTargetOf: row => videoSwapTargetOf(snapshot, row)
  };
}
