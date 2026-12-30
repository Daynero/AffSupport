import { mkdtemp, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  INSERTS_RUN_ERROR_CODES,
  parseInsertsRunOptions,
  TEAM_ERROR_CODES,
  type InsertsRunErrorCode,
  type TeamErrorCode
} from '@video-compressor/shared';
import { sanitizeFileName } from '../platform/platform.js';
import { existingDirectory, placeExclusively } from '../team-bridge/download.js';
import type {
  TeamProcessDelegate,
  TeamProcessDelegateResult,
  TeamProcessTransfer
} from '../team-bridge/process.js';
import { parseRestitchOptions } from '../team-bridge/restitch.js';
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
  | { state: 'failed'; code: 'destination' | 'render'; reason?: Reason };
type Reason = InsertsRunErrorCode | TeamErrorCode;
const REASONS: readonly Reason[] = [...INSERTS_RUN_ERROR_CODES, ...TEAM_ERROR_CODES];
const EXPORT_ID = /^[a-f0-9-]{36}$/u;

/** One video being made: what is started, and how it says how far it is. */
type Make = (run: {
  /** The hidden folder to work in, inside the one of the finished file. */
  dir: string;
  signal: AbortSignal;
  onProgress(progress: number): void;
}) => Promise<TeamProcessDelegateResult>;

type Dependencies = {
  saved: SavedMovies;
  /** Where a video goes while no folder was chosen: one a person finds, that can be written. */
  ownFolder: () => Promise<string>;
  transfer: Pick<TeamProcessTransfer, 'downloadSource'>;
  render: TeamProcessDelegate;
  /** The re-stitch of a space, for a video this computer already has. */
  stitch: TeamProcessDelegate;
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
    if (!EXPORT_ID.test(id)) return null;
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
    return this.begin(id, 'downloading', {
      name: () => name,
      folder: async () => {
        // A chosen folder that is gone (a drive that was taken out) is said, not replaced.
        const chosen = await this.deps.saved.folder();
        return chosen ? existingDirectory(chosen) : this.deps.ownFolder();
      },
      make: async ({ dir, signal, onProgress }) => {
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
          return await this.deps.render({
            operationId: id,
            options,
            workspace: dir,
            sourceFile: input.file,
            sourceSizeBytes: input.sizeBytes,
            sourceVersion: input.sourceVersion,
            sourceChecksum: input.sourceChecksum,
            signal,
            pausable: () => {},
            onProgress
          });
        } finally {
          await input.cleanup().catch(() => undefined);
        }
      }
    });
  }
  /**
   * Stitches a video made here before, named by the number of its export and never by a path. The
   * new file goes beside it under the name a re-stitch gives; the clean one is only read.
   */
  stitch(of: string, body: unknown) {
    if (!EXPORT_ID.test(of) || !body || typeof body !== 'object') return null;
    const { id, options } = body as Record<string, unknown>;
    if (typeof id !== 'string' || !EXPORT_ID.test(id) || id === of) return null;
    if (this.jobs.has(id)) return this.status(id);
    if (this.current || !parseRestitchOptions(options)) return null;
    let clean = '';
    return this.begin(id, 'processing', {
      name: () => `${path.basename(clean, path.extname(clean))} restitched`,
      folder: async () => {
        clean = (await this.deps.saved.file(of)) ?? '';
        const there = clean && (await stat(clean).catch(() => null));
        if (!there || !there.isFile()) throw new Error('NOT_FOUND');
        return existingDirectory(path.dirname(clean));
      },
      make: async ({ dir, signal, onProgress }) =>
        this.deps.stitch({
          operationId: id,
          options,
          workspace: dir,
          sourceFile: clean,
          sourceSizeBytes: (await stat(clean)).size,
          sourceVersion: null,
          sourceChecksum: null,
          signal,
          pausable: () => {},
          onProgress
        })
    });
  }
  private begin(
    id: string,
    stage: 'downloading' | 'processing',
    { name, folder, make }: { name(): string; folder(): Promise<string | null>; make: Make }
  ) {
    const controller = new AbortController();
    const { signal } = controller;
    const job: { actor: string | null; status: State } = {
      actor: this.deps.actor(),
      status: { state: 'running', stage, progress: 0 }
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
        const target = await folder();
        if (!target) throw new Error('INSERTS_DESTINATION_MISSING');
        // On the volume of the finished file, so the last step is a link and not a copy.
        dir = await mkdtemp(path.join(target, WORK_PREFIX));
        await this.deps.saved.working(dir);
        signal.throwIfAborted();
        failure = 'render';
        const out = await make({
          dir,
          signal,
          onProgress: progress => {
            job.status = { state: 'running', stage: 'processing', progress };
          }
        });
        try {
          signal.throwIfAborted();
          failure = 'destination';
          if (job.actor !== this.deps.actor() || out.sizeBytes <= 0) throw new Error();
          job.status = { state: 'running', stage: 'finalizing', progress: 100 };
          const file = await place(out.file, target, name());
          await this.deps.saved.add(id, file);
          ended = { state: 'done', name: path.basename(file) };
        } finally {
          await out.cleanup?.().catch(() => undefined);
        }
      } catch (error) {
        // Only a code of the list is passed on: an error's own words can hold paths.
        const reason: Reason | undefined = isDiskFull(error)
          ? 'INSERTS_DISK_FULL'
          : REASONS.find(code => code === (error as Error | null)?.message);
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
