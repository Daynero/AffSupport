import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  isTerminalNativeActivityStatus,
  type CompressionJob,
  type ImageConversionFormat,
  type MediaActionJob,
  type MediaActionState,
  type NativeActionAccepted,
  type NativeActionKind,
  type NativeActivityItem,
  type NativeActivitySnapshot,
  type NativeActivityStatus
} from '@video-compressor/shared';
import type { FinderCompressionResult } from '../queue/queue.js';
import type { FinderTranscriptions } from './finder-transcriptions.js';
import type { TrackedItem } from './tracked-item.js';

/** Below this the extrapolation is noise: a run 2% in says nothing about its length. */
const ETA_MIN_PROGRESS = 5;
/** Settled items kept before the oldest are dropped, for a host that never clears. */
const MAX_SETTLED_ITEMS = 500;
/** Compressor ids the host has cleared, remembered so they are not adopted back. */
const MAX_DISMISSED_IDS = 2_000;

/** The parts of `MediaActionQueue` the feed reads and stops. */
export interface NativeMediaActionSource {
  addImageConversions(paths: string[], format: ImageConversionFormat): Promise<MediaActionJob[]>;
  state(): MediaActionState;
  cancel(id: string): Promise<boolean>;
}

/** The parts of the compressor's `JobQueue` the feed reads and stops. */
export interface NativeCompressorSource {
  addFinderCompressions(
    paths: string[],
    options: { trimStaticEdges: boolean }
  ): Promise<FinderCompressionResult>;
  /** Every job marked `origin: 'finder'`, whoever is following it. */
  finderJobs(): CompressionJob[];
  cancel(id: string): Promise<boolean>;
}

export interface NativeActivitySources {
  mediaActions: NativeMediaActionSource;
  compressor: NativeCompressorSource;
  transcriptions: FinderTranscriptions;
}

/** `refused`: a path no tool took on. Its one view is fixed when it is entered. */
type Source = 'media' | 'compressor' | 'transcription' | 'refused';

interface Entering {
  id: string;
  source: Source;
  /** For `refused` only: the settled view, without its `createdAt` yet. */
  refusal?: Omit<TrackedItem, 'createdAt'>;
}

interface Tracked {
  id: string;
  kind: NativeActionKind;
  source: Source;
  createdAt: number;
  /** The last view the source gave, kept for when the source has forgotten the job. */
  last: TrackedItem | null;
}

/** Image conversions report no progress of their own; these steps are honest about that. */
function mediaItem(job: MediaActionJob, createdAt: number): TrackedItem {
  const status: NativeActivityStatus = job.status;
  return {
    id: job.id,
    kind: 'image-conversion',
    name: path.basename(job.inputPath),
    inputPath: job.inputPath,
    outputPath: job.status === 'completed' ? job.outputPath : null,
    status,
    stage: status === 'processing' ? 'work' : null,
    progress: status === 'queued' ? 0 : status === 'processing' ? 50 : 100,
    errorCode: job.errorCode,
    error: job.error,
    createdAt,
    startedAt: job.startedAt
  };
}

function compressorStatus(job: CompressionJob): {
  status: NativeActivityStatus;
  errorCode: string | null;
  error: string | null;
} {
  switch (job.status) {
    case 'processing':
    case 'completed':
    case 'failed':
    case 'cancelled':
    case 'queued':
      return { status: job.status, errorCode: job.errorCode ?? null, error: job.error };
    case 'interrupted':
      return { status: 'failed', errorCode: job.errorCode ?? 'INTERRUPTED', error: job.error };
    case 'ready':
      // The feed only sees a Finder job once `addFinderCompressions` has started it, so one
      // still `ready` was refused a start (the media engine is missing, an update began) or
      // put back when the engine stopped mid-batch. Nothing will start it without the
      // window; reading it as queued would spin the host's widget for ever.
      return {
        status: 'failed',
        errorCode: job.errorCode ?? 'NOT_STARTED',
        error: job.error ?? 'The compression could not start.'
      };
    default:
      // `analyzing`: still being probed, unless the probe tool went missing, which parks it.
      return job.errorCode
        ? { status: 'failed', errorCode: job.errorCode, error: job.error }
        : { status: 'queued', errorCode: null, error: null };
  }
}

function compressorItem(
  job: CompressionJob,
  kind: NativeActionKind,
  createdAt: number
): TrackedItem {
  const { status, errorCode, error } = compressorStatus(job);
  return {
    id: job.id,
    kind,
    name: path.basename(job.inputPath),
    inputPath: job.inputPath,
    outputPath: status === 'completed' ? job.outputPath : null,
    status,
    stage: status === 'processing' ? 'work' : null,
    progress: isTerminalNativeActivityStatus(status)
      ? 100
      : status === 'processing'
        ? Math.min(99, job.progress ?? 0)
        : 0,
    errorCode,
    error,
    createdAt,
    startedAt: job.startedAt
  };
}

/** A path the compressor took no job for, settled as it is entered. */
function refusedItem(
  kind: NativeActionKind,
  rejection: FinderCompressionResult['rejected'][number]
): Omit<TrackedItem, 'createdAt'> {
  return {
    id: randomUUID(),
    kind,
    name: path.basename(rejection.inputPath),
    inputPath: rejection.inputPath,
    outputPath: null,
    // Not being a video is the file's nature, not a fault: the same `skipped` a conversion
    // gives an image already in the target format.
    status: rejection.code === 'NOT_A_VIDEO' ? 'skipped' : 'failed',
    stage: null,
    progress: 100,
    errorCode: rejection.code,
    error: rejection.message,
    startedAt: null
  };
}

function clampProgress(value: number): number {
  return Math.max(0, Math.min(100, Math.round(Number.isFinite(value) ? value : 0)));
}

/** Remaining seconds by extrapolating the elapsed time over the share still to do. */
export function extrapolateEta(
  progress: number,
  startedAt: number | null,
  now: number
): number | null {
  if (startedAt === null || progress < ETA_MIN_PROGRESS || progress >= 100) return null;
  const elapsedMs = Math.max(0, now - startedAt);
  return Math.round((elapsedMs * (100 - progress)) / progress / 1000);
}

/**
 * The compressor's answer as feed entries, in the order the host listed the paths: a job for
 * each file it took on, and a settled item for each it did not — a file chosen in Finder must
 * never just vanish from the widget.
 */
function compressionEntries(
  kind: NativeActionKind,
  paths: string[],
  result: FinderCompressionResult
): Entering[] {
  const byPath = new Map<string, Entering>();
  for (const job of result.jobs) byPath.set(job.inputPath, { id: job.id, source: 'compressor' });
  for (const rejection of result.rejected) {
    const refusal = refusedItem(kind, rejection);
    byPath.set(rejection.inputPath, { id: refusal.id, source: 'refused', refusal });
  }
  const ordered: Entering[] = [];
  for (const requested of paths) {
    const entry = byPath.get(path.resolve(requested));
    if (entry && !ordered.includes(entry)) ordered.push(entry);
  }
  // Anything the order could not place (a path the queue spelled differently) still counts.
  for (const entry of byPath.values()) if (!ordered.includes(entry)) ordered.push(entry);
  return ordered;
}

/**
 * What the file-manager host shows: every run it asked for, across the three tools that
 * serve it, as one list with one summary.
 *
 * Only runs started through the native bridge are here — the window's own work is the
 * window's business — and only since the host last cleared the list. The tools keep their
 * own state; this holds ids and reads through, so the list can never disagree with what the
 * tools are actually doing.
 */
export class NativeActivity {
  private tracked: Tracked[] = [];
  private readonly dismissed = new Set<string>();
  /** When the current burst of work began: the first item added while nothing was running. */
  private batchStartedAt: number | null = null;

  constructor(
    private readonly sources: NativeActivitySources,
    private readonly now: () => number = Date.now
  ) {}

  /** Starts the runs and enters them in the feed. Throws what the source throws. */
  async submit(
    kind: NativeActionKind,
    paths: string[],
    format?: ImageConversionFormat
  ): Promise<NativeActionAccepted> {
    let ids: string[];
    if (kind === 'image-conversion') {
      const jobs = await this.sources.mediaActions.addImageConversions(
        paths,
        format as ImageConversionFormat
      );
      ids = this.trackMediaActions(jobs);
    } else if (kind === 'transcription') {
      const accepted = await this.sources.transcriptions.accept(paths);
      ids = this.track(
        'transcription',
        accepted.map(id => ({ id, source: 'transcription' }))
      );
    } else {
      const result = await this.sources.compressor.addFinderCompressions(paths, {
        trimStaticEdges: kind === 'compress-trim'
      });
      ids = this.track(kind, compressionEntries(kind, paths, result));
    }
    const items = this.items();
    const accepted = ids
      .map(id => items.find(item => item.id === id))
      .filter((item): item is NativeActivityItem => item !== undefined)
      .map(item => ({ id: item.id, kind: item.kind, status: item.status }));
    return { accepted: accepted.length, items: accepted };
  }

  /** Conversions started by the older `/native/media-actions/images/convert` route. */
  trackMediaActions(jobs: MediaActionJob[]): string[] {
    return this.track(
      'image-conversion',
      jobs.map(job => ({ id: job.id, source: 'media' }))
    );
  }

  snapshot(): NativeActivitySnapshot {
    const items = this.items();
    return { items, summary: this.summarize(items) };
  }

  /** Stops one item. `null` when the feed has no such item. */
  async cancelItem(id: string): Promise<boolean | null> {
    const entry = this.tracked.find(candidate => candidate.id === id);
    if (!entry) return null;
    if (isTerminalNativeActivityStatus(this.describer()(entry).status)) return false;
    return this.stop(entry);
  }

  /** Stops everything not yet settled. */
  async cancelAll(): Promise<number> {
    return this.stopWhere(item => !isTerminalNativeActivityStatus(item.status));
  }

  /** Takes every waiting item off the list of things to do; the running ones finish. */
  async finishAfterCurrent(): Promise<number> {
    return this.stopWhere(item => item.status === 'queued');
  }

  /** Drops the settled items. The ones still in progress stay. */
  clear(): void {
    const describe = this.describer();
    const settled = new Set(
      this.tracked
        .filter(entry => isTerminalNativeActivityStatus(describe(entry).status))
        .map(entry => entry.id)
    );
    this.drop(settled);
    if (!this.tracked.length) this.batchStartedAt = null;
  }

  private async stopWhere(select: (item: TrackedItem) => boolean): Promise<number> {
    // Queued first, so nothing behind a running item starts while that one is being stopped.
    const describe = this.describer();
    const chosen = this.tracked
      .map(entry => ({ entry, item: describe(entry) }))
      .filter(({ item }) => select(item))
      .sort((a, b) => Number(a.item.status !== 'queued') - Number(b.item.status !== 'queued'));
    let stopped = 0;
    for (const { entry } of chosen) if (await this.stop(entry)) stopped += 1;
    return stopped;
  }

  private stop(entry: Tracked): Promise<boolean> {
    switch (entry.source) {
      case 'media':
        return this.sources.mediaActions.cancel(entry.id);
      case 'compressor':
        return this.sources.compressor.cancel(entry.id);
      case 'transcription':
        return Promise.resolve(this.sources.transcriptions.cancel(entry.id));
      case 'refused':
        return Promise.resolve(false);
    }
  }

  private track(kind: NativeActionKind, entering: Entering[]): string[] {
    const ids = entering.map(entry => entry.id);
    // These ids are being entered right here, with their kind and in the host's order; the
    // pass must not adopt them first. (A poll that raced this submit may have; then they
    // are simply not fresh.)
    const describe = this.describer(new Set(ids));
    const fresh = entering.filter(({ id }) => !this.tracked.some(entry => entry.id === id));
    if (!fresh.length) return ids;
    const now = this.beginBurstIfIdle(describe);
    for (const { id, source, refusal } of fresh) {
      this.tracked.push({
        id,
        kind,
        source,
        createdAt: now,
        last: refusal ? { ...refusal, createdAt: now } : null
      });
    }
    this.trimSettled();
    return ids;
  }

  /** Starts a new burst for the remaining-time estimate when nothing is in progress. */
  private beginBurstIfIdle(describe: (entry: Tracked) => TrackedItem): number {
    const now = this.now();
    if (
      this.batchStartedAt === null ||
      this.tracked.every(entry => isTerminalNativeActivityStatus(describe(entry).status))
    ) {
      this.batchStartedAt = now;
    }
    return now;
  }

  /**
   * Enters Finder compressions this feed did not start: after an agent restart the queue
   * restores its batch and keeps draining it, and those files are still the person's Finder
   * request. Found by `origin: 'finder'`, not by remembered ids, which a restart loses. Only
   * live jobs: a settled one from an earlier run would come back after every restart, and one
   * the host already cleared stays cleared even if the window runs it again.
   */
  private adopt(
    jobs: ReadonlyMap<string, CompressionJob>,
    entering: ReadonlySet<string>,
    describe: (entry: Tracked) => TrackedItem
  ): void {
    const orphans = [...jobs.values()].filter(
      job =>
        (job.status === 'queued' || job.status === 'processing') &&
        !entering.has(job.id) &&
        !this.dismissed.has(job.id) &&
        !this.tracked.some(entry => entry.id === job.id)
    );
    if (!orphans.length) return;
    const now = this.beginBurstIfIdle(describe);
    for (const job of orphans) {
      this.tracked.push({
        id: job.id,
        kind: job.sourceTrim ? 'compress-trim' : 'compress',
        source: 'compressor',
        createdAt: now,
        last: null
      });
    }
  }

  /** Takes settled entries off the feed, remembering the compressor's so none is adopted back. */
  private drop(ids: ReadonlySet<string>): void {
    for (const entry of this.tracked) {
      if (entry.source === 'compressor' && ids.has(entry.id)) this.dismissed.add(entry.id);
    }
    for (const id of this.dismissed) {
      if (this.dismissed.size <= MAX_DISMISSED_IDS) break;
      this.dismissed.delete(id);
    }
    this.tracked = this.tracked.filter(entry => !ids.has(entry.id));
    this.sources.transcriptions.clear(ids);
  }

  private trimSettled(): void {
    const describe = this.describer();
    const settled = this.tracked.filter(entry =>
      isTerminalNativeActivityStatus(describe(entry).status)
    );
    if (settled.length <= MAX_SETTLED_ITEMS) return;
    this.drop(new Set(settled.slice(0, settled.length - MAX_SETTLED_ITEMS).map(e => e.id)));
  }

  /**
   * A describer for one pass over the feed. The tools' states are read once per pass, not
   * once per item. The compressor is read eagerly — only its Finder jobs, so it is cheap —
   * because the pass is also where jobs the feed lost track of are adopted.
   */
  private describer(entering: ReadonlySet<string> = new Set()): (entry: Tracked) => TrackedItem {
    let media: Map<string, MediaActionJob> | null = null;
    const compressor = new Map(this.sources.compressor.finderJobs().map(job => [job.id, job]));
    let transcriptionsFresh = false;
    const read = (entry: Tracked): TrackedItem | null => {
      switch (entry.source) {
        case 'media': {
          media ??= new Map(this.sources.mediaActions.state().jobs.map(job => [job.id, job]));
          const job = media.get(entry.id);
          return job ? mediaItem(job, entry.createdAt) : null;
        }
        case 'compressor': {
          const job = compressor.get(entry.id);
          return job ? compressorItem(job, entry.kind, entry.createdAt) : null;
        }
        case 'transcription':
          if (!transcriptionsFresh) {
            this.sources.transcriptions.refresh();
            transcriptionsFresh = true;
          }
          return this.sources.transcriptions.item(entry.id);
        case 'refused':
          return entry.last;
      }
    };
    const describe = (entry: Tracked) => this.describe(entry, read(entry));
    this.adopt(compressor, entering, describe);
    return describe;
  }

  private describe(entry: Tracked, current: TrackedItem | null): TrackedItem {
    if (current) {
      entry.last = current;
      return current;
    }
    // The tool has forgotten the job — dropped from its history, or removed in the window.
    // A settled view stays what it was; an unsettled one ended without finishing.
    const last = entry.last;
    if (last && isTerminalNativeActivityStatus(last.status)) return last;
    const lost: TrackedItem = {
      id: entry.id,
      kind: entry.kind,
      name: last?.name ?? '',
      inputPath: last?.inputPath ?? '',
      outputPath: null,
      status: 'cancelled',
      stage: null,
      progress: 100,
      errorCode: 'REMOVED',
      error: null,
      createdAt: entry.createdAt,
      startedAt: null
    };
    entry.last = lost;
    return lost;
  }

  private items(): NativeActivityItem[] {
    const now = this.now();
    const describe = this.describer();
    return this.tracked
      .map(describe)
      .map(({ startedAt, ...item }) => {
        const progress = isTerminalNativeActivityStatus(item.status)
          ? 100
          : clampProgress(item.progress);
        const measuring = item.status === 'processing' || item.stage === 'model';
        return {
          ...item,
          progress,
          etaSec: measuring ? extrapolateEta(progress, startedAt, now) : null
        };
      })
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  private summarize(items: NativeActivityItem[]): NativeActivitySnapshot['summary'] {
    const finished = items.filter(item => isTerminalNativeActivityStatus(item.status)).length;
    const running = items.filter(item => item.status === 'processing').length;
    const progress = items.length
      ? clampProgress(items.reduce((sum, item) => sum + item.progress, 0) / items.length)
      : 0;
    return {
      total: items.length,
      finished,
      running,
      progress,
      etaSec: this.batchEta(items)
    };
  }

  /**
   * The whole burst's remaining time, from the burst's own elapsed time and progress.
   *
   * Measured over the items of the current burst only: a list holding this morning's
   * finished files would otherwise read as mostly done, against a clock that started a
   * minute ago.
   */
  private batchEta(items: NativeActivityItem[]): number | null {
    const startedAt = this.batchStartedAt;
    if (startedAt === null) return null;
    const batch = items.filter(item => item.createdAt >= startedAt);
    if (!batch.some(item => !isTerminalNativeActivityStatus(item.status))) return null;
    const progress = batch.reduce((sum, item) => sum + item.progress, 0) / batch.length;
    return extrapolateEta(progress, startedAt, this.now());
  }
}
