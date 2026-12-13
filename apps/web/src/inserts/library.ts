/**
 * The clips of the folders a job draws from, read straight from the space.
 *
 * Nothing is downloaded here: a clip's length comes from its metadata over the space's own
 * streaming address (the browser reads a few kilobytes), and its note from the catalogue. The
 * files themselves are fetched once, by the local app, and only those an export uses.
 */

import { parseClipNote, type InsertClip } from '@video-compressor/shared';
import type { FolderPage, TeamMaterialRow } from '@video-compressor/shared';
import { INSERTS_FOLDER_CLIP_LIMIT, mapLimited } from './job';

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
  /** The streaming address of a file (Range-capable), for its length and the preview. */
  materialUrl: (teamId: string, materialId: string) => Promise<string>;
  /** The file's length, read from its metadata; null when it cannot be played. */
  mediaDuration: (url: string, signal?: AbortSignal) => Promise<number | null>;
}

export interface LibraryClip {
  clip: InsertClip;
  name: string;
  url: string;
}

export interface LibraryFolder {
  clips: LibraryClip[];
  /** More files than `limit` were there; only the first were read. */
  truncated: boolean;
  /** Files that could not be played, so were left out. */
  unreadable: number;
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
  const limit = input.limit ?? INSERTS_FOLDER_CLIP_LIMIT;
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
      if (rows.length >= limit) {
        truncated = true;
        break;
      }
      rows.push(row);
    }
    after = page.next;
  } while (after && !truncated);

  let unreadable = 0;
  const read = await mapLimited(rows, 4, async row => {
    input.signal?.throwIfAborted();
    try {
      const url = await input.client.materialUrl(input.teamId, row.id);
      const [durationMs, note] = await Promise.all([
        input.client.mediaDuration(url, input.signal),
        input.client
          .getMaterialNote(input.teamId, row.id, { signal: input.signal })
          .catch(() => null)
      ]);
      if (!durationMs || durationMs < 200) {
        unreadable += 1;
        return null;
      }
      const hints = parseClipNote(note);
      const clip: InsertClip = {
        key: row.id,
        folder: input.folderName,
        durationMs: Math.round(durationMs),
        ...(hints ? { hints } : {})
      };
      return { clip, name: row.name, url } satisfies LibraryClip;
    } catch (caught) {
      if (input.signal?.aborted) throw caught;
      unreadable += 1;
      return null;
    } finally {
      input.onClip?.();
    }
  });
  return {
    clips: read.filter((entry): entry is LibraryClip => entry !== null),
    truncated,
    unreadable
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
