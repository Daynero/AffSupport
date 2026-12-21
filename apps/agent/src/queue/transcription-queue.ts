import { randomUUID } from 'node:crypto';
import {
  TranscriptionAttemptJournal,
  transcriptionDiagnosticRunId,
  transcriptionFailureDetail,
  type TranscriptionFailureDetail
} from '../transcription/diagnostics.js';
import { access, constants, readdir, rm, stat, unlink } from 'node:fs/promises';
import { currentPlatform } from '../platform/platform.js';
import path from 'node:path';
import {
  TRANSCRIPTION_LIFECYCLE,
  canTransition,
  defaultTranscriptionSettings,
  isTranscribableFileName,
  isTranscriptionQualityMode,
  TRANSCRIPTION_QUALITY_MODES,
  type SelectionWarning,
  type SourceKind,
  type TranscriptionDocument,
  type TranscriptionErrorCode,
  type TranscriptionEventType,
  type TranscriptionJob,
  type TranscriptionJobStatus,
  type TranscriptionModelInfo,
  type TranscriptionMediaPreview,
  type TranscriptionQualityMode,
  type TranscriptionSettings,
  type TranscriptionState
} from '@video-compressor/shared';
import { probeDuration } from '../ffmpeg/tools.js';
import { activeGovernorOrNull } from '../power/spawn.js';
import { applicationSupportRoot } from '../files/support-dir.js';
import { selectionWarning } from './shared.js';
import { decideTransition } from './transitions.js';
import { transcribe, type TranscribeHandle } from '../whisper/transcriber.js';
import {
  probeLanguage,
  probeQuality,
  type LanguageProbeHandle,
  type LanguageProbeResult
} from '../whisper/language-probe.js';
import { ModelDownloader } from '../whisper/downloader.js';
import {
  downloadedModelPath,
  MODEL_DESCRIPTOR,
  modelPresent,
  WHISPER_MODELS
} from '../whisper/tools.js';
import {
  buildTextTranscriptionDocument,
  buildTranscriptionDocument,
  transcriptionDocumentsRoot,
  TranscriptionDocumentStore
} from '../transcription/document-store.js';
import type { PersistedTranscriptionState } from './transcription-store.js';
import { mediaMimeType } from '../transcription/media.js';
import { MediaPreviewManager, type PreviewSource } from '../transcription/media-preview.js';

/**
 * The one place a transcription's status changes.
 *
 * Nine sites wrote it directly and none of them agreed on what was legal from where — which
 * is how a run interrupted by a restart came to be recorded as `failed` here while the
 * compressor recorded the identical situation as `interrupted` (A12).
 *
 * A refusal leaves the job exactly as it was and answers false. The mechanism shipped
 * permissive and was switched to strict only after a full suite run reconciled the tables
 * against the edges the code actually takes; see `apps/agent/src/queue/transitions.ts`.
 */
function transitionJob(job: TranscriptionJob, next: TranscriptionJobStatus): boolean {
  if (!decideTransition(TRANSCRIPTION_LIFECYCLE, job.status, next)) return false;
  job.status = next;
  return true;
}

/**
 * How long shutdown waits for the active transcription to actually exit.
 *
 * Scaled by the resource limit, like every other wall-clock budget that covers
 * managed work: a throttled child needs proportionally longer to reach its own
 * exit path.
 */
const SHUTDOWN_GRACE_MS = 3_000;

/** Resolves when `work` settles, or when the (scaled) budget runs out. */
function settledWithin(work: Promise<unknown>, milliseconds: number): Promise<unknown> {
  const budget = activeGovernorOrNull()?.scaleTimeout(milliseconds) ?? milliseconds;
  return Promise.race([
    work.catch(() => undefined),
    new Promise(resolve => {
      const timer = setTimeout(resolve, budget);
      // A shutdown must never be held open by its own deadline.
      timer.unref();
    })
  ]);
}

/**
 * Whether a file can be listened to right now.
 *
 * Anything but a run in flight: a finished file is still on disk, and asking for its
 * language again is a fair thing to want. `analyzing` has not been probed for a duration
 * yet, and a queued or running job's language belongs to the run.
 */
function probeableStatus(status: TranscriptionJobStatus): boolean {
  return status !== 'analyzing' && status !== 'queued' && status !== 'processing';
}

/**
 * The language to hand Whisper for this run.
 *
 * An explicit request always wins. Otherwise a language already established for the file —
 * the probe's, or a person's correction — is used instead of `auto`, because it was
 * decided on thirty seconds of speech while Whisper's own detector reads whatever the
 * file happens to open with.
 */
export function languageForRun(job: TranscriptionJob): string {
  if (job.requestedLanguage && job.requestedLanguage !== 'auto') return job.requestedLanguage;
  if (job.languageSource === 'manual' || job.languageSource === 'probe') {
    return job.detectedLanguage ?? 'auto';
  }
  return 'auto';
}

/**
 * How long a run started before its own language probe finished waits for it.
 *
 * The probe takes a handful of seconds and its answer is the better one — it listens to
 * thirty seconds of speech rather than to whatever the first thirty seconds of the file
 * happen to contain. Past this the run goes ahead on automatic detection: a person who
 * pressed Transcribe is owed a running job, not a spinner.
 */
const LANGUAGE_PROBE_WAIT_MS = 20_000;

/** How much of a transcript the list shows: enough to recognise the file, not to read it. */
const PREVIEW_CHARACTERS = 220;
/** Least time between two progress frames for the same run. */
const PROGRESS_BROADCAST_MS = 500;

/**
 * The opening of a transcript, cut at a word.
 */

/**
 * One file, whatever the letter case.
 *
 * Windows and the default macOS volume do not tell `Clip.mp4` from `clip.mp4`; a
 * case-sensitive APFS volume does. So a match that differs only in case is confirmed by
 * asking the filesystem whether the two names are one inode.
 */
async function samePath(left: string, right: string): Promise<boolean> {
  const a = path.resolve(left);
  const b = path.resolve(right);
  if (a === b) return true;
  if (currentPlatform() === 'linux' || a.toLowerCase() !== b.toLowerCase()) return false;
  try {
    const [first, second] = await Promise.all([stat(a), stat(b)]);
    return first.dev === second.dev && first.ino === second.ino;
  } catch {
    return false;
  }
}

export function transcriptPreview(text: string): string {
  const flat = text.replace(/\s+/gu, ' ').trim();
  if (flat.length <= PREVIEW_CHARACTERS) return flat;
  const cut = flat.slice(0, PREVIEW_CHARACTERS);
  const space = cut.lastIndexOf(' ');
  return `${(space > PREVIEW_CHARACTERS / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Where the raw source media lives, for the token-gated media endpoint. */
export interface TranscriptionMediaSource {
  path: string;
  mimeType: string;
  fileName: string;
}

/** Whitelist current fields even if a caller restores a legacy object in memory. */
function originalJob(job: TranscriptionJob): TranscriptionJob {
  const keys = [
    'id',
    'attemptId',
    'inputPath',
    'fileName',
    'sourceKind',
    'sourceKey',
    'durationSeconds',
    'status',
    'progress',
    'phase',
    'requestedLanguage',
    'detectedLanguage',
    'languageSource',
    'languageConfidence',
    'languageCandidates',
    'languageSamples',
    'languageProbing',
    'quality',
    'audibleSeconds',
    'timed',
    'paused',
    'text',
    'characters',
    'preview',
    'error',
    'errorCode',
    'errorCause',
    'errorDetails',
    'batchId',
    'createdAt',
    'startedAt',
    'finishedAt'
  ] as const satisfies readonly (keyof TranscriptionJob)[];
  return Object.fromEntries(
    keys.filter(key => job[key] !== undefined).map(key => [key, job[key]])
  ) as unknown as TranscriptionJob;
}

type Notify = (event?: TranscriptionEventType) => void;
/** Told after every state change except a progress tick; see `onChange`. */
type ChangeListener = () => void;
/** ffmpeg + whisper binary availability; the model is tracked separately. */
export interface TranscriptionTooling {
  ffmpeg: boolean;
  whisper: boolean;
}

/**
 * In-memory queue that mirrors the compression pipeline: files are added,
 * validated, then transcribed strictly one at a time so a single whisper
 * process ever competes for CPU/GPU. State is broadcast through `notify`.
 */
export class TranscriptionQueue {
  private active: TranscribeHandle | null = null;
  /** Which job `active` belongs to, so a pause can name the run it means. */
  private activeJobId: string | null = null;
  /** Files waiting for the few-second language guess, oldest first. */
  private probeQueue: string[] = [];
  /** The one probe allowed to run at a time, and the job it belongs to. */
  private probing: { jobId: string; handle: LanguageProbeHandle } | null = null;
  /** Non-null while `drainProbes` is walking the queue; keeps it to one walker. */
  private probeLoop: Promise<void> | null = null;
  private inFlight = false;
  /** Uploaded temp files to unlink once their job leaves the queue. */
  private importedSources = new Set<string>();
  /** One downloader per speech model; the selected quality decides which one `state` shows. */
  private speechDownloaders: Record<TranscriptionQualityMode, ModelDownloader>;

  private documents: TranscriptionDocumentStore;
  private mediaPreviews: MediaPreviewManager;
  /**
   * Sidecar reads/writes for one job are serialized. Atomic rename prevents a
   * torn JSON file, while this lock additionally prevents two perfectly valid
   * snapshots from overwriting each other's language/generation updates.
   */
  private documentOperations = new Map<string, Promise<void>>();
  /** Ephemeral cloud-team jobs never enter the interactive or persisted list. */
  private teamJobIds = new Set<string>();
  private teamJobLanguages = new Map<string, string>();

  /** Bumped once per broadcast by the wrapper below, never at a call site. */
  private revision = 0;
  /** Identity of this agent process, stamped on every snapshot; see the shared type. */
  private instanceId: string | null = null;
  /** Wall-clock of the last progress broadcast, so the smoother's ticks are coalesced. */
  private lastProgressBroadcast = 0;
  /** Every broadcast goes through here, so no site can forget the increment. */
  private readonly notify: Notify;
  private readonly attemptJournals = new Map<string, TranscriptionAttemptJournal>();
  private readonly changeListeners = new Set<ChangeListener>();

  constructor(
    private tools: TranscriptionTooling,
    private notifyRaw: Notify,
    // Jobs/settings restored from the persisted transcription state (see
    // queue/transcription-store.ts), mirroring how JobQueue receives them.
    private jobs: TranscriptionJob[] = [],
    private settings: TranscriptionSettings = defaultTranscriptionSettings()
  ) {
    this.notify = ((event?: Parameters<Notify>[0]) => {
      // Progress frames are coalesced here, for every sender: the transcriber's smoother
      // and each frame is the whole state to every listener. Two a second is already more
      // than a bar can show; the next non-progress frame carries the final value anyway.
      if (event === 'transcription:progress') {
        const now = Date.now();
        if (now - this.lastProgressBroadcast < PROGRESS_BROADCAST_MS) return;
        this.lastProgressBroadcast = now;
      }
      this.revision += 1;
      this.notifyRaw(event);
      // Progress ticks change nothing a follower acts on (statuses, the model, the job list),
      // and they are the bulk of all frames.
      if (event !== 'transcription:progress') {
        for (const listener of this.changeListeners) listener();
      }
    }) as Notify;
    this.speechDownloaders = {
      fast: this.speechDownloader('fast'),
      accurate: this.speechDownloader('accurate')
    };
    this.documents = new TranscriptionDocumentStore(transcriptionDocumentsRoot());
    this.mediaPreviews = new MediaPreviewManager(
      process.env.AGENT_TRANSCRIBE_PREVIEWS_PATH ??
        path.join(applicationSupportRoot(), 'TranscriptionPreviews')
    );
    // Uploaded imports live under Application Support and survive restarts;
    // re-track them so removing a restored job still deletes its import copy.
    for (const job of this.jobs) {
      if (job.sourceKind === 'uploaded') this.importedSources.add(path.resolve(job.inputPath));
    }
    // Files restored from the last session have never been listened to. Deferred to a
    // microtask so the queue is fully built first, and so the boot's own work goes ahead of
    // a guess about a file nobody has started.
    queueMicrotask(() => this.resumeLanguageProbes());
  }

  private speechDownloader(quality: TranscriptionQualityMode): ModelDownloader {
    return new ModelDownloader(
      WHISPER_MODELS[quality],
      () => downloadedModelPath(quality),
      () => modelPresent(quality),
      () => this.notify(),
      () => {
        void this.pump();
        // The first model to land is also the first that can name a language.
        this.resumeLanguageProbes();
      }
    );
  }

  /** The downloader of the model the selected quality runs on. */
  private get downloader(): ModelDownloader {
    return this.speechDownloaders[this.settings.quality];
  }

  /**
   * Follows the queue without owning it — the file-manager bridge uses this to write its
   * transcript once a run it started completes. Returns the unsubscribe.
   */
  onChange(listener: ChangeListener): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /** One job as it stands, with its source path; null when it is not (or no longer) queued. */
  jobSnapshot(id: string): TranscriptionJob | null {
    const job = this.jobs.find(candidate => candidate.id === id);
    return job ? { ...originalJob(job), text: null } : null;
  }

  /** The install state of one speech model, whichever quality is selected. */
  speechModelStatus(quality: TranscriptionQualityMode): TranscriptionModelInfo {
    return this.speechDownloaders[quality].status();
  }

  /** Whether ffmpeg and whisper are both there; without them a queued job never runs. */
  toolsAvailable(): boolean {
    return this.tools.ffmpeg && this.tools.whisper;
  }

  setInstanceId(instanceId: string): void {
    this.instanceId = instanceId;
  }
  async sweepCaches(): Promise<{ previews: number }> {
    const previews = await this.mediaPreviews
      .sweepOrphans(new Set(this.jobs.map(job => job.id)))
      .catch(() => 0);
    return { previews };
  }

  /** The structured document for a known job, or null if none is stored yet. */
  async document(id: string): Promise<TranscriptionDocument | null> {
    const job = this.jobs.find(candidate => candidate.id === id);
    if (!job) return null;
    return this.withDocumentLock(id, async () => {
      const stored = await this.documents.load(id);
      if (stored) return stored;
      // Seamlessly migrate successful transcripts created before structured
      // sidecars existed. This remains a separate on-demand response and never
      // puts the old plain text back into SSE state.
      if (job.status !== 'completed' || job.text === null) return null;
      const fallback = buildTextTranscriptionDocument(job, MODEL_DESCRIPTOR.label);
      await this.documents.save(fallback).catch(() => {});
      return fallback;
    });
  }

  /** Locates the raw source media for the token-gated, range-capable endpoint. */
  async mediaSource(id: string): Promise<TranscriptionMediaSource | null> {
    const job = this.jobs.find(item => item.id === id);
    if (!job || job.status !== 'completed') return null;
    try {
      await access(job.inputPath, constants.R_OK);
    } catch {
      return null;
    }
    return { path: job.inputPath, mimeType: mediaMimeType(job.fileName), fileName: job.fileName };
  }

  async mediaPreviewStatus(id: string): Promise<TranscriptionMediaPreview | null> {
    const source = await this.previewSource(id);
    return source ? this.mediaPreviews.status(id, source) : null;
  }

  async prepareMediaPreview(id: string): Promise<TranscriptionMediaPreview | null> {
    const source = await this.previewSource(id);
    return source ? this.mediaPreviews.prepare(id, source) : null;
  }

  cancelMediaPreview(id: string): boolean {
    if (!this.jobs.some(job => job.id === id)) return false;
    this.mediaPreviews.cancel(id);
    return true;
  }

  async playbackMediaSource(id: string): Promise<TranscriptionMediaSource | null> {
    const source = await this.previewSource(id);
    if (!source) return null;
    return this.mediaPreviews.prepared(id, source);
  }

  private async previewSource(id: string): Promise<PreviewSource | null> {
    const job = this.jobs.find(item => item.id === id);
    const source = await this.mediaSource(id);
    if (!job || !source) return null;
    return { ...source, durationSeconds: job.durationSeconds };
  }

  private async withDocumentLock<T>(jobId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.documentOperations.get(jobId) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    const tail = current.then(
      () => undefined,
      () => undefined
    );
    this.documentOperations.set(jobId, tail);
    try {
      return await current;
    } finally {
      if (this.documentOperations.get(jobId) === tail) this.documentOperations.delete(jobId);
    }
  }

  state(): TranscriptionState {
    const model = this.downloader.status();
    return {
      revision: this.revision,
      ...(this.instanceId ? { instance: this.instanceId } : {}),
      // The browser operates exclusively on opaque job ids. Keep local source,
      // and diagnostic paths inside the agent process instead of exposing them
      // through state/SSE.
      jobs: this.jobs
        .filter(job => !this.teamJobIds.has(job.id))
        .map(job => ({
          ...originalJob(job),
          inputPath: '',
          text: null,
          errorDetails: null
        })),
      running: this.inFlight,
      tools: { ...this.tools, model: model.present },
      model,
      models: {
        fast: this.speechDownloaders.fast.status(),
        accurate: this.speechDownloaders.accurate.status()
      },
      settings: { language: this.settings.language, quality: this.settings.quality }
    };
  }

  persisted(): PersistedTranscriptionState {
    return {
      jobs: this.jobs
        .filter(job => !this.teamJobIds.has(job.id))
        .map(job => ({
          ...originalJob(job),
          text: null
        })),
      settings: { language: this.settings.language, quality: this.settings.quality }
    };
  }

  teamJob(sourceKey: string): TranscriptionJob | null {
    const job = this.jobs.find(candidate => candidate.sourceKey === sourceKey);
    return job && this.teamJobIds.has(job.id) ? { ...job } : null;
  }
  private stopping = false;
  /** Files stopped before they were probed: the language guess must not start for them. */
  private readonly unwanted = new Set<string>();
  /** Files from `addLocalTracked` still waiting for their probe, and the chain that runs it. */
  private pendingAdds = 0;
  private deferredProbes: Promise<void> = Promise.resolve();

  workActive(): boolean {
    return (
      this.inFlight ||
      this.pendingAdds > 0 ||
      TRANSCRIPTION_QUALITY_MODES.some(
        quality => this.speechDownloaders[quality].status().downloading
      )
    );
  }

  modelStatus(): TranscriptionModelInfo {
    return this.downloader.status();
  }
  startModelDownload(options: { quality?: TranscriptionQualityMode } = {}): void {
    void this.speechDownloaders[options.quality ?? this.settings.quality].start(randomUUID());
  }

  cancelModelDownload(): void {
    for (const quality of TRANSCRIPTION_QUALITY_MODES) this.speechDownloaders[quality].cancel();
  }

  setToolAvailability(tools: TranscriptionTooling): void {
    const changed = this.tools.ffmpeg !== tools.ffmpeg || this.tools.whisper !== tools.whisper;
    this.tools = { ...tools };
    if (changed) {
      // Files restored from the last session have never been probed; the tools only become
      // known here, which is the first moment one could have run.
      this.resumeLanguageProbes();
      this.notify();
    }
  }

  /** Every waiting file nothing has listened to yet, offered to the probe again. */
  private resumeLanguageProbes(): void {
    for (const job of this.jobs) {
      if (job.status !== 'ready') continue;
      // A language with no source behind it was recorded before the probe existed: it is a
      // label nobody can say anything about, so it is measured like a fresh file.
      if (job.detectedLanguage && job.languageSource !== undefined) continue;
      this.scheduleLanguageProbe(job);
    }
  }
  updateSettings(patch: Partial<TranscriptionSettings>): void {
    if (typeof patch.language === 'string' && patch.language)
      this.settings.language = patch.language;
    if (isTranscriptionQualityMode(patch.quality)) {
      const changed = patch.quality !== this.settings.quality;
      this.settings.quality = patch.quality;
      if (changed) queueMicrotask(() => void this.pump());
    }
    this.notify();
  }

  async add(paths: string[]): Promise<SelectionWarning[]> {
    const warnings: SelectionWarning[] = [];
    for (const inputPath of paths) {
      const warning = await this.addOne(inputPath, 'local', null);
      if (warning) warnings.push(warning);
    }
    return warnings;
  }

  async addUploaded(
    inputPath: string,
    fileName: string,
    sourceKey: string
  ): Promise<SelectionWarning[]> {
    const warning = await this.addOne(inputPath, 'uploaded', sourceKey, fileName);
    if (warning) {
      // The import copy is useless if it was rejected.
      await unlink(inputPath).catch(() => {});
      return [warning];
    }
    this.importedSources.add(path.resolve(inputPath));
    return [];
  }

  async addTeamUploaded(
    inputPath: string,
    fileName: string,
    sourceKey: string,
    language = this.settings.language
  ): Promise<SelectionWarning[]> {
    const warning = await this.addOne(inputPath, 'uploaded', sourceKey, fileName, language);
    if (warning) return [warning];
    const job = this.jobs.find(candidate => candidate.sourceKey === sourceKey);
    if (!job) return [selectionWarning(fileName, 'inaccessible', 'The file could not be read.')];
    this.importedSources.add(path.resolve(inputPath));
    return [];
  }

  /**
   * Adds one local file and says which job now stands for it.
   *
   * A caller that has to follow the run it asked for — the file-manager bridge — needs the
   * id, and for a file already in the list it needs the existing job's id rather than a
   * refusal: the person asked for this file's transcript, and the list already has a job
   * for exactly that file.
   */
  async addLocalTracked(
    inputPath: string
  ): Promise<{ jobId: string | null; warning: SelectionWarning | null }> {
    // Answers once the job is in the list, not once it has been probed: the file-manager
    // host is waiting for this answer, and a cold or slow ffprobe takes half a minute.
    return this.addOneTracked(inputPath, 'local', null, undefined, undefined, true);
  }

  private async addOne(
    inputPath: string,
    sourceKind: SourceKind,
    sourceKey: string | null,
    fileNameOverride?: string,
    teamLanguage?: string
  ): Promise<SelectionWarning | null> {
    return (
      await this.addOneTracked(inputPath, sourceKind, sourceKey, fileNameOverride, teamLanguage)
    ).warning;
  }

  private async addOneTracked(
    inputPath: string,
    sourceKind: SourceKind,
    sourceKey: string | null,
    fileNameOverride?: string,
    teamLanguage?: string,
    deferProbe = false
  ): Promise<{ jobId: string | null; warning: SelectionWarning | null }> {
    const refused = (warning: SelectionWarning, jobId: string | null = null) => ({
      jobId,
      warning
    });
    const fileName = fileNameOverride ?? path.basename(inputPath);
    if (!isTranscribableFileName(fileName)) {
      return refused(
        selectionWarning(fileName, 'unsupported-format', 'This file format is not supported.')
      );
    }
    if (sourceKind === 'local') {
      for (const job of this.jobs) {
        if (await samePath(job.inputPath, inputPath)) {
          return refused(
            selectionWarning(fileName, 'duplicate', 'This file is already in the queue.'),
            job.id
          );
        }
      }
    }
    try {
      await access(inputPath, constants.R_OK);
    } catch {
      return refused(selectionWarning(fileName, 'inaccessible', 'This file could not be read.'));
    }

    const job: TranscriptionJob = {
      id: randomUUID(),
      inputPath,
      fileName,
      sourceKind,
      sourceKey,
      durationSeconds: null,
      status: 'analyzing',
      progress: null,
      requestedLanguage: this.settings.language,
      detectedLanguage: null,
      text: null,
      characters: null,
      error: null,
      errorCode: null,
      errorDetails: null,
      batchId: null,
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null
    };
    this.jobs.push(job);
    if (teamLanguage) {
      this.teamJobIds.add(job.id);
      this.teamJobLanguages.set(job.id, teamLanguage);
      job.requestedLanguage = teamLanguage;
    }
    this.notify();

    if (deferProbe) {
      // One probe at a time, in the order the files were asked for.
      this.pendingAdds += 1;
      this.deferredProbes = this.deferredProbes
        .then(() => this.probeAdded(job))
        .then(
          () => {},
          () => {}
        )
        .finally(() => {
          this.pendingAdds -= 1;
        });
      return { jobId: job.id, warning: null };
    }
    return { jobId: (await this.probeAdded(job)) ? job.id : null, warning: null };
  }

  /** Takes a job just added from `analyzing` to `ready`; false when it was removed meanwhile. */
  private async probeAdded(job: TranscriptionJob): Promise<boolean> {
    // Probe duration so the progress bar has a denominator; a probe failure is
    // not fatal — whisper can still run, the bar just stays indeterminate.
    const durationSeconds = await probeDuration(job.inputPath).catch(() => null);
    // Removed while the probe ran: there is nothing to mark ready and nobody to tell.
    if (!this.jobs.includes(job)) return false;
    job.durationSeconds = durationSeconds;
    transitionJob(job, 'ready');
    if (!this.unwanted.delete(job.id)) this.scheduleLanguageProbe(job);
    this.notify();
    return true;
  }

  /**
   * Puts a freshly added file in line for the quick language guess.
   *
   * Skipped when the language is not in question — a person who chose one in the settings,
   * or a Team Workspace job that arrives with its own — because the row would then show
   * one language and the run would use another.
   */
  private scheduleLanguageProbe(job: TranscriptionJob): void {
    if (!this.tools.ffmpeg || !this.tools.whisper) return;
    if (probeQuality() === null) return;
    if (job.languageSource === 'manual') return;
    if (!probeableStatus(job.status)) return;
    if ((this.teamJobLanguages.get(job.id) ?? this.settings.language) !== 'auto') return;
    if (this.probeQueue.includes(job.id) || this.probing?.jobId === job.id) return;
    job.languageProbing = true;
    this.probeQueue.push(job.id);
    this.pumpProbes();
  }

  /** Starts the walker unless one is already going; every caller may call it blindly. */
  private pumpProbes(): void {
    if (this.probeLoop) return;
    this.probeLoop = this.drainProbes().finally(() => {
      this.probeLoop = null;
    });
  }

  private async drainProbes(): Promise<void> {
    while (this.probeQueue.length) {
      if (this.inFlight) return;
      const jobId = this.probeQueue.shift() as string;
      const job = this.jobs.find(item => item.id === jobId);
      if (!job || !probeableStatus(job.status) || job.languageSource === 'manual') {
        if (job && job.languageProbing) {
          delete job.languageProbing;
          this.notify();
        }
        continue;
      }
      const handle = probeLanguage({
        inputPath: job.inputPath,
        // The first fragment lands in a few seconds and the rest refine it; the row shows
        // each answer as it arrives instead of waiting for the last one.
        onPartial: partial => this.applyProbeResult(jobId, partial)
      });
      this.probing = { jobId, handle };
      let result: LanguageProbeResult;
      try {
        result = await handle.done;
      } catch {
        result = { language: null, confidence: null, candidates: [], samples: 0, cancelled: true };
      } finally {
        if (this.probing?.jobId === jobId) this.probing = null;
      }
      // Requeued by `settleLanguageProbe` when a run needed the machine: leave the row
      // saying it is still listening, because it is.
      if (this.probeQueue.includes(jobId)) continue;
      const current = this.jobs.find(item => item.id === jobId);
      if (!current) continue;
      delete current.languageProbing;
      this.applyProbeResult(jobId, result);
      this.notify();
    }
  }

  /**
   * Writes what the probe has heard so far onto the job.
   *
   * Called after every fragment and once more at the end. A person who named the language
   * while the probe listened outranks it, and so does the run itself when it got there
   * first — so an answer is only ever written where nothing has claimed the field yet.
   */
  private applyProbeResult(jobId: string, result: Omit<LanguageProbeResult, 'cancelled'>): void {
    const job = this.jobs.find(item => item.id === jobId);
    if (!job || !result.language) return;
    if (job.languageSource !== undefined && job.languageSource !== 'probe') return;
    job.detectedLanguage = result.language;
    job.languageSource = 'probe';
    if (result.confidence !== null) job.languageConfidence = result.confidence;
    // A single fragment is an answer, not a distribution; the popover only has something
    // to show once the probe went looking for a second opinion.
    if (result.candidates.length > 1 || result.samples > 1) {
      job.languageCandidates = result.candidates;
      job.languageSamples = result.samples;
    }
    this.notify();
  }

  /**
   * Clears the way for a run that is about to start.
   *
   * Its own probe is worth the short wait — it is seconds from an answer the run would
   * otherwise have to make for itself. Another file's is not: it is cancelled, put back in
   * line, and picked up when the machine is free again.
   */
  private async settleLanguageProbe(jobId: string): Promise<void> {
    const current = this.probing;
    if (!current) return;
    if (current.jobId !== jobId) {
      current.handle.cancel();
      if (!this.probeQueue.includes(current.jobId)) this.probeQueue.unshift(current.jobId);
      return;
    }
    await settledWithin(current.handle.done, LANGUAGE_PROBE_WAIT_MS);
  }

  /**
   * Records a person's own answer to "what language is this?".
   *
   * It outranks every guess and is what the next run is told to listen for, so a file the
   * detector called Azerbaijani is transcribed as the Uzbek it is. `auto` hands the
   * question back to the machine and asks it again.
   */
  setJobLanguage(id: string, language: string): boolean {
    const job = this.jobs.find(item => item.id === id);
    if (!job) return false;
    this.cancelLanguageProbe(id);
    delete job.languageCandidates;
    delete job.languageSamples;
    if (language === 'auto') {
      job.detectedLanguage = null;
      delete job.languageSource;
      delete job.languageConfidence;
      // "Detect it again" has to actually detect again — including for a file that has
      // already been transcribed, which is where the question usually comes up. Without
      // this the row was left saying "language unknown" with nothing able to answer it.
      this.scheduleLanguageProbe(job);
    } else {
      job.detectedLanguage = language;
      job.languageSource = 'manual';
      delete job.languageConfidence;
      delete job.languageProbing;
    }
    this.notify();
    return true;
  }

  /** Drops a file out of the probe queue, stopping its probe when that one is running. */
  private cancelLanguageProbe(id: string): void {
    this.probeQueue = this.probeQueue.filter(jobId => jobId !== id);
    if (this.probing?.jobId === id) {
      this.probing.handle.cancel();
      this.probing = null;
    }
    const job = this.jobs.find(item => item.id === id);
    if (job) delete job.languageProbing;
  }

  /**
   * Queues files to run.
   *
   * A quality named here applies to these files only and does not touch the setting: it is
   * how "try this one again with the full model" works without changing what the next drop
   * of files will get. A language named here does the same for the language: the
   * file-manager bridge always runs on automatic detection, whatever the window last chose.
   */
  async start(
    ids: string[],
    quality?: TranscriptionQualityMode,
    language?: string
  ): Promise<boolean> {
    // Asked of the table rather than listed here. The list this replaces named four states
    // and, the moment `interrupted` existed, was wrong by one: a run cut short by a restart
    // could not be started again, and the retry button reported a refusal with no way past.
    // `queued` is the question because that is where starting takes a job.
    const startable = this.jobs.filter(
      job => ids.includes(job.id) && canTransition(TRANSCRIPTION_LIFECYCLE, job.status, 'queued')
    );
    if (!startable.length) return false;
    const batchId = randomUUID();
    for (const job of startable) {
      transitionJob(job, 'queued');
      job.batchId = batchId;
      job.attemptId = randomUUID();
      this.attemptJournals.set(
        job.id,
        new TranscriptionAttemptJournal(
          job.id,
          job.attemptId,
          undefined,
          transcriptionDiagnosticRunId(job.id, job.sourceKey)
        )
      );
      job.progress = null;
      job.error = null;
      job.errorCode = null;
      delete job.errorCause;
      job.errorDetails = null;
      job.text = null;
      job.characters = null;
      delete job.preview;
      // What is known about the language survives a re-run: a probe listened to this exact
      // audio, and a person's correction is the whole point of having one. Only the
      // previous run's own guess is dropped, so the new run may reach a different one.
      if (job.languageSource === 'run') {
        job.detectedLanguage = null;
        delete job.languageSource;
        delete job.languageConfidence;
        delete job.languageCandidates;
        delete job.languageSamples;
      }
      job.finishedAt = null;
      delete job.paused;
      delete job.audibleSeconds;
      job.quality = quality ?? this.settings.quality;
      job.requestedLanguage =
        language ?? this.teamJobLanguages.get(job.id) ?? this.settings.language;
    }
    this.notify();
    void this.pump();
    return true;
  }

  cancel(id: string): boolean {
    const cancelled = this.cancelJob(id);
    if (cancelled) this.notify();
    return cancelled;
  }

  /**
   * Suspends or resumes the running transcription.
   *
   * Whisper has no pause of its own, so the child is held by the power governor
   * — it keeps its memory and its position and simply stops being scheduled.
   * Only the running job can be paused: a queued one is not costing anything
   * yet, and the caller that wants it to stay queued simply does not start it.
   */
  setPaused(id: string, paused: boolean): 'ok' | 'not-found' | 'unsupported' | 'retry' {
    const job = this.jobs.find(item => item.id === id);
    if (!job || job.status !== 'processing') return 'not-found';
    if (this.activeJobId !== id || !this.active) return 'not-found';
    // Resuming always succeeds: it releases a hold, and having none is the
    // state the caller asked for. Only a pause can find nothing to hold —
    // between two stages there is no child yet.
    const outcome = this.active.setPaused(paused);
    if (outcome === 'unsupported') return 'unsupported';
    // Between two stages there is no child yet; the hold is remembered and applies to the
    // next one, but the caller should not show a held interface over a stage that is
    // still starting — it can ask again in a moment.
    if (outcome === 'no-child') return 'retry';
    if (paused) job.paused = true;
    else delete job.paused;
    this.notify();
    return 'ok';
  }

  private cancelJob(id: string): boolean {
    const job = this.jobs.find(item => item.id === id);
    if (!job) return false;
    if (job.status === 'queued') {
      transitionJob(job, 'cancelled');
      this.attemptJournals.get(id)?.terminal('cancelled');
      this.attemptJournals.delete(id);
      this.stopJobSideWork(id);
      return true;
    }
    if (job.status === 'processing') {
      transitionJob(job, 'cancelled');
      delete job.paused;
      this.active?.cancel();
      this.stopJobSideWork(id);
      return true;
    }
    return false;
  }

  /**
   * Stops what runs for a file that was never started: the language guess, which is a
   * whisper of its own, and the preview. The file stays in the list, ready to run.
   */
  stopSideWork(id: string): void {
    const job = this.jobs.find(item => item.id === id);
    if (!job) return;
    if (job.status === 'analyzing') this.unwanted.add(id);
    this.stopJobSideWork(id);
    this.notify();
  }

  private stopJobSideWork(id: string): void {
    this.cancelLanguageProbe(id);
    this.mediaPreviews.cancel(id);
  }

  /**
   * Stops everything the user can see in one action. Queued jobs go first so
   * the pump cannot start another one while the active job is torn down, and
   * team jobs are skipped: they are invisible here, so a "stop all" in the
   * transcription tool must not kill Team Workspace work.
   */
  cancelAll(): number {
    const stoppable = (status: TranscriptionJobStatus) =>
      this.jobs
        .filter(job => job.status === status && !this.teamJobIds.has(job.id))
        .map(job => job.id);
    const ids = [...stoppable('queued'), ...stoppable('processing')];
    let stopped = 0;
    // One broadcast at the end: cancelling a long queue job by job would push a
    // full state frame per file down every open SSE connection.
    for (const id of ids) if (this.cancelJob(id)) stopped += 1;
    if (stopped) this.notify();
    return stopped;
  }

  async remove(id: string): Promise<boolean> {
    const job = this.jobs.find(item => item.id === id);
    if (!job) return false;
    if (job.status === 'processing') return false;
    this.cancelLanguageProbe(id);
    this.jobs = this.jobs.filter(item => item.id !== id);
    this.teamJobIds.delete(id);
    this.teamJobLanguages.delete(id);
    await this.cleanupSource(job);
    this.notify();
    return true;
  }

  async removeMany(ids: string[]): Promise<void> {
    const removable = this.jobs.filter(job => ids.includes(job.id) && job.status !== 'processing');
    if (!removable.length) return;
    const removableIds = new Set(removable.map(job => job.id));
    for (const id of removableIds) {
      this.cancelLanguageProbe(id);
    }
    this.jobs = this.jobs.filter(job => !removableIds.has(job.id));
    for (const id of removableIds) {
      this.teamJobIds.delete(id);
      this.teamJobLanguages.delete(id);
    }
    for (const job of removable) await this.cleanupSource(job);
    this.notify();
  }

  async clearCompleted(): Promise<void> {
    const cleared = this.jobs.filter(
      job => job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled'
    );
    if (!cleared.length) return;
    const clearedIds = new Set(cleared.map(job => job.id));
    for (const id of clearedIds) {
      this.cancelLanguageProbe(id);
    }
    this.jobs = this.jobs.filter(job => !clearedIds.has(job.id));
    for (const id of clearedIds) {
      this.teamJobIds.delete(id);
      this.teamJobLanguages.delete(id);
    }
    for (const job of cleared) await this.cleanupSource(job);
    this.notify();
  }

  async retry(id: string, quality?: TranscriptionQualityMode): Promise<boolean> {
    const job = this.jobs.find(item => item.id === id);
    // Same question, same table. A retry is a start that the interface labels differently.
    if (!job || !canTransition(TRANSCRIPTION_LIFECYCLE, job.status, 'queued')) return false;
    // The run again, as it was: a failure retried after the setting changed used to come
    // back in the other mode without anyone choosing that.
    return this.start([id], quality ?? job.quality ?? undefined);
  }

  sourcePath(id: string): string | null {
    return this.jobs.find(job => job.id === id)?.inputPath ?? null;
  }

  async shutdown(): Promise<void> {
    // A run still waiting to start must not start into a process that is leaving: nothing
    // would reap its whisper.
    this.stopping = true;
    for (const journal of this.attemptJournals.values())
      journal.terminal('interrupted', 'INTERRUPTED');
    this.attemptJournals.clear();
    this.cancelModelDownload();
    const active = this.active;
    active?.cancel();
    this.active = null;
    this.activeJobId = null;
    // Wait for whisper to actually be gone before the agent exits. Nothing
    // reaps a child of a process that has already left: an update handoff that
    // did not wait would strand a full-speed inference the replacement agent
    // has no handle on and no way to find, and the user would be left with a
    // hot machine and an app that reports itself idle. Bounded, because a
    // shutdown that hangs is its own failure — the spawn seam's SIGKILL
    // escalation is what makes the wait terminate.
    if (active) await settledWithin(active.done, SHUTDOWN_GRACE_MS);
    await this.mediaPreviews.close();
  }

  private async pump(): Promise<void> {
    if (this.inFlight || this.stopping) return;
    if (!this.tools.ffmpeg || !this.tools.whisper) return;
    const job = this.jobs.find(item => item.status === 'queued');
    if (!job) return;
    // The model the job was queued with; a job restored from before the setting existed
    // takes whatever is selected now.
    const quality = job.quality ?? this.settings.quality;
    const model = this.speechDownloaders[quality].status();
    if (!model.present) {
      // Still arriving: its completion pumps again. Gone for good — deleted from disk, or
      // its download cancelled — and the job would sit "queued" for the life of the process,
      if (model.downloading) return;
      // A refusal here would be a job neither running nor failing: no second pump, or the
      // two would chase each other through the microtask queue forever.
      if (!transitionJob(job, 'failed')) return;
      job.progress = null;
      job.error = 'The speech model for this run is not installed.';
      job.errorCode = 'MODEL_MISSING';
      this.attemptJournals.get(job.id)?.terminal('failure', 'MODEL_MISSING');
      this.attemptJournals.delete(job.id);
      job.errorDetails = 'MODEL_MISSING';
      job.finishedAt = Date.now();
      this.notify();
      queueMicrotask(() => void this.pump());
      return;
    }

    this.inFlight = true;
    const journal =
      this.attemptJournals.get(job.id) ??
      new TranscriptionAttemptJournal(
        job.id,
        (job.attemptId ??= randomUUID()),
        undefined,
        transcriptionDiagnosticRunId(job.id, job.sourceKey)
      );
    journal.stage('input');
    let failureDetail: TranscriptionFailureDetail | null = null;
    // A file the person started before its guess landed still gets it, and any other
    // file's probe steps aside for this run.
    const attemptId = job.attemptId;
    await this.settleLanguageProbe(job.id);
    // That wait lasts up to twenty seconds, and a stop can land inside it. The answer must
    // be read: a cancelled job whose run started anyway listened to the whole file while
    // the list said it was stopped, and nothing could stop it a second time.
    if (
      this.stopping ||
      job.attemptId !== attemptId ||
      !this.jobs.includes(job) ||
      !transitionJob(job, 'processing')
    ) {
      this.inFlight = false;
      this.notify();
      queueMicrotask(() => void this.pump());
      queueMicrotask(() => this.pumpProbes());
      return;
    }
    job.quality = quality;
    job.startedAt = Date.now();
    job.progress = null;
    this.notify();

    try {
      const handle = transcribe({
        inputPath: job.inputPath,
        // A language already established — probed from thirty seconds of speech, or named
        // by the person — is what the run listens for. Whisper's own detection reads
        // whatever the file opens with, which for a creative is as often music as speech.
        language: languageForRun(job),
        quality,
        // Already probed when the file was added; it turns the extract's own position into a
        // share, so the first seconds of a run report something instead of nothing.
        durationSeconds: job.durationSeconds ?? null,
        onPhase: phase => {
          if (job.status !== 'processing') return;
          journal.stage(phase);
          job.phase = phase;
          this.notify();
        },
        onProgress: value => {
          if (job.status !== 'processing') return;
          job.progress = value === null ? null : Math.min(99, value);
          // Coalesced in `notify`; the completed frame follows as a state event.
          this.notify('transcription:progress');
        },
        // Named minutes before the transcript exists, so a row that started with nothing
        // but a file name says what is being spoken while the run is still going.
        onLanguage: detected => {
          if (job.status !== 'processing') return;
          if (job.languageSource === 'manual' || job.detectedLanguage === detected) return;
          job.detectedLanguage = detected;
          job.languageSource = 'run';
          delete job.languageConfidence;
          // The run heard the whole file; the probe's four fragments no longer describe it.
          delete job.languageCandidates;
          delete job.languageSamples;
          this.notify();
        }
      });
      this.active = handle;
      this.activeJobId = job.id;
      const result = await handle.done;
      this.active = null;
      this.activeJobId = null;
      delete job.paused;

      // A cancel during the await flips job.status to 'cancelled'; TS still sees
      // the pre-await 'processing' literal, so widen before comparing. Don't
      // resurrect a cancelled job into completed/failed.
      const cancelledMidRun = (job.status as string) === 'cancelled';
      if (cancelledMidRun || result.cancelled) {
        transitionJob(job, 'cancelled');
        job.progress = null;
        job.finishedAt = Date.now();
      } else if (result.code === 0) {
        job.text = result.text;
        job.characters = result.text.length;
        job.preview = transcriptPreview(result.text);
        job.timed =
          result.words.some(word => word.endMs > word.startMs) &&
          (!result.reliability ||
            result.reliability.timedWords >= result.reliability.totalWords * 0.9);
        if (result.audibleSeconds !== null) job.audibleSeconds = result.audibleSeconds;
        // A person's correction is not overwritten by the run it drove.
        if (job.languageSource !== 'manual' && result.detectedLanguage) {
          job.detectedLanguage = result.detectedLanguage;
          if (job.languageSource !== 'probe') job.languageSource = 'run';
        }
        job.finishedAt = Date.now();
        journal.stage('save');
        job.phase = 'save';
        this.notify();
        // The structured document (segments + word timestamps) is what the reader,
        // is on disk.
        const saved = await this.withDocumentLock(job.id, async () => {
          const previous = await this.documents.load(job.id);
          await this.documents.save(
            buildTranscriptionDocument(job, result.modelLabel, result.words, result.reliability),
            () => (job.status as string) === 'processing'
          );
          // Cancellation may arrive during the rename itself. Restore the
          // previous valid result under the same lock before releasing it.
          if (!transitionJob(job, 'completed')) {
            if (previous) await this.documents.save(previous);
            else await this.documents.remove(job.id);
          }
        }).then(
          () => null,
          async (error: unknown) => {
            // Atomic save keeps the previous valid document on failure. The job
            // is marked failed, so that old result cannot masquerade as this run.
            return error instanceof Error ? error.message : String(error);
          }
        );
        if (saved !== null) {
          // `transitionJob` refuses for a job cancelled during the save; a refused job keeps
          // its own fields rather than being labelled with a failure it did not have.
          if (transitionJob(job, 'failed')) {
            job.progress = null;
            job.error = 'The transcript could not be saved to disk.';
            job.errorCode = 'DOCUMENT_WRITE_FAILED';
            job.errorDetails = `DOCUMENT_WRITE_FAILED: ${saved}`;
          }
          return;
        }
        if ((job.status as string) !== 'completed') {
          job.text = null;
          job.progress = null;
          return;
        }
        journal.stage('saved');
        job.progress = 100;
        // The sidecar is the transcript from here on; the copy in memory only served the
        // save, and kept for every finished file it was megabytes nothing read.
        job.text = null;
      } else if (transitionJob(job, 'failed')) {
        job.progress = null;
        job.errorCode = transcriptionRunErrorCode(result);
        job.error =
          job.errorCode === 'NO_AUDIO_TRACK'
            ? 'The file has no audio track.'
            : result.failedStage === 'extract'
              ? 'The audio track could not be prepared.'
              : 'The transcription engine failed.';
        failureDetail = transcriptionFailureDetail(result);
        job.errorCause = failureDetail.cause;
        job.errorDetails = result.stderr.slice(-4_000) || result.spawnErrorCode;
        job.finishedAt = Date.now();
      }
    } catch (error) {
      this.active = null;
      this.activeJobId = null;
      if (transitionJob(job, 'failed')) {
        job.progress = null;
        job.error = 'The transcription could not be completed.';
        job.errorCode = transcriptionThrownErrorCode(error);
        job.errorDetails = error instanceof Error ? error.message : String(error);
        job.finishedAt = Date.now();
      }
    } finally {
      journal.terminal(
        job.status === 'completed'
          ? 'success'
          : job.status === 'cancelled'
            ? 'cancelled'
            : 'failure',
        job.errorCode,
        job.status === 'failed' ? failureDetail : null
      );
      this.attemptJournals.delete(job.id);
      delete job.phase;
      this.inFlight = false;
      this.notify();
      queueMicrotask(() => void this.pump());
      // Files added while this one ran, and probes that stepped aside for it.
      queueMicrotask(() => this.pumpProbes());
    }
  }

  private async cleanupSource(job: TranscriptionJob): Promise<void> {
    // Drop the structured sidecar whenever a job leaves the queue.
    await this.withDocumentLock(job.id, () => this.documents.remove(job.id));
    await this.mediaPreviews.remove(job.id);
    if (job.sourceKind !== 'uploaded') return;
    const resolved = path.resolve(job.inputPath);
    if (!this.importedSources.has(resolved)) return;
    // Keep the import alive if another queued job still points at it.
    if (this.jobs.some(item => path.resolve(item.inputPath) === resolved)) return;
    this.importedSources.delete(resolved);
    await unlink(resolved).catch(() => {});
    // The upload landed in a directory of its own; an empty one left behind per removed
    // upload is how an imports folder fills with nothing.
    await rm(path.dirname(resolved), { recursive: false }).catch(() => {});
  }

  /**
   * Removes upload directories no job points at any more.
   *
   * An upload directory outlives its job when the agent is killed between the removal and
   * the unlink, or when an older build removed the file and not the folder. Run at boot,
   * beside the other sweeps; a directory a queued job still uses is never touched.
   */
  async sweepImports(importRoot: string): Promise<number> {
    let entries: string[];
    try {
      entries = await readdir(importRoot);
    } catch {
      return 0;
    }
    const inUse = new Set(
      this.jobs
        .filter(job => job.sourceKind === 'uploaded')
        .map(job => path.dirname(path.resolve(job.inputPath)))
    );
    let removed = 0;
    for (const entry of entries) {
      if (!entry.startsWith('import-')) continue;
      const directory = path.join(importRoot, entry);
      if (inUse.has(path.resolve(directory))) continue;
      const gone = await rm(directory, { recursive: true, force: true }).then(
        () => true,
        () => false
      );
      if (gone) removed += 1;
    }
    return removed;
  }
}

/**
 * The code for a run whisper or FFmpeg finished without a transcript (033 FR-007): a tool that
 * never started, the audio extract, or the recognizer itself.
 */
export function transcriptionRunErrorCode(result: {
  failedStage: 'extract' | 'transcribe' | null;
  spawnErrorCode: string | null;
  stderr: string;
}): TranscriptionErrorCode {
  if (result.spawnErrorCode) return 'MEDIA_TOOL_UNAVAILABLE';
  if (result.failedStage === 'extract' && /^NO_AUDIO_TRACK\b/u.test(result.stderr)) {
    return 'NO_AUDIO_TRACK';
  }
  if (/no space left on device/i.test(result.stderr)) return 'DISK_FULL';
  return result.failedStage === 'extract' ? 'AUDIO_EXTRACT_FAILED' : 'TRANSCRIBE_FAILED';
}

/**
 * The code for a run that threw. Only a cause the error itself names is a code; anything else
 * is left without one rather than guessed, and the web reports it as `unknown`.
 */
export function transcriptionThrownErrorCode(error: unknown): TranscriptionErrorCode | null {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? (error as { code?: unknown }).code
      : null;
  return code === 'ENOSPC' ? 'DISK_FULL' : null;
}
