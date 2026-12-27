import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import {
  INSERTS_RUN_ERROR_CODES,
  parseInsertsRunOptions,
  type InsertsRunErrorCode
} from '@video-compressor/shared';
import { sanitizeFileName } from '../platform/platform.js';
import { existingDirectory, placeExclusively } from '../team-bridge/download.js';
import type { TeamProcessTransfer, TeamProcessDelegate } from '../team-bridge/process.js';
import { parseInsertsAnalyzeRequest, INSERTS_VOICEOVER_MAX_BYTES } from './analyze.js';
import { isDiskFull } from './delegate.js';
import { WORK_PREFIX, type SavedMovies } from './saved-movies.js';
import { removeWorkDirectory } from './work-dir.js';

type State =
  | {
      state: 'running';
      stage: 'downloading' | 'processing' | 'finalizing';
      progress: number;
    }
  | { state: 'done'; name: string }
  | { state: 'canceled' }
  /** `code` is all an older page reads; `reason` says more, when it is one of the known codes. */
  | { state: 'failed'; code: 'destination' | 'render'; reason?: InsertsRunErrorCode };
type Dependencies = {
  saved: SavedMovies;
  /** Where a video goes while no folder was chosen: one a person finds, that can be written. */
  ownFolder: () => Promise<string>;
  transfer: Pick<TeamProcessTransfer, 'downloadSource'>;
  render: TeamProcessDelegate;
  actor: () => string | null;
};

/** Puts the file into the folder under its name, or under the first free number after it. */
async function place(file: string, folder: string, name: string): Promise<string> {
  for (let count = 0; count < 1000; count += 1) {
    const target = path.join(folder, `${name}${count ? ` (${count})` : ''}.mp4`);
    if (await placeExclusively(file, target)) return target;
  }
  throw new Error('NAME_CONFLICT');
}

/**
 * Videos of the Studio made on this computer, one at a time, the way a browser downloads: into
 * one folder, without a question for each, and never over a file that is there.
 */
export class LocalMovieExports {
  private jobs = new Map<string, { actor: string | null; status: State }>();
  private current?: { id: string; controller: AbortController; work: Promise<void> };
  private cleared?: Promise<void>;
  constructor(private deps: Dependencies) {}
  /** Where the videos are: what the routes choose a folder in and show a video from. */
  get saved() {
    return this.deps.saved;
  }
  /** Removes what a run of this app that was killed left; once, and before the first video. */
  clear() {
    return (this.cleared ??= this.deps.saved.clear().catch(() => undefined));
  }
  busy() {
    return Boolean(this.current);
  }
  status(id: string) {
    const job = this.jobs.get(id);
    return job && job.actor === this.deps.actor() ? job.status : null;
  }
  /** How it ended, of one that an earlier run of this app made: null when it made no video. */
  async made(id: string): Promise<State | null> {
    const file = await this.deps.saved.file(id);
    return file ? { state: 'done', name: path.basename(file) } : null;
  }
  cancel(id?: string) {
    if (!this.current || (id && (this.current.id !== id || !this.status(id)))) return false;
    this.current.controller.abort();
    return true;
  }
  async stop() {
    this.cancel();
    await this.current?.work;
  }
  start(id: string, body: unknown) {
    if (!/^[a-f0-9-]{36}$/u.test(id)) return null;
    if (this.jobs.has(id)) return this.status(id);
    if (this.current || !body || typeof body !== 'object') return null;
    const row = body as Record<string, unknown>;
    const source = parseInsertsAnalyzeRequest(row.source);
    const options = parseInsertsRunOptions(row.options);
    const name =
      typeof row.name === 'string' && row.name.length <= 255
        ? sanitizeFileName(row.name.replace(/\.mp4$/iu, ''))
        : '';
    if (!source || !options || !name) return null;
    const controller = new AbortController();
    const { signal } = controller;
    const job: { actor: string | null; status: State } = {
      actor: this.deps.actor(),
      status: { state: 'running', stage: 'downloading', progress: 0 }
    };
    if (this.jobs.size >= 32) this.jobs.delete(this.jobs.keys().next().value!);
    this.jobs.set(id, job);
    /** Said only when the folder is clean and the next one may start: whoever asks starts it. */
    const run = async (): Promise<State> => {
      let ended: State;
      let failure: 'destination' | 'render' = 'destination';
      let dir: string | undefined;
      try {
        await this.clear();
        // A chosen folder that is gone (a drive that was taken out) is said, not replaced.
        const chosen = await this.deps.saved.folder();
        const target = chosen ? await existingDirectory(chosen) : await this.deps.ownFolder();
        if (!target) throw new Error('INSERTS_DESTINATION_MISSING');
        // On the volume of the finished file, so the last step is a link and not a copy.
        dir = await mkdtemp(path.join(target, WORK_PREFIX));
        await this.deps.saved.working(dir);
        signal.throwIfAborted();
        failure = 'render';
        const input = await this.deps.transfer.downloadSource(
          {
            operationId: id,
            transferUrl: source.transferUrl,
            grant: source.grant,
            maxTotalBytes: INSERTS_VOICEOVER_MAX_BYTES,
            maxRetries: 2
          },
          signal
        );
        try {
          signal.throwIfAborted();
          const out = await this.deps.render({
            operationId: id,
            options,
            workspace: dir,
            sourceFile: input.file,
            sourceSizeBytes: input.sizeBytes,
            sourceVersion: input.sourceVersion,
            sourceChecksum: input.sourceChecksum,
            signal,
            pausable: () => {},
            onProgress: progress => {
              job.status = { state: 'running', stage: 'processing', progress };
            }
          });
          try {
            signal.throwIfAborted();
            failure = 'destination';
            if (job.actor !== this.deps.actor() || out.sizeBytes <= 0) throw new Error();
            job.status = { state: 'running', stage: 'finalizing', progress: 100 };
            const file = await place(out.file, target, name);
            await this.deps.saved.add(id, file);
            ended = { state: 'done', name: path.basename(file) };
          } finally {
            await out.cleanup?.().catch(() => undefined);
          }
        } finally {
          await input.cleanup().catch(() => undefined);
        }
      } catch (error) {
        // Only a code of the list is passed on: an error's own words can hold paths.
        const reason: InsertsRunErrorCode | undefined = isDiskFull(error)
          ? 'INSERTS_DISK_FULL'
          : INSERTS_RUN_ERROR_CODES.find(code => code === (error as Error | null)?.message);
        ended = signal.aborted
          ? { state: 'canceled' }
          : { state: 'failed', code: failure, ...(reason ? { reason } : {}) };
      } finally {
        if (dir) {
          // Left behind, it is still noted as a working folder, and the next start clears it.
          await removeWorkDirectory(dir)
            .then(() => this.deps.saved.worked(dir!))
            .catch(() => undefined);
        }
      }
      return ended;
    };
    this.current = {
      id,
      controller,
      work: run().then(ended => {
        this.current = undefined;
        job.status = ended;
      })
    };
    return job.status;
  }
}
