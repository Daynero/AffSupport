/**
 * Where a tail video's bytes live on this computer, and how the two caches stay small (086).
 *
 * Two caches share one root: the blocks the reader pulled from a video of a space or of Soty's
 * pool, and the videos already fitted to a body's shape. Both are only a way to not do the same
 * work twice, so both have a size limit and both are trimmed least-recently-used: a copy that
 * goes missing costs one more read, never a failed video.
 */

import { readdir, rm, stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import { applicationSupportRoot } from './support-dir.js';

export const TAIL_VIDEOS_DIR = 'TailVideos';
/** Blocks of source videos, per content id. */
export const TAIL_BLOCKS_LIMIT_BYTES = 3 * 1024 ** 3;
/** Videos fitted to a body's shape. */
export const TAIL_FITTED_LIMIT_BYTES = 4 * 1024 ** 3;
/** A half-written file nobody has touched in this long belongs to a run that is gone. */
const STALE_PARTIAL_MS = 60 * 60_000;

export function tailVideosRoot(): string {
  return path.join(applicationSupportRoot(), TAIL_VIDEOS_DIR);
}

interface Held {
  file: string;
  bytes: number;
  usedAt: number;
}

async function holdings(root: string): Promise<Held[]> {
  const found: Held[] = [];
  const walk = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const facts = await stat(full).catch(() => null);
      if (!facts) continue;
      // A file is as recently used as it was read or written, whichever the file system keeps.
      found.push({ file: full, bytes: facts.size, usedAt: Math.max(facts.atimeMs, facts.mtimeMs) });
    }
  };
  await walk(root);
  return found;
}

/** Marks a file as used now, so a read keeps it ahead of the trimming. */
export async function touchUsed(file: string, now = Date.now()): Promise<void> {
  const when = new Date(now);
  await utimes(file, when, when).catch(() => undefined);
}

/** How many bytes the files under `root` hold. */
export async function bytesHeld(root: string): Promise<number> {
  return (await holdings(root)).reduce((sum, held) => sum + held.bytes, 0);
}

/**
 * Removes the least recently used files under `root` until what is left fits `limitBytes`.
 *
 * `keep` is what a run is using right now. Half-written files (`.part` names) are not counted
 * as holdings until they are old enough to be somebody's leftovers.
 */
export async function trimToLimit(
  root: string,
  limitBytes: number,
  keep: ReadonlySet<string> = new Set(),
  now = Date.now()
): Promise<{ removed: number; remainingBytes: number }> {
  const all = await holdings(root);
  let total = 0;
  const candidates: Held[] = [];
  for (const held of all) {
    if (held.file.endsWith('.part')) {
      if (now - held.usedAt > STALE_PARTIAL_MS)
        await rm(held.file, { force: true }).catch(() => undefined);
      continue;
    }
    total += held.bytes;
    candidates.push(held);
  }
  candidates.sort((left, right) => left.usedAt - right.usedAt);
  let removed = 0;
  for (const held of candidates) {
    if (total <= limitBytes) break;
    if (keep.has(held.file)) continue;
    await rm(held.file, { force: true }).catch(() => undefined);
    total -= held.bytes;
    removed += 1;
  }
  return { removed, remainingBytes: total };
}
