import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type {
  NativeActivityStatus,
  SelectionWarning,
  TranscriptionDocument,
  TranscriptionJob,
  TranscriptionModelInfo,
  TranscriptionQualityMode
} from '@video-compressor/shared';
import { transcriptPlainText, writeTranscriptSidecar } from './transcript-sidecar.js';
import type { TrackedItem } from './tracked-item.js';

/** Fixed for the file-manager action: one click, no settings to choose. */
const FINDER_QUALITY: TranscriptionQualityMode = 'fast';
const FINDER_LANGUAGE = 'auto';

/** The part of `TranscriptionQueue` the bridge drives; narrow so tests can stand in for it. */
export interface FinderTranscriptionQueue {
  addLocalTracked(
    inputPath: string
  ): Promise<{ jobId: string | null; warning: SelectionWarning | null }>;
  jobSnapshot(id: string): TranscriptionJob | null;
  speechModelStatus(quality: TranscriptionQualityMode): TranscriptionModelInfo;
  toolsAvailable(): boolean;
  startModelDownload(options?: { quality?: TranscriptionQualityMode }): void;
  start(ids: string[], quality?: TranscriptionQualityMode, language?: string): Promise<boolean>;
  cancel(id: string): boolean;
  stopSideWork(id: string): void;
  document(id: string): Promise<TranscriptionDocument | null>;
  onChange(listener: () => void): () => void;
}

type Phase =
  /** A job exists and has not been started yet (still being probed, or about to be). */
  | 'pending'
  /** Waiting for the speech model to finish downloading; started when it lands. */
  | 'model'
  /** Queued or running in the transcription queue. */
  | 'running'
  /** The run completed; the `.txt` is being written. */
  | 'writing'
  | 'final';

interface Outcome {
  status: Exclude<NativeActivityStatus, 'queued' | 'processing'>;
  outputPath: string | null;
  errorCode: string | null;
  error: string | null;
}

interface Entry {
  id: string;
  jobId: string | null;
  inputPath: string;
  createdAt: number;
  phase: Phase;
  modelSince: number | null;
  outcome: Outcome | null;
}

/**
 * Transcriptions asked for from the file manager.
 *
 * They run through the ordinary `TranscriptionQueue` — one whisper per machine, and the
 * transcript shows up in the window like any other — and this follows each one it started.
 * What it adds is the request the window never makes: when the run completes, write the
 * transcript as `<name>.txt` next to the source, because a person who right-clicked a file
 * in Finder expects the result in Finder.
 *
 * A missing speech model is handled the way the window handles it: download first, start
 * once it has landed. Starting immediately would leave the job queued behind a download the
 * queue's pump does not wait for, and fail it as `MODEL_MISSING`.
 */
export class FinderTranscriptions {
  private entries: Entry[] = [];
  /** The same entries by id: the feed looks each one up on every poll. */
  private readonly byId = new Map<string, Entry>();
  /**
   * The speech model's download progress as last read while reconciling. Reading it live
   * would put a presence check — a `stat` — on the poll path; every change to it arrives
   * through `onChange` anyway.
   */
  private modelProgress = 0;
  private unsubscribe: (() => void) | null = null;
  private reconciling = false;
  private dirty = false;
  /** Sidecar writes in flight, so a test (or a shutdown) can wait for them. */
  private readonly writes = new Set<Promise<void>>();

  constructor(
    private readonly queue: FinderTranscriptionQueue,
    private readonly now: () => number = Date.now
  ) {}

  /**
   * Adds the files and starts them. Each path yields one item id, in order; a file the queue
   * refuses still gets one, already settled, so the host can say why.
   */
  async accept(paths: string[]): Promise<string[]> {
    // Subscribed on first use: until something is asked there is nothing to follow, and a
    // bare assembly of the tool modules never has to provide the hook.
    this.unsubscribe ??= this.queue.onChange(() => this.reconcileAll());
    const ids: string[] = [];
    for (const inputPath of paths) ids.push(await this.acceptOne(inputPath));
    this.reconcileAll();
    return ids;
  }

  private async acceptOne(inputPath: string): Promise<string> {
    const entry: Entry = {
      id: randomUUID(),
      jobId: null,
      inputPath,
      createdAt: this.now(),
      phase: 'pending',
      modelSince: null,
      outcome: null
    };
    if (!this.queue.toolsAvailable()) {
      this.settle(entry, 'failed', 'TRANSCRIPTION_ENGINE_UNAVAILABLE', 'Whisper is unavailable.');
      this.enter(entry);
      return entry.id;
    }
    const { jobId, warning } = await this.queue.addLocalTracked(inputPath);
    if (jobId) {
      // Asked twice for a file whose first request is still going: one item, not two runs.
      const following = this.entries.find(
        candidate => candidate.jobId === jobId && candidate.phase !== 'final'
      );
      if (following) return following.id;
      entry.jobId = jobId;
    } else if (warning?.reason === 'unsupported-format') {
      this.settle(entry, 'skipped', 'UNSUPPORTED_FORMAT', warning.message);
    } else if (warning) {
      this.settle(entry, 'failed', 'INACCESSIBLE', warning.message);
    } else {
      this.settle(entry, 'cancelled', 'REMOVED', null);
    }
    this.enter(entry);
    return entry.id;
  }

  private enter(entry: Entry): void {
    this.entries.push(entry);
    this.byId.set(entry.id, entry);
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  /**
   * Brings every item up to date with the queue. Changes arrive through `onChange` anyway;
   * this is for a reader that wants to be sure before it looks.
   */
  refresh(): void {
    this.reconcileAll();
  }

  /** The current view of one item; null when it is not (or no longer) in the feed. */
  item(id: string): TrackedItem | null {
    const entry = this.byId.get(id);
    return entry ? this.describe(entry) : null;
  }

  /** Stops one item. False when it has already settled or is past the point of stopping. */
  cancel(id: string): boolean {
    const entry = this.byId.get(id);
    if (!entry) return false;
    if (entry.phase === 'pending' || entry.phase === 'model') {
      // Never started: the job stays in the window's list as a file ready to run.
      this.settle(entry, 'cancelled', null, null);
      if (entry.jobId) this.queue.stopSideWork(entry.jobId);
      return true;
    }
    if (entry.phase === 'running' && entry.jobId) {
      const cancelled = this.queue.cancel(entry.jobId);
      this.reconcileAll();
      return cancelled;
    }
    // `writing` takes milliseconds and the transcript already exists; a stop now would
    // report a file as not made while it sits in the folder.
    return false;
  }

  /** Drops settled items, keeping the ones still in progress. */
  clear(ids: ReadonlySet<string>): void {
    this.entries = this.entries.filter(entry => {
      const dropped = ids.has(entry.id) && entry.phase === 'final';
      if (dropped) this.byId.delete(entry.id);
      return !dropped;
    });
  }

  /** Resolves when every transcript currently being written is on disk (or failed). */
  async idle(): Promise<void> {
    while (this.writes.size) await Promise.all([...this.writes]);
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private settle(
    entry: Entry,
    status: Outcome['status'],
    errorCode: string | null,
    error: string | null,
    outputPath: string | null = null
  ): void {
    entry.phase = 'final';
    entry.outcome = { status, outputPath, errorCode, error };
  }

  /**
   * Moves every entry as far as the queue lets it. Re-entrant calls — `start` notifies
   * synchronously, which calls back here — are folded into one more pass.
   */
  private reconcileAll(): void {
    if (this.reconciling) {
      this.dirty = true;
      return;
    }
    this.reconciling = true;
    try {
      do {
        this.dirty = false;
        for (const entry of this.entries) this.reconcile(entry);
      } while (this.dirty);
    } finally {
      this.reconciling = false;
    }
  }

  private reconcile(entry: Entry): void {
    if (entry.phase === 'final' || entry.phase === 'writing' || !entry.jobId) return;
    const job = this.queue.jobSnapshot(entry.jobId);
    if (!job) {
      // Removed from the window's list while this was waiting on it.
      this.settle(entry, 'cancelled', 'REMOVED', null);
      return;
    }
    if (entry.phase === 'pending') {
      if (job.status === 'analyzing') return;
      // Somebody else already started this exact file (or it is already transcribed):
      // follow that run instead of starting a second one.
      if (job.status === 'queued' || job.status === 'processing' || job.status === 'completed') {
        entry.phase = 'running';
      } else if (this.queue.speechModelStatus(FINDER_QUALITY).present) {
        this.startRun(entry, entry.jobId);
        return;
      } else {
        entry.phase = 'model';
        entry.modelSince = this.now();
        this.queue.startModelDownload({ quality: FINDER_QUALITY });
      }
    }
    if (entry.phase === 'model') {
      const model = this.queue.speechModelStatus(FINDER_QUALITY);
      this.modelProgress = model.progress ?? 0;
      if (model.present) this.startRun(entry, entry.jobId);
      else if (!model.downloading) {
        this.settle(
          entry,
          'failed',
          'MODEL_DOWNLOAD_FAILED',
          model.error ?? 'The speech model could not be downloaded.'
        );
      }
      return;
    }
    // running
    switch (job.status) {
      case 'completed':
        entry.phase = 'writing';
        this.trackWrite(this.writeSidecar(entry, entry.jobId));
        return;
      case 'failed':
        this.settle(
          entry,
          'failed',
          job.errorCode ?? 'TRANSCRIBE_FAILED',
          job.error ?? 'The transcription could not be completed.'
        );
        return;
      case 'interrupted':
        this.settle(entry, 'failed', 'INTERRUPTED', job.error);
        return;
      case 'cancelled':
        this.settle(entry, 'cancelled', null, null);
        return;
      default:
        return;
    }
  }

  private startRun(entry: Entry, jobId: string): void {
    // The phase moves first: `start` notifies synchronously, and the pass that notification
    // triggers must see this entry as already running.
    entry.phase = 'running';
    void this.queue.start([jobId], FINDER_QUALITY, FINDER_LANGUAGE).then(started => {
      if (started) return;
      const job = this.queue.jobSnapshot(jobId);
      if (job && ['queued', 'processing', 'completed'].includes(job.status)) return;
      if (entry.phase === 'running') {
        this.settle(
          entry,
          'failed',
          'TRANSITION_NOT_ALLOWED',
          'The transcription could not start.'
        );
      }
    });
  }

  private trackWrite(write: Promise<void>): void {
    this.writes.add(write);
    void write.finally(() => this.writes.delete(write));
  }

  private async writeSidecar(entry: Entry, jobId: string): Promise<void> {
    try {
      const document = await this.queue.document(jobId);
      if (!document) {
        this.settle(entry, 'failed', 'TRANSCRIPT_MISSING', 'The transcript could not be read.');
        return;
      }
      const outputPath = await writeTranscriptSidecar(
        entry.inputPath,
        transcriptPlainText(document)
      );
      this.settle(entry, 'completed', null, null, outputPath);
    } catch (error) {
      this.settle(
        entry,
        'failed',
        'SIDECAR_WRITE_FAILED',
        error instanceof Error ? error.message : 'The transcript file could not be written.'
      );
    }
  }

  private describe(entry: Entry): TrackedItem {
    const base = {
      id: entry.id,
      kind: 'transcription' as const,
      name: path.basename(entry.inputPath),
      inputPath: entry.inputPath,
      createdAt: entry.createdAt
    };
    if (entry.outcome) {
      return {
        ...base,
        ...entry.outcome,
        stage: null,
        progress: 100,
        startedAt: null
      };
    }
    const waiting = {
      ...base,
      outputPath: null,
      errorCode: null,
      error: null
    };
    if (entry.phase === 'model') {
      return {
        ...waiting,
        status: 'queued',
        stage: 'model',
        progress: this.modelProgress,
        startedAt: entry.modelSince
      };
    }
    if (entry.phase === 'writing') {
      return { ...waiting, status: 'processing', stage: 'work', progress: 99, startedAt: null };
    }
    const job = entry.jobId ? this.queue.jobSnapshot(entry.jobId) : null;
    if (job?.status === 'processing') {
      return {
        ...waiting,
        status: 'processing',
        stage: 'work',
        progress: Math.min(99, job.progress ?? 0),
        startedAt: job.startedAt
      };
    }
    return { ...waiting, status: 'queued', stage: null, progress: 0, startedAt: null };
  }
}
