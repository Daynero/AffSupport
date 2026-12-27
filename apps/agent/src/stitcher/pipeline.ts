/**
 * The media half of a run: prepared body, screens, join, verify.
 *
 * Separated from the queue because they answer different questions. The queue owns order,
 * cancellation and state; this owns what FFmpeg is asked to do. Injecting it is also what
 * makes the queue's own behaviour — one at a time, a failure that does not stop a batch,
 * a stop that leaves nothing behind — testable without a media engine, in the same way the
 * media-action queue takes its converter.
 */

import path from 'node:path';
import { rename, writeFile } from 'node:fs/promises';
import type { ChildProcess } from 'node:child_process';
import type {
  SourceProfile,
  StitchDestination,
  StitchPlan,
  StitchScreens,
  StitchStage,
  StitchVerification
} from '@video-compressor/shared';
import { ffmpegPath } from '../ffmpeg/tools.js';
import {
  buildConcatArgs,
  buildRemovalCopyArgs,
  concatListContents
} from '../ffmpeg/stitch-presets.js';
import { agreeOnSound } from './audio-normalize.js';
import { PreparedBodyCache } from './body-cache.js';
import { writeBodyFirst, writeSharedRepeats, type BodyFirstResult } from './body-first.js';
import { buildScreenSegment } from './segments.js';
import type { StitchScreenSegmentPlan } from '@video-compressor/shared';
import { ensureSilenceBank } from './silence.js';
import { runTool, toolFailureCode, toolSucceeded } from './run.js';
import { stripMetadataInPlace } from '../files/strip-metadata.js';
import { measureSegment, toleranceSeconds, verifyOutput } from './verify.js';
import { diagnostics, durationBucket } from '../server/diagnostics-log.js';
/**
 * What the media half needs, which is a decided plan rather than a chosen row.
 *
 * Its own type on purpose: the queue's request is what the *user* asked for, and turning that
 * into a plan is the queue's inspecting stage. The pipeline never asks what the source looks
 * like — by the time it runs, that is settled.
 */
export interface StitchPipelineRequest {
  profile: SourceProfile;
  plan: StitchPlan;
  screens: StitchScreens;
  destination: StitchDestination;
  outputSuffix: string;
}

/** Everything a tail made from a video needs to match the body (086). */
export interface TailVideoRequest {
  profile: SourceProfile;
  screen: StitchScreenSegmentPlan;
  fitMode: StitchScreens['fitMode'];
  workDir: string;
  name: string;
  silenceBankPath: string | null;
  threads: number | null;
  signal: AbortSignal;
  onChild: (child: ChildProcess) => void;
}

/** Makes the outro from a video when it can; otherwise the picture screen is made as usual. */
export type TailVideoProvider = (
  request: TailVideoRequest
) => Promise<{ ok: true; path: string } | { ok: false; cancelled: boolean }>;

export interface PipelineContext {
  /** 086: a tail from a video, tried before the end picture. Absent: the picture, as ever. */
  tailVideo?: TailVideoProvider;
  /** Queue job id, shared with the web run_id and local recovery journal. */
  runId?: string;
  request: StitchPipelineRequest;
  workDir: string;
  threads: number | null;
  signal: AbortSignal;
  onChild: (child: ChildProcess) => void;
  onStage: (stage: StitchStage) => void;
  /**
   * How far through the join, as a fraction, while it runs.
   *
   * The join is nearly the whole wall clock of a stitch, and the three stages alone left a
   * bar sitting at one number for a minute at a time. FFmpeg reports the output time it has
   * written; against the duration the plan promised, that is a real percentage.
   */
  onJoinProgress?: (fraction: number) => void;
  imagePathFor: (id: string) => Promise<string | null>;
  bodies: PreparedBodyCache;
  /** The source's verified content identity, so equal bytes share one prepared body. */
  sourceIdentity?: string | null;
  /**
   * Lay the result out with the body's bytes first (body-first.ts), when that leaves at least
   * `minLeadingBytes` at the head of the file the same for every variation of the source.
   * Only for a result that is uploaded to a storage that can copy those bytes; absent, the
   * file stays as the join wrote it, index first.
   */
  bodyFirst?: { minLeadingBytes: number } | null;
  /**
   * Store every repeated run of samples once (body-first.ts, "Repeats stored once"), when
   * that makes the file at least `minSharedBytes` shorter. With `bodyFirst` both are done in
   * one writing; alone, or when the body could not go first, the index stays in front.
   */
  sharedRepeats?: { minSharedBytes: number } | null;
  /**
   * Write a second of each track to a chunk of the result (stitch-presets.ts, GROUPED_SAMPLES):
   * a smaller index, the same packets. Off unless asked, so the join lays a file out the way
   * release 1.8.1 did. The two layouts above are made from a grouped join and always get one.
   */
  groupSamples?: boolean;
}

export type PipelineResult =
  | { ok: true; stagedPath: string; verification: StitchVerification }
  | { ok: false; error: string; verification?: StitchVerification };

export type StitchPipeline = (context: PipelineContext) => Promise<PipelineResult>;

/**
 * Produces the finished file in the working directory and proves it.
 *
 * It never installs: moving the result into place — and, for an overwrite, replacing the
 * source — belongs to the queue, so the one irreversible step happens after this has
 * returned successfully and nowhere else.
 */
/** The journal's words for `compareToPlan`'s mismatches: closed, short, no separators. */
const MISMATCH_WORDS: Readonly<Record<string, string>> = {
  duration: 'duration',
  'container-duration': 'container',
  'tracks-disagree': 'tracks',
  'frame-count': 'frames',
  'video-codec': 'vcodec',
  'audio-codec': 'acodec',
  dimensions: 'size',
  'pixel-format': 'pixfmt'
};
/** A difference in whole milliseconds, bounded so a broken probe cannot write a wild number. */
const deltaMs = (seconds: number) =>
  Number.isFinite(seconds) ? Math.max(-600_000, Math.min(600_000, Math.round(seconds * 1000))) : 0;

/**
 * Which check refused the file, and by how much.
 *
 * Production 2026-11-26..12-03: STITCH_VERIFICATION_FAILED seventeen times for one person,
 * every one at the last stage, and the journal held the code alone — so nothing said whether
 * the file was a frame long, had lost its sound, or could not be read at all. Words from a
 * closed list and differences in milliseconds; never a name, a path or a codec string.
 */
export function verificationFailureProps(
  at: 'body' | 'output',
  facts:
    | { check: 'unmeasured' | 'no_packet_times' }
    | { check: 'body_length'; measuredSeconds: number; plannedSeconds: number; tolerance: number }
    | { verification: StitchVerification; expected: StitchPlan; tolerance: number }
): Record<string, string | number | boolean> {
  if ('check' in facts) {
    if (facts.check !== 'body_length') return { at, check: facts.check };
    return {
      at,
      check: facts.check,
      videoDeltaMs: deltaMs(facts.measuredSeconds - facts.plannedSeconds),
      toleranceMs: deltaMs(facts.tolerance)
    };
  }
  const { verification, expected } = facts;
  const words = verification.mismatches.map(mismatch => MISMATCH_WORDS[mismatch] ?? 'other');
  return {
    at,
    check: words[0] ?? 'other',
    mismatches: [...new Set(words)].join('+').slice(0, 64),
    videoDeltaMs: deltaMs(verification.videoTrackSeconds - expected.promisedDurationSeconds),
    containerDeltaMs: deltaMs(verification.durationSeconds - expected.promisedDurationSeconds),
    trackGapMs: deltaMs(verification.videoTrackSeconds - verification.audioTrackSeconds),
    frameDelta: Math.max(
      -100_000,
      Math.min(100_000, verification.frameCount - expected.promisedFrameCount)
    ),
    toleranceMs: deltaMs(facts.tolerance)
  };
}

export const runStitchPipeline: StitchPipeline = async context => {
  const { request, workDir, threads } = context;
  const { profile, plan, screens } = request;
  const run = { signal: context.signal, onChild: context.onChild };
  type Phase = 'silence' | 'body' | 'measurement' | 'screens' | 'joining' | 'verification';
  let phase: Phase = 'silence';
  let phaseStartedAt = performance.now();
  const identity: Record<string, string> = context.runId ? { runId: context.runId } : {};
  const completedPhase = (props: { fromCache?: boolean } = {}) =>
    diagnostics.record('stitcher', 'pipeline_stage_completed', {
      ...identity,
      stage: phase,
      durationBucket: durationBucket(performance.now() - phaseStartedAt),
      ...props
    });
  const nextPhase = (next: Phase, props: { fromCache?: boolean } = {}) => {
    completedPhase(props);
    phase = next;
    phaseStartedAt = performance.now();
    diagnostics.record('stitcher', 'pipeline_stage_started', { ...identity, stage: phase });
  };
  diagnostics.record('stitcher', 'pipeline_stage_started', { ...identity, stage: phase });
  /** Says why before the run answers STITCH_VERIFICATION_FAILED; the answer itself is unchanged. */
  const refused = (
    props: ReturnType<typeof verificationFailureProps>,
    extra: Record<string, boolean> = {}
  ) => {
    // A stopped run reads as unmeasurable too; its own signal already says what happened.
    if (context.signal.aborted) return;
    diagnostics.record('stitcher', 'verification_failed', {
      ...identity,
      ...props,
      hasAudio: profile.hasAudio,
      startScreen: Boolean(plan.startScreen),
      endScreen: Boolean(plan.endScreen),
      ...extra
    });
  };

  let silenceBankPath: string | null = null;
  if (profile.hasAudio && (plan.startScreen || plan.endScreen)) {
    const bank = await ensureSilenceBank({
      sampleRate: profile.audioSampleRate ?? 48000,
      channels: profile.audioChannels ?? 2,
      bitrateKbps: profile.audioBitrateKbps ?? 96,
      // The longest screen decides how long a bank this run needs.
      neededSeconds: Math.max(
        plan.startScreen?.durationSeconds ?? 0,
        plan.endScreen?.durationSeconds ?? 0
      ),
      signal: context.signal
    });
    if (!bank.ok) return { ok: false, error: bank.error };
    silenceBankPath = bank.path;
  }

  nextPhase('body');
  const body = await context.bodies.prepare({
    workspacePath: path.join(workDir, 'prepared-body.mp4'),
    profile,
    plan,
    threads,
    runId: context.runId,
    sourceIdentity: context.sourceIdentity ?? null,
    ...run
  });
  if (!body.ok) return { ok: false, error: body.error };
  nextPhase('measurement', { fromCache: body.value.fromCache });

  // Segment measurements may correct muxing drift, but must never redefine a lost body
  // as the promised result. Check the video track before adopting measured durations.
  const plannedBodySeconds = plan.bodyEndSeconds - plan.bodyStartSeconds;
  const bodyToleranceSeconds = Math.max(0.25, 3 / profile.frameRate);
  /** What a body file actually is; null, after saying why, when it is not the promised body. */
  const measureBody = async (file: string) => {
    // What the body actually is, not what it was predicted to be: see `measureSegment`.
    const measured = await measureSegment(file, { signal: context.signal });
    // The verification probe already read every packet's presentation timestamp. Reuse
    // that measurement instead of scanning the same body again with another ffprobe.
    const concatSeconds = measured?.concatDurationSeconds ?? null;
    if (
      !measured ||
      concatSeconds === null ||
      Math.abs(measured.videoTrackSeconds - plannedBodySeconds) > bodyToleranceSeconds
    ) {
      refused(
        verificationFailureProps(
          'body',
          !measured
            ? { check: 'unmeasured' }
            : concatSeconds === null
              ? { check: 'no_packet_times' }
              : {
                  check: 'body_length',
                  measuredSeconds: measured.videoTrackSeconds,
                  plannedSeconds: plannedBodySeconds,
                  tolerance: bodyToleranceSeconds
                }
        ),
        { bodyFromCache: body.value.fromCache }
      );
      return null;
    }
    return { ...measured, concatSeconds };
  };
  let measuredBody = await measureBody(body.value.path);
  if (!measuredBody) return { ok: false, error: 'STITCH_VERIFICATION_FAILED' };

  nextPhase('screens');
  context.onStage('screens');
  const screen = async (
    plannedScreen: StitchPlan['startScreen'],
    imageId: string | null,
    name: 'intro' | 'outro'
  ) => {
    const wantsVideo = name === 'outro' && screens.endKind === 'video';
    if (!plannedScreen || (!imageId && !wantsVideo)) return { ok: true as const, path: null };
    if (name === 'outro' && context.tailVideo) {
      const tail = await context.tailVideo({
        profile,
        screen: plannedScreen,
        fitMode: screens.fitMode,
        workDir,
        name,
        silenceBankPath,
        threads,
        signal: context.signal,
        onChild: context.onChild
      });
      if (tail.ok) return { ok: true as const, path: tail.path };
      if (tail.cancelled) return { ok: false as const, error: 'STITCH_CANCELLED' };
    }
    // The plan promised a final part. Without a picture to hold instead, a file that simply
    // stops at the body would be a different file from the one the person was shown.
    if (!imageId) return { ok: false as const, error: 'STITCH_VIDEO_UNAVAILABLE' };
    const imagePath = await context.imagePathFor(imageId);
    if (!imagePath) return { ok: false as const, error: 'STITCH_IMAGE_UNAVAILABLE' };
    return buildScreenSegment({
      imagePath,
      profile,
      screen: plannedScreen,
      fitMode: screens.fitMode,
      workDir,
      name,
      silenceBankPath,
      threads,
      ...run
    });
  };

  // The two screens are independent encodes of a still picture: build them side by side
  // rather than one after the other. Each is a short child the power governor still sees.
  const [intro, outro] = await Promise.all([
    screen(plan.startScreen, screens.startImageId, 'intro'),
    screen(plan.endScreen, screens.endImageId, 'outro')
  ]);
  if (!intro.ok) return intro;
  if (!outro.ok) return outro;

  nextPhase('joining');
  context.onStage('joining');
  /*
   * The parts have to agree about their sound before they are copied into one track.
   *
   * The concat demuxer writes a single sample description per track, taken from the first
   * input, and every later frame is decoded against it. A screen's AAC-LC silence in front of
   * an HE-AAC body therefore produces a file FFmpeg reads perfectly and CoreAudio — so
   * QuickTime, Safari, Telegram and Finder — refuses after the first seconds: a re-stitched
   * video with the picture right and no sound at all. It shipped once, because every check
   * we had was an FFmpeg check.
   *
   * Parts that disagree are given one shape rather than refused (`audio-normalize.ts`): the
   * silence is cut again to fit the body, or the body's sound is rebuilt. Parts that agree —
   * every run this check used to pass — are joined exactly as they are.
   */
  let bodyPath = body.value.path;
  let introPath = intro.path;
  let outroPath = outro.path;
  /** The source as the finished file will sound: the profile, unless the sound was agreed on. */
  let heard = profile;
  if (introPath !== null || outroPath !== null) {
    const startedAt = performance.now();
    const agreed = await agreeOnSound({
      intro: introPath,
      outro: outroPath,
      startScreen: plan.startScreen,
      endScreen: plan.endScreen,
      body: bodyPath,
      bodyPictureSeconds: measuredBody.videoTrackSeconds - measuredBody.startTimeSeconds,
      profile,
      workDir,
      ...run
    });
    const report = agreed.ok ? (agreed.changed ? agreed.report : null) : (agreed.report ?? null);
    if (report && !context.signal.aborted)
      diagnostics.record('stitcher', 'audio_normalized', {
        ...identity,
        applied: agreed.ok,
        disagreed: report.disagreed,
        body: report.body,
        screens: report.screens,
        ...(report.sampleRate === null ? {} : { sampleRate: report.sampleRate }),
        ...(report.channels === null ? {} : { channels: report.channels }),
        ...(report.reason ? { reason: report.reason } : {}),
        bodyFromCache: body.value.fromCache,
        durationBucket: durationBucket(performance.now() - startedAt)
      });
    if (!agreed.ok) return { ok: false, error: agreed.error };
    if (agreed.changed) {
      introPath = agreed.intro;
      outroPath = agreed.outro;
      /*
       * The file is checked against the sound it now has. The tolerance is one AAC frame and
       * one picture, and a frame of the agreed rate is the frame the silence was cut in.
       */
      heard = {
        ...profile,
        hasAudio: true,
        audioCodec: agreed.shape.codec,
        audioSampleRate: agreed.shape.sampleRate,
        audioChannels: agreed.shape.channels
      };
      if (agreed.body !== bodyPath) {
        // A rebuilt body is a different file: what the join is promised from is measured again.
        bodyPath = agreed.body;
        measuredBody = await measureBody(bodyPath);
        if (!measuredBody) return { ok: false, error: 'STITCH_VERIFICATION_FAILED' };
      }
    }
  }
  const segments = [introPath, bodyPath, outroPath].filter(
    (segment): segment is string => segment !== null
  );

  /*
   * The promise, restated from the parts that actually exist.
   *
   * Before an outro, concat advances by the body's corrected container duration. With only
   * an intro, the body is last and concat removes its timestamp origin. The standalone
   * remux also removes that origin, including the positive origin of copied B-frames.
   * These are different measurements from the absolute end timestamp in the body file.
   */
  const joining = segments.length > 1;
  const bodyConcatSeconds = measuredBody.concatSeconds;
  let bodySeconds = measuredBody.videoTrackSeconds - measuredBody.startTimeSeconds;
  if (joining) {
    bodySeconds = outroPath
      ? bodyConcatSeconds
      : measuredBody.videoTrackSeconds - measuredBody.startTimeSeconds;
  }
  const expected: StitchPlan = {
    ...plan,
    promisedDurationSeconds:
      bodySeconds +
      (plan.startScreen?.durationSeconds ?? 0) +
      (plan.endScreen?.durationSeconds ?? 0),
    promisedFrameCount:
      measuredBody.frameCount + (plan.startScreen?.frames ?? 0) + (plan.endScreen?.frames ?? 0)
  };

  const staged = path.join(workDir, 'result.mp4');
  /** Turns FFmpeg's `out_time_us` into a fraction of what the plan promised. */
  const joinProgress = (line: string) => {
    const matched = /^out_time_us=(\d+)$/u.exec(line);
    if (!matched || !context.onJoinProgress) return;
    const seconds = Number(matched[1]) / 1_000_000;
    const total = expected.promisedDurationSeconds;
    if (!(total > 0) || !Number.isFinite(seconds)) return;
    context.onJoinProgress(Math.max(0, Math.min(1, seconds / total)));
  };
  const joinRun = { ...run, onLine: joinProgress };
  const groupSamples = Boolean(context.groupSamples || context.bodyFirst || context.sharedRepeats);
  if (segments.length === 1) {
    // Removing the stitching: the prepared body *is* the result. Copied out rather than
    // used in place, so the cached body is never the file that gets renamed away.
    const copy = await runTool(
      ffmpegPath,
      buildRemovalCopyArgs({
        input: segments[0] as string,
        output: staged,
        progress: true,
        groupSamples
      }),
      joinRun
    );
    if (!toolSucceeded(copy)) return { ok: false, error: toolFailureCode(copy, 'STITCH_JOIN') };
  } else {
    const listPath = path.join(workDir, 'segments.txt');
    await writeFile(
      listPath,
      concatListContents(
        segments,
        segments.map(segment => (segment === bodyPath ? bodyConcatSeconds : null))
      ),
      'utf8'
    );
    const joined = await runTool(
      ffmpegPath,
      buildConcatArgs({ listPath, output: staged, progress: true, groupSamples }),
      joinRun
    );
    if (!toolSucceeded(joined)) return { ok: false, error: toolFailureCode(joined, 'STITCH_JOIN') };
  }

  nextPhase('verification');
  context.onStage('verifying');
  const verification = await verifyOutput(staged, expected, heard, { signal: context.signal });
  if (!verification) {
    refused(verificationFailureProps('output', { check: 'unmeasured' }), {
      bodyFromCache: body.value.fromCache,
      joined: joining
    });
    return { ok: false, error: 'STITCH_VERIFICATION_FAILED' };
  }
  if (!verification.withinTolerance) {
    refused(
      verificationFailureProps('output', {
        verification,
        expected,
        tolerance: toleranceSeconds(heard)
      }),
      { bodyFromCache: body.value.fromCache, joined: joining }
    );
    return { ok: false, error: 'STITCH_VERIFICATION_FAILED', verification };
  }
  /*
   * 073: a re-stitched video goes to Facebook, a catalog or somebody's disk, and the body was
   * copied with its source's tags — the phone, the date it was shot, sometimes where. Cleaned
   * after the verification and in place: the patch blanks boxes and the encoder's signature
   * without moving a byte, so what was just measured is exactly what ships, and the frame
   * timing (the held screen's constant rate) is untouched.
   */
  try {
    await stripMetadataInPlace(staged, { signal: context.signal });
  } catch (error) {
    // A missing file is the next step's to report (it is what installs the output).
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      return { ok: false, error: 'STITCH_JOIN_FAILED' };
  }
  if (context.bodyFirst || context.sharedRepeats) {
    // After the verification and the cleaning, so what is rearranged is exactly what was
    // measured; the rearranging proves for itself that every sample came through.
    const startedAt = performance.now();
    const rearranged = path.join(workDir, 'result-rearranged.mp4');
    let laid: BodyFirstResult | null = null;
    if (context.bodyFirst) {
      laid = await writeBodyFirst({
        joined: staged,
        output: rearranged,
        segments,
        bodyIndex: segments.indexOf(bodyPath),
        minLeadingBytes: context.bodyFirst.minLeadingBytes,
        shareRepeats: Boolean(context.sharedRepeats),
        signal: context.signal
      });
      diagnostics.record('stitcher', 'result_body_first', {
        ...identity,
        applied: laid.ok,
        ...(laid.ok
          ? { leadingMiB: Math.floor(laid.leadingBytes / (1024 * 1024)) }
          : { reason: laid.reason }),
        durationBucket: durationBucket(performance.now() - startedAt)
      });
    }
    if (context.sharedRepeats) {
      // The body did not go first (not asked, or refused): the repeats alone, index in front.
      if (!laid || (!laid.ok && laid.reason !== 'cancelled'))
        laid = await writeSharedRepeats({
          joined: staged,
          output: rearranged,
          minSharedBytes: context.sharedRepeats.minSharedBytes,
          signal: context.signal
        });
      diagnostics.record('stitcher', 'result_repeats_shared', {
        ...identity,
        applied: laid.ok && laid.sharedBytes > 0,
        ...(laid.ok
          ? { sharedMiB: Math.floor(laid.sharedBytes / (1024 * 1024)) }
          : { reason: laid.reason }),
        durationBucket: durationBucket(performance.now() - startedAt)
      });
    }
    if (laid && !laid.ok && laid.reason === 'cancelled')
      return { ok: false, error: 'STITCH_CANCELLED' };
    // A refusal costs nothing but the gain: the joined file is the result, as it always was.
    if (laid?.ok) await rename(rearranged, staged);
  }
  completedPhase();
  return { ok: true, stagedPath: staged, verification };
};
