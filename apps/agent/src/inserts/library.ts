/**
 * The clip folders on disk, and the journal of what has been used from them.
 *
 * A folder's name is its theme: `гроші/`, `ліки/`, `лабораторія/`. Clips are any videos
 * inside, one level of sub-folders deep. A clip's key is `<folder>/<relative path>`, so the
 * journal survives the folder root moving to another disk.
 */

import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  mergeClipHints,
  parseClipNote,
  type InsertClip,
  type InsertClipUse,
  type InsertFolder
} from '@video-compressor/shared';
import { probeDuration } from '../ffmpeg/tools.js';
import { applicationSupportRoot } from '../files/support-dir.js';
import { isSupportedVideoPath } from '../queue/queue.js';

export const INSERTS_MAX_CLIPS_PER_FOLDER = 500;
/** The journal keeps the most recent uses; older ones stop mattering for "not seen yet". */
export const INSERTS_JOURNAL_LIMIT = 5_000;

export interface ScannedClip extends InsertClip {
  absolutePath: string;
}

export interface ScannedLibrary {
  folders: InsertFolder[];
  clips: ScannedClip[];
  /** Files that would not open; listed so the buyer can see why a folder looks short. */
  unreadable: string[];
}

/** What a music folder may hold besides videos (a video's own sound is used then). */
export const INSERT_MUSIC_EXTENSIONS = new Set([
  '.mp3',
  '.m4a',
  '.aac',
  '.wav',
  '.ogg',
  '.opus',
  '.flac'
]);

const isMusicPath = (name: string) =>
  INSERT_MUSIC_EXTENSIONS.has(path.extname(name).toLowerCase()) || isSupportedVideoPath(name);

async function videosIn(
  directory: string,
  depth = 1,
  accept: (name: string) => boolean = isSupportedVideoPath
): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory() && depth > 0) found.push(...(await videosIn(full, depth - 1, accept)));
    else if (entry.isFile() && accept(entry.name)) found.push(full);
  }
  return found;
}

export interface ScanOptions {
  /**
   * Notes the buyer attached in SOTY, by absolute path of a folder or a clip. A note on a
   * folder describes it to the AI and gives hints to every clip in it; a note on a clip
   * gives that clip's hints ("після 6 сек", "найкращий хук", "можна кілька разів").
   */
  notes?: Readonly<Record<string, string>>;
  /** `music`: a background-music folder, so audio files count too. */
  kind?: 'clips' | 'music';
}

async function sidecar(file: string): Promise<string | undefined> {
  try {
    return (await readFile(file, 'utf8')).slice(0, 4000);
  } catch {
    return undefined;
  }
}

/**
 * Durations already probed, by path, size and modification time: rescanning a folder of
 * a few hundred clips costs one stat each instead of one ffprobe each. This is the "index"
 * of the library; a changed or new clip is probed again on the next scan.
 */
interface DurationCacheEntry {
  size: number;
  mtimeMs: number;
  durationMs: number;
}
type DurationCache = Record<string, DurationCacheEntry>;

export function insertsLibraryCachePath(root = applicationSupportRoot()): string {
  return path.join(root, 'inserts', 'durations.json');
}

async function readDurationCache(file: string): Promise<DurationCache> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return {};
    const cache: DurationCache = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = value as Partial<DurationCacheEntry> | null;
      if (
        typeof entry?.size === 'number' &&
        typeof entry.mtimeMs === 'number' &&
        typeof entry.durationMs === 'number'
      ) {
        cache[key] = { size: entry.size, mtimeMs: entry.mtimeMs, durationMs: entry.durationMs };
      }
    }
    return cache;
  } catch {
    return {};
  }
}

async function writeDurationCache(file: string, cache: DurationCache): Promise<void> {
  try {
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(cache));
    await rename(temporary, file);
  } catch {
    /* A cache that cannot be written only means the next scan probes again. */
  }
}

/**
 * Reads the folders the buyer pointed at.
 *
 * Each given directory is one folder (its name is the theme). Besides notes from SOTY, a
 * plain `опис.txt` / `about.txt` in the folder, or `<clip>.txt` beside a clip, is read the
 * same way, so a folder on a local disk can carry hints too.
 */
export async function scanClipFolders(
  directories: readonly string[],
  options: ScanOptions = {},
  cacheFile = insertsLibraryCachePath()
): Promise<ScannedLibrary> {
  const folders: InsertFolder[] = [];
  const clips: ScannedClip[] = [];
  const unreadable: string[] = [];
  const cache = await readDurationCache(cacheFile);
  const seen: DurationCache = {};
  const noteFor = (target: string) => options.notes?.[path.resolve(target)];
  for (const directory of directories) {
    const name = path.basename(path.resolve(directory));
    if (folders.some(folder => folder.name === name)) continue;
    let folderNote = noteFor(directory);
    for (const file of ['опис.txt', 'about.txt']) {
      folderNote ??= await sidecar(path.join(directory, file));
    }
    const description = folderNote?.replace(/\s+/g, ' ').trim().slice(0, 160);
    folders.push(description ? { name, description } : { name });
    const folderHints = parseClipNote(folderNote);
    const accept = options.kind === 'music' ? isMusicPath : isSupportedVideoPath;
    const videos = (await videosIn(directory, 1, accept)).slice(0, INSERTS_MAX_CLIPS_PER_FOLDER);
    for (const video of videos) {
      const info = await stat(video).catch(() => null);
      const cached = cache[video];
      let durationMs: number | null;
      if (info && cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
        durationMs = cached.durationMs;
      } else {
        const seconds = await probeDuration(video);
        durationMs = seconds && seconds > 0 ? Math.round(seconds * 1000) : null;
      }
      if (!durationMs || !info) {
        unreadable.push(video);
        continue;
      }
      seen[video] = { size: Number(info.size), mtimeMs: Number(info.mtimeMs), durationMs };
      const clipNote = noteFor(video) ?? (await sidecar(video.replace(/\.[^./\\]+$/, '') + '.txt'));
      const hints = mergeClipHints(folderHints, parseClipNote(clipNote));
      const relative = path.relative(directory, video).split(path.sep).join('/');
      clips.push({
        key: `${name}/${relative}`,
        folder: name,
        durationMs,
        absolutePath: video,
        ...(hints ? { hints } : {})
      });
    }
  }
  await writeDurationCache(cacheFile, { ...cache, ...seen });
  return { folders, clips, unreadable };
}

export function insertsJournalPath(root = applicationSupportRoot()): string {
  return path.join(root, 'inserts', 'journal.json');
}

function validUse(value: unknown): value is InsertClipUse {
  if (typeof value !== 'object' || value === null) return false;
  const use = value as Record<string, unknown>;
  return (
    typeof use.key === 'string' &&
    typeof use.startMs === 'number' &&
    typeof use.endMs === 'number' &&
    typeof use.usedAt === 'number'
  );
}

/** Off disk is untrusted: anything unrecognisable is dropped, a broken file reads as empty. */
export async function readInsertsJournal(file = insertsJournalPath()): Promise<InsertClipUse[]> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as unknown;
    const uses = (parsed as { uses?: unknown })?.uses;
    return Array.isArray(uses) ? uses.filter(validUse) : [];
  } catch {
    return [];
  }
}

/** Appends and trims, written through a temp file so a crash never leaves half a journal. */
export async function appendInsertsJournal(
  uses: readonly InsertClipUse[],
  file = insertsJournalPath()
): Promise<void> {
  if (!uses.length) return;
  const all = [...(await readInsertsJournal(file)), ...uses].slice(-INSERTS_JOURNAL_LIMIT);
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify({ version: 1, uses: all }));
  await rename(temporary, file);
}
