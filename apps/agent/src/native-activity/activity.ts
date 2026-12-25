import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  isTerminalNativeActivityStatus,
  NATIVE_UNSUPPORTED_FORMAT,
  type CompressionJob,
  type ImageConversionFormat,
  type MediaActionJob,
  type NativeActionAccepted,
  type NativeActionKind,
  type NativeActivityItem,
  type NativeActivitySnapshot,
  type NativeActivityState,
  type NativeActivityStatus,
  type NativePreviewProgress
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
  /** Read on every poll, so live and uncopied; the feed copies what it keeps. */
  jobsView(): ReadonlyArray<Readonly<MediaActionJob>>;
  cancel(id: string): Promise<boolean>;
}

/** The parts of the compressor's `JobQueue` the feed reads and stops. */
export interface NativeCompressorSource {
  addFinderCompressions(
    paths: string[],
    options: {
      trimStaticEdges: boolean;
      onQueued?: (queued: FinderCompressionResult) => void;
      skip?: (jobId: string) => boolean;
    }
  ): Promise<FinderCompressionResult>;
  /** Every job marked `origin: 'finder'`, whoever is following it. Live, not copied. */
  finderJobs(): ReadonlyArray<Readonly<CompressionJob>>;
  cancel(id: string): Promise<boolean>;
}

export interface NativeActivitySources {
  mediaActions: NativeMediaActionSource;
  compressor: NativeCompressorSource;
  transcriptions: FinderTranscriptions;
  /** The background picture work, when there is any to show. */
  previews?: () => NativePreviewProgress | null;
}

/** `refused`: a path no tool took on. Its one view is fixed when it is entered. */
type Source = 'media' | 'compressor' | 'transcription' | 'refused';

interface Entering {
  id: string;
  source: Source;
  /** For `refused` only: the settled view, without its `createdAt` yet. */
  refusal?: Omit<TrackedItem, 'createdAt'>;
  /** For a conversion: the format it was asked for, which a retry asks for again. */
  format?: ImageConversionFormat;
}

interface Tracked {
  id: string;
  kind: NativeActionKind;
  source: Source;
  createdAt: number;
  format?: ImageConversionFormat;
  /** The last view the source gave, kept for when the source has forgotten the job. */
  last: TrackedItem | null;
}

/** What a retry came to; the route turns each into its answer. */
export type NativeRetryOutcome =
  | { outcome: 'retried'; accepted: NativeActionAccepted }
  | { outcome: 'not-found' }
  /** Still queued or running — or already being retried by an earlier press. */
  | { outcome: 'not-settled' }
  /** Settled, but the feed no longer knows which file it was. */
  | { outcome: 'not-retryable' };

/** A converter's word for "not an image it can read", in the feed's one spelling. */
const IMAGE_INPUT_UNSUPPORTED = 'INPUT_UNSUPPORTED';

/** Image conversions report no progress of their own; these steps are honest about that. */
function mediaItem(job: Readonly<MediaActionJob>, createdAt: number): TrackedItem {
  // A file that is not a raster image is the file's nature, not a fault: skipped, with the
  // code every other kind gives the same refusal.
  const unsupported = job.status === 'failed' && job.errorCode === IMAGE_INPUT_UNSUPPORTED;
  const status: NativeActivityStatus = unsupported ? 'skipped' : job.status;
  return {
    id: job.id,
    kind: 'image-conversion',
    name: path.basename(job.inputPath),
    inputPath: job.inputPath,
    outputPath: job.status === 'completed' ? job.outputPath : null,
    status,
    stage: status === 'processing' ? 'work' : null,
    progress: status === 'queued' ? 0 : status === 'processing' ? 50 : 100,
    errorCode: unsupported ? NATIVE_UNSUPPORTED_FORMAT : job.errorCode,
    error: job.error,
    createdAt,
    startedAt: job.startedAt
  };
}

function compressorStatus(job: Readonly<CompressionJob>): {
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
  job: Readonly<CompressionJob>,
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
    status: rejection.code === NATIVE_UNSUPPORTED_FORMAT ? 'skipped' : 'failed',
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
 *
 * The list is in the order things were asked for, and a retried item takes the place of the
 * one it replaces. The widget reads it twice a second, so `snapshot` touches no disk and
 * reads the tools' live state rather than their copies.
 */
export class NativeActivity {
  private tracked: Tracked[] = [];
  /** The same entries by id, for the lookups every poll and every action makes. */
  private readonly index = new Map<string, Tracked>();
  private readonly dismissed = new Set<string>();
  /** Ids a retry is being started for, so a second press does not start the file twice. */
  private readonly retrying = new Set<string>();
  /** Compressor jobs queued but not yet probed and started: waiting, not stuck. */
  private readonly starting = new Set<string>();
  /** Those of them stopped meanwhile, so the compressor does not start them. */
  private readonly stoppedEarly = new Set<string>();
  /** Compressor starts still going on after their request was answered. */
  private startsInFlight = 0;
  /** When the current burst of work began: the first item added while nothing was running. */
  private batchStartedAt: number | null = null;

  constructor(
    private readonly sources: NativeActivitySources,
    private readonly now: () => number = Date.now
  ) {}

  /** Whether accepted files are still on their way to a queue that would report them. */
  busy(): boolean {
    return this.startsInFlight > 0;
  }

  /**
   * Queues the runs and enters them in the feed. Resolves as soon as every file is queued or
   * refused — probing and starting go on after it. Throws what the source throws up to then.
   */
  async submit(
    kind: NativeActionKind,
    paths: string[],
    format?: ImageConversionFormat
  ): Promise<NativeActionAccepted> {
    const ids = this.track(kind, await this.start(kind, paths, format));
    return this.acceptedOf(ids);
  }

  /** Conversions started by the older `/native/media-actions/images/convert` route. */
  trackMediaActions(jobs: MediaActionJob[]): string[] {
    return this.track(
      'image-conversion',
      jobs.map(job => ({ id: job.id, source: 'media', format: job.targetFormat }))
    );
  }

  /** The kind of a listed item; null when the feed has no such item. */
  kindOf(id: string): NativeActionKind | null {
    return this.index.get(id)?.kind ?? null;
  }

  snapshot(): NativeActivitySnapshot {
    const now = this.now();
    // Not refreshed first: a refresh reads the speech model's presence from disk, and every
    // change the transcriptions care about reaches them through the queue's `onChange`.
    const describe = this.describer({ refresh: false });
    const batchStartedAt = this.batchStartedAt;
    const items: NativeActivityItem[] = [];
    let finished = 0;
    let running = 0;
    let progressSum = 0;
    let batchCount = 0;
    let batchProgressSum = 0;
    let batchOpen = false;
    for (const entry of this.tracked) {
      const view = describe(entry);
      const terminal = isTerminalNativeActivityStatus(view.status);
      const progress = terminal ? 100 : clampProgress(view.progress);
      const measuring = view.status === 'processing' || view.stage === 'model';
      // Built field by field: one object per item, and nothing internal (`startedAt`) on
      // the wire. The estimate runs from this item's own start, so a retry is timed afresh.
      items.push({
        id: view.id,
        kind: view.kind,
        name: view.name,
        inputPath: view.inputPath,
        outputPath: view.outputPath,
        status: view.status,
        stage: view.stage,
        progress,
        etaSec: measuring ? extrapolateEta(progress, view.startedAt, now) : null,
        errorCode: view.errorCode,
        error: view.error,
        createdAt: entry.createdAt
      });
      if (terminal) finished += 1;
      else if (view.status === 'processing') running += 1;
      progressSum += progress;
      if (batchStartedAt !== null && entry.createdAt >= batchStartedAt) {
        batchCount += 1;
        batchProgressSum += progress;
        if (!terminal) batchOpen = true;
      }
    }
    const total = items.length;
    const state: NativeActivityState = !total ? 'idle' : finished === total ? 'done' : 'running';
    const previews = this.sources.previews?.() ?? null;
    return {
      ...(previews ? { previews } : {}),
      items,
      summary: {
        total,
        finished,
        running,
        progress: total ? clampProgress(progressSum / total) : 0,
        // The whole burst's remaining time, over the current burst only: a list holding this
        // morning's finished files would otherwise read as mostly done, against a clock that
        // started a minute ago.
        etaSec: batchOpen
          ? extrapolateEta(batchProgressSum / batchCount, batchStartedAt, now)
          : null,
        state
      }
    };
  }

  /** Stops one item. `null` when the feed has no such item. */
  async cancelItem(id: string): Promise<boolean | null> {
    const entry = this.index.get(id);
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

  /**
   * Runs a settled item again: the same file, the same action, as a new item in the old
   * one's place. The old one leaves the list — its result, if any, stays on disk, and the
   * new run writes beside it under the next free name. Throws what the source throws.
   */
  async retry(id: string): Promise<NativeRetryOutcome> {
    const entry = this.index.get(id);
    if (!entry) return { outcome: 'not-found' };
    const item = this.describer()(entry);
    if (this.retrying.has(id) || !isTerminalNativeActivityStatus(item.status)) {
      return { outcome: 'not-settled' };
    }
    if (!item.inputPath || (entry.kind === 'image-conversion' && !entry.format)) {
      return { outcome: 'not-retryable' };
    }
    this.retrying.add(id);
    try {
      const entering = await this.start(entry.kind, [item.inputPath], entry.format);
      // Looked up after the wait: a clear in between may have taken the old item already,
      // and then the new one simply joins the end.
      const at = this.tracked.indexOf(entry);
      this.drop(new Set([id]));
      const ids = this.track(entry.kind, entering, at === -1 ? undefined : at);
      return { outcome: 'retried', accepted: this.acceptedOf(ids) };
    } finally {
      this.retrying.delete(id);
    }
  }

  /**
   * Where to show an item in the file manager: its result, then its source, for a caller
   * that tries each until one still exists. Null when the feed has no such item.
   */
  revealCandidates(id: string): string[] | null {
    const entry = this.index.get(id);
    if (!entry) return null;
    const item = this.describer()(entry);
    return [item.outputPath, item.inputPath].filter((value): value is string => Boolean(value));
  }

  /**
   * The folders the list's results are in, in list order, each with the files that can
   * stand for it. Without a single result yet — everything failed or was stopped — the
   * sources' folders, so the button still leads somewhere.
   */
  revealFolders(): string[][] {
    const describe = this.describer();
    const views = this.tracked.map(describe);
    const outputs = views.flatMap(view => (view.outputPath ? [view.outputPath] : []));
    const targets = outputs.length
      ? outputs
      : views.flatMap(view => (view.inputPath ? [view.inputPath] : []));
    const folders = new Map<string, string[]>();
    for (const target of targets) {
      const folder = path.dirname(target);
      const files = folders.get(folder);
      if (files) files.push(target);
      else folders.set(folder, [target]);
    }
    return [...folders.values()];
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

  private async start(
    kind: NativeActionKind,
    paths: string[],
    format?: ImageConversionFormat
  ): Promise<Entering[]> {
    if (kind === 'image-conversion') {
      const jobs = await this.sources.mediaActions.addImageConversions(
        paths,
        format as ImageConversionFormat
      );
      return jobs.map(job => ({ id: job.id, source: 'media', format: job.targetFormat }));
    }
    if (kind === 'transcription') {
      const accepted = await this.sources.transcriptions.accept(paths);
      return accepted.map(id => ({ id, source: 'transcription' }));
    }
    return this.startCompressions(kind, paths);
  }

  private startCompressions(kind: NativeActionKind, paths: string[]): Promise<Entering[]> {
    return new Promise((resolve, reject) => {
      let queued: string[] | null = null;
      const finish = (result: FinderCompressionResult | null) => {
        this.startsInFlight -= 1;
        if (queued) this.finishStarting(kind, queued, result);
      };
      this.startsInFlight += 1;
      this.sources.compressor
        .addFinderCompressions(paths, {
          trimStaticEdges: kind === 'compress-trim',
          onQueued: result => {
            queued = result.jobs.map(job => job.id);
            for (const id of queued) this.starting.add(id);
            resolve(compressionEntries(kind, paths, result));
          },
          skip: id => this.stoppedEarly.has(id)
        })
        .then(
          result => {
            finish(result);
            if (!queued) resolve(compressionEntries(kind, paths, result));
          },
          error => {
            // After the answer there is nobody to throw to: the jobs left unstarted read
            // as `NOT_STARTED` in the feed, which is what happened to them.
            finish(null);
            if (!queued) reject(error);
          }
        );
    });
  }

  private finishStarting(
    kind: NativeActionKind,
    queued: string[],
    result: FinderCompressionResult | null
  ): void {
    for (const id of queued) {
      this.starting.delete(id);
      // Stopped while the start itself was under way: stop what it started.
      if (this.stoppedEarly.delete(id)) void this.sources.compressor.cancel(id);
    }
    // A file the probe refused after it was queued: its item says why.
    for (const rejection of result?.rejected ?? []) {
      const entry = this.tracked.find(
        candidate =>
          candidate.source === 'compressor' &&
          queued.includes(candidate.id) &&
          candidate.last?.inputPath === rejection.inputPath
      );
      if (!entry) continue;
      this.freeze(entry, {
        ...refusedItem(kind, rejection),
        id: entry.id,
        createdAt: entry.createdAt
      });
    }
  }

  /** Fixes an item's view for good: its tool no longer speaks for it. */
  private freeze(entry: Tracked, view: TrackedItem): void {
    entry.source = 'refused';
    entry.last = view;
    this.dismissed.add(entry.id);
  }

  private acceptedOf(ids: string[]): NativeActionAccepted {
    const describe = this.describer();
    const items: NativeActionAccepted['items'] = [];
    for (const id of ids) {
      const entry = this.index.get(id);
      if (!entry) continue;
      items.push({ id, kind: entry.kind, status: describe(entry).status });
    }
    return { accepted: items.length, items };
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
        if (this.starting.has(entry.id) && entry.last) {
          this.stoppedEarly.add(entry.id);
          this.freeze(entry, {
            ...entry.last,
            status: 'cancelled',
            stage: null,
            progress: 100,
            startedAt: null
          });
          return Promise.resolve(true);
        }
        return this.sources.compressor.cancel(entry.id);
      case 'transcription':
        return Promise.resolve(this.sources.transcriptions.cancel(entry.id));
      case 'refused':
        return Promise.resolve(false);
    }
  }

  /** Enters new items at the end, or at `at` — the place of the item a retry replaces. */
  private track(kind: NativeActionKind, entering: Entering[], at?: number): string[] {
    const ids = entering.map(entry => entry.id);
    // These ids are being entered right here, with their kind and in the host's order; the
    // pass must not adopt them first. (A poll that raced this submit may have; then they
    // are simply not fresh.)
    const describe = this.describer({ entering: new Set(ids) });
    const fresh = entering.filter(({ id }) => !this.index.has(id));
    if (!fresh.length) return ids;
    const now = this.beginBurstIfIdle(describe);
    const added: Tracked[] = fresh.map(({ id, source, refusal, format }) => ({
      id,
      kind,
      source,
      createdAt: now,
      ...(format ? { format } : {}),
      last: refusal ? { ...refusal, createdAt: now } : null
    }));
    if (at === undefined) this.tracked.push(...added);
    else this.tracked.splice(at, 0, ...added);
    for (const entry of added) this.index.set(entry.id, entry);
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
    jobs: ReadonlyArray<Readonly<CompressionJob>>,
    entering: ReadonlySet<string>,
    describe: (entry: Tracked) => TrackedItem
  ): void {
    let orphans: Array<Readonly<CompressionJob>> | null = null;
    for (const job of jobs) {
      if (job.status !== 'queued' && job.status !== 'processing') continue;
      if (entering.has(job.id) || this.dismissed.has(job.id) || this.index.has(job.id)) continue;
      (orphans ??= []).push(job);
    }
    if (!orphans) return;
    const now = this.beginBurstIfIdle(describe);
    for (const job of orphans) {
      const entry: Tracked = {
        id: job.id,
        kind: job.sourceTrim ? 'compress-trim' : 'compress',
        source: 'compressor',
        createdAt: now,
        last: null
      };
      this.tracked.push(entry);
      this.index.set(entry.id, entry);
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
    for (const id of ids) this.index.delete(id);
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
   * once per item, and only for the tools the pass meets. The compressor's Finder jobs are
   * always walked, because the pass is also where jobs the feed lost track of are adopted.
   *
   * `refresh: false` is the poll path's: the transcriptions are read as they last
   * reconciled, which never touches the disk.
   */
  private describer(
    options: { entering?: ReadonlySet<string>; refresh?: boolean } = {}
  ): (entry: Tracked) => TrackedItem {
    const { entering = NO_IDS, refresh = true } = options;
    let media: Map<string, Readonly<MediaActionJob>> | null = null;
    const finderJobs = this.sources.compressor.finderJobs();
    let compressor: Map<string, Readonly<CompressionJob>> | null = null;
    let transcriptionsFresh = !refresh;
    const read = (entry: Tracked): TrackedItem | null => {
      switch (entry.source) {
        case 'media': {
          media ??= byId(this.sources.mediaActions.jobsView());
          const job = media.get(entry.id);
          return job ? mediaItem(job, entry.createdAt) : null;
        }
        case 'compressor': {
          compressor ??= byId(finderJobs);
          const job = compressor.get(entry.id);
          if (!job) return null;
          // Between its probe and the batch's start a job is `ready`: still waiting here.
          const waiting = job.status === 'ready' && !job.errorCode && this.starting.has(entry.id);
          return compressorItem(
            waiting ? { ...job, status: 'queued' } : job,
            entry.kind,
            entry.createdAt
          );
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
    this.adopt(finderJobs, entering, describe);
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
}

const NO_IDS: ReadonlySet<string> = new Set();

function byId<T extends { id: string }>(values: ReadonlyArray<T>): Map<string, T> {
  const map = new Map<string, T>();
  for (const value of values) map.set(value.id, value);
  return map;
}
