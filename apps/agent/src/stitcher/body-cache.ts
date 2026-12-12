/**
 * The prepared body, kept between runs.
 *
 * This is the whole reason the second photo against a video costs ~0.6 s where the first
 * costs ~2.3 s, and it is deliberately invisible: there is no "prepare" button, no artifact
 * the user has to look after, and a cache miss is never an error — it only costs the
 * preparation again.
 *
 * Preparing means copying the body's streams out with their timestamps zeroed. Where the cut
 * point is not on a keyframe — which is the normal case for creatives made before this tool
 * existed — the stretch from the cut to the next keyframe is rebuilt and the rest copied,
 * because a stream copy cannot begin mid-GOP.
 */

import { waitForShared } from './shared-wait.js';
import { constants } from 'node:fs';
import { copyFile, link } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { SourceProfile, StitchPlan } from '@video-compressor/shared';
import { concatSegmentDuration, ffmpegPath } from '../ffmpeg/tools.js';
import { applicationSupportRoot } from '../files/support-dir.js';
import { diagnostics } from '../server/diagnostics-log.js';
import {
  buildBodyRemuxArgs,
  buildConcatArgs,
  buildHeadReencodeArgs,
  concatListContents
} from '../ffmpeg/stitch-presets.js';
import { audioShapeDisagreements, measureAudioShape } from './audio-shape.js';
import { heavyEncodeTurn } from './heavy-encode.js';
import { runTool, toolSucceeded } from './run.js';
import { measureOutput, toleranceSeconds, type MeasuredOutput } from './verify.js';

const DEFAULT_MAX_BYTES = 4 * 1024 * 1024 * 1024;

/**
 * Bumped whenever how a body is produced changes.
 *
 * Without it the cache is keyed only on the source, so a build that fixes how bodies are cut
 * happily serves the ones the previous build got wrong — which is exactly what happened when
 * the seek-length fix landed and the verification kept failing against a stale body.
 */
// 4: the body's audio is AAC-LC now, so a cached v3 body may carry HE-AAC that no player
//    can read once the silence is joined to it.
// 5: and so is the re-encoded head's, which v4 still copied — a body cut off a keyframe
//    carried both configurations at once and went silent at the seam.
// 6: old average-FPS frame limits could cache only seconds of a minutes-long body.
// 7: concat must wait for the last presented B-frame, not an early MP4 duration.
// 8: reject copied bodies with a shifted audio track and recover by encoding the body.
// 9: body A/V drift must fit the same AAC-plus-video quantum as final verification.
const PREPARED_BODY_FORMAT = 9;

export interface PreparedBody {
  path: string;
  headWasReencoded: boolean;
  fromCache: boolean;
}

export type PrepareResult = { ok: true; value: PreparedBody } | { ok: false; error: string };

export interface PrepareOptions {
  /** Materialize an immutable consumer copy before releasing the eviction pin. */
  workspacePath?: string;
  profile: SourceProfile;
  plan: StitchPlan;
  /** Same queue id the browser sends as run_id. */
  runId?: string;
  threads?: number | null;
  signal?: AbortSignal;
  onChild?: (child: ChildProcess) => void;
  /**
   * The source's content identity, when the caller has verified one (a team download checks
   * Drive's MD5 against every byte it wrote).
   *
   * Every variation of a catalog restitch downloads the same video into a workspace of its
   * own, so a key built from the path and the mtime missed on every variation and re-encoded
   * the whole body each time — minutes per variation for identical work. With the content
   * identity the second and later variations reuse the first one's body.
   */
  sourceIdentity?: string | null;
}

/**
 * Identity, not just a path: a file edited in place under the same name must miss the cache.
 * A verified content identity replaces path, size and mtime: equal bytes are the same body
 * wherever they were written.
 */
export function preparedBodyKey(
  profile: SourceProfile,
  plan: StitchPlan,
  sourceIdentity: string | null = null
): string {
  const source = sourceIdentity
    ? [`content:${sourceIdentity}`]
    : [path.resolve(profile.path), profile.sizeBytes, Math.round(profile.modifiedAtMs)];
  return createHash('sha256')
    .update(
      [
        `v${PREPARED_BODY_FORMAT}`,
        ...source,
        profile.frameRate,
        plan.bodyStartSeconds.toFixed(6),
        plan.bodyEndSeconds.toFixed(6)
      ].join('|')
    )
    .digest('hex')
    .slice(0, 32);
}

/**
 * Preparations in flight in this process, by target path.
 *
 * Two variations of one set that reach the body at the same moment must not both re-encode it:
 * the second waits for the first and then finds it in the cache.
 */
const inFlight = new Map<string, { work: Promise<PrepareResult>; sourcePath: string }>();
const pins = new Map<string, number>();
const evicting = new Map<string, Promise<void>>();

export class PreparedBodyCache {
  private readonly directory: string;
  private readonly maxBytes: number;

  constructor(options: { root?: string; maxBytes?: number } = {}) {
    this.directory = path.join(options.root ?? applicationSupportRoot(), 'stitcher', 'bodies');
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  }

  pathFor(profile: SourceProfile, plan: StitchPlan, sourceIdentity: string | null = null): string {
    return path.join(this.directory, `${preparedBodyKey(profile, plan, sourceIdentity)}.mp4`);
  }

  async prepare(options: PrepareOptions): Promise<PrepareResult> {
    const target = this.pathFor(options.profile, options.plan, options.sourceIdentity ?? null);
    while (evicting.has(target)) await evicting.get(target);
    pins.set(target, (pins.get(target) ?? 0) + 1);
    try {
      if (options.signal?.aborted) return { ok: false, error: 'STITCH_CANCELLED' };
      const result = await this.#sharedPrepare(target, options);
      if (options.signal?.aborted) return { ok: false, error: 'STITCH_CANCELLED' };
      if (!result.ok || !options.workspacePath) return result;
      if (path.resolve(options.workspacePath) === path.resolve(target))
        return { ok: false, error: 'BODY_PREPARE_FAILED' };
      // A previous run may have left a hardlink here. Unlink it; never overwrite its shared inode.
      await rm(options.workspacePath, { force: true });
      await link(result.value.path, options.workspacePath).catch(() =>
        copyFile(result.value.path, options.workspacePath!, constants.COPYFILE_EXCL)
      );
      return { ok: true, value: { ...result.value, path: options.workspacePath } };
    } catch {
      return {
        ok: false,
        error: options.signal?.aborted ? 'STITCH_CANCELLED' : 'BODY_PREPARE_FAILED'
      };
    } finally {
      const remaining = (pins.get(target) ?? 1) - 1;
      if (remaining) pins.set(target, remaining);
      else pins.delete(target);
      // Consumer files have their own directory entry and survive cache eviction.
      if (options.workspacePath) await this.evictDownToCap();
    }
  }

  async #sharedPrepare(target: string, options: PrepareOptions): Promise<PrepareResult> {
    for (;;) {
      const running = inFlight.get(target);
      if (!running) break;
      const shared = await waitForShared(running.work, options.signal);
      if (shared.ok) return { ok: true, value: { ...shared.value, fromCache: true } };
      if (options.signal?.aborted) return shared;
      // A producer owns its input workspace. Its cancellation or a deleted input
      // says nothing about another consumer's independently verified copy.
      if (shared.error === 'STITCH_CANCELLED') continue;
      const inputGone =
        running.sourcePath !== options.profile.path &&
        (await stat(running.sourcePath).then(
          () => false,
          error => (error as NodeJS.ErrnoException).code === 'ENOENT'
        ));
      if (!inputGone) return shared;
    }
    const own = this.#prepareAt(target, options);
    const entry = { work: own, sourcePath: options.profile.path };
    inFlight.set(target, entry);
    try {
      return await own;
    } finally {
      if (inFlight.get(target) === entry) inFlight.delete(target);
    }
  }

  async #prepareAt(target: string, options: PrepareOptions): Promise<PrepareResult> {
    try {
      const stats = await stat(target);
      if (stats.size > 0) {
        // Touched so the least recently *used* body is the one evicted, not the oldest one.
        const now = new Date();
        await utimes(target, now, now).catch(() => {});
        return { ok: true, value: { path: target, headWasReencoded: false, fromCache: true } };
      }
    } catch {
      // Not prepared yet.
    }

    await mkdir(this.directory, { recursive: true });
    // Promotion is an atomic rename, so its work area must share the cache volume.
    const workDir = await mkdtemp(path.join(this.directory, '.prepare-'));
    try {
      const built = await buildBody(workDir, options);
      if (!built.ok) return built;
      await rename(built.value.path, target);
      await this.evictDownToCap();
      return {
        ok: true,
        value: { path: target, headWasReencoded: built.value.headWasReencoded, fromCache: false }
      };
    } catch {
      return { ok: false, error: 'BODY_PREPARE_FAILED' };
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }

  /** Oldest-used first, until the directory fits its ceiling again. */
  private async evictDownToCap(): Promise<void> {
    let entries: { path: string; size: number; usedAtMs: number }[];
    try {
      const names = await readdir(this.directory);
      entries = (
        await Promise.all(
          names.map(async name => {
            const full = path.join(this.directory, name);
            const stats = await stat(full);
            if (!stats.isFile()) return null;
            return { path: full, size: stats.size, usedAtMs: stats.mtimeMs };
          })
        )
      ).filter(entry => entry !== null);
    } catch {
      return;
    }
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    if (total <= this.maxBytes) return;
    for (const entry of entries.sort((a, b) => a.usedAtMs - b.usedAtMs)) {
      if (total <= this.maxBytes) return;
      if (pins.has(entry.path) || evicting.has(entry.path)) continue;
      const removal = rm(entry.path, { force: true }).catch(() => {});
      evicting.set(entry.path, removal);
      try {
        await removal;
      } finally {
        if (evicting.get(entry.path) === removal) evicting.delete(entry.path);
      }
      total -= entry.size;
    }
  }
}

/** Fits of a copied part's sound tried before the picture is re-encoded after all. */
const COPIED_SOUND_FITS = 2;

async function buildBody(
  workDir: string,
  options: PrepareOptions
): Promise<
  { ok: true; value: { path: string; headWasReencoded: boolean } } | { ok: false; error: string }
> {
  const { plan, profile } = options;
  const run = { signal: options.signal, onChild: options.onChild };
  /** The range from `startSeconds` to the body's end, its picture copied. */
  const copy = (output: string, startSeconds: number, audioSeconds: number | null) =>
    runTool(
      ffmpegPath,
      buildBodyRemuxArgs({
        input: profile.path,
        output,
        startSeconds,
        endSeconds: plan.bodyEndSeconds,
        videoTimescale: profile.videoTimescale,
        frameRate: profile.frameRate,
        audioBitrateKbps: profile.audioBitrateKbps,
        audioSeconds
      }),
      run
    );
  /*
   * The copied part's sound, and how often it has been refitted.
   *
   * A copy that fails the track check by a few hundredths of a second (see `copiedSoundFit`)
   * is copied again with its sound made to end where its picture ends, instead of having its
   * whole picture re-encoded. The check that refused it is the check the refitted copy has to
   * pass; one that still fails goes to the whole-body recovery exactly as before.
   */
  const sound = { seconds: 0, fits: 0 };
  const settle = async (
    judged: string,
    range: Pick<StitchPlan, 'bodyStartSeconds' | 'bodyEndSeconds'>,
    at: 'body' | 'tail' | 'joined',
    rebuild: (soundSeconds: number) => Promise<string | null>
  ): Promise<'keep' | 'recover' | { error: string }> => {
    for (;;) {
      const measured = await measureOutput(judged, { signal: options.signal });
      const gap = copiedSoundFit(measured, profile, range);
      if (gap === null)
        return preparedBodyNeedsRecovery(measured, profile, range) ? 'recover' : 'keep';
      if (sound.fits >= COPIED_SOUND_FITS || !(profile.frameRate > 0)) return 'recover';
      sound.fits += 1;
      sound.seconds += gap;
      diagnostics.record('stitcher', 'body_sound_fitted', {
        at,
        gapMs: Math.round(gap * 1000),
        attempt: sound.fits,
        ...(options.runId ? { runId: options.runId } : {})
      });
      const failure = await rebuild(sound.seconds);
      // A fit that could not be made is not a body that could not be made: a cancelled run
      // ends here, anything else goes on to the recovery this replaced.
      if (failure) return failure === 'STITCH_CANCELLED' ? { error: failure } : 'recover';
    }
  };

  if (plan.headReencodeUntilSeconds === null) {
    const output = path.join(workDir, 'body.mp4');
    const remux = await copy(output, plan.bodyStartSeconds, null);
    if (!toolSucceeded(remux)) return { ok: false, error: failureOf(remux, 'BODY_REMUX') };
    sound.seconds = plan.bodyEndSeconds - plan.bodyStartSeconds;
    const settled = await settle(output, plan, 'body', async seconds => {
      const again = await copy(output, plan.bodyStartSeconds, seconds);
      return toolSucceeded(again) ? null : failureOf(again, 'BODY_REMUX');
    });
    if (typeof settled === 'object') return { ok: false, error: settled.error };
    if (settled === 'recover') return reencodeWholeBody(workDir, options, 'track_timing');
    return { ok: true, value: { path: output, headWasReencoded: false } };
  }

  // The bounded exception: rebuild from the cut point to the next keyframe, copy the rest.
  const headEnd = Math.min(plan.headReencodeUntilSeconds, plan.bodyEndSeconds);
  const headPath = path.join(workDir, 'head.mp4');
  const head = await runTool(
    ffmpegPath,
    buildHeadReencodeArgs({
      input: profile.path,
      output: headPath,
      startSeconds: plan.bodyStartSeconds,
      endSeconds: headEnd,
      profile,
      threads: options.threads
    }),
    run
  );
  if (!toolSucceeded(head)) return { ok: false, error: failureOf(head, 'BODY_HEAD') };

  if (headEnd >= plan.bodyEndSeconds - 1e-6) {
    if (await bodyNeedsRecovery(headPath, profile, plan, options.signal))
      return reencodeWholeBody(workDir, options, 'track_timing');
    return { ok: true, value: { path: headPath, headWasReencoded: true } };
  }

  const tailPath = path.join(workDir, 'tail.mp4');
  const copyTail = async (seconds: number | null): Promise<string | null> => {
    const tail = await copy(tailPath, headEnd, seconds);
    return toolSucceeded(tail) ? null : failureOf(tail, 'BODY_TAIL');
  };
  const tailFailure = await copyTail(null);
  if (tailFailure) return { ok: false, error: tailFailure };
  sound.seconds = plan.bodyEndSeconds - headEnd;

  // The same check the finished film gets, for the same reason: these two halves are copied
  // into one track with one sample description, and a rebuilt head that disagreed with the
  // copied tail about its AAC configuration would be a body no player could hear past the seam.
  const shapes = await Promise.all([
    measureAudioShape(headPath, run),
    measureAudioShape(tailPath, run)
  ]);
  if (audioShapeDisagreements(shapes).length > 0)
    return reencodeWholeBody(
      workDir,
      options,
      shapes.some(shape => shape !== null && shape.profile === null)
        ? 'audio_profile_unknown'
        : 'audio_shape_mismatch'
    );

  // A stream copy can carry packets from before the seek point. On some MP4 edit lists
  // FFmpeg then shifts the audio several seconds after the picture. Both parts can still
  // say AAC-LC, so compare their actual track lengths before joining them.
  const tailSettled = await settle(
    tailPath,
    { ...plan, bodyStartSeconds: headEnd },
    'tail',
    copyTail
  );
  if (typeof tailSettled === 'object') return { ok: false, error: tailSettled.error };
  if (tailSettled === 'recover') return reencodeWholeBody(workDir, options, 'track_timing');

  const listPath = path.join(workDir, 'body.txt');
  const headConcatSeconds = await concatSegmentDuration(headPath);
  if (headConcatSeconds === null) return { ok: false, error: 'BODY_TIMING_UNREADABLE' };
  await writeFile(
    listPath,
    concatListContents([headPath, tailPath], [headConcatSeconds, null]),
    'utf8'
  );
  const output = path.join(workDir, 'body.mp4');
  const join = async (): Promise<string | null> => {
    const joined = await runTool(ffmpegPath, buildConcatArgs({ listPath, output }), run);
    return toolSucceeded(joined) ? null : failureOf(joined, 'BODY_JOIN');
  };
  const joinFailure = await join();
  if (joinFailure) return { ok: false, error: joinFailure };
  // The tail is the body's last sound, so a joined body is refitted through it.
  const settled = await settle(
    output,
    plan,
    'joined',
    async seconds => (await copyTail(seconds)) ?? (await join())
  );
  if (typeof settled === 'object') return { ok: false, error: settled.error };
  if (settled === 'recover') return reencodeWholeBody(workDir, options, 'track_timing');
  return { ok: true, value: { path: output, headWasReencoded: true } };
}

async function bodyNeedsRecovery(
  output: string,
  profile: SourceProfile,
  plan: Pick<StitchPlan, 'bodyStartSeconds' | 'bodyEndSeconds'>,
  signal?: AbortSignal,
  strict = true
): Promise<boolean> {
  return preparedBodyNeedsRecovery(await measureOutput(output, { signal }), profile, plan, strict);
}

/**
 * How far a part's picture outlasts its sound once the part is joined (negative: the sound is
 * the longer one).
 *
 * Both ends are read from the part's own origin, because that is where the join reads them:
 * the concat demuxer takes the file's start time off every timestamp. The picture's end is a
 * presentation time and carries that origin; the sound's length does not. A copied part
 * begins one B-frame delay in (33–66 ms), so comparing the two raw numbers charged every
 * copy with that delay as if it were drift — and the creatives whose last picture also
 * trails the cut by a frame or two went over the tolerance and had their whole body
 * re-encoded for a gap the finished film never had (TR 36: 45 ms measured, 33 ms real,
 * against 38 ms allowed; 18 s of encoding. ES 1: 78 ms measured, 33 ms real, 73 s).
 */
export function partTrackGapSeconds(measured: MeasuredOutput): number {
  return measured.videoTrackSeconds - measured.startTimeSeconds - measured.audioTrackSeconds;
}

/** A copied body with more A/V drift than the final strict join accepts is re-encoded.
 * A re-encoded body is accepted within the body tolerance: frame quantisation at a B-frame
 * cut survives re-encoding, and the final join verification stays the authority. */
export function preparedBodyNeedsRecovery(
  measured: MeasuredOutput | null,
  profile: SourceProfile,
  plan: Pick<StitchPlan, 'bodyStartSeconds' | 'bodyEndSeconds'>,
  strict = true
): boolean {
  if (!measured) return true;
  const bodyTolerance = Math.max(0.25, 3 / profile.frameRate);
  if (
    Math.abs(measured.videoTrackSeconds - (plan.bodyEndSeconds - plan.bodyStartSeconds)) >
    bodyTolerance
  )
    return true;
  if (!profile.hasAudio) return false;
  return (
    measured.audioCodec === null ||
    Math.abs(partTrackGapSeconds(measured)) > (strict ? toleranceSeconds(profile) : bodyTolerance)
  );
}

/**
 * How far a copied part's sound has to move for its tracks to agree, in seconds (positive: the
 * sound is short); null when there is nothing to fit — the tracks agree, or the copy is wrong
 * in a way no sound can mend.
 *
 * The band between the join's tolerance (one AAC frame and one picture) and the body's own
 * (a quarter of a second) is packet arithmetic, not a defect of the copy: the picture is cut
 * by counting packets, and the last one counted can be a picture shown up to three frames
 * past the cut — 50 ms at 60 fps, 100 ms at 30 fps, against a tolerance of 38 and 55 ms —
 * while the sound stops at the cut. Until 2026-11 a copy in this band was simply accepted;
 * since then its whole picture was re-encoded. A picture of the wrong length, a missing sound
 * track or a sound shifted by more than that band is still the whole-body recovery's.
 */
export function copiedSoundFit(
  measured: MeasuredOutput | null,
  profile: SourceProfile,
  plan: Pick<StitchPlan, 'bodyStartSeconds' | 'bodyEndSeconds'>
): number | null {
  if (!measured || !profile.hasAudio) return null;
  if (!preparedBodyNeedsRecovery(measured, profile, plan, true)) return null;
  if (preparedBodyNeedsRecovery(measured, profile, plan, false)) return null;
  return partTrackGapSeconds(measured);
}

async function reencodeWholeBody(
  workDir: string,
  options: PrepareOptions,
  reason: 'audio_profile_unknown' | 'audio_shape_mismatch' | 'track_timing'
): Promise<
  { ok: true; value: { path: string; headWasReencoded: boolean } } | { ok: false; error: string }
> {
  const { profile, plan } = options;
  const output = path.join(workDir, 'body-recovered.mp4');
  const props = { reason, ...(options.runId ? { runId: options.runId } : {}) };
  diagnostics.record('stitcher', 'body_recovery_started', props);
  const result = await heavyEncodeTurn(options.signal, () =>
    runTool(
      ffmpegPath,
      buildHeadReencodeArgs({
        input: profile.path,
        output,
        startSeconds: plan.bodyStartSeconds,
        endSeconds: plan.bodyEndSeconds,
        profile,
        threads: options.threads,
        padAudio: profile.hasAudio
      }),
      { signal: options.signal, onChild: options.onChild }
    )
  );
  if (result === null) {
    // Cancelled while another run's whole-body encode had the turn: nothing was started.
    diagnostics.record('stitcher', 'body_recovery_failed', {
      ...props,
      stage: 'encode',
      cancelled: true
    });
    return { ok: false, error: 'STITCH_CANCELLED' };
  }
  if (!toolSucceeded(result)) {
    diagnostics.record('stitcher', 'body_recovery_failed', {
      ...props,
      stage: 'encode',
      cancelled: result.cancelled
    });
    return { ok: false, error: failureOf(result, 'BODY_RECOVERY') };
  }
  if (await bodyNeedsRecovery(output, profile, plan, options.signal, false)) {
    diagnostics.record('stitcher', 'body_recovery_failed', { ...props, stage: 'verification' });
    return { ok: false, error: 'BODY_RECOVERY_VERIFICATION_FAILED' };
  }
  diagnostics.record('stitcher', 'body_recovery_completed', props);
  return { ok: true, value: { path: output, headWasReencoded: true } };
}

function failureOf(result: { spawnErrorCode: string | null; cancelled: boolean }, stage: string) {
  if (result.cancelled) return 'STITCH_CANCELLED';
  return result.spawnErrorCode ? 'MEDIA_TOOL_UNAVAILABLE' : `${stage}_FAILED`;
}
