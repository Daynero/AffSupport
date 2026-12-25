import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { scaled, spawnTracked } from '../power/spawn.js';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  estimatedFinalImageDurationSeconds,
  isHeldScreen,
  jobConfigurationKey,
  type AgentEventType,
  type CompressionJob,
  type EstimateErrorCode
} from '@video-compressor/shared';
import { decoderUnavailable } from '../ffmpeg/decoder-support.js';
import { heldPictureBytes } from '../ffmpeg/held-picture.js';
import {
  buildEstimateArgs,
  buildHeldScreenPictureArgs,
  buildStaticEstimateArgs,
  heldScreenFrames
} from '../ffmpeg/presets.js';
import { ffmpegPath, ffprobePath } from '../ffmpeg/tools.js';
import {
  outputDimensions,
  outputFrameRate,
  refreshEstimateFromBreakdown
} from '../images/embedding.js';
import { ImageAssetError, ImageAssetStore } from '../images/store.js';
import { detectStaticEdgeTrims } from '../images/static-edges.js';
import { EstimateCache, estimateCacheKey } from './cache.js';
import { createSamplePlan, estimateBreakdownFromSamples } from './sampler.js';

/** The longest one sample may run before it counts as failed. */
const SAMPLE_DEADLINE_MS = 5 * 60_000;

type EstimatePatch = Partial<
  Pick<
    CompressionJob,
    | 'estimateStatus'
    | 'estimatedOutputBytes'
    | 'estimatedSavingPercent'
    | 'estimateRangeMinBytes'
    | 'estimateRangeMaxBytes'
    | 'estimateProgress'
    | 'estimateError'
    | 'estimateErrorCode'
    | 'estimateKey'
    | 'estimatePriorityOrder'
    | 'estimateBreakdown'
    | 'imageEmbedding'
  >
>;

export class EstimationWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private paused = false;
  private pumping = false;
  private generation = 0;
  private currentDone: Promise<void> | null = null;
  private currentJobId: string | null = null;
  private priorityPumping = false;
  private shuttingDown = false;
  private debounce: ReturnType<typeof setTimeout> | null = null;
  // Aborts the in-flight estimate's background media work (static-edge
  // detection and ffprobe) whose children are not tracked in `this.child`, so
  // invalidate/pause/cancel actually stop them instead of letting them run —
  // and burn CPU — to completion.
  private currentAbort: AbortController | null = null;
  /** Set when an FFmpeg sample could not even be started, so the failure says so. */
  private spawnFailed = false;
  /** Set when a sample's FFmpeg had no decoder it could use for the source's video. */
  private decoderMissing = false;

  constructor(
    private jobs: () => CompressionJob[],
    private update: (id: string, patch: EstimatePatch, event: AgentEventType) => void,
    private compressionRunning: () => boolean,
    private cache = new EstimateCache(),
    private imageStore = new ImageAssetStore(),
    private detectStaticEdges: typeof detectStaticEdgeTrims = detectStaticEdgeTrims
  ) {}

  async init() {
    await this.cache.load();
    this.schedule();
  }

  schedule(delay = 0) {
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = null;
      void this.pump();
    }, delay);
  }

  invalidate() {
    this.generation++;
    this.currentAbort?.abort();
    this.child?.kill('SIGTERM');
    for (const job of this.jobs()) {
      if (!['ready', 'analyzing'].includes(job.status)) continue;
      this.update(
        job.id,
        {
          estimateStatus: 'waiting',
          estimatedOutputBytes: null,
          estimatedSavingPercent: null,
          estimateRangeMinBytes: null,
          estimateRangeMaxBytes: null,
          estimateProgress: null,
          estimateError: null,
          estimateErrorCode: null,
          estimateKey: null,
          estimateBreakdown: null
        },
        'estimate:queued'
      );
    }
    this.schedule(450);
  }

  async pause() {
    this.paused = true;
    this.generation++;
    this.currentAbort?.abort();
    const child = this.child;
    child?.kill('SIGTERM');
    if (child) {
      setTimeout(() => {
        if (this.child === child) child.kill('SIGKILL');
      }, 2000).unref();
    }
    await this.currentDone;
  }

  resume() {
    this.paused = false;
    for (const job of this.jobs()) {
      if (job.status === 'ready' && job.estimateStatus === 'cancelled') {
        this.update(
          job.id,
          { estimateStatus: 'waiting', estimateError: null, estimateErrorCode: null },
          'estimate:queued'
        );
      }
    }
    this.schedule();
  }

  async runPrioritized() {
    if (this.priorityPumping || this.shuttingDown || this.compressionRunning()) return false;
    let processed = false;
    this.priorityPumping = true;
    try {
      while (!this.shuttingDown && !this.compressionRunning()) {
        const job = this.nextWaitingJob(true);
        if (!job) break;
        processed = true;
        const run = this.estimate(job, this.generation, true);
        this.currentDone = run;
        this.currentJobId = job.id;
        await run;
        this.currentDone = null;
        this.currentJobId = null;
      }
    } finally {
      this.priorityPumping = false;
      this.currentDone = null;
      this.currentJobId = null;
    }
    return processed;
  }

  cancelPrioritized(id: string) {
    if (this.currentJobId !== id) return;
    this.generation++;
    this.currentAbort?.abort();
    const child = this.child;
    child?.kill('SIGTERM');
    if (child) {
      setTimeout(() => {
        if (this.child === child) child.kill('SIGKILL');
      }, 2000).unref();
    }
  }

  async shutdown() {
    this.shuttingDown = true;
    this.paused = true;
    this.generation++;
    this.currentAbort?.abort();
    this.child?.kill('SIGTERM');
    await this.currentDone;
  }

  private async pump() {
    if (this.pumping || this.paused || this.compressionRunning()) return;
    this.pumping = true;
    try {
      while (!this.paused && !this.compressionRunning()) {
        const job = this.nextWaitingJob(false);
        if (!job) break;
        const run = this.estimate(job, this.generation, false);
        this.currentDone = run;
        this.currentJobId = job.id;
        await run;
        this.currentDone = null;
        this.currentJobId = null;
      }
    } finally {
      this.pumping = false;
      this.currentDone = null;
      this.currentJobId = null;
    }
  }

  private nextWaitingJob(prioritizedOnly: boolean) {
    // A stopped or failed job can be started again, so its estimate is worth
    // having; leaving those out is what left cancelled cards without one.
    const waiting = this.jobs().filter(
      job =>
        ['ready', 'queued', 'cancelled', 'failed', 'interrupted'].includes(job.status) &&
        job.estimateStatus === 'waiting'
    );
    const prioritized = waiting
      .filter(job => job.estimatePriorityOrder !== null)
      .sort((first, second) => first.estimatePriorityOrder! - second.estimatePriorityOrder!);
    return (
      prioritized[0] ??
      (prioritizedOnly
        ? undefined
        : waiting.find(job => job.status !== 'queued' && job.estimatePriorityOrder === null))
    );
  }

  private cancelled(id: string, generation: number, prioritized: boolean) {
    if (this.shuttingDown || generation !== this.generation || this.compressionRunning())
      return true;
    if (!prioritized) return this.paused;
    return this.jobs().find(job => job.id === id)?.estimatePriorityOrder === null;
  }

  private async estimate(job: CompressionJob, generation: number, prioritized: boolean) {
    let temporaryDirectory = '';
    const abort = new AbortController();
    this.currentAbort = abort;
    try {
      const source = await stat(job.inputPath).catch((error: unknown) => {
        throw new EstimateFailure(
          errnoOf(error) === 'ENOSPC' ? 'DISK_FULL' : 'SOURCE_NOT_FOUND',
          error
        );
      });
      let metadata: Awaited<ReturnType<typeof probe>> | null = null;
      if (job.imageEmbedding?.replaceExisting) {
        metadata = await probe(job.inputPath, abort.signal);
        const trims = await this.detectStaticEdges(
          job.inputPath,
          metadata.duration,
          job.sourceFrameRate ?? outputFrameRate(job),
          abort.signal
        );
        if (this.cancelled(job.id, generation, prioritized)) throw new Cancelled();
        if (
          trims.startSeconds !== job.imageEmbedding.sourceTrimStartSeconds ||
          trims.endSeconds !== job.imageEmbedding.sourceTrimEndSeconds
        ) {
          job.imageEmbedding = {
            ...job.imageEmbedding,
            sourceTrimStartSeconds: trims.startSeconds,
            sourceTrimEndSeconds: trims.endSeconds
          };
          this.update(job.id, { imageEmbedding: job.imageEmbedding }, 'state');
        }
      }
      const configurationKey = jobConfigurationKey(job.encoding, job.imageEmbedding);
      const key = estimateCacheKey(
        job.inputPath,
        source.size,
        source.mtimeMs,
        job.encoding,
        job.imageEmbedding
      );
      const cached = this.cache.get(key);
      if (this.cancelled(job.id, generation, prioritized)) throw new Cancelled();
      if (cached) {
        this.update(
          job.id,
          {
            estimatedOutputBytes: cached.estimatedOutputBytes,
            estimatedSavingPercent: cached.estimatedSavingPercent,
            estimateRangeMinBytes: cached.estimateRangeMinBytes,
            estimateRangeMaxBytes: cached.estimateRangeMaxBytes,
            estimateBreakdown: cached.estimateBreakdown,
            estimateStatus: 'estimated',
            estimateKey: configurationKey,
            estimateProgress: null,
            estimateError: null,
            estimateErrorCode: null,
            estimatePriorityOrder: null
          },
          'estimate:completed'
        );
        return;
      }

      metadata ??= await probe(job.inputPath, abort.signal);
      const sourceStart = job.imageEmbedding?.replaceExisting
        ? job.imageEmbedding.sourceTrimStartSeconds
        : 0;
      const sourceEnd = job.imageEmbedding?.replaceExisting
        ? job.imageEmbedding.sourceTrimEndSeconds
        : 0;
      const retainedDuration = Math.max(0, metadata.duration - sourceStart - sourceEnd);
      const plan = createSamplePlan(retainedDuration).map(sample => ({
        ...sample,
        start: sample.start + sourceStart
      }));
      if (!plan.length) {
        throw new EstimateFailure('ESTIMATE_DURATION_UNAVAILABLE', 'Duration is unavailable.');
      }
      const staticAsset = job.imageEmbedding?.endImage ?? job.imageEmbedding?.startImage ?? null;
      const totalSteps = plan.length + (staticAsset ? 1 : 0);
      if (this.cancelled(job.id, generation, prioritized)) throw new Cancelled();

      this.update(
        job.id,
        {
          estimateStatus: 'estimating',
          estimateKey: configurationKey,
          estimateProgress: { completed: 0, total: totalSteps },
          estimateError: null,
          estimateErrorCode: null
        },
        'estimate:started'
      );
      temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'local-video-estimate-'));
      this.spawnFailed = false;
      this.decoderMissing = false;
      const sizes: number[] = [];
      const durations: number[] = [];
      for (let index = 0; index < plan.length; index++) {
        if (this.cancelled(job.id, generation, prioritized)) throw new Cancelled();
        const sample = plan[index];
        const output = path.join(temporaryDirectory, `sample-${index}.h264`);
        const result = await this.runFfmpeg(
          buildEstimateArgs(
            job.inputPath,
            output,
            sample.start,
            sample.duration,
            job.encoding,
            job.sourceFrameRate
          )
        );
        if (this.cancelled(job.id, generation, prioritized)) throw new Cancelled();
        // Every other sample would fail the same way, each reading the whole file to do so.
        if (this.decoderMissing) {
          throw new EstimateFailure('UNSUPPORTED_CODEC', 'No decoder for the source video.');
        }
        if (result === 0) {
          sizes.push((await stat(output)).size);
          durations.push(sample.duration);
        }
        this.update(
          job.id,
          { estimateProgress: { completed: index + 1, total: totalSteps } },
          'estimate:progress'
        );
      }

      if (sizes.length < Math.max(1, Math.ceil(plan.length * 0.5))) {
        throw new EstimateFailure(
          this.spawnFailed ? 'MEDIA_TOOL_UNAVAILABLE' : 'ESTIMATE_SAMPLES_UNREADABLE',
          'Too few representative samples could be read.'
        );
      }
      let staticVideoBytesPerSecond = 0;
      if (staticAsset && job.imageEmbedding) {
        const dimensions = outputDimensions(job);
        if (!dimensions)
          throw new EstimateFailure(
            'ESTIMATE_IMAGE_DIMENSIONS_UNAVAILABLE',
            'Output dimensions are unavailable for the image estimate.'
          );
        const imagePath = await this.imageStore.validate(staticAsset);
        const sampled = async (args: string[], output: string) => {
          const result = await this.runFfmpeg(args);
          if (this.cancelled(job.id, generation, prioritized)) throw new Cancelled();
          if (result !== 0) {
            throw new EstimateFailure(
              this.spawnFailed ? 'MEDIA_TOOL_UNAVAILABLE' : 'ESTIMATE_IMAGE_SAMPLE_FAILED',
              'The static image sample could not be encoded.'
            );
          }
          return (await stat(output)).size;
        };
        const heldSeconds = job.imageEmbedding.endImage
          ? estimatedFinalImageDurationSeconds(job.imageEmbedding)
          : 0;
        if (isHeldScreen(heldSeconds)) {
          /*
           * A held final image is one full picture per group and an empty repeat for every
           * other frame, so its weight is two measured numbers and a count rather than a
           * rate sampled from six seconds of encoding. That sample priced every second of a
           * forty-minute image like the first six, and promised ten times the file that was
           * made. Two short runs — the picture with one repeat, and with sixty-one — give
           * both numbers as the finished file will carry them.
           */
          const frameRate = outputFrameRate(job);
          const sizeOf = (frames: number) => {
            const output = path.join(temporaryDirectory, `held-sample-${frames}.mp4`);
            return sampled(
              buildHeldScreenPictureArgs({
                imagePath,
                output,
                width: dimensions.width,
                height: dimensions.height,
                frameRate,
                frames,
                fitMode: job.imageEmbedding!.fitMode
              }),
              output
            );
          };
          const short = await sizeOf(2);
          const long = await sizeOf(62);
          const repeatBytes = Math.max(1, (long - short) / 60);
          const pictureBytes = Math.max(1, short - repeatBytes);
          staticVideoBytesPerSecond =
            heldPictureBytes(
              pictureBytes,
              repeatBytes,
              heldScreenFrames(heldSeconds, frameRate).frames
            ) / heldSeconds;
        } else {
          const staticDuration = 6;
          const output = path.join(temporaryDirectory, 'static-sample.h264');
          staticVideoBytesPerSecond =
            (await sampled(
              buildStaticEstimateArgs(
                imagePath,
                output,
                staticDuration,
                dimensions.width,
                dimensions.height,
                outputFrameRate(job),
                job.imageEmbedding.fitMode,
                job.encoding
              ),
              output
            )) / staticDuration;
        }
        this.update(
          job.id,
          { estimateProgress: { completed: totalSteps, total: totalSteps } },
          'estimate:progress'
        );
      }

      const audioBytesPerSecond = job.imageEmbedding
        ? 96_000 / 8
        : metadata.hasAudio
          ? metadata.audioBitrate / 8
          : 0;
      const estimateBreakdown = estimateBreakdownFromSamples(
        sizes,
        durations,
        audioBytesPerSecond,
        staticVideoBytesPerSecond
      );
      if (!estimateBreakdown) {
        throw new EstimateFailure('ESTIMATE_INSUFFICIENT_DATA', 'Not enough sample data.');
      }
      const estimatedJob: CompressionJob = { ...job, estimateBreakdown };
      if (!refreshEstimateFromBreakdown(estimatedJob)) {
        throw new EstimateFailure('ESTIMATE_INSUFFICIENT_DATA', 'Estimate unavailable.');
      }
      const estimate = {
        estimatedOutputBytes: estimatedJob.estimatedOutputBytes!,
        estimatedSavingPercent: estimatedJob.estimatedSavingPercent!,
        estimateRangeMinBytes: estimatedJob.estimateRangeMinBytes!,
        estimateRangeMaxBytes: estimatedJob.estimateRangeMaxBytes!,
        estimateBreakdown
      };
      await this.cache.set(key, { ...estimate, createdAt: Date.now() });
      if (this.cancelled(job.id, generation, prioritized)) throw new Cancelled();
      this.update(
        job.id,
        {
          ...estimate,
          estimateStatus: 'estimated',
          estimateKey: configurationKey,
          estimateProgress: null,
          estimateError: null,
          estimateErrorCode: null,
          estimatePriorityOrder: null
        },
        'estimate:completed'
      );
    } catch (error) {
      // Aborting the background media work (static-edge detection / ffprobe)
      // surfaces as an AbortError; treat it the same as an explicit Cancelled
      // so a superseded or paused estimate is not reported as "unavailable".
      const aborted = error instanceof Error && error.name === 'AbortError';
      if (error instanceof Cancelled || aborted) {
        const paused = this.paused && !prioritized;
        this.update(
          job.id,
          {
            estimateStatus: paused ? 'cancelled' : 'waiting',
            estimateProgress: null,
            estimateError: null,
            estimateErrorCode: null
          },
          paused ? 'estimate:cancelled' : 'estimate:queued'
        );
      } else {
        this.update(
          job.id,
          {
            estimateStatus: 'unavailable',
            estimateProgress: null,
            estimateError: error instanceof Error ? error.message : 'Estimate unavailable.',
            estimateErrorCode: estimateErrorCode(error),
            estimatePriorityOrder: null
          },
          'estimate:failed'
        );
      }
    } finally {
      if (this.currentAbort === abort) this.currentAbort = null;
      this.child = null;
      if (temporaryDirectory) {
        await rm(temporaryDirectory, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  private runFfmpeg(args: string[]) {
    return new Promise<number | null>(resolve => {
      const child = spawnTracked(ffmpegPath, args, { toolId: 'estimate' });
      this.child = child;
      /*
       * Both pipes are read to the end; only the last few kilobytes of the log are kept, to
       * tell a source FFmpeg cannot decode from one that merely failed. An unread pipe holds
       * 64 KB. A source FFmpeg cannot decode (AV1 on a Mac without AV1 hardware) logs three
       * lines for every packet of the whole file, the pipe fills, FFmpeg blocks writing its
       * next line and never exits, and the estimate queue waits on it until the agent
       * restarts. Measured on 1.8.5: one such sample sat for thirteen hours with 65 495 bytes
       * unread; SIGTERM alone does not end it.
       */
      child.stdout.resume();
      let log = '';
      child.stderr.on('data', chunk => {
        log = (log + chunk.toString()).slice(-4_000);
      });
      // A sample is a few seconds of video. One that is still running after this has
      // stopped making progress (a source volume that went away), and a failed sample is
      // already an outcome the estimate handles.
      const deadline = setTimeout(() => child.kill('SIGKILL'), scaled(SAMPLE_DEADLINE_MS));
      deadline.unref();
      child.on('error', () => {
        clearTimeout(deadline);
        this.spawnFailed = true;
        resolve(null);
      });
      child.on('close', code => {
        clearTimeout(deadline);
        if (code !== 0 && decoderUnavailable(log)) this.decoderMissing = true;
        resolve(code);
      });
    });
  }
}

class Cancelled extends Error {}

/** FFprobe's failure, told apart from a tool that never started. */
class ProbeFailure extends Error {
  constructor(readonly code: 'MEDIA_TOOL_UNAVAILABLE' | 'ESTIMATE_PROBE_FAILED') {
    super('FFprobe could not determine duration.');
  }
}

/**
 * A failure the estimator can name (033 FR-007). The message stays the sentence it always was;
 * the code is what analytics reads.
 */
export class EstimateFailure extends Error {
  constructor(
    readonly code: EstimateErrorCode,
    cause: unknown
  ) {
    super(
      typeof cause === 'string' ? cause : cause instanceof Error ? cause.message : code,
      cause instanceof Error ? { cause } : undefined
    );
  }
}

function errnoOf(error: unknown): unknown {
  return error && typeof error === 'object' && 'code' in error
    ? (error as { code?: unknown }).code
    : null;
}

/**
 * The code for a failed estimate, or null when nothing names the cause — the web then reports
 * `unknown` rather than a guess.
 */
export function estimateErrorCode(error: unknown): EstimateErrorCode | null {
  if (error instanceof EstimateFailure) return error.code;
  if (error instanceof ImageAssetError) {
    return error.code === 'IMAGE_DAMAGED' || error.code === 'IMAGE_UNAVAILABLE' ? error.code : null;
  }
  if (error instanceof ProbeFailure) return error.code;
  if (errnoOf(error) === 'ENOSPC') return 'DISK_FULL';
  return null;
}

function probe(input: string, signal?: AbortSignal) {
  return new Promise<{ duration: number; audioBitrate: number; hasAudio: boolean }>(
    (resolve, reject) => {
      if (signal?.aborted) {
        reject(probeAborted());
        return;
      }
      // ffprobe reads container metadata and exits; managing a sub-second probe
      // would cost more than it saves. It goes through the same seam so the
      // import ban stays enforceable.
      const process = spawnTracked(
        ffprobePath,
        [
          '-v',
          'error',
          '-show_entries',
          'format=duration:stream=codec_type,bit_rate',
          '-of',
          'json',
          input
        ],
        { toolId: 'estimate-probe' }
      );
      const onAbort = () => process.kill('SIGKILL');
      signal?.addEventListener('abort', onAbort, { once: true });
      const detach = () => signal?.removeEventListener('abort', onAbort);
      let output = '';
      process.stdout.on('data', data => {
        output += data;
      });
      process.on('error', () => {
        detach();
        reject(new ProbeFailure('MEDIA_TOOL_UNAVAILABLE'));
      });
      process.on('close', code => {
        detach();
        if (signal?.aborted) {
          reject(probeAborted());
          return;
        }
        try {
          if (code !== 0) throw new Error();
          const value = JSON.parse(output);
          const duration = Number(value.format?.duration);
          if (!Number.isFinite(duration) || duration <= 0) throw new Error();
          const audio = value.streams?.find(
            (stream: { codec_type: string }) => stream.codec_type === 'audio'
          );
          resolve({
            duration,
            audioBitrate: Number(audio?.bit_rate) || 128_000,
            hasAudio: Boolean(audio)
          });
        } catch {
          reject(new ProbeFailure('ESTIMATE_PROBE_FAILED'));
        }
      });
    }
  );
}

/** Rejection raised when a probe is cancelled through its AbortSignal. */
function probeAborted() {
  const error = new Error('Probe was cancelled.');
  error.name = 'AbortError';
  return error;
}
