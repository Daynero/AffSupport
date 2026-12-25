/**
 * The clips a job draws from, read from the folders that are on: every folder brings its share
 * of the job's clips, four folders at a time. The editor reads them as soon as there is a folder
 * (`useReading`); the new version of a finished video made without the editor
 * (`reinsertVersion`) reads them the same way, so both know the same clips by the same lengths.
 */

import { mapLimited } from '../lib/map-limited';
import type { ClipFacts } from '../studio/montage/types';
import { clipBudgets, INSERTS_FOLDER_CLIP_LIMIT, INSERTS_JOB_CLIP_LIMIT, isClipRow } from './job';
import { loadLibraryFolder, type LibraryClient } from './library';

export interface InsertClipsFound {
  clips: ClipFacts[];
  folders: { id: string; name: string }[];
  truncated: boolean;
  unreadable: number;
}

/**
 * Reads the clips of `groups` (`readFolders`). `onClip` is told after every file with how many
 * of how many were read. Throws `INSERTS_NO_CLIPS` when not one of them is a usable clip.
 */
export async function readInsertClips(input: {
  client: LibraryClient;
  teamId: string;
  groups: readonly { id: string; name: string; clips: number }[];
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
  const read = await mapLimited(groups, 4, (group, index) =>
    loadLibraryFolder({
      client,
      teamId,
      signal,
      folderId: group.id,
      folderName: group.name,
      accept: isClipRow,
      limit: budgets[index],
      onClip: () => {
        if (signal.aborted) return;
        done += 1;
        input.onClip?.(done, total);
      }
    })
  );
  const found = read.flatMap(folder => folder.clips);
  if (found.length === 0) throw new Error('INSERTS_NO_CLIPS');
  return {
    clips: found,
    folders: groups.map(({ id, name }) => ({ id, name })),
    truncated: read.some(folder => folder.truncated),
    unreadable: read.reduce((sum, folder) => sum + folder.unreadable, 0)
  };
}
