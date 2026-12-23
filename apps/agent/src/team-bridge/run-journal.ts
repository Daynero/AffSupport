import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { isRecord, PROCESS_INTERRUPTED } from '@video-compressor/shared';
import { REMOVE_WITH_RETRIES, replaceFile } from '../files/replace-file.js';
import { cleaningName } from '../files/strip-metadata.js';

/**
 * Which files Soty had in its hands, kept on disk.
 *
 * A Soty that quits answers for the files it drops. One that was killed, or that a file brought
 * down, answers nothing, and the next one used to know nothing either. This is what the next one
 * reads: what was cut off, so the page can be told and the leftovers removed; what had been
 * finished, so it is not made twice; and which file was already handed over a second time, so a
 * file that brings Soty down is not handed to it for ever. Written before the work begins.
 *
 * Only for a caller that repeats interrupted work (it sends `retryOf`); every other run has its
 * own recovery and is not listed here.
 */
export interface RunRecord {
  operationId: string;
  /** The interrupted run this one repeats; null for a first run. */
  retryOf: string | null;
  state: 'open' | 'done' | 'over' | 'interrupted';
  /** The scratch folder of the run. */
  workspace: string | null;
  /** A file on its way into the person's folder. */
  saving: SavingFile | null;
  /** The folder the person chose for it, so that a repeat does not ask for it again. */
  destination: string | null;
  at: number;
}

export interface SavingFile {
  /** Our hidden name beside the final one. */
  partial: string;
  target: string;
  /** Which file on the disk the partial is; null until it is ready to be put in place. */
  identity: string | null;
}

const FILE_NAME = 'team-runs.json';
const ID = /^[A-Za-z0-9._:-]{1,160}$/u;
const KEEP_MS = 7 * 24 * 60 * 60_000;
const KEEP_RECORDS = 200;
/** How long after its end a run is still worth telling a page about, however many there were. */
const TELL_MS = 10 * 60_000;
/** The newest are told of whatever their age: a page may have waited all night for this Soty. */
const TELL_NEWEST = 20;
const WORKSPACE_PREFIX = 'soty-team-process-';
const PARTIAL = /^\.[0-9a-f-]{36}\.soty-partial(?:\.[^./\\]{1,16})?$/u;

export class RunJournal {
  readonly #file: string;
  readonly #now: () => number;
  #runs = new Map<string, RunRecord>();
  #writes: Promise<void> = Promise.resolve();
  /** What was found out about the previous Soty's runs is not written down yet. */
  #unsaved = false;

  private constructor(root: string, now: () => number) {
    this.#file = path.join(root, FILE_NAME);
    this.#now = now;
  }

  /**
   * Reads what the previous Soty left. Only reads: a second copy of the app gets no port, and
   * must not touch what the first one is making. `removeLeftovers` follows once the port is ours.
   */
  static async open(root: string, now: () => number = Date.now): Promise<RunJournal> {
    const journal = new RunJournal(root, now);
    await journal.#load();
    for (const run of journal.#runs.values()) {
      if (run.state !== 'open') continue;
      run.state = (await wasPutInPlace(run)) ? 'done' : 'interrupted';
      run.at = now();
      journal.#unsaved = true;
    }
    return journal;
  }

  /**
   * Removes what ended runs left half-made. What will not go — held open by a scanner, or on a
   * drive that is not here now — stays listed for the next call, for as long as the record is kept.
   */
  async removeLeftovers(): Promise<void> {
    for (const run of this.#runs.values()) {
      if (run.state === 'open' || (!run.workspace && !run.saving)) continue;
      if (run.workspace && (await removedWorkspace(run.workspace))) {
        run.workspace = null;
        this.#unsaved = true;
      }
      if (run.saving && (await removedPartial(run.saving.partial))) {
        run.saving = null;
        this.#unsaved = true;
      }
    }
    if (!this.#unsaved) return;
    this.#unsaved = false;
    await this.#save().catch(() => undefined);
  }

  /** The recent runs a page may still be asking about. */
  recent(state: 'done' | 'interrupted'): string[] {
    const since = this.#now() - TELL_MS;
    return [...this.#runs.values()]
      .filter(run => run.state === state)
      .sort((left, right) => left.at - right.at)
      .filter((run, index, all) => index >= all.length - TELL_NEWEST || run.at >= since)
      .map(run => run.operationId);
  }

  /** The run made its file already: the same request again would make a second one. */
  finished(operationId: string): boolean {
    return this.#runs.get(operationId)?.state === 'done';
  }

  /** Where the run that is being repeated was to be saved. */
  destinationOf(operationId: string): string | null {
    return this.#runs.get(operationId)?.destination ?? null;
  }

  /**
   * On disk before the work begins. A run may be repeated once: a repeat of a repeat, or a
   * second repeat of the same run, is refused — and so is a repeat that could not be written
   * down, because nothing would then stop the next one.
   */
  async begin(operationId: string, retryOf: string | null): Promise<void> {
    if (!ID.test(operationId) || (retryOf !== null && !ID.test(retryOf)))
      throw new Error('INVALID_INPUT');
    if (retryOf !== null) {
      const repeated = [...this.#runs.values()].some(
        run => run.retryOf === retryOf && run.operationId !== operationId
      );
      if (repeated || this.#runs.get(retryOf)?.retryOf || retryOf === operationId)
        throw new Error(PROCESS_INTERRUPTED);
    }
    this.#runs.set(operationId, {
      operationId,
      retryOf,
      state: 'open',
      workspace: null,
      saving: null,
      destination: null,
      at: this.#now()
    });
    try {
      await this.#save();
    } catch (cause) {
      // A first run goes on without a record: a full disk is not a reason to refuse work.
      if (retryOf === null) return;
      this.#runs.delete(operationId);
      throw new Error(PROCESS_INTERRUPTED, { cause });
    }
  }

  async note(
    operationId: string,
    patch: Partial<Pick<RunRecord, 'workspace' | 'saving' | 'destination'>>
  ): Promise<void> {
    const run = this.#runs.get(operationId);
    if (run?.state !== 'open') return;
    Object.assign(run, patch);
    await this.#save().catch(() => undefined);
  }

  /** On disk before the answer leaves: an answer the page never got must not be made again. */
  async end(operationId: string, state: 'done' | 'over' | 'interrupted'): Promise<void> {
    const run = this.#runs.get(operationId);
    if (run?.state !== 'open') return;
    run.state = state;
    run.workspace = null;
    // The hidden copy is normally gone by now. One that would not go is not forgotten.
    if (run.saving && (await partialGone(run.saving.partial))) run.saving = null;
    if (state !== 'interrupted') run.destination = null;
    run.at = this.#now();
    await this.#save().catch(() => undefined);
  }

  async #load(): Promise<void> {
    let value: unknown;
    try {
      value = JSON.parse(await readFile(this.#file, 'utf8'));
    } catch {
      return; // None yet, or unreadable: the next write replaces it.
    }
    if (!isRecord(value) || !Array.isArray(value.runs)) return;
    for (const entry of value.runs.slice(-KEEP_RECORDS)) {
      const run = parseRun(entry);
      if (run) this.#runs.set(run.operationId, run);
    }
  }

  #save(): Promise<void> {
    const write = this.#writes.then(() => this.#write());
    this.#writes = write.catch(() => undefined);
    return write;
  }

  async #write(): Promise<void> {
    const cutoff = this.#now() - KEEP_MS;
    const ended = [...this.#runs.values()].filter(run => run.state !== 'open');
    const spare = ended.length - KEEP_RECORDS;
    ended
      .sort((left, right) => left.at - right.at)
      .forEach((run, index) => {
        if (run.at < cutoff || index < spare) this.#runs.delete(run.operationId);
      });
    const directory = path.dirname(this.#file);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const staged = path.join(directory, `.${randomUUID()}.${FILE_NAME}`);
    try {
      const handle = await open(staged, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify({ version: 1, runs: [...this.#runs.values()] }));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await replaceFile(staged, this.#file);
    } catch (error) {
      await rm(staged, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}

/** Which file this is, whatever it is called: two names of one file have one identity. */
export async function fileIdentity(file: string): Promise<string | null> {
  try {
    const info = await lstat(file, { bigint: true });
    return info.isFile() ? `${info.dev}:${info.ino}:${info.birthtimeNs}` : null;
  } catch {
    return null;
  }
}

/**
 * A file gets its final name only when nothing is left to do to it. So a run whose file stands
 * under that name had finished, whether or not Soty lived to write it down — and the file is the
 * person's from then on, never a leftover.
 */
async function wasPutInPlace({ saving }: RunRecord): Promise<boolean> {
  return Boolean(saving?.identity) && (await fileIdentity(saving!.target)) === saving!.identity;
}

async function removedWorkspace(workspace: string): Promise<boolean> {
  if (!path.basename(workspace).startsWith(WORKSPACE_PREFIX)) return true;
  return removed(workspace);
}

/** The hidden copy, and the one the metadata cleaner writes beside it. */
async function removedPartial(partial: string): Promise<boolean> {
  if (!PARTIAL.test(path.basename(partial))) return true;
  return (await removed(cleaningName(partial))) && (await removed(partial));
}

async function partialGone(partial: string): Promise<boolean> {
  return (await gone(cleaningName(partial))) && (await gone(partial));
}

async function removed(target: string): Promise<boolean> {
  await rm(target, REMOVE_WITH_RETRIES).catch(() => undefined);
  return gone(target);
}

/** Its folder is here and it is not in it. A drive that is unplugged says nothing about its files. */
async function gone(target: string): Promise<boolean> {
  try {
    await lstat(path.dirname(target));
  } catch {
    return false;
  }
  return lstat(target).then(
    () => false,
    error => (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

function parseRun(value: unknown): RunRecord | null {
  if (!isRecord(value)) return null;
  const { operationId, retryOf, state, workspace, saving, destination, at } = value;
  if (typeof operationId !== 'string' || !ID.test(operationId)) return null;
  if (state !== 'open' && state !== 'done' && state !== 'over' && state !== 'interrupted')
    return null;
  return {
    operationId,
    retryOf: typeof retryOf === 'string' && ID.test(retryOf) ? retryOf : null,
    state,
    workspace: typeof workspace === 'string' && path.isAbsolute(workspace) ? workspace : null,
    saving:
      isRecord(saving) &&
      typeof saving.partial === 'string' &&
      typeof saving.target === 'string' &&
      path.isAbsolute(saving.partial) &&
      path.isAbsolute(saving.target)
        ? {
            partial: saving.partial,
            target: saving.target,
            identity: typeof saving.identity === 'string' ? saving.identity : null
          }
        : null,
    destination:
      typeof destination === 'string' && path.isAbsolute(destination) ? destination : null,
    at: typeof at === 'number' && Number.isFinite(at) ? at : 0
  };
}
