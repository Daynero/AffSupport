/**
 * The clips of the folders a job draws from, read straight from the space.
 *
 * Nothing is downloaded here. One call (`clipFacts`) gives the length, frame size and note of
 * every file read; only a file the server has no length for is measured the old way, by the
 * browser over the space's own streaming address (a few kilobytes), and a server without the
 * call is read that way throughout. The files themselves are fetched once, by the local app,
 * and only those an export uses.
 */

import { INSERTS_MAX_FOLDERS, parseClipNote } from '@video-compressor/shared';
import type { FolderPage, TeamMaterialRow } from '@video-compressor/shared';
import type { SpaceClipFacts } from '../api/space-storage';
import type { ClipFacts } from '../studio/montage/types';
import { clipBudgets, INSERTS_FOLDER_CLIP_LIMIT, mapLimited } from './job';

export interface LibraryClient {
  listFolderPage: (
    teamId: string,
    input: {
      parentFolderId: string | null;
      after?: FolderPage['next'];
      limit?: number;
      signal?: AbortSignal;
    }
  ) => Promise<FolderPage>;
  getMaterialNote: (
    teamId: string,
    materialId: string,
    options?: { signal?: AbortSignal }
  ) => Promise<string | null>;
  /** The streaming address of a file (Range-capable), for its length when the server has none. */
  materialUrl: (teamId: string, materialId: string) => Promise<string>;
  /** The file's length, read from its metadata; null when it cannot be played. */
  mediaDuration: (url: string, signal?: AbortSignal) => Promise<number | null>;
  /**
   * Length, frame size and note of many files in one call; null when the server cannot (an
   * older one), after which every file is read the old way.
   */
  clipFacts?: (
    teamId: string,
    materialIds: readonly string[],
    signal?: AbortSignal
  ) => Promise<SpaceClipFacts[] | null>;
}

export interface LibraryFolder {
  clips: ClipFacts[];
  /** More files than `limit` were there; only the first were read. */
  truncated: boolean;
  /** Files that could not be played, so were left out. */
  unreadable: number;
}

/** A clip shorter than this is not a clip (a broken or empty file). */
const MIN_CLIP_MS = 200;

interface ListedRow {
  row: TeamMaterialRow;
  folder: string;
}

/** The accepted rows of one folder, page after page, up to `limit`. */
async function listFolderRows(input: {
  client: LibraryClient;
  teamId: string;
  folderId: string;
  accept: (row: TeamMaterialRow) => boolean;
  limit: number;
  signal?: AbortSignal;
}): Promise<{ rows: TeamMaterialRow[]; truncated: boolean }> {
  const rows: TeamMaterialRow[] = [];
  let after: FolderPage['next'] = null;
  let truncated = false;
  do {
    const page = await input.client.listFolderPage(input.teamId, {
      parentFolderId: input.folderId,
      after,
      limit: 100,
      signal: input.signal
    });
    for (const row of page.rows) {
      if (!input.accept(row)) continue;
      if (rows.length >= input.limit) {
        truncated = true;
        break;
      }
      rows.push(row);
    }
    after = page.next;
  } while (after && !truncated);
  return { rows, truncated };
}

/** A file that gave no length is asked once more this long after. */
const MEASURE_AGAIN_MS = 800;

/**
 * A file's length as the browser reads it. One refusal may be a busy network or a server that
 * is starting, so only a second one says that the file cannot be played.
 */
async function measureRow(
  { client, teamId, signal }: { client: LibraryClient; teamId: string; signal?: AbortSignal },
  id: string
): Promise<number | null> {
  const measure = async () => client.mediaDuration(await client.materialUrl(teamId, id), signal);
  const first = await measure().catch(() => null);
  if (first) return first;
  signal?.throwIfAborted();
  await new Promise(resolve => setTimeout(resolve, MEASURE_AGAIN_MS));
  signal?.throwIfAborted();
  return measure();
}

/**
 * The facts of the listed rows: one call for all of them, then the old reading (the browser,
 * four at a time) for those it gave no length. `onClip` is told once per row.
 */
async function readClips(input: {
  client: LibraryClient;
  teamId: string;
  listed: readonly ListedRow[];
  signal?: AbortSignal;
  onClip?: () => void;
}): Promise<{ clips: ClipFacts[]; unreadable: number }> {
  const { client, teamId, signal } = input;
  let unreadable = 0;
  // Null: no call, or a server without it. Then every file is read the old way.
  const answer =
    input.listed.length && client.clipFacts
      ? await client.clipFacts(
          teamId,
          input.listed.map(entry => entry.row.id),
          signal
        )
      : null;
  const known = answer ? new Map(answer.map(facts => [facts.id, facts])) : null;

  const read = await mapLimited(input.listed, 4, async ({ row, folder }) => {
    signal?.throwIfAborted();
    try {
      const facts = known?.get(row.id);
      // The server answered but this file is not in it: it was removed since the folder was read.
      if (known && !facts) {
        unreadable += 1;
        return null;
      }
      let durationMs = facts?.durationMs ?? null;
      let note = facts?.note ?? null;
      if (!durationMs) {
        const [measured, noted] = await Promise.all([
          measureRow(input, row.id),
          facts
            ? Promise.resolve(note)
            : client.getMaterialNote(teamId, row.id, { signal }).catch(() => null)
        ]);
        durationMs = measured;
        note = noted;
      }
      if (!durationMs || durationMs < MIN_CLIP_MS) {
        unreadable += 1;
        return null;
      }
      const hints = parseClipNote(note);
      return {
        key: row.id,
        contentId: facts?.contentId ?? null,
        name: facts?.name ?? row.name,
        folder,
        durationMs: Math.round(durationMs),
        width: facts?.width ?? null,
        height: facts?.height ?? null,
        ...(hints ? { hints } : {})
      } satisfies ClipFacts;
    } catch (caught) {
      if (signal?.aborted) throw caught;
      unreadable += 1;
      return null;
    } finally {
      input.onClip?.();
    }
  });
  return { clips: read.filter((entry): entry is ClipFacts => entry !== null), unreadable };
}

/** Reads one folder: its usable files with their lengths and notes. */
export async function loadLibraryFolder(input: {
  client: LibraryClient;
  teamId: string;
  folderId: string;
  /** The name the plan and the clips share (see `distinctFolderNames`). */
  folderName: string;
  accept: (row: TeamMaterialRow) => boolean;
  limit?: number;
  signal?: AbortSignal;
  onClip?: () => void;
}): Promise<LibraryFolder> {
  const { rows, truncated } = await listFolderRows({
    ...input,
    limit: input.limit ?? INSERTS_FOLDER_CLIP_LIMIT
  });
  const read = await readClips({
    ...input,
    listed: rows.map(row => ({ row, folder: input.folderName }))
  });
  return { clips: read.clips, truncated, unreadable: read.unreadable };
}

/** A folder under a picked one that holds clips itself: one group the AI can name. */
export interface LibraryGroup {
  id: string;
  /** From the picked folder down: ["Природа", "Гори"]. */
  path: string[];
  /** Its own clips, not counting subfolders'. */
  clips: number;
}

/** How deep under a picked folder the search goes, and how many folders it opens. */
export const INSERTS_SCAN_DEPTH = 8;
export const INSERTS_SCAN_FOLDERS = 300;

/** `capped`: a limit (depth, folders opened, `maxGroups`) cut the search short. */
export interface LibraryScan {
  groups: LibraryGroup[];
  capped: boolean;
}

/**
 * Walks a picked folder and every folder under it, level by level, and returns each folder
 * that holds clips of its own, the picked one included, in path order. Empty folders are
 * passed over.
 */
export async function scanLibraryTree(input: {
  client: LibraryClient;
  teamId: string;
  root: { id: string; name: string };
  accept: (row: TeamMaterialRow) => boolean;
  maxGroups?: number;
  signal?: AbortSignal;
  onProgress?: (groups: number, clips: number) => void;
}): Promise<LibraryScan> {
  const maxGroups = input.maxGroups ?? INSERTS_MAX_FOLDERS;
  const groups: LibraryGroup[] = [];
  const seen = new Set([input.root.id]);
  let level = [{ id: input.root.id, path: [input.root.name] }];
  let clips = 0;
  let capped = false;
  for (let depth = 0; level.length; depth += 1) {
    const next: typeof level = [];
    await mapLimited(level, 4, async folder => {
      if (groups.length >= maxGroups) return void (capped = true);
      let count = 0;
      let after: FolderPage['next'] = null;
      do {
        input.signal?.throwIfAborted();
        const page = await input.client.listFolderPage(input.teamId, {
          parentFolderId: folder.id,
          after,
          limit: 100,
          signal: input.signal
        });
        for (const row of page.rows) {
          if (row.kind === 'folder') {
            const id = row.driveFileId || row.id;
            if (seen.has(id)) continue;
            if (depth + 1 >= INSERTS_SCAN_DEPTH || seen.size >= INSERTS_SCAN_FOLDERS) capped = true;
            else next.push({ id, path: [...folder.path, row.name] });
            seen.add(id);
          } else if (input.accept(row)) count += 1;
        }
        after = page.next;
      } while (after);
      if (!count) return;
      if (groups.length >= maxGroups) return void (capped = true);
      groups.push({ ...folder, clips: count });
      clips += count;
      input.onProgress?.(groups.length, clips);
    });
    level = next;
  }
  groups.sort((a, b) =>
    a.path.join(' / ').localeCompare(b.path.join(' / '), undefined, { numeric: true })
  );
  return { groups, capped };
}

/**
 * Every clip under a picked folder, as one pool under `folderName` (the hooks, the music):
 * the folder and its subfolders, at most `limit` clips shared out between them.
 */
export async function loadLibraryTree(
  input: Omit<Parameters<typeof loadLibraryFolder>[0], 'folderId'> & {
    root: { id: string; name: string };
    limit: number;
  }
): Promise<LibraryFolder> {
  const { groups } = await scanLibraryTree(input);
  const budgets = clipBudgets(
    groups.map(group => group.clips),
    input.limit,
    input.limit
  );
  // The folders are listed first and every file's facts asked for together: one call for the
  // pool, not one per folder.
  const listed = await mapLimited(groups, 2, (group, index) =>
    listFolderRows({ ...input, folderId: group.id, limit: budgets[index] })
  );
  const read = await readClips({
    ...input,
    listed: listed.flatMap(folder => folder.rows.map(row => ({ row, folder: input.folderName })))
  });
  return {
    clips: read.clips,
    truncated: listed.some(folder => folder.truncated),
    unreadable: read.unreadable
  };
}

/** The browser's way of reading a video's length and frame: a media element, metadata only. */
export function browserVideoFacts(
  url: string,
  signal?: AbortSignal,
  timeoutMs = 20_000
): Promise<{ durationMs: number; width: number; height: number } | null> {
  return new Promise(resolve => {
    const media = document.createElement('video');
    let settled = false;
    const finish = (value: { durationMs: number; width: number; height: number } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      media.removeAttribute('src');
      media.load();
      resolve(value);
    };
    const abort = () => finish(null);
    const timer = setTimeout(() => finish(null), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    media.preload = 'metadata';
    media.muted = true;
    media.onloadedmetadata = () =>
      finish(
        Number.isFinite(media.duration) && media.duration > 0
          ? {
              durationMs: media.duration * 1000,
              width: media.videoWidth,
              height: media.videoHeight
            }
          : null
      );
    media.onerror = () => finish(null);
    media.src = url;
  });
}

/** The length alone, as the clips are read. */
export const browserMediaDuration = (url: string, signal?: AbortSignal) =>
  browserVideoFacts(url, signal).then(facts => facts && facts.durationMs);
