/**
 * What a person's videos begin and end with in a space, by levels (102): read once for the settings,
 * the launch and the catalog windows, so a change in one is what the others say.
 */

import { isR2Space } from '../../api/space-storage';
import { TeamApiError } from '../../api/team';
import {
  readRestitchPools,
  type RestitchLevel,
  type RestitchPoolGroup,
  type RestitchPools,
  type RestitchPoolSlot
} from '../../api/team-restitch-pools';
import { createSpaceStore } from '../inserts/spaceStore';

export const restitchPoolsStore = createSpaceStore(async (teamId: string) => {
  try {
    return await readRestitchPools(teamId);
  } catch (error) {
    // Only a lost answer is worth asking for again; a server that refuses has no levels to show.
    if (error instanceof TeamApiError && error.retryable) throw error;
    return null;
  }
});

/** undefined until it is known; null where there are no levels (an old server, a Drive space). */
export const useRestitchPools = (teamId: string | null) =>
  restitchPoolsStore.use(teamId && isR2Space(teamId) ? teamId : null);

/** Whether the space has levels, asked once more; false when that cannot be told. */
export async function hasRestitchLevels(teamId: string): Promise<boolean> {
  if (!isR2Space(teamId)) return false;
  await restitchPoolsStore.refresh(teamId);
  return Boolean(restitchPoolsStore.peek(teamId));
}

/** The level a person's own files are on: the owner's own are the space's. */
export const ownLevel = (pools: RestitchPools): RestitchLevel => (pools.owner ? 'space' : 'mine');

export interface GroupCount {
  all: number;
  /** Not switched off by the reader. */
  on: number;
  taken: number;
}
export const countOf = (group: RestitchPoolGroup, video: boolean): GroupCount =>
  video
    ? { all: group.videos, on: group.videos - group.videosOff, taken: group.takenVideos }
    : { all: group.images, on: group.images - group.imagesOff, taken: group.takenImages };

export interface RestitchTaken {
  total: number;
  levels: { level: RestitchLevel; count: number }[];
  /** There are shared files, and the reader has switched every one of them off. */
  allOff: boolean;
}
export function takenOf(
  pools: RestitchPools,
  slot: RestitchPoolSlot,
  video: boolean
): RestitchTaken {
  const own = ownLevel(pools);
  const counts = slot.groups.map(group => ({ level: group.level, ...countOf(group, video) }));
  const shared = counts.filter(group => group.level !== own && group.all > 0);
  return {
    total: counts.reduce((sum, group) => sum + group.taken, 0),
    levels: counts.flatMap(({ level, taken }) => (taken > 0 ? [{ level, count: taken }] : [])),
    allOff: shared.length > 0 && shared.every(group => group.on <= 0)
  };
}
