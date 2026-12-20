/**
 * «Replace inserts» as the catalog manager sees it (088): where the action is offered, what
 * stands in its way, and the word a row shows while a video of it is made, reviewed or replaced.
 * The window itself is a lazy chunk; this is the small part the list needs.
 */

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { reinsertSupported } from '@video-compressor/shared';
import type { TeamPermissions } from '@video-compressor/shared';
import { useOptionalAgentStatus } from '../../../AgentContext';
import { isR2Space, type CatalogReinsertBlocker } from '../../../api/space-storage';
import type { CatalogRegistryRow } from '../../../api/team';
import type { TranslationKey } from '../../../i18n';
import { reinsertQueueOf, type ReinsertSnapshot } from './reinsertQueue';

/** What a row shows of a video's replacement; null when nothing is going on. */
export type ReinsertRowState = 'making' | 'review' | 'replacing' | null;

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
  replacing: 'catalogReinsertRowReplacing'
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
export function reinsertStateOf(snapshot: ReinsertSnapshot, videoId: string): ReinsertRowState {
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

export function useReinsertSnapshot(teamId: string): ReinsertSnapshot {
  const queue = reinsertQueueOf(teamId);
  return useSyncExternalStore(queue.subscribe, queue.snapshot);
}

export interface CatalogReinsertModel {
  /** The action exists in this space for this person on this computer. */
  available: boolean;
  /** This catalog can be offered the action (an R2 catalog of videos). */
  offers(row: CatalogRegistryRow): boolean;
  blockerOf(row: CatalogRegistryRow): CatalogReinsertBlocker | null;
  stateOf(row: CatalogRegistryRow): ReinsertRowState;
}

/**
 * The manager's side: offered in a space on Soty storage, to someone who may edit and run tools,
 * when this computer's Soty can make the version. The videos of the listed catalogs are read
 * once per set of videos, so each row knows its blocker and its state.
 */
export function useCatalogReinsert(
  teamId: string,
  rows: readonly CatalogRegistryRow[],
  permissions: TeamPermissions | null | undefined
): CatalogReinsertModel {
  const agent = useOptionalAgentStatus();
  const available =
    isR2Space(teamId) &&
    Boolean(permissions?.edit && permissions.process) &&
    reinsertSupported(agent?.toolContracts ?? null);
  const snapshot = useReinsertSnapshot(teamId);
  const videoIds = useMemo(
    () =>
      available
        ? [...new Set(rows.filter(isVideoCatalog).map(row => row.videoId))].sort().join(',')
        : '',
    [available, rows]
  );
  useEffect(() => {
    if (!videoIds) return;
    void reinsertQueueOf(teamId).refresh(videoIds.split(','));
  }, [teamId, videoIds]);
  // The manager closed or another space opened: the space's queue asks the server nothing more
  // until it is read again. A video being made goes on.
  useEffect(() => () => reinsertQueueOf(teamId).rest(), [teamId]);
  return {
    available,
    offers: row => available && isVideoCatalog(row),
    blockerOf: row => reinsertBlockerOf(snapshot, row),
    stateOf: row => (available ? reinsertStateOf(snapshot, row.videoId) : null)
  };
}
