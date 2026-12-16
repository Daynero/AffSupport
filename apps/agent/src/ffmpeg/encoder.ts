import path from 'node:path';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { EncodingSettings, JobImageEmbedding } from '@video-compressor/shared';
import type { EndVideoTail } from '../compressor/end-video-tail.js';
import { activeGovernorOrNull, spawnManaged, type ManagedSpawnGovernor } from '../power/spawn.js';
import { buildHeldPicture, type HeldStep } from './held-picture.js';
import { managedToolRunner } from './managed-run.js';
import {
  HELD_SCREEN_TIMESCALE,
  buildEmbeddedFfmpegArgs,
  buildFfmpegArgs,
  buildHeldScreenMuxArgs,
  buildHeldScreenPictureArgs,
  heldFinalImageSeconds,
  heldScreenFrames,
  type SourceWindow
} from './presets.js';
import { buildConcatArgs, concatListContents } from './stitch-presets.js';
import { concatSegmentDuration, ffmpegPath, probeText } from './tools.js';

export interface EncodeResult {
  code: number | null;
  stderr: string;
  cancelled: boolean;
  spawnErrorCode: string | null;
  /**
   * 086: what the job's tail turned out to be, when it was meant to be a video. `none`: no video
   * could be read and there was no picture to fall back to, so the file ends with the body.
   */
  tail?: { kind: 'video' | 'image' | 'none'; source?: 'own' | 'global'; failures: string[] };
}

export interface EncodeEmbeddingOptions {
  sourceStartSeconds: number;
  sourceDurationSeconds: number;
  sourceHasAudio: boolean;
  width: number;
  height: number;
  frameRate: number;
  imageEmbedding: JobImageEmbedding;
  startImagePath: string | null;
  endImagePath: string | null;
  /** 086: the video the tail is cut from; `endImagePath` is then only what it falls back to. */
  tailVideo?: EndVideoTail;
}

/** The video track timescale both halves of a join are written with. */
const JOIN_TIMESCALE = HELD_SCREEN_TIMESCALE;

export function calculateEncodeProgress(outTimeUs: number, durationSeconds: number | null) {
  if (!durationSeconds || durationSeconds <= 0 || !Number.isFinite(outTimeUs)) return null;
  return Math.min(99.9, Math.max(0, (outTimeUs / 1_000_000 / durationSeconds) * 100));
}

export function encodeVideo(
  input: string,
  output: string,
  duration: number | null,
  settings: EncodingSettings,
  transcodeAudio: boolean,
  onProgress: (value: number | null) => void,
  embedding?: EncodeEmbeddingOptions,
  // The explicit governor keeps assembled queues isolated in tests. Deep
  // callers may omit it and inherit the process-wide budget, so no encode can
  // silently escape measurement and throttling merely because an intermediate
  // call site forgot to thread the dependency through.
  governor: ManagedSpawnGovernor | null = activeGovernorOrNull(),
  // Each pass in turn, so whoever holds the job can still reach the running child.
  onChild?: (child: ChildProcessWithoutNullStreams) => void,
  sourceFrameRate: number | null = null,
  // A trim-only compression's window. An embedding carries its own trim, so this is only
  // read by the plain encode.
  window: SourceWindow | null = null
): { child: ChildProcessWithoutNullStreams; done: Promise<EncodeResult> } {
  const threads = governor?.budget().threadBudget ?? null;
  const held =
    embedding?.endImagePath || embedding?.tailVideo
      ? heldFinalImageSeconds(embedding.imageEmbedding, embedding.frameRate)
      : null;
  if (embedding && (embedding.endImagePath || embedding.tailVideo) && held !== null) {
    return encodeWithHeldScreen({
      input,
      output,
      settings,
      threads,
      onProgress,
      embedding,
      heldSeconds: held,
      governor,
      onChild
    });
  }
  const args = embedding
    ? buildEmbeddedFfmpegArgs({ input, output, settings, threads, ...embedding })
    : buildFfmpegArgs(input, output, settings, transcodeAudio, threads, sourceFrameRate, window);
  const child = spawnManaged(governor ?? null, ffmpegPath, args, {
    toolId: 'compressor'
  }) as ChildProcessWithoutNullStreams;
  let stderr = '';
  let buffer = '';
  let cancelled = false;
  let spawnErrorCode: string | null = null;

  child.stdout.on('data', chunk => {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const [key, raw] = line.trim().split('=', 2);
      if (key === 'out_time_us') {
        const progress = calculateEncodeProgress(Number(raw), duration);
        if (progress !== null) onProgress(progress);
      }
      if (key === 'progress' && raw === 'end') onProgress(100);
    }
  });
  child.stderr.on('data', data => {
    stderr = (stderr + data.toString()).slice(-12_000);
  });
  child.once('error', error => {
    spawnErrorCode = 'code' in error && typeof error.code === 'string' ? error.code : null;
    stderr += error.message;
  });
  child.once('spawn', () => {
    cancelled = false;
  });
  const done = new Promise<EncodeResult>(resolve =>
    child.once('close', code => resolve({ code, stderr, cancelled, spawnErrorCode }))
  );
  return { child, done };
}

/**
 * The same output, in three passes instead of one.
 *
 * The body (and the one-frame opening image, which costs nothing) is encoded exactly as it
 * always was. The held final image is built as its own segment — one picture per frame
 * period, like the body, but assembled from a short seed rather than encoded frame by frame
 * (`held-picture.ts`) — and the two are joined by the concat demuxer with a stream copy.
 * Measured on a two-minute creative with a forty-five-minute image: seven hundred seconds
 * when every frame was encoded, about a minute since, and the time does not grow with the
 * image.
 *
 * Three passes rather than one branch of the filter graph because a graph that joins them
 * writes a video track two picture-intervals shorter than its own audio, and the compressor
 * rejects that file itself. A segment carries its duration in its own container.
 */
function encodeWithHeldScreen(options: {
  input: string;
  output: string;
  settings: EncodingSettings;
  threads: number | null;
  onProgress: (value: number | null) => void;
  embedding: EncodeEmbeddingOptions;
  heldSeconds: number;
  governor: ManagedSpawnGovernor | null;
  onChild?: (child: ChildProcessWithoutNullStreams) => void;
}): { child: ChildProcessWithoutNullStreams; done: Promise<EncodeResult> } {
  const { embedding, settings, threads, governor } = options;
  /* Progress is measured against the body alone: it is what takes the time, and a bar scaled
     to a forty-five-minute image would stop at three percent and sit there. */
  const bodySeconds =
    embedding.sourceDurationSeconds +
    (embedding.startImagePath ? 1 / Math.max(1, embedding.frameRate) : 0);
  const body = spawnPass(
    governor,
    buildEmbeddedFfmpegArgs({
      input: options.input,
      // Written beside the final file rather than into it: nothing may appear at the output
      // path until the join has succeeded.
      output: `${options.output}.body.mp4`,
      settings,
      threads,
      ...embedding,
      endImagePath: null,
      videoTrackTimescale: JOIN_TIMESCALE
    }),
    bodySeconds,
    options.onProgress
  );
  options.onChild?.(body.child);

  const done = (async (): Promise<EncodeResult> => {
    const workDir = await mkdtemp(path.join(os.tmpdir(), 'soty-held-'));
    const bodyPath = `${options.output}.body.mp4`;
    try {
      const first = await body.done;
      if (first.code !== 0 || first.cancelled || first.spawnErrorCode) return first;

      /*
       * The final image, at the body's frame rate for as long as it is held.
       *
       * Not encoded frame by frame: a short seed is, and the rest is assembled from it by
       * stream copy (`buildHeldPicture`). Each child is reported through `onChild`, so a stop
       * reaches whichever one is running; a child that was stopped ends the run there rather
       * than sending it down the slow road it exists to avoid.
       */
      const held = heldScreenFrames(options.heldSeconds, embedding.frameRate);
      const last: { failure: EncodeResult | null } = { failure: null };
      const heldFailure = (): EncodeResult =>
        last.failure ?? {
          code: 1,
          stderr: 'HELD_SCREEN_FAILED',
          cancelled: false,
          spawnErrorCode: null
        };
      const pass = async (args: string[]): Promise<HeldStep> => {
        const running = spawnPass(governor, args, null, () => {});
        options.onChild?.(running.child);
        const result = await running.done;
        if (result.code === 0 && !result.spawnErrorCode) return 'ok';
        last.failure = result;
        // No exit code means a signal ended it: that is a stop, not a failure to route around.
        return result.code === null && !result.spawnErrorCode ? 'cancelled' : 'failed';
      };
      const picturePath = path.join(workDir, 'picture.mp4');
      let tail: NonNullable<EncodeResult['tail']> | null = null;
      let tailPictureReady = false;
      if (embedding.tailVideo) {
        // 086: the tail is cut from a video. The picture is the same thing the held image
        // produces — video only, exactly `frames` pictures at the body's shape — so the mux and
        // the join below do not know which it was.
        const made = await embedding.tailVideo.build({
          target: {
            width: embedding.width,
            height: embedding.height,
            frameRate: embedding.frameRate,
            pixelFormat: 'yuv420p',
            colorRange: 'tv',
            videoTimescale: JOIN_TIMESCALE
          },
          frames: held.frames,
          fitMode: embedding.imageEmbedding.fitMode,
          workDir,
          name: 'tail',
          threads,
          onChild: child => options.onChild?.(child as ChildProcessWithoutNullStreams),
          run: managedToolRunner(governor)
        });
        if (made.ok) {
          await rename(made.path, picturePath);
          tail = { kind: 'video', source: made.source, failures: made.failures };
          tailPictureReady = true;
        } else if (made.cancelled) {
          return { code: null, stderr: '', cancelled: true, spawnErrorCode: null };
        } else {
          tail = { kind: embedding.endImagePath ? 'image' : 'none', failures: made.failures };
        }
      }
      if (!tailPictureReady && !embedding.endImagePath) {
        // Nothing to hold: no video could be read and no picture was chosen. The body, which
        // was written beside the output as a complete file, is the result.
        await rename(bodyPath, options.output);
        options.onProgress(100);
        return {
          code: 0,
          stderr: '',
          cancelled: false,
          spawnErrorCode: null,
          tail: tail ?? { kind: 'none', failures: [] }
        };
      }
      if (!tailPictureReady) {
        const picture = await buildHeldPicture({
          frames: held.frames,
          frameRate: embedding.frameRate,
          timescale: JOIN_TIMESCALE,
          workDir,
          name: 'held',
          output: picturePath,
          encode: (frames, output) =>
            pass(
              buildHeldScreenPictureArgs({
                imagePath: embedding.endImagePath as string,
                output,
                width: embedding.width,
                height: embedding.height,
                frameRate: embedding.frameRate,
                frames,
                fitMode: embedding.imageEmbedding.fitMode,
                threads
              })
            ),
          runner: { ffmpeg: pass, ffprobe: args => probeText(args).catch(() => null) }
        });
        if (picture.step !== 'ok') return heldFailure();
      }

      const screenPath = path.join(workDir, 'screen.mp4');
      const muxed = await pass(
        buildHeldScreenMuxArgs({
          videoPath: picturePath,
          output: screenPath,
          durationSeconds: held.seconds
        })
      );
      if (muxed !== 'ok') return heldFailure();

      const listPath = path.join(workDir, 'segments.txt');
      const bodyConcatSeconds = await concatSegmentDuration(bodyPath);
      if (bodyConcatSeconds === null)
        return {
          code: 1,
          stderr: 'BODY_TIMING_UNREADABLE',
          cancelled: false,
          spawnErrorCode: null
        };
      await writeFile(
        listPath,
        concatListContents([bodyPath, screenPath], [bodyConcatSeconds, null]),
        'utf8'
      );
      const join = spawnPass(
        governor,
        buildConcatArgs({ listPath, output: options.output }),
        null,
        () => {}
      );
      options.onChild?.(join.child);
      const third = await join.done;
      if (third.code === 0) options.onProgress(100);
      return tail ? { ...third, tail } : third;
    } finally {
      await rm(workDir, { recursive: true, force: true });
      await rm(bodyPath, { force: true });
    }
  })();

  return { child: body.child, done };
}

/** One FFmpeg run, with the same progress parsing and the same failure shape as the rest. */
function spawnPass(
  governor: ManagedSpawnGovernor | null,
  args: string[],
  duration: number | null,
  onProgress: (value: number | null) => void
): { child: ChildProcessWithoutNullStreams; done: Promise<EncodeResult> } {
  const child = spawnManaged(governor ?? null, ffmpegPath, args, {
    toolId: 'compressor'
  }) as ChildProcessWithoutNullStreams;
  let stderr = '';
  let buffer = '';
  let spawnErrorCode: string | null = null;
  child.stdout.on('data', chunk => {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const [key, raw] = line.trim().split('=', 2);
      if (key === 'out_time_us') {
        const progress = calculateEncodeProgress(Number(raw), duration);
        if (progress !== null) onProgress(progress);
      }
    }
  });
  child.stderr.on('data', data => {
    stderr = (stderr + data.toString()).slice(-12_000);
  });
  child.once('error', error => {
    spawnErrorCode = 'code' in error && typeof error.code === 'string' ? error.code : null;
    stderr += error.message;
  });
  const done = new Promise<EncodeResult>(resolve =>
    child.once('close', code => resolve({ code, stderr, cancelled: false, spawnErrorCode }))
  );
  return { child, done };
}

export function isAudioCopyFailure(stderr: string): boolean {
  return /codec.*not currently supported in container|could not find tag for codec|audio.*not supported|muxer does not support/i.test(
    stderr
  );
}
