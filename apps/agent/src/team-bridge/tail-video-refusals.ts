/**
 * The tail videos this computer could not use, remembered locally (086).
 *
 * A file that cannot be decoded is the same file on the next variation and the next, so it is
 * skipped without being read. The list is this computer's own and is never sent anywhere: the
 * server is not asked, and a fixed file gets a new content id and a clean slate. Entries age out
 * after thirty days and the list is bounded.
 */

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tailVideosRoot } from '../files/tail-video-cache.js';

export const TAIL_REFUSAL_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const TAIL_REFUSAL_LIMIT = 512;

export interface TailRefusal {
  contentId: string;
  code: string;
  at: number;
}

export class TailVideoRefusals {
  readonly #file: string;
  readonly #now: () => number;
  #entries: TailRefusal[] | null = null;
  #saving: Promise<void> = Promise.resolve();

  constructor(options: { root?: string; now?: () => number } = {}) {
    this.#file = path.join(options.root ?? tailVideosRoot(), 'refusals.json');
    this.#now = options.now ?? Date.now;
  }

  async #load(): Promise<TailRefusal[]> {
    if (this.#entries) return this.#entries;
    let entries: TailRefusal[] = [];
    try {
      const parsed: unknown = JSON.parse(await readFile(this.#file, 'utf8'));
      if (Array.isArray(parsed))
        entries = parsed.filter(
          (item): item is TailRefusal =>
            typeof item === 'object' &&
            item !== null &&
            typeof item.contentId === 'string' &&
            typeof item.code === 'string' &&
            Number.isFinite(item.at)
        );
    } catch {
      /* absent or unreadable: nothing is refused */
    }
    this.#entries = entries.filter(item => this.#now() - item.at < TAIL_REFUSAL_TTL_MS);
    return this.#entries;
  }

  async isRefused(contentId: string): Promise<boolean> {
    return (await this.#load()).some(
      item => item.contentId === contentId && this.#now() - item.at < TAIL_REFUSAL_TTL_MS
    );
  }

  async refuse(contentId: string, code: string): Promise<void> {
    const entries = (await this.#load()).filter(item => item.contentId !== contentId);
    entries.push({ contentId, code, at: this.#now() });
    // The oldest go first when the list is full.
    this.#entries = entries.slice(-TAIL_REFUSAL_LIMIT);
    const serialized = JSON.stringify(this.#entries);
    const write = async () => {
      const staged = `${this.#file}.part-${process.pid}`;
      try {
        await mkdir(path.dirname(this.#file), { recursive: true });
        await writeFile(staged, serialized);
        await rename(staged, this.#file);
      } catch {
        // Forgetting a refusal costs one more read of a broken file, never a failed video.
        await rm(staged, { force: true }).catch(() => undefined);
      }
    };
    this.#saving = this.#saving.then(write, write);
    await this.#saving;
  }
}
