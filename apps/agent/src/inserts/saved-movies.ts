/**
 * The Studio's videos on this computer: the folder they go to, where each one ended up, and where
 * one is being made.
 *
 * It is the agent that remembers, and not the page: the page asks for a folder in the system's
 * own window and names a video by the number of its export, so no page can point the agent at a
 * path. Kept across restarts, because a video is looked for the next day too.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { applicationSupportRoot } from '../files/support-dir.js';
import { existingDirectory } from '../team-bridge/download.js';
import { removeWorkDirectory } from './work-dir.js';

/** More than one project's list of results holds. */
const KEPT = 200;

/** A video is made in a hidden folder of this name (`mkdtemp`), beside where it will be. */
export const WORK_PREFIX = '.soty-';
const WORK_NAME = /^\.soty-[A-Za-z0-9]{6}$/u;

interface Kept {
  /** Null while none was chosen. */
  folder: string | null;
  /** The newest first. */
  files: [id: string, file: string][];
  /** Where videos are being made. */
  work: string[];
}

export class SavedMovies {
  #kept: Promise<Kept> | undefined;
  #written = Promise.resolve();

  constructor(private readonly where = path.join(applicationSupportRoot(), 'studio-movies.json')) {}

  async folder(): Promise<string | null> {
    return (await this.#read()).folder;
  }

  async choose(folder: string): Promise<void> {
    (await this.#read()).folder = folder;
    await this.#write();
  }

  async file(id: string): Promise<string | null> {
    return (await this.#read()).files.find(([other]) => other === id)?.[1] ?? null;
  }

  async add(id: string, file: string): Promise<void> {
    const kept = await this.#read();
    kept.files = [[id, file] as [string, string], ...kept.files].slice(0, KEPT);
    await this.#write();
  }

  /** A video is being made in `dir`: a run that is killed leaves gigabytes there. */
  async working(dir: string): Promise<void> {
    (await this.#read()).work.push(dir);
    await this.#write();
  }

  async worked(dir: string): Promise<void> {
    const kept = await this.#read();
    kept.work = kept.work.filter(other => other !== dir);
    await this.#write();
  }

  /** Removes what earlier runs were killed in the middle of. */
  async clear(): Promise<void> {
    for (const dir of [...(await this.#read()).work]) {
      // On a drive that is not here now: it waits for the next start.
      if (!(await existingDirectory(path.dirname(dir)))) continue;
      await removeWorkDirectory(dir);
      if (!(await existingDirectory(dir))) await this.worked(dir);
    }
  }

  #read(): Promise<Kept> {
    return (this.#kept ??= readFile(this.where, 'utf8').then(
      text => keptFrom(text),
      () => keptFrom('null')
    ));
  }

  /**
   * One after another: they write one file. Not being able to write costs the memory of a
   * folder, never a video that is already made.
   */
  #write(): Promise<void> {
    return (this.#written = this.#written.then(async () => {
      const temporary = `${this.where}.${process.pid}.tmp`;
      try {
        await mkdir(path.dirname(this.where), { recursive: true });
        await writeFile(temporary, JSON.stringify(await this.#read(), null, 2), 'utf8');
        await rename(temporary, this.where);
      } catch {
        /* it still holds for this run */
      }
    }));
  }
}

function keptFrom(text: string): Kept {
  let raw: unknown = null;
  try {
    raw = JSON.parse(text);
  } catch {
    /* a file this build cannot read is the same as none */
  }
  const row = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  return {
    folder: typeof row.folder === 'string' && path.isAbsolute(row.folder) ? row.folder : null,
    files: list(row.files).filter(
      (entry): entry is [string, string] =>
        Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string'
    ),
    // Whole folders are removed by this list, so only what a run could have made is on it.
    work: list(row.work).filter(
      (dir): dir is string =>
        typeof dir === 'string' && path.isAbsolute(dir) && WORK_NAME.test(path.basename(dir))
    )
  };
}
