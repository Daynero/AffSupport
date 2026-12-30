/**
 * Finished videos that did not get into the space.
 *
 * A long render must not be made twice because the storage was away when it ended. The file is
 * put aside here, and the same variation asked for again takes it instead of rendering. It is
 * found by what it was made from, so a montage that was edited since never gets the old picture.
 *
 * A variation keeps one file at most, a file is kept for a day, and all of them together have a
 * limit. It goes away when it is in the space, when the run is cancelled, when its montage is
 * deleted, and when its day is over (looked at when Soty starts, and every hour).
 *
 * The folder is all there is to remember: a file's name says whose it is and what it is made of,
 * and its time says how long it has been here.
 */

import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import type { InsertsRunMontage, InsertsRunOptions } from '@video-compressor/shared';
import { applicationSupportRoot } from '../files/support-dir.js';
import type { RenderCaptions } from './render.js';

export const KEPT_MOVIE_TTL_MS = 24 * 60 * 60_000;
export const KEPT_MOVIES_MAX_BYTES = 5 * 1024 ** 3;
/** Raised when the same options begin to give another picture. */
const RECIPE = 1;

const KEY = /^[a-f0-9]{64}$/u;

interface Entry {
  file: string;
  slot: string;
  bytes: number;
  at: number;
}

const slotOf = ({ id, variation }: InsertsRunMontage) => `${id}.${variation}`;

/** What a file was read as: the storage's word for its content. */
export interface ReadContent {
  sourceVersion: string | null;
  sourceChecksum: string | null;
}

/**
 * The name of everything a video is made from: the options without their permits, the content of
 * every file, and the caption pictures. Null when a file's content has no name of its own.
 */
export function movieKey(
  options: InsertsRunOptions,
  main: ReadContent,
  clips: ReadonlyMap<string, ReadContent>,
  captions: RenderCaptions | null
): string | null {
  const content = (read: ReadContent | undefined) => read?.sourceChecksum ?? read?.sourceVersion;
  const files = options.clips.map(clip => [clip.key, content(clips.get(clip.key))]);
  const source = content(main);
  if (!source || files.some(([, name]) => !name)) return null;
  // The permits and the ids are new in every run; what the video is made from is in `files`.
  const made = { ...options, clips: undefined, captionsId: undefined, montage: undefined };
  const hash = createHash('sha256').update(JSON.stringify([RECIPE, source, files, made]));
  if (captions) {
    const { frames, ...track } = captions;
    hash.update(JSON.stringify([track, frames.map(frame => frame.length)]));
    for (const frame of frames) hash.update(frame);
  }
  return hash.digest('hex');
}

export class KeptMovies {
  /** Being uploaded right now: not swept, and not given to a second run. */
  readonly #busy = new Set<string>();
  readonly #now: () => number;
  readonly #maxBytes: number;

  constructor(
    private readonly root = path.join(applicationSupportRoot(), 'inserts', 'finished'),
    options: { now?: () => number; maxBytes?: number } = {}
  ) {
    this.#now = options.now ?? Date.now;
    this.#maxBytes = options.maxBytes ?? KEPT_MOVIES_MAX_BYTES;
  }

  /**
   * The video of this very run, when it is here; it is the caller's until `keep` or `drop`. Any
   * other of the same variation is of an earlier montage, and goes away.
   */
  async take(
    montage: InsertsRunMontage,
    key: string
  ): Promise<{ file: string; sizeBytes: number } | null> {
    const wanted = this.#file(montage, key);
    let found: Entry | null = null;
    for (const entry of await this.#entries()) {
      if (entry.slot !== slotOf(montage) || this.#busy.has(entry.file)) continue;
      if (entry.file === wanted && !this.#old(entry)) found = entry;
      else await this.#remove(entry.file);
    }
    // Looked at again: another run may have taken it while the others were removed.
    if (!found || this.#busy.has(wanted)) return null;
    this.#busy.add(wanted);
    return { file: wanted, sizeBytes: found.bytes };
  }

  /** Puts a finished video aside, or one that was taken back in its place. */
  async keep(montage: InsertsRunMontage, key: string, file: string): Promise<void> {
    const target = this.#file(montage, key);
    try {
      const { size } = await stat(file);
      if (size > this.#maxBytes) {
        await this.#remove(target);
        return;
      }
      if (file !== target) {
        await mkdir(this.root, { recursive: true });
        await rename(file, target).catch(async error => {
          if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
          await copyFile(file, target);
        });
      }
      const now = new Date(this.#now());
      await utimes(target, now, now);
    } catch (error) {
      // Not kept is rendered again; half a file would be uploaded.
      if (file !== target) await this.#remove(target);
      throw error;
    } finally {
      this.#busy.delete(target);
    }
    await this.sweep();
  }

  /** The video is in the space, or is not wanted any more. */
  async drop(montage: InsertsRunMontage): Promise<void> {
    await this.#forget(entry => entry.slot === slotOf(montage));
  }

  /** The upload of a taken video is over. */
  release(file: string): void {
    this.#busy.delete(file);
  }

  /** Its montage was deleted, or one variation of it is known to be in the space. */
  async forget(id: string, variation?: number): Promise<void> {
    await this.#forget(entry =>
      variation === undefined
        ? entry.slot.slice(0, entry.slot.lastIndexOf('.')) === id
        : entry.slot === slotOf({ id, variation })
    );
  }

  /** Removes what is too old, and the oldest of what is too much. */
  async sweep(): Promise<void> {
    let bytes = 0;
    const entries = (await this.#entries()).sort((left, right) => right.at - left.at);
    for (const entry of entries) {
      bytes += entry.bytes;
      if (this.#busy.has(entry.file)) continue;
      if (this.#old(entry) || bytes > this.#maxBytes) {
        await this.#remove(entry.file);
        bytes -= entry.bytes;
      }
    }
  }

  #old(entry: Entry): boolean {
    return this.#now() - entry.at > KEPT_MOVIE_TTL_MS;
  }

  #file(montage: InsertsRunMontage, key: string): string {
    if (!KEY.test(key)) throw new Error('INVALID_INPUT');
    return path.join(this.root, `${slotOf(montage)}.${key}.mp4`);
  }

  async #forget(which: (entry: Entry) => boolean): Promise<void> {
    for (const entry of await this.#entries())
      if (which(entry) && !this.#busy.has(entry.file)) await this.#remove(entry.file);
  }

  async #entries(): Promise<Entry[]> {
    const names = await readdir(this.root).catch(() => [] as string[]);
    const entries: Entry[] = [];
    for (const name of names) {
      const match = /^([A-Za-z0-9-]{1,64}\.\d{1,4})\.[a-f0-9]{64}\.mp4$/u.exec(name);
      if (!match) continue;
      const file = path.join(this.root, name);
      const found = await stat(file).catch(() => null);
      if (found?.isFile())
        entries.push({ file, slot: match[1]!, bytes: found.size, at: found.mtimeMs });
    }
    return entries;
  }

  async #remove(file: string): Promise<void> {
    await rm(file, { force: true }).catch(() => undefined);
  }
}
