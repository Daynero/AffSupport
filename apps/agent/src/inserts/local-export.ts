import { link, mkdtemp, lstat } from 'node:fs/promises';
import path from 'node:path';
import { parseInsertsRunOptions } from '@video-compressor/shared';
import type { TeamProcessTransfer, TeamProcessDelegate } from '../team-bridge/process.js';
import { parseInsertsAnalyzeRequest, INSERTS_VOICEOVER_MAX_BYTES } from './analyze.js';
import { removeWorkDirectory } from './work-dir.js';

type State =
  | {
      state: 'running';
      stage: 'picker' | 'downloading' | 'processing' | 'finalizing';
      progress: number;
    }
  | { state: 'done'; name: string }
  | { state: 'canceled' }
  | { state: 'failed'; code: 'exists' | 'destination' | 'render' };
type Dependencies = {
  pick: (signal: AbortSignal) => Promise<string | null>;
  transfer: Pick<TeamProcessTransfer, 'downloadSource'>;
  render: TeamProcessDelegate;
  actor: () => string | null;
};

/** A download-only job. The web cannot specify a path or acquire a reusable write grant. */
export class LocalMovieExports {
  private jobs = new Map<string, { actor: string | null; status: State }>();
  private current?: { id: string; controller: AbortController; work: Promise<void> };
  constructor(private deps: Dependencies) {}
  busy() {
    return Boolean(this.current);
  }
  status(id: string) {
    const job = this.jobs.get(id);
    return job && job.actor === this.deps.actor() ? job.status : null;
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
    if (!source || !options) return null;
    const controller = new AbortController();
    const { signal } = controller;
    const job: { actor: string | null; status: State } = {
      actor: this.deps.actor(),
      status: { state: 'running', stage: 'picker', progress: 0 }
    };
    if (this.jobs.size >= 32) this.jobs.delete(this.jobs.keys().next().value!);
    this.jobs.set(id, job);
    const run = async () => {
      let failure: 'exists' | 'destination' | 'render' = 'destination';
      let dir: string | undefined;
      try {
        const chosen = await this.deps.pick(signal);
        if (!chosen || signal.aborted) {
          job.status = { state: 'canceled' };
          return;
        }
        if (!path.isAbsolute(chosen) || /[\r\n]/u.test(chosen)) throw new Error();
        const dest = /\.mp4$/iu.test(chosen) ? chosen : chosen + '.mp4';
        const existing = await lstat(dest).catch(error => {
          if (error.code !== 'ENOENT') throw error;
          return null;
        });
        if (existing) {
          job.status = { state: 'failed', code: 'exists' };
          return;
        }
        // Same volume as the final file. Publish the completed movie atomically without replacing
        // a file created while the render was running, even if the picker allowed replacement.
        dir = await mkdtemp(path.join(path.dirname(dest), '.soty-'));
        signal.throwIfAborted();
        failure = 'render';
        job.status = { state: 'running', stage: 'downloading', progress: 0 };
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
            await link(out.file, dest);
            job.status = { state: 'done', name: path.basename(dest) };
          } finally {
            await out.cleanup?.().catch(() => undefined);
          }
        } finally {
          await input.cleanup().catch(() => undefined);
        }
      } catch (error) {
        job.status = signal.aborted
          ? { state: 'canceled' }
          : {
              state: 'failed',
              code: (error as NodeJS.ErrnoException)?.code === 'EEXIST' ? 'exists' : failure
            };
      } finally {
        if (dir) await removeWorkDirectory(dir);
      }
    };
    this.current = {
      id,
      controller,
      work: run().finally(() => {
        this.current = undefined;
      })
    };
    return job.status;
  }
}
