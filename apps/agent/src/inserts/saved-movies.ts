/**
 * The Studio's videos on this computer: the folder they go to and where each one ended up.
 *
 * It is the agent that remembers, and not the page: the page asks for a folder in the system's
 * own window and names a video by the number of its export, so no page can point the agent at a
 * path. Kept across restarts, because a video is looked for the next day too.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { applicationSupportRoot } from '../files/support-dir.js';

/** More than one project's list of results holds. */
const KEPT = 200;

interface Kept {
  /** Null while none was chosen. */
  folder: string | null;
  /** The newest first. */
  files: [id: string, file: string][];
}

export class SavedMovies {
  #kept: Promise<Kept> | undefined;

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

  #read(): Promise<Kept> {
    return (this.#kept ??= readFile(this.where, 'utf8').then(
      text => keptFrom(text),
      () => keptFrom('null')
    ));
  }

  /** Not being able to write costs the memory of a folder, never a video that is already made. */
  async #write(): Promise<void> {
    const temporary = `${this.where}.${process.pid}.tmp`;
    try {
      await mkdir(path.dirname(this.where), { recursive: true });
      await writeFile(temporary, JSON.stringify(await this.#read(), null, 2), 'utf8');
      await rename(temporary, this.where);
    } catch {
      /* it still holds for this run */
    }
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
  return {
    folder: typeof row.folder === 'string' && path.isAbsolute(row.folder) ? row.folder : null,
    files: (Array.isArray(row.files) ? row.files : []).filter(
      (entry): entry is [string, string] =>
        Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string'
    )
  };
}
