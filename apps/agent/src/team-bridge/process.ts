import { diagnostics } from '../server/diagnostics-log.js';
import { stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  COMPRESSION_LIFECYCLE,
  COMPRESSION_ERROR_CODES,
  TRANSCRIPTION_ERROR_CODES,
  STITCH_ERROR_CODES,
  LANDING_ERROR_CODES,
  TEAM_ERROR_CODES,
  INSERTS_RUN_ERROR_CODES,
  LANDING_JOB_LIFECYCLE,
  PROCESS_INTERRUPTED,
  TRANSCRIPTION_LIFECYCLE,
  isSettled,
  type AgentSettings,
  type AgentSettingsPatch,
  type LandingSettings,
  type TeamAgentProcessRequest,
  type TeamFileOperationResult,
  landingSettingsFrom
} from '@video-compressor/shared';
import { parseSettingsPatch } from '../compressor/settings-validation.js';
import type { LandingOptimizer } from '../landing/optimizer.js';
import type { JobQueue } from '../queue/queue.js';
import { activeGovernorOrNull } from '../power/spawn.js';
import type { TranscriptionQueue } from '../queue/transcription-queue.js';
import { stripMetadataInPlace } from '../files/strip-metadata.js';
import { audioFingerprint } from './audio-fingerprint.js';
import type { TeamOperationEvents } from './events.js';
import type { RunJournal } from './run-journal.js';
import { TeamSourceIntegrityError, restitchPrepReport } from './transfer.js';
import { discoveryDescribesSource } from './source-integrity.js';
import type {
  DownloadedTeamSource,
  TeamResultUploadRequest,
  TeamSourceDownloadRequest
} from './transfer.js';

const DEFAULT_WATCHDOG_MS = 6 * 60 * 60 * 1000;
/**
 * How long a hold stands without being re-asserted by the page that took it.
 *
 * A browser does not always tell the agent it has gone: a reload leaves the
 * socket open and the request handler simply keeps running, which is why the
 * run itself survives a refresh. A *pause* must not survive one — nothing would
 * ever lift it, and a stopped child would sit on the machine until the app is
 * quit. So the interface re-asserts a pause it still wants, and a hold nobody
 * has spoken for in this long is let go.
 */
const PAUSE_LAPSE_MS = 120_000;
const JOB_OBSERVE_INTERVAL_MS = 75;
const CANCEL_SETTLE_MS = 5_000;

export interface TeamProcessRequest extends TeamAgentProcessRequest {
  transferUrl: string;
  cloudBaseUrl: string;
}

export interface TeamProcessDelegateInput {
  operationId: string;
  /** The space the job belongs to, when the caller knows it (030: the screen cache's scope). */
  teamId?: string | null;
  workspace: string;
  sourceFile: string;
  sourceSizeBytes: number;
  sourceVersion: string | null;
  sourceChecksum: string | null;
  options: unknown;
  signal: AbortSignal;
  onProgress: (progress: number) => void;
  /**
   * Offers a way to suspend this run's local work, and withdraws it (`null`)
   * once there is nothing left to suspend.
   *
   * A delegate that never calls it simply cannot be paused, and the bridge says
   * so rather than reporting a pause it did not perform — a landing
   * optimization, for instance, has no pausable child of its own.
   */
  pausable: (setPaused: ((paused: boolean) => boolean) | null) => void;
}

export interface TeamProcessDelegateResult {
  file: string;
  mimeType: string;
  sizeBytes: number;
  cleanup?: () => Promise<void>;
  /**
   * Anything the run had to work out for itself and that is worth keeping.
   *
   * 015 uses it for what an inspection found: the caller stores it, and the next member's
   * delivery of the same material skips the six to fourteen seconds it cost. The bridge only
   * carries it — it does not look inside, and it does not write it anywhere.
   */
  discovered?: unknown;
  /** 086: what the tail of a re-stitched video turned out to be (kind, source, failures). */
  tail?: unknown;
  /**
   * The language the run worked in, when the run is one that knows. The bridge
   * passes it to the caller with the result; it writes nothing itself.
   */
  sourceLanguage?: string;
  /**
   * 012 (T004): the decoded-audio fingerprint of the source, for a transcription. The bridge
   * hands it to the finalize call, which records it on the transcript companion and the video.
   */
  audioFingerprint?: string;
  /**
   * Called once when the run has ended, before `cleanup`. `again`: the file did not get into the
   * space and the same run may be asked for once more, so a tool that takes long to make it may
   * keep it for that.
   */
  settle?: (again: boolean) => Promise<void>;
}

export type TeamProcessDelegate = (
  input: TeamProcessDelegateInput
) => Promise<TeamProcessDelegateResult>;

export interface TeamProcessTransfer {
  downloadSource(
    request: TeamSourceDownloadRequest,
    signal: AbortSignal
  ): Promise<DownloadedTeamSource>;
  uploadResult(
    request: TeamResultUploadRequest,
    signal: AbortSignal
  ): Promise<TeamFileOperationResult>;
  ackUploadQuiescence?(request: {
    operationId: string;
    cloudBaseUrl: string;
    finalizeGrant: TeamAgentProcessRequest['finalizeGrant'];
  }): Promise<void>;
}

export interface TeamProcessBridgeOptions {
  transfer: TeamProcessTransfer;
  delegates: Readonly<Record<string, TeamProcessDelegate>>;
  events: TeamOperationEvents;
  watchdogMs?: number;
  /** Soty has begun to quit. The tools are ended one after another, before this bridge. */
  ending?: () => boolean;
  /** Remembers, across a kill, the runs whose caller repeats interrupted work. */
  journal?: RunJournal;
}

/** Whether a page is waiting for the answer, and so has to be told why the run ended. */
export interface TeamProcessCaller {
  page?: boolean;
}

/** In-process authority supplied by the protected native controller, never an HTTP body. */
export interface ProtectedTeamProcessExecution {
  transfer: TeamProcessTransfer;
  delegate: TeamProcessDelegate;
  signal: AbortSignal;
  authorize(): Promise<void>;
}

export interface TeamProcessPipelines {
  compressor: JobQueue;
  transcription: TranscriptionQueue;
  landing: LandingOptimizer;
}

export function createTeamProcessDelegates(
  pipelines: TeamProcessPipelines
): Record<string, TeamProcessDelegate> {
  return {
    compressor: compressionDelegate(pipelines.compressor, false),
    imageEmbedding: compressionDelegate(pipelines.compressor, true),
    transcription: transcriptionDelegate(pipelines.transcription),
    landingOptimizer: landingDelegate(pipelines.landing)
  };
}

interface ActiveProcess {
  controller: AbortController;
  /** Assigned the moment `#run` is called; nothing reads it before that. */
  promise: Promise<TeamFileOperationResult> | null;
  page: boolean;
  /** Somebody asked for the end, as opposed to Soty ending. */
  stopped: boolean;
  paused: boolean;
  /** Lets a hold go if the page that took it stops saying it still wants it. */
  lapse: ReturnType<typeof setTimeout> | null;
  /** What the running delegate offers, while it is in a phase that can be held. */
  pause: ((paused: boolean) => boolean) | null;
  /** Stops and restarts the run's wall-clock budget across a pause. */
  watchdog: { hold: () => void; resume: () => void } | null;
}

/** Coordinates a cloud-authorized team operation with an existing local tool. */
export class TeamProcessBridge {
  readonly #transfer: TeamProcessTransfer;
  readonly #delegates: Readonly<Record<string, TeamProcessDelegate>>;
  readonly #events: TeamOperationEvents;
  readonly #watchdogMs: number;
  readonly #active = new Map<string, ActiveProcess>();
  readonly #isEnding: () => boolean;
  readonly #journal: RunJournal | null;
  #closing = false;

  constructor(options: TeamProcessBridgeOptions) {
    this.#isEnding = options.ending ?? (() => false);
    this.#journal = options.journal ?? null;
    this.#transfer = options.transfer;
    this.#delegates = Object.freeze({ ...options.delegates });
    this.#events = options.events;
    this.#watchdogMs = positiveWatchdog(options.watchdogMs ?? DEFAULT_WATCHDOG_MS);
  }

  process(
    request: TeamProcessRequest,
    caller: TeamProcessCaller = {}
  ): Promise<TeamFileOperationResult> {
    // Said before the work is taken: the page waits for the next Soty and hands it over there.
    if (caller.page && this.#ending()) return Promise.reject(new Error('UPDATE_PENDING'));
    return this.#start(request, undefined, caller.page === true);
  }

  processProtected(
    request: TeamProcessRequest,
    execution: ProtectedTeamProcessExecution
  ): Promise<TeamFileOperationResult> {
    if (request.toolId !== 'restitch') return Promise.reject(new Error('PERMISSION_DENIED'));
    return this.#start(request, execution);
  }

  #start(
    request: TeamProcessRequest,
    execution?: ProtectedTeamProcessExecution,
    page = false
  ): Promise<TeamFileOperationResult> {
    validateRequest(request);
    if (request.toolId === 'translation') return Promise.reject(new Error('FEATURE_RETIRED'));
    const delegate = execution?.delegate ?? this.#delegates[request.toolId];
    if (!delegate) return Promise.reject(new Error('AGENT_UPDATE_REQUIRED'));
    if (this.#active.has(request.operationId)) {
      return Promise.reject(new Error('WRONG_STATE'));
    }

    const controller = new AbortController();
    const active: ActiveProcess = {
      controller,
      promise: null,
      page,
      stopped: false,
      paused: false,
      lapse: null,
      pause: null,
      watchdog: null
    };
    const abort = () => {
      this.#resume(active);
      controller.abort(execution?.signal.reason ?? new Error('PROCESS_CANCELED'));
    };
    execution?.signal.addEventListener('abort', abort, { once: true });
    if (execution?.signal.aborted) abort();
    const promise = this.#run(request, delegate, controller, active, execution);
    void promise
      .finally(() => execution?.signal.removeEventListener('abort', abort))
      .catch(() => undefined);
    active.promise = promise;
    this.#active.set(request.operationId, active);
    void promise
      .finally(() => {
        this.#active.delete(request.operationId);
      })
      .catch(() => undefined);
    return promise;
  }

  cancel(operationId: string): boolean {
    const active = this.#active.get(operationId);
    if (!active) return false;
    // A suspended process is not delivered its termination signal until it runs
    // again, so a cancel during a pause would otherwise wait for a resume that
    // is never coming.
    this.#resume(active);
    active.stopped = true;
    active.controller.abort(new Error('PROCESS_CANCELED'));
    return true;
  }

  /** Ends a run because Soty is ending, for a facade that is shut down before this bridge. */
  interrupt(operationId: string): void {
    this.#closing = true;
    const active = this.#active.get(operationId);
    if (!active) return;
    this.#resume(active);
    active.controller.abort(new Error('PROCESS_CANCELED'));
  }

  /**
   * Suspends or resumes the local work behind one operation.
   *
   * The run stays `running` as far as the cloud is concerned: the file is still
   * checked out, the grants are still spent, and only this machine's CPU is
   * given back. Nothing here is persisted: a pause belongs to the page that
   * pressed it, and `resume()` is what the route calls when that page goes
   * away — a run whose only means of being resumed has closed would otherwise
   * hold a suspended child for as long as the app stays open.
   */
  setPaused(operationId: string, paused: boolean): 'ok' | 'not-found' | 'unsupported' {
    const active = this.#active.get(operationId);
    if (!active) return 'not-found';
    if (!paused) {
      this.#resume(active);
      return 'ok';
    }
    // Asking again for a pause already in force is how the interface says it is
    // still there; it must not take a second hold.
    if (!active.paused) {
      if (!active.pause || !active.pause(true)) return 'unsupported';
      active.paused = true;
      active.watchdog?.hold();
    }
    this.#armLapse(active);
    return 'ok';
  }

  #armLapse(active: ActiveProcess): void {
    if (active.lapse) clearTimeout(active.lapse);
    active.lapse = setTimeout(() => this.#resume(active), PAUSE_LAPSE_MS);
    active.lapse.unref();
  }

  paused(operationId: string): boolean {
    return this.#active.get(operationId)?.paused === true;
  }

  /**
   * Lets a held run go again without touching the queue that held it.
   *
   * The work is deliberately not cancelled: the agent finishes and uploads the
   * result on its own, so a closed page loses nothing, while a pause it can no
   * longer lift would strand a stopped process indefinitely.
   */
  resume(operationId: string): void {
    const active = this.#active.get(operationId);
    if (active) this.#resume(active);
  }

  #resume(active: ActiveProcess): void {
    if (active.lapse) clearTimeout(active.lapse);
    active.lapse = null;
    if (!active.paused) return;
    active.paused = false;
    active.pause?.(false);
    active.watchdog?.resume();
  }

  busy(): boolean {
    return this.#active.size > 0;
  }

  supportedTools(): string[] {
    return Object.keys(this.#delegates).sort();
  }

  /** Soty is ending: a page's run that ends now was cut off, not stopped by anybody. */
  #ending(): boolean {
    return this.#closing || this.#isEnding();
  }

  async shutdown(): Promise<void> {
    this.#closing = true;
    for (const active of this.#active.values()) {
      // Resume first, for the same reason a cancel does: a stopped child never
      // sees the signal, and the agent would wait out its grace period.
      this.#resume(active);
      active.controller.abort(new Error('PROCESS_CANCELED'));
    }
    await Promise.allSettled(
      [...this.#active.values()].map(active => active.promise).filter(promise => promise !== null)
    );
  }

  async #run(
    request: TeamProcessRequest,
    delegate: TeamProcessDelegate,
    controller: AbortController,
    active: ActiveProcess,
    execution?: ProtectedTeamProcessExecution
  ): Promise<TeamFileOperationResult> {
    const transfer = execution?.transfer ?? this.#transfer;
    let downloaded: DownloadedTeamSource | null = null;
    let cleanupOutput: (() => Promise<void>) | null = null;
    let settleOutput: TeamProcessDelegateResult['settle'];
    /** Whether a file that was made is worth keeping for the same run asked for again. */
    let again = false;
    // Nothing reaches Drive before the upload call: a failure while this is
    // false is provably before any output exists (see ProcessFailure).
    let uploadStarted = false;
    // Scaled, not fixed — the same rule the landing bridge already follows.
    // This ceiling covers a compression or transcription that runs as a managed
    // child, so at a 20% limit the work legitimately takes roughly five times as
    // long, and an unscaled six-hour budget would abort a job for honouring the
    // user's own limit.
    const watchdog = pausableDeadline(
      activeGovernorOrNull()?.scaleTimeout(this.#watchdogMs) ?? this.#watchdogMs,
      () => controller.abort(new Error('PROCESS_TIMEOUT'))
    );
    // Paused time is not spent time: a run held for an hour has not been
    // running for an hour, and letting the budget expire during a pause would
    // fail work the person only meant to set aside.
    active.watchdog = watchdog;

    const journal = request.retryOf === undefined ? null : this.#journal;

    try {
      throwIfAborted(controller.signal);
      await execution?.authorize();
      await journal?.begin(request.operationId, request.retryOf ?? null);
      throwIfAborted(controller.signal);
      this.#events.update(request.operationId, {
        state: 'running',
        stage: 'downloading',
        progress: 0,
        errorCode: null
      });
      downloaded = await transfer.downloadSource(
        {
          operationId: request.operationId,
          transferUrl: request.transferUrl,
          grant: request.sourceGrant,
          ...(journal
            ? { onWorkspace: workspace => journal.note(request.operationId, { workspace }) }
            : {})
        },
        controller.signal
      );
      throwIfAborted(controller.signal);

      await execution?.authorize();
      throwIfAborted(controller.signal);
      this.#events.update(request.operationId, {
        stage: 'processing',
        progress: 20
      });
      const output = await delegate({
        operationId: request.operationId,
        workspace: downloaded.workspace,
        sourceFile: downloaded.file,
        sourceSizeBytes: downloaded.sizeBytes,
        sourceVersion: downloaded.sourceVersion,
        sourceChecksum: downloaded.sourceChecksum,
        options: request.options,
        signal: controller.signal,
        pausable: setPaused => {
          active.pause = setPaused;
          // A run paused before its local job existed is honoured the moment
          // one does, rather than quietly starting at full speed.
          if (active.paused && setPaused) setPaused(true);
        },
        onProgress: progress => {
          this.#events.update(request.operationId, {
            stage: 'processing',
            progress: 20 + clampProgress(progress) * 0.5
          });
        }
      });
      // First of all: a run stopped at this very moment still lets go of what it was given.
      cleanupOutput = output?.cleanup ?? null;
      settleOutput = output?.settle;
      throwIfAborted(controller.signal);
      validateDelegateResult(output);

      await execution?.authorize();
      throwIfAborted(controller.signal);
      // 073: what a tool makes lands in the space and from there in catalogs and on Facebook,
      // so it is uploaded clean whatever the person's local compressor switch says. Soty's own
      // file, patched in place in milliseconds; the size is read again because an image or a
      // re-mux can change it.
      const cleanSize = await cleanForUpload(output.file, output.sizeBytes, controller.signal);
      throwIfAborted(controller.signal);
      this.#events.update(request.operationId, {
        stage: 'uploading',
        progress: 70
      });
      uploadStarted = true;
      // Only a finding about the file this run downloaded: it is stored under that file's
      // version, and every later re-stitch of the video is cut by it.
      const restitchPrep =
        request.toolId === 'restitch'
          ? restitchPrepReport(output.discovered, downloaded.sourceVersion, downloaded.sizeBytes)
          : undefined;
      if (
        request.toolId === 'restitch' &&
        output.discovered &&
        !discoveryDescribesSource(output.discovered, downloaded.sizeBytes)
      )
        diagnostics.record('team', 'restitch_finding_dropped', {
          operationId: request.operationId,
          sourceBytes: downloaded.sizeBytes
        });
      const upload = transfer.uploadResult(
        {
          operationId: request.operationId,
          cloudBaseUrl: request.cloudBaseUrl,
          finalizeGrant: request.finalizeGrant,
          file: output.file,
          mimeType: output.mimeType,
          sizeBytes: cleanSize,
          ...(output.audioFingerprint ? { audioFingerprint: output.audioFingerprint } : {}),
          // 071: a background re-stitch (catalog round, launch) keeps what it read, as a
          // manual delivery always did, so the next one of the same video takes seconds.
          ...(restitchPrep ? { restitchPrep } : {}),
          onProgress: (completed, total) => {
            const ratio = total > 0 ? completed / total : 0;
            this.#events.update(request.operationId, {
              stage: 'uploading',
              progress: 70 + clampProgress(ratio * 100) * 0.25
            });
          },
          onWaiting: waiting => {
            this.#events.update(request.operationId, { stage: 'uploading', waiting });
            if (waiting)
              diagnostics.record('team', 'upload_waiting', {
                operationId: request.operationId,
                tool: request.toolId
              });
          }
        },
        controller.signal
      );
      let result: TeamFileOperationResult;
      let uploadOutcome: TeamFileOperationResult | null = null;
      try {
        result = await upload;
        uploadOutcome = result;
      } finally {
        // The parent can cancel the database child before the local uploader
        // notices. Only an agent that has awaited the upload promise may
        // authorize orphan cleanup; a missing receipt leaves recovery pending.
        if (
          uploadOutcome?.state !== 'succeeded' &&
          request.toolId === 'restitch' &&
          transfer.ackUploadQuiescence
        ) {
          // Redelivered until the server answers: for a catalog variant this
          // ack starts the server's lookup of the generated Drive id, so a lost
          // upload reply resolves minutes after the backend returns instead of
          // waiting for silence (beta 2026-11-11, gateway outage mid-upload).
          const ack = transfer.ackUploadQuiescence.bind(transfer);
          await deliverQuiescence(() =>
            ack({
              operationId: request.operationId,
              cloudBaseUrl: request.cloudBaseUrl,
              finalizeGrant: request.finalizeGrant
            })
          );
        }
      }
      again = result.state === 'failed';
      // The finalize reply is authoritative. A late local abort cannot undo
      // cloud success or rewrite an already committed terminal outcome.
      const sourceLanguage = output.sourceLanguage;

      this.#events.update(request.operationId, {
        stage: 'finalizing',
        progress: 96
      });
      await journal?.end(request.operationId, result.state === 'succeeded' ? 'done' : 'over');
      if (result.state === 'succeeded') {
        this.#events.update(request.operationId, {
          state: 'succeeded',
          stage: 'completed',
          progress: 100,
          errorCode: null
        });
      } else {
        this.#events.update(request.operationId, {
          state: result.state === 'canceled' ? 'canceled' : 'failed',
          stage: result.state === 'canceled' ? 'canceled' : 'failed',
          errorCode: result.state === 'canceled' ? 'PROCESS_CANCELED' : 'PROCESS_FAILED'
        });
      }
      return sourceLanguage ? { ...result, sourceLanguage } : result;
    } catch (error) {
      const reason = controller.signal.aborted
        ? abortCode(controller.signal)
        : request.toolId === 'inserts' && (error as NodeJS.ErrnoException | null)?.code === 'ENOSPC'
          ? 'INSERTS_DISK_FULL'
          : safeErrorCode(error);
      // The tools end before this bridge does, so the run may see its encoder die first; whatever
      // it saw, the cause is Soty's own end.
      const interrupted = active.page && !active.stopped && this.#ending();
      const code = interrupted ? PROCESS_INTERRUPTED : reason;
      await journal?.end(
        request.operationId,
        code === PROCESS_INTERRUPTED ? 'interrupted' : 'over'
      );
      const canceled =
        controller.signal.aborted &&
        code !== PROCESS_INTERRUPTED &&
        code !== 'PROCESS_RESULT_UNCERTAIN' &&
        code !== 'PERMISSION_DENIED';
      // A file the storage would not know again, or that cannot be sent clean, is made anew.
      again = !canceled && code !== 'CHECKSUM_MISMATCH' && code !== 'METADATA_STRIP_FAILED';
      // Never log provider bodies, credentials, source paths or raw error stacks.
      // The same safe code is carried by the operation snapshot for diagnosis.
      if (!canceled) console.error('[team-process] failed:', code);
      const snapshot = this.#events
        .snapshot()
        .operations.find(row => row.operationId === request.operationId);
      diagnostics.record('team', 'process_terminal', {
        operationId: request.operationId,
        tool: request.toolId,
        stage: snapshot?.stage ?? 'unknown',
        outcome: canceled ? 'canceled' : 'failed',
        errorCode: code,
        ...(error instanceof TeamSourceIntegrityError
          ? { sourceIntegrityReason: error.reason }
          : {})
      });
      this.#events.update(request.operationId, {
        state: canceled ? 'canceled' : 'failed',
        stage: canceled ? 'canceled' : 'failed',
        errorCode: code
      });
      throw processFailure(code, error, uploadStarted);
    } finally {
      watchdog.clear();
      // Nothing local is left to hold: transfers are not pausable, and pausing
      // an operation that has finished its work would hold nothing while
      // telling the person it had.
      active.pause = null;
      active.paused = false;
      if (active.lapse) clearTimeout(active.lapse);
      active.lapse = null;
      active.watchdog = null;
      await settleOutput?.(again).catch(() => undefined);
      await cleanupOutput?.().catch(() => undefined);
      await downloaded?.cleanup().catch(() => undefined);
    }
  }
}

/** Waits between deliveries of the upload-quiescence ack (about three minutes in all). */
export const QUIESCENCE_ACK_DELAYS_MS: readonly number[] = [
  2_000, 5_000, 10_000, 20_000, 30_000, 30_000, 30_000, 60_000
];
const QUIESCENCE_ACK_FINAL = new Set([
  'WRONG_STATE',
  'PERMISSION_DENIED',
  'INVALID_INPUT',
  'NOT_FOUND',
  'AUTH_REQUIRED'
]);
/** Best effort, bounded: a refusal or an exhausted budget leaves the server's
 * silence rule (2 minutes) to start the same reconcile. */
export async function deliverQuiescence(
  send: () => Promise<void>,
  delays: readonly number[] = QUIESCENCE_ACK_DELAYS_MS
): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await send();
      return true;
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (QUIESCENCE_ACK_FINAL.has(code) || attempt >= delays.length) return false;
      await delay(delays[attempt]!).catch(() => undefined);
    }
  }
}

/** A failed process run, with whether its output upload had begun. A run that
 * never started its upload cannot have produced an output anywhere, so even an
 * uncertain code (a lost authorization reply) is safe to report as failed. */
export type ProcessFailure = Error & { uploadStarted: boolean };
function processFailure(code: string, cause: unknown, uploadStarted: boolean): ProcessFailure {
  return Object.assign(new Error(code, { cause }), { uploadStarted });
}

function compressionDelegate(queue: JobQueue, embedding: boolean): TeamProcessDelegate {
  return async input => {
    const sourceKey = `team:${input.operationId}`;
    const settings = compressionSettings(queue, input.options, embedding);
    const warnings = await queue.addTeamUploaded(
      input.sourceFile,
      'team-source.mp4',
      sourceKey,
      settings
    );
    let job = queue.teamJob(sourceKey);
    if (warnings.length || !job) throw new Error('UNSUPPORTED_MEDIA');
    let handoff = false;
    try {
      if (!(await queue.start([job.id]))) throw new Error('WRONG_STATE');
      input.pausable(paused => queue.setPaused(job!.id, paused) === 'ok');
      job = await waitForTerminal({
        read: () => queue.teamJob(sourceKey),
        signal: input.signal,
        cancel: () => queue.cancel(job!.id),
        terminal: value => isSettled(COMPRESSION_LIFECYCLE, value.status),
        progress: value => input.onProgress(value.progress ?? 0)
      });
      if (input.signal.aborted || job.status === 'cancelled') throw new Error('PROCESS_CANCELED');
      // A codec the bundled FFmpeg cannot decode is the file's type, not a failure of this
      // computer: said as such, it does not invite a retry that would fail the same way.
      if (job.errorCode === 'UNSUPPORTED_CODEC') throw new Error('UNSUPPORTED_MEDIA');
      if (job.status !== 'completed' || !job.outputPath) throw new Error('PROCESS_FAILED');
      const output = await stat(job.outputPath);
      if (!output.isFile() || output.size < 1) throw new Error('INVALID_RESPONSE');
      handoff = true;
      return {
        file: job.outputPath,
        mimeType: 'video/mp4',
        sizeBytes: output.size,
        cleanup: async () => {
          await queue.discardTeamJob(job!.id);
        }
      };
    } finally {
      input.pausable(null);
      if (!handoff && job) await queue.discardTeamJob(job.id);
    }
  };
}

function compressionSettings(queue: JobQueue, value: unknown, embedding: boolean): AgentSettings {
  if (!record(value)) throw new Error('INVALID_INPUT');
  const current = queue.state().settings;
  // The range is the member's own choice in the compressor; a team task brings its own or has none.
  const own = { ...current.imageEmbedding };
  delete own.finalDurationRangeSeconds;
  const parsed = parseSettingsPatch(value as AgentSettingsPatch, own);
  if (!parsed.ok) throw new Error('INVALID_INPUT');
  const imageEmbedding = {
    ...own,
    ...(parsed.patch.imageEmbedding ?? {}),
    enabled: embedding
  };
  // 086: a video end needs no picture: it draws from the member's videos or Soty's shared ones.
  if (
    embedding &&
    !(imageEmbedding.endEnabled && imageEmbedding.endKind === 'video') &&
    imageEmbedding.startImages.length === 0 &&
    imageEmbedding.endImages.length === 0
  ) {
    throw new Error('EMBED_IMAGES_REQUIRED');
  }
  return {
    ...current,
    ...parsed.patch,
    outputMode: 'next-to-originals',
    outputFolder: null,
    imageEmbedding
  };
}

function transcriptionDelegate(queue: TranscriptionQueue): TeamProcessDelegate {
  return async input => {
    const options = record(input.options) ? input.options : null;
    if (!options) throw new Error('INVALID_INPUT');
    const allowedKeys = ['language'];
    const unknownKeys = Object.keys(options).filter(key => !allowedKeys.includes(key));
    const language = options.language ?? queue.state().settings.language;
    if (
      unknownKeys.length > 0 ||
      typeof language !== 'string' ||
      !/^(?:auto|[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)$/u.test(language)
    ) {
      throw new Error('INVALID_INPUT');
    }
    const tooling = queue.state().tools;
    if (!tooling.ffmpeg || !tooling.whisper || !tooling.model) {
      throw new Error('AGENT_REQUIRED');
    }

    const sourceKey = `team:${input.operationId}`;
    const warnings = await queue.addTeamUploaded(
      input.sourceFile,
      'team-source.mp4',
      sourceKey,
      language
    );
    let job = queue.teamJob(sourceKey);
    if (warnings.length || !job) throw new Error('UNSUPPORTED_MEDIA');
    let handoff = false;
    try {
      if (!(await queue.start([job.id]))) throw new Error('WRONG_STATE');
      input.pausable(paused => queue.setPaused(job!.id, paused) === 'ok');
      job = await waitForTerminal({
        read: () => queue.teamJob(sourceKey),
        signal: input.signal,
        cancel: () => queue.cancel(job!.id),
        terminal: value => isSettled(TRANSCRIPTION_LIFECYCLE, value.status),
        progress: value => input.onProgress(value.progress ?? 0)
      });
      if (input.signal.aborted || job.status === 'cancelled') throw new Error('PROCESS_CANCELED');
      if (job.status !== 'completed') throw new Error('PROCESS_FAILED');
      const document = await queue.document(job.id);
      const outputText =
        document?.segments.map(segment => segment.sourceText).join('\n') ?? job.text ?? '';
      const outputName = 'transcript.txt';
      const outputPath = path.join(input.workspace, outputName);
      await writeFile(outputPath, outputText || '\n', { encoding: 'utf8', mode: 0o600 });
      const output = await stat(outputPath);
      handoff = true;
      /*
       * What the run actually listened in. Whisper's own answer is preferred
       * over the request: a run asked for `auto` has no language until it has
       * finished, and a probe's correction beats what the settings happened to
       * hold. The space records that source language.
       */
      const heard = job.detectedLanguage ?? (language === 'auto' ? null : language);
      /*
       * 012 (T004): what the video sounds like, so the space can recognise the same speech in
       * another file and reuse its original transcript. Decoding audio is a small fraction of the run,
       * and a failure costs nothing but the fingerprint.
       */
      const fingerprint = await audioFingerprint({ file: input.sourceFile, signal: input.signal });
      return {
        file: outputPath,
        mimeType: 'text/plain',
        sizeBytes: output.size,
        ...(heard ? { sourceLanguage: heard } : {}),
        ...(fingerprint ? { audioFingerprint: fingerprint } : {}),
        cleanup: async () => {
          await queue.remove(job!.id);
        }
      };
    } finally {
      // The completed speech run no longer offers a pausable child.
      input.pausable(null);
      if (!handoff && job) await queue.remove(job.id);
    }
  };
}

function landingDelegate(optimizer: LandingOptimizer): TeamProcessDelegate {
  return async input => {
    const current = optimizer.state().settings;
    const settings = landingSettings(current, input.options);
    const jobId = await optimizer.prepareTeamZip(input.sourceFile, settings);
    let handoff = false;
    try {
      const started = optimizer.start([jobId]);
      const startGuard = started.then(ok => {
        if (!ok) throw new Error('WRONG_STATE');
        return new Promise<never>(() => undefined);
      });
      const job = await Promise.race([
        waitForTerminal({
          read: () => optimizer.teamJob(jobId),
          signal: input.signal,
          cancel: () => optimizer.cancel(jobId),
          terminal: value => isSettled(LANDING_JOB_LIFECYCLE, value.status),
          progress: value => input.onProgress(value.progress ?? 0)
        }),
        startGuard
      ]);
      if (input.signal.aborted) throw new Error('PROCESS_CANCELED');
      if (job.status !== 'completed' || !job.outputPath || !job.outputIsArchive) {
        throw new Error('PROCESS_FAILED');
      }
      const output = await stat(job.outputPath);
      if (!output.isFile() || output.size < 1) throw new Error('INVALID_RESPONSE');
      handoff = true;
      return {
        file: job.outputPath,
        mimeType: 'application/zip',
        sizeBytes: output.size,
        cleanup: async () => {
          await optimizer.remove(jobId);
        }
      };
    } finally {
      if (!handoff) await optimizer.remove(jobId);
    }
  };
}

function landingSettings(current: LandingSettings, value: unknown): LandingSettings {
  if (!record(value)) throw new Error('INVALID_INPUT');
  const allowed = new Set(['imageQuality', 'videoQuality', 'archive']);
  if (Object.keys(value).some(key => !allowed.has(key))) throw new Error('INVALID_INPUT');
  const imageQuality = value.imageQuality ?? current.imageQuality;
  const videoQuality = value.videoQuality ?? current.videoQuality;
  if (
    !['optimal', 'high'].includes(String(imageQuality)) ||
    !['optimal', 'high'].includes(String(videoQuality)) ||
    (value.archive !== undefined && value.archive !== true)
  ) {
    throw new Error('INVALID_INPUT');
  }
  // Everything else takes its default from one place, so a field added to the contract does
  // not silently arrive here as undefined.
  return landingSettingsFrom({ imageQuality, videoQuality, archive: true });
}

interface TerminalObserver<T> {
  read: () => T | null;
  signal: AbortSignal;
  cancel: () => boolean | Promise<boolean>;
  terminal: (value: T) => boolean;
  progress: (value: T) => void;
}

function waitForTerminal<T>(observer: TerminalObserver<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelDeadline: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (cancelDeadline) clearTimeout(cancelDeadline);
      observer.signal.removeEventListener('abort', abort);
      action();
    };
    const abort = () => {
      void Promise.resolve(observer.cancel()).catch(() => undefined);
      cancelDeadline = setTimeout(
        () => finish(() => reject(new Error('PROCESS_CANCELED'))),
        activeGovernorOrNull()?.scaleTimeout(CANCEL_SETTLE_MS) ?? CANCEL_SETTLE_MS
      );
      cancelDeadline.unref();
    };
    const tick = () => {
      const value = observer.read();
      if (!value) {
        finish(() =>
          reject(new Error(observer.signal.aborted ? 'PROCESS_CANCELED' : 'WRONG_STATE'))
        );
        return;
      }
      observer.progress(value);
      if (observer.terminal(value)) {
        finish(() => resolve(value));
        return;
      }
      timer = setTimeout(tick, JOB_OBSERVE_INTERVAL_MS);
      timer.unref();
    };
    observer.signal.addEventListener('abort', abort, { once: true });
    if (observer.signal.aborted) abort();
    tick();
  });
}

/**
 * A wall-clock deadline that can be stopped and started again.
 *
 * The remaining time is what is left of the budget, not what is left of the
 * original timer: a pause holds the clock rather than resetting it, so a run
 * cannot buy itself an unlimited budget by pausing repeatedly.
 */
function pausableDeadline(
  totalMs: number,
  onExpiry: () => void
): { hold: () => void; resume: () => void; clear: () => void } {
  let remaining = totalMs;
  let startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const arm = () => {
    startedAt = Date.now();
    timer = setTimeout(onExpiry, Math.max(1, remaining));
    timer.unref();
  };
  arm();
  return {
    hold: () => {
      if (!timer) return;
      clearTimeout(timer);
      timer = null;
      remaining = Math.max(1, remaining - (Date.now() - startedAt));
    },
    resume: () => {
      if (timer) return;
      arm();
    },
    clear: () => {
      if (timer) clearTimeout(timer);
      timer = null;
    }
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateRequest(request: TeamProcessRequest) {
  if (
    !/^[A-Za-z0-9._:-]{1,160}$/u.test(request.operationId) ||
    !/^[a-z][A-Za-z0-9_-]{0,63}$/u.test(request.toolId) ||
    typeof request.transferUrl !== 'string' ||
    typeof request.cloudBaseUrl !== 'string'
  ) {
    throw new Error('INVALID_INPUT');
  }
}

/**
 * 073: cleans a tool's output in place and returns the size to upload. A file that is not there
 * is not this step's failure to report — the upload that follows names it with its own code —
 * so it keeps the size the delegate reported; any other problem stops the upload.
 */
async function cleanForUpload(file: string, reportedSize: number, signal: AbortSignal) {
  try {
    await stripMetadataInPlace(file, { signal });
    return (await stat(file)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return reportedSize;
    throw error;
  }
}

function validateDelegateResult(result: TeamProcessDelegateResult) {
  if (
    !result ||
    typeof result.file !== 'string' ||
    result.file.length < 1 ||
    typeof result.mimeType !== 'string' ||
    !/^[\w.+-]+\/[\w.+-]+$/u.test(result.mimeType) ||
    !Number.isSafeInteger(result.sizeBytes) ||
    result.sizeBytes < 1
  ) {
    throw new Error('INVALID_RESPONSE');
  }
}

function clampProgress(progress: number) {
  return Number.isFinite(progress) ? Math.min(100, Math.max(0, progress)) : 0;
}

function positiveWatchdog(value: number) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('INVALID_INPUT');
  return value;
}

function abortCode(signal: AbortSignal) {
  return signal.reason instanceof Error && signal.reason.message === 'PROCESS_TIMEOUT'
    ? 'PROCESS_TIMEOUT'
    : signal.reason instanceof Error &&
        ['PROCESS_RESULT_UNCERTAIN', 'PERMISSION_DENIED'].includes(signal.reason.message)
      ? signal.reason.message
      : 'PROCESS_CANCELED';
}

const PROCESS_FAILURE_CODES = new Set<string>([
  ...TEAM_ERROR_CODES,
  ...COMPRESSION_ERROR_CODES,
  ...TRANSCRIPTION_ERROR_CODES,
  ...STITCH_ERROR_CODES,
  ...LANDING_ERROR_CODES,
  ...INSERTS_RUN_ERROR_CODES,
  PROCESS_INTERRUPTED
]);
function safeErrorCode(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (message === 'UNSUPPORTED_MEDIA' && error && typeof error === 'object' && 'reason' in error) {
    const reasons: Record<string, string> = {
      'video-codec': 'STITCH_PLAN_VIDEO_CODEC',
      'audio-codec': 'STITCH_PLAN_AUDIO_CODEC',
      'variable-frame-rate': 'STITCH_PLAN_VARIABLE_FRAME_RATE',
      container: 'STITCH_PLAN_CONTAINER',
      unreadable: 'STITCH_PLAN_UNREADABLE'
    };
    if (typeof error.reason === 'string' && Object.hasOwn(reasons, error.reason))
      return reasons[error.reason]!;
  }
  return PROCESS_FAILURE_CODES.has(message) ? message : 'PROCESS_FAILED';
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw signal.reason ?? new Error('PROCESS_CANCELED');
}
