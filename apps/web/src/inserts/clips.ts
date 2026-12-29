/**
 * The clips a job draws from, read from the folders that are on: every folder brings its share
 * of the job's clips, four folders at a time. The editor reads them as soon as there is a folder
 * (`useReading`); the new version of a finished video made without the editor
 * (`reinsertVersion`) reads them the same way, so both know the same clips by the same lengths.
 */

import type { FolderSights } from '@video-compressor/shared';
import { mapLimited } from '../lib/map-limited';
import type { ClipFacts } from '../studio/montage/types';
import { readGivenGroups } from './given';
import {
  clipBudgets,
  INSERTS_FOLDER_CLIP_LIMIT,
  INSERTS_JOB_CLIP_LIMIT,
  isClipRow,
  type GivenFrom
} from './job';
import { loadLibraryFolder, type LibraryClient } from './library';

export interface InsertClipsFound {
  clips: ClipFacts[];
  folders: { id: string; name: string }[];
  truncated: boolean;
  unreadable: number;
  /** The themes of the team's folders, which come with their clips; none among one's own. */
  given: ReadonlyMap<string, FolderSights>;
}

/**
 * Reads the clips of `groups` (`readFolders`). `onClip` is told after every file with how many
 * of how many were read. Throws `INSERTS_NO_CLIPS` when not one of them is a usable clip.
 */
export async function readInsertClips(input: {
  client: LibraryClient;
  teamId: string;
  groups: readonly { id: string; name: string; clips: number; from?: GivenFrom }[];
  signal: AbortSignal;
  onClip?(done: number, total: number): void;
}): Promise<InsertClipsFound> {
  const { client, teamId, groups, signal } = input;
  const budgets = clipBudgets(
    groups.map(group => group.clips),
    INSERTS_JOB_CLIP_LIMIT,
    INSERTS_FOLDER_CLIP_LIMIT
  );
  const total = budgets.reduce((sum, count) => sum + count, 0);
  let done = 0;
  const count = (clips: number) => {
    if (signal.aborted) return;
    done += clips;
    input.onClip?.(done, total);
  };
  const given = await readGivenGroups(
    teamId,
    groups.flatMap(({ id, name, from }, index) =>
      from ? [{ id, name, from, budget: budgets[index] }] : []
    ),
    signal
  );
  signal.throwIfAborted();
  for (const { clips } of given.values()) count(clips.length);
  const read = await mapLimited(
    groups,
    4,
    async (group, index) =>
      given.get(group.id) ??
      loadLibraryFolder({
        client,
        teamId,
        signal,
        folderId: group.id,
        folderName: group.name,
        accept: isClipRow,
        limit: budgets[index],
        onClip: () => count(1)
      })
  );
  // The same file given by the team and lying in a folder of one's own is one clip: the team's,
  // which was looked at already.
  const shared = new Set<string>();
  const found = read.flatMap((folder, index) =>
    folder.clips.filter(({ contentId }) => {
      if (!contentId) return true;
      if (shared.has(contentId)) return false;
      if (groups[index].from) shared.add(contentId);
      return true;
    })
  );
  if (found.length === 0) throw new Error('INSERTS_NO_CLIPS');
  return {
    clips: found,
    folders: groups.map(({ id, name }) => ({ id, name })),
    truncated: read.some(folder => folder.truncated),
    unreadable: read.reduce((sum, folder) => sum + folder.unreadable, 0),
    given: new Map([...given].map(([id, { sights }]) => [id, sights]))
  };
}
