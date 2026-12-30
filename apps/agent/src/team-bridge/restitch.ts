/**
 * Re-stitching one team material, for a member who asked to download it re-stitched.
 *
 * This is a delegate in the same sense as `compressor` and `imageEmbedding`: the bridge has
 * already fetched the source, hands it over with a workspace, and takes back a finished file.
 * HEVC first gets a verified H.264 compatibility copy. Feature014 then copies
 * that body and makes the screens; an existing H.264 source keeps its fast path.
 *
 * It drives the pipeline directly rather than through `StitchQueue`, and that is deliberate: a
 * delivery is not a row in anybody's list. Putting it in the queue would leave a stranger's
 * material sitting in the member's own stitcher page, and the queue's rules about order and
 * installation are about that list, not about this. Cancellation still arrives the same way,
 * through the delegate's signal, and every child still goes through the shared spawn seam, so
 * the power governor sees them exactly as it sees everything else.
 *
 * The one thing worth understanding here is what it *skips*. Reading a long file's keyframe
 * index and searching it for existing screens costs six to fourteen seconds and depends on
 * nothing but the file's bytes, so when the caller already knows the answer it is not asked
 * again. That skip is the whole reason a prepared space can promise ten seconds.
 */

import { waitForShared } from '../stitcher/shared-wait.js';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import {
  parseMaterialRestitchPrep,
  parseRestitchScreens,
  parseTeamRestitchDefaults,
  planStitch,
  type ImageEmbeddingSettings,
  type MaterialRestitchPrep,
  type RestitchScreen,
  type RestitchTailVideo,
  parseRestitchTailVideos,
  restitchEndKind,
  type SourceProfile,
  type StitchScreens,
  type StitchUnsupportedReason,
  type TeamRestitchDefaults,
  RESTITCH_DETECTOR_VERSION,
  SPACE_STORAGE_LIMITS,
  STITCH_ERROR_CODES,
  drawFinalDurationSeconds
} from '@video-compressor/shared';
import { hevcRestitchSource } from '@video-compressor/shared';
import { HevcCompatibility } from '../stitcher/hevc-normalize.js';
import { ScreenCacheError, type ResolvedScreen, type TeamScreenCache } from './screen-cache.js';
import { resolveScreensWithRecovery, type ScreenRecoveryProvider } from './screen-recovery.js';
import { runStitchPipeline, type StitchPipeline } from '../stitcher/pipeline.js';
import type { DetectedStitching } from '@video-compressor/shared';
import { detectStitching, screensFromEmbedding } from '../stitcher/plan.js';
import { probeSource } from '../stitcher/probe.js';
import { PreparedBodyCache } from '../stitcher/body-cache.js';
import type { TeamProcessDelegate, TeamProcessDelegateInput } from './process.js';
import { ffmpegPath } from '../ffmpeg/tools.js';
import { runTool, toolSucceeded } from '../stitcher/run.js';
import { diagnostics } from '../server/diagnostics-log.js';
import { selectTailVideo, type RestitchTailSummary } from './restitch-tail.js';
import { TailVideoReader } from './tail-video-reader.js';
import { createTailCopyDemandReporter, type TailCopyDemandReporter } from './tail-copy.js';
import { TailVideoRefusals } from './tail-video-refusals.js';
import {
  builtinScreenId,
  builtinSlotsFor,
  withBuiltinSlots,
  writeBuiltinScreen
} from './builtin-screens.js';

/** What the web sends with a re-stitched delivery. */
export interface RestitchDelegateOptions {
  defaults: TeamRestitchDefaults;
  /** What a previous inspection found, when there was one. */
  prepared: MaterialRestitchPrep | null;
  /**
   * The pictures the server drew for this job from the space's Drive pools (030), with the
   * grants to fetch them. Null is the legacy path: ids of the compressor's library.
   */
  screens: RestitchScreen[] | null;
  /** Whose pictures the screens are; the cache keeps each space's apart. */
  teamId: string | null;
  /** 086: videos the tail may be cut from, in the order to try them; empty for a picture tail. */
  tailVideos: RestitchTailVideo[];
  /** The video was just made in the Studio: a short still end is its own, not an old screen. */
  fresh: boolean;
}

/** An old end screen inside a fresh video (its source was stitched) is never shorter than this. */
const OLD_SCREEN_MIN_SECONDS = 60;

/**
 * What to take off a video that was just made. The detector knows a held picture, not whose it is:
 * a film that ends on a still for three seconds lost them, and the voice over them.
 */
export function freshEdges(detected: DetectedStitching): DetectedStitching {
  return {
    ...detected,
    startSeconds: 0,
    endSeconds: detected.endSeconds >= OLD_SCREEN_MIN_SECONDS ? detected.endSeconds : 0
  };
}

export interface RestitchDelegateDeps {
  /** The compressor's image library, read live — the space stores ids, not pictures. */
  embedding: () => ImageEmbeddingSettings;
  imagePathFor: (id: string) => Promise<string | null>;
  /** Where the space's own pictures live on this computer (030). */
  screenCache?: TeamScreenCache;
  /** Trusted native factory. A request body can never supply its own provider.
   * Null retains the legacy path; a refused protected authority must throw. */
  screenRecovery?: (
    input: Readonly<TeamProcessDelegateInput>,
    options: Readonly<RestitchDelegateOptions>
  ) => Promise<ScreenRecoveryProvider | null>;
  bodies?: PreparedBodyCache;
  pipeline?: StitchPipeline;
  threads?: () => number | null;
  compatibility?: Pick<HevcCompatibility, 'prepare'>;
  /**
   * Whether a result that goes up to an R2 space is laid out with the body's bytes first, so
   * the storage can copy them from another variation (stitcher/body-first.ts). Off unless a
   * caller says otherwise, and never said for a result that goes to somebody's disk.
   */
  bodyFirst?: () => boolean;
  /**
   * Whether a result that goes up to an R2 space stores each repeated run of samples once
   * (stitcher/body-first.ts): a held screen is one key frame and one cycle of the frames
   * after it. Off unless a caller says otherwise; on its own or together with `bodyFirst`.
   */
  sharedRepeats?: () => boolean;
  /**
   * Whether a result is written with a second of each track to a chunk (stitch-presets.ts,
   * GROUPED_SAMPLES): a smaller index, the same packets. Off unless a caller says otherwise,
   * so the file is laid out the way release 1.8.1 laid it out.
   */
  groupSamples?: () => boolean;
  /** 086: how a tail video is read and which ones are known to be broken. */
  tailVideos?: {
    reader: Pick<TailVideoReader, 'register' | 'download'>;
    refusals: Pick<TailVideoRefusals, 'isRefused' | 'refuse'>;
    demand?: TailCopyDemandReporter;
  };
}

let sharedTailVideos: NonNullable<RestitchDelegateDeps['tailVideos']> | null = null;
/** One reader and one list for the whole agent: the caches they keep are the agent's. */
export function defaultTailVideos(): NonNullable<RestitchDelegateDeps['tailVideos']> {
  sharedTailVideos ??= {
    reader: new TailVideoReader(),
    refusals: new TailVideoRefusals(),
    demand: createTailCopyDemandReporter()
  };
  return sharedTailVideos;
}

/** An R2 space names a file by its content id; Drive names a version some other way. */
const SPACE_CONTENT_ID = /^[a-f0-9]{64}$/u;
/** Repeats that save less than this leave the result as the join wrote it. */
const SHARED_REPEATS_MIN_BYTES = 1024 * 1024;

/**
 * What the run found, when it had to look.
 *
 * Handed back so the caller can store it and nobody pays for the same inspection twice. The
 * delegate does not write it anywhere itself: the bridge has never talked to the cloud, and
 * this feature is not the reason to start.
 */
export interface RestitchDelegateDiscovery {
  /** Which detector found these edges, so a newer one is not held to an older one's answer. */
  detectorVersion: number;
  detectedStartSeconds: number;
  detectedEndSeconds: number;
  profile: SourceProfile;
}

export function parseRestitchOptions(value: unknown): RestitchDelegateOptions | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const defaults = parseTeamRestitchDefaults(record.defaults);
  if (!defaults.ok || !defaults.value.configured) return null;
  const prepared =
    record.prepared === undefined || record.prepared === null
      ? null
      : parseMaterialRestitchPrep(record.prepared);
  // Unlike the record, a bad screen refuses the job: a video cut with one screen of two
  // would look finished and not be.
  const screens = parseRestitchScreens(record.screens);
  if (!screens.ok) return null;
  return {
    defaults: defaults.value,
    // An unreadable record is treated as absent: the run then looks for itself, which is
    // slower and always correct.
    prepared:
      prepared && prepared.ok && prepared.value.detectorVersion === RESTITCH_DETECTOR_VERSION
        ? prepared.value
        : null,
    screens: defaults.value.operation === 'unstitch' ? null : screens.value,
    teamId: typeof record.teamId === 'string' && record.teamId ? record.teamId : null,
    tailVideos:
      restitchEndKind(defaults.value) === 'video' && defaults.value.operation !== 'unstitch'
        ? parseRestitchTailVideos(record.tailVideos)
        : [],
    fresh: record.fresh === true
  };
}

/**
 * The final screen's length when the space keeps a range of its own (071).
 *
 * `random-centered` with `finalDurationRangeSeconds` is any whole second between the two minutes
 * the person chose, drawn the way the server draws it for a catalog or a launch. Without the
 * range — every row saved before 071, and a launch — the mode keeps its old meaning (five
 * minutes either side of the centre) and this answers null so the stitcher's own draw applies.
 */
export function drawnFinalDurationSeconds(
  defaults: Pick<TeamRestitchDefaults, 'finalDurationMode' | 'finalDurationRangeSeconds'>,
  random: () => number = Math.random
): number | null {
  const range = defaults.finalDurationRangeSeconds;
  if (defaults.finalDurationMode !== 'random-centered' || !range) return null;
  return drawFinalDurationSeconds(range, random);
}

/**
 * The screens this space draws, from the images this machine actually has.
 *
 * The space records which ids may be drawn; the pictures live in the compressor's library. An
 * id the member's agent has never seen simply drops out of the draw — the alternative, failing
 * the whole delivery because one photo is elsewhere, would make the feature unusable across
 * two machines.
 */
export function spaceScreens(
  library: ImageEmbeddingSettings,
  defaults: TeamRestitchDefaults,
  random: () => number = Math.random
): StitchScreens {
  const keep = (assets: ImageEmbeddingSettings['startImages'], ids: readonly string[]) =>
    assets.filter(asset => ids.includes(asset.id));
  const wantsScreens = defaults.operation !== 'unstitch';
  return screensFromEmbedding(
    {
      ...library,
      startImages: keep(library.startImages, defaults.startImageIds),
      endImages: keep(library.endImages, defaults.endImageIds),
      // The space's lists are already the enabled set; a second exclusion list here would
      // silently subtract one member's local preferences from everyone else's space.
      disabledImageIds: [],
      selectedStartImageId: null,
      selectedEndImageId: null,
      // The space's own range is drawn just below.
      finalDurationRangeSeconds: null,
      startEnabled: wantsScreens && defaults.startEnabled !== false,
      endEnabled: wantsScreens && defaults.endEnabled !== false,
      fitMode: defaults.fitMode,
      startDurationMode: defaults.startDurationMode ?? 'one-frame',
      customStartDurationMs: defaults.customStartDurationMs ?? 100,
      finalDurationMode: defaults.finalDurationMode,
      customFinalDurationSeconds: defaults.customFinalDurationSeconds
    },
    { endDurationSeconds: drawnFinalDurationSeconds(defaults, random) },
    random
  );
}

/**
 * The screens this space draws when the server already drew them (030).
 *
 * The pictures are not in any library: they are the job's own, resolved to paths by the
 * screen cache, so the stitcher's ids are the cache's ids and the fit, hold and switches are
 * the space's settings exactly as the legacy path reads them.
 */
export function screensFromResolved(
  resolved: readonly ResolvedScreen[],
  defaults: TeamRestitchDefaults,
  random: () => number = Math.random
): StitchScreens {
  const wantsScreens = defaults.operation !== 'unstitch';
  const start = resolved.find(screen => screen.slot === 'start') ?? null;
  const end = resolved.find(screen => screen.slot === 'end') ?? null;
  const asset = (screen: ResolvedScreen) => ({
    id: screen.id,
    fileName: screen.id,
    width: 0,
    height: 0,
    size: 0,
    mimeType: 'image/png' as const,
    extension: '.png' as const
  });
  return screensFromEmbedding(
    {
      enabled: true,
      replaceExisting: true,
      startImages: start ? [asset(start)] : [],
      endImages: end ? [asset(end)] : [],
      disabledImageIds: [],
      startEnabled: wantsScreens && defaults.startEnabled !== false && start !== null,
      endEnabled: wantsScreens && defaults.endEnabled !== false && end !== null,
      fitMode: defaults.fitMode,
      startDurationMode: defaults.startDurationMode ?? 'one-frame',
      customStartDurationMs: defaults.customStartDurationMs ?? 100,
      finalDurationMode: defaults.finalDurationMode,
      customFinalDurationSeconds: defaults.customFinalDurationSeconds
    },
    { endDurationSeconds: drawnFinalDurationSeconds(defaults, random) },
    random
  );
}

/**
 * The refusal, with its reason attached.
 *
 * `UNSUPPORTED_MEDIA` stays the code on the wire — it is what every caller already handles —
 * and the reason rides beside it so the row can say the true sentence instead of the generic
 * one. A refusal whose reason was lost (an old prepared record) simply carries none.
 */
/** A stored reason, narrowed to the five this product knows; anything else is dropped. */
function refusalReason(value: string | null): StitchUnsupportedReason | null {
  const known: readonly StitchUnsupportedReason[] = [
    'video-codec',
    'audio-codec',
    'variable-frame-rate',
    'container',
    'unreadable'
  ];
  return known.find(reason => reason === value) ?? null;
}

function unsupported(reason: StitchUnsupportedReason | null): Error {
  const error = new Error('UNSUPPORTED_MEDIA');
  return reason ? Object.assign(error, { reason }) : error;
}

export function createRestitchDelegate(
  deps: RestitchDelegateDeps
): TeamProcessDelegate & { lastDiscovery: () => RestitchDelegateDiscovery | null } {
  const bodies = deps.bodies ?? new PreparedBodyCache();
  const pipeline = deps.pipeline ?? runStitchPipeline;
  const compatibility = deps.compatibility ?? new HevcCompatibility();
  let lastDiscovery: RestitchDelegateDiscovery | null = null;

  const delegate = async (input: TeamProcessDelegateInput) => {
    /*
     * Each run's own, never the delegate's. Two runs do overlap — a page and the background
     * worker, or several variations at once — and with one shared slot a run could hand back
     * what another run found about a different video: the server would then store those edges
     * as this video's preparation record, and every later re-stitch would cut it there.
     */
    let discovery: RestitchDelegateDiscovery | null = null;
    lastDiscovery = null;
    const options = parseRestitchOptions(input.options);
    if (!options) throw new Error('INVALID_INPUT');
    // 071: Soty's standard pictures stand in for the slots `builtin` names. The server's
    // compatibility fields for older agents are undone here, exactly (see builtin-screens.ts).
    const builtin = builtinSlotsFor(options.defaults);
    const defaults = withBuiltinSlots(options.defaults);

    // A delivery has no child to hold between its steps, so it says so rather than reporting
    // a pause it did not perform.
    input.pausable(null);

    let recovery: ScreenRecoveryProvider | null | undefined;
    try {
      recovery = await deps.screenRecovery?.(input, options);
      if (deps.screenRecovery && input.signal.aborted) throw new Error('PROCESS_CANCELED');
    } catch (error) {
      if (input.signal.aborted) throw new Error('PROCESS_CANCELED', { cause: error });
      throw new Error(
        error instanceof ScreenCacheError ? error.code : 'RESTITCH_SCREEN_FETCH_FAILED',
        { cause: error }
      );
    }
    /*
     * A stored record is used only when it describes the bytes this run was handed. It did not
     * always: an agent before 1.8.2 kept one slot of findings for all its runs, so a run that
     * overlapped another reported the other video's profile, and the server kept it under this
     * video's own content id (production, 2026-12-06..09: eight records, each a neighbour's).
     * Cutting by such a record takes the body where another file's screens end. A record about
     * other bytes is dropped and the run looks for itself, which is slower and always correct.
     */
    const prepared = preparedForSource(options.prepared, input);
    let sourceIdentity = contentIdentity(input.sourceChecksum, input.sourceSizeBytes);
    let looked = await inspect(input.sourceFile, prepared, input.signal, sourceIdentity);
    if (!looked) throw unsupported(refusalReason(prepared?.unsupportedReason ?? null));
    const originalProfile = looked.profile;
    let compatible = false;
    if (hevcRestitchSource(originalProfile)) {
      const normalized = await compatibility.prepare({
        sourceFile: input.sourceFile,
        workspace: input.workspace,
        sourceIdentity,
        signal: input.signal,
        runId: input.operationId,
        threads: deps.threads?.() ?? null,
        onProgress: fraction => input.onProgress(35 + Math.round(fraction * 35))
      });
      sourceIdentity = normalized.sourceIdentity;
      // Version4 preparation edges were measured on this same compatibility recipe.
      const compatiblePrepared = prepared ? { ...prepared, profile: normalized.profile } : null;
      looked = await inspect(normalized.file, compatiblePrepared, input.signal, sourceIdentity);
      if (!looked) throw new Error('STITCH_VERIFICATION_FAILED');
      compatible = true;
    }
    if (!prepared) {
      discovery = {
        detectorVersion: RESTITCH_DETECTOR_VERSION,
        detectedStartSeconds: looked.detected.startSeconds,
        detectedEndSeconds: looked.detected.endSeconds,
        profile: originalProfile
      };
      lastDiscovery = discovery;
    }
    // After the findings are kept: they say what the detector saw, for whoever cuts this video next.
    if (options.fresh) looked = { ...looked, detected: freshEdges(looked.detected) };
    input.onProgress(compatible ? 72 : 40);

    // Drive pools (030) or the compressor's library (legacy): one of the two, never both.
    let resolved: ResolvedScreen[] | null = null;
    if (recovery || (options.screens && options.screens.length > 0)) {
      try {
        input.signal.throwIfAborted();
        if (recovery) {
          resolved = await resolveScreensWithRecovery(
            // A standard picture is never drawn from the space's pools: there is nothing there.
            (['start', 'end'] as const).filter(
              slot =>
                !builtin[slot] &&
                defaults[slot === 'start' ? 'startEnabled' : 'endEnabled'] !== false
            ),
            recovery,
            input.signal
          );
        } else {
          if (!deps.screenCache) throw new ScreenCacheError('RESTITCH_SCREEN_UNAVAILABLE');
          resolved = await deps.screenCache.resolve(
            options.teamId ?? input.teamId ?? 'unknown',
            options.screens!,
            input.signal,
            options.defaults.updatedAt,
            input.operationId
          );
        }
      } catch (error) {
        input.signal.throwIfAborted();
        throw new Error(
          error instanceof ScreenCacheError ? error.code : 'RESTITCH_SCREEN_FETCH_FAILED',
          { cause: error }
        );
      }
    }
    const automaticFrameId = 'launch-source-end-frame';
    let automaticFramePath: string | null = null;
    if (defaults.automaticEndFrame === true) {
      diagnostics.record('stitcher', 'automatic_frame_started', { runId: input.operationId });
      automaticFramePath = path.join(input.workspace, 'launch-end-frame.png');
      // A sparse end screen may have no packet near EOF. Its known boundary
      // already has the final static image, so read one frame there. For motion,
      // decode only the last second and keep the final frame in bounded memory.
      const seek = Math.max(
        0,
        looked.profile.durationSeconds - Math.max(1, looked.detected.endSeconds)
      );
      const extracted = await runTool(
        ffmpegPath,
        [
          '-nostdin',
          '-hide_banner',
          '-loglevel',
          'error',
          '-ss',
          String(seek),
          '-i',
          looked.profile.path,
          '-an',
          '-sn',
          '-fps_mode',
          'passthrough',
          ...(looked.detected.endSeconds > 0 ? ['-frames:v', '1'] : ['-update', '1']),
          '-c:v',
          'png',
          '-y',
          automaticFramePath
        ],
        { signal: input.signal }
      );
      if (!toolSucceeded(extracted)) {
        diagnostics.record('stitcher', 'automatic_frame_failed', {
          runId: input.operationId,
          cancelled: input.signal.aborted
        });
        throw new Error(input.signal.aborted ? 'PROCESS_CANCELED' : 'PROCESS_FAILED');
      }
      const frame = await stat(automaticFramePath).catch(() => null);
      if (!frame?.isFile() || frame.size === 0) {
        diagnostics.record('stitcher', 'automatic_frame_failed', {
          runId: input.operationId,
          cancelled: input.signal.aborted
        });
        throw new Error('PROCESS_FAILED');
      }
      diagnostics.record('stitcher', 'automatic_frame_completed', { runId: input.operationId });
    }
    const drawn = automaticFramePath
      ? screensFromResolved(
          [{ slot: 'end', id: automaticFrameId, path: automaticFramePath }],
          defaults
        )
      : resolved
        ? screensFromResolved(resolved, defaults)
        : spaceScreens(deps.embedding(), defaults);
    // The standard pictures take their slots last, whichever path drew the other one.
    const builtinPaths = new Map<string, string>();
    for (const slot of ['start', 'end'] as const) {
      if (!builtin[slot]) continue;
      input.signal.throwIfAborted();
      try {
        builtinPaths.set(builtinScreenId(slot), await writeBuiltinScreen(input.workspace, slot));
      } catch (error) {
        throw new Error('RESTITCH_SCREEN_UNAVAILABLE', { cause: error });
      }
    }
    /*
     * 086: a video tail still needs a picture underneath it. The plan is made from the end
     * screen, and if every candidate fails that screen is what the video gets. A space that chose
     * a video has no pictures drawn for its end, so Soty's standard one stands in.
     */
    const wantsTailVideo =
      options.tailVideos.length > 0 &&
      defaults.endEnabled !== false &&
      defaults.operation !== 'unstitch';
    const tailPicture = wantsTailVideo && !drawn.endImageId && !builtin.end;
    if (tailPicture) {
      input.signal.throwIfAborted();
      try {
        builtinPaths.set(builtinScreenId('end'), await writeBuiltinScreen(input.workspace, 'end'));
      } catch (error) {
        throw new Error('RESTITCH_SCREEN_UNAVAILABLE', { cause: error });
      }
    }
    const screens = {
      ...drawn,
      ...(builtin.start ? { startImageId: builtinScreenId('start') } : {}),
      ...(builtin.end || tailPicture ? { endImageId: builtinScreenId('end') } : {})
    };
    const tailSelection = wantsTailVideo
      ? selectTailVideo({
          candidates: options.tailVideos,
          ...(deps.tailVideos ?? defaultTailVideos())
        })
      : null;
    const planned = planStitch(looked.profile, looked.detected, screens, defaults.operation);
    if (!planned.ok) {
      // Each refusal keeps its own name, so the row can say the true sentence rather than a
      // generic one: "no photo chosen" and "nothing to remove" are different problems with
      // different fixes, and neither is "this file is unsupported".
      // Each refusal keeps its own code *and* its own reason: the code is what every caller
      // already handles, and the reason is what lets the row say which fix is the fix.
      if (planned.error === 'no-screens') {
        throw Object.assign(new Error('INVALID_INPUT'), { reason: 'no-screens' });
      }
      if (planned.error === 'nothing-to-remove') {
        throw Object.assign(new Error('WRONG_STATE'), { reason: 'nothing-to-remove' });
      }
      // Which of the five it is travels with the error: "this file type is not
      // supported" is the wrong sentence for a variable frame rate, and the
      // interface already has the right one for each.
      throw unsupported(planned.error);
    }

    const produced = await pipeline({
      runId: input.operationId,
      request: {
        profile: looked.profile,
        plan: planned.value,
        screens,
        destination: { kind: 'beside' },
        outputSuffix: ''
      },
      workDir: input.workspace,
      threads: deps.threads?.() ?? null,
      signal: input.signal,
      onChild: () => {},
      /*
       * The three stages are the anchors; the join reports between them.
       *
       * Screens are rendered first (a second or two), the join is nearly the whole wait, and
       * verification closes it. Reporting only the anchors left the bar standing still at
       * one number for minutes, which reads as a hang rather than as work.
       */
      onStage: stage =>
        input.onProgress(
          stage === 'verifying'
            ? 92
            : stage === 'joining'
              ? compatible
                ? 75
                : 45
              : compatible
                ? 74
                : 42
        ),
      onJoinProgress: fraction =>
        input.onProgress(
          compatible ? 75 + Math.round(fraction * 15) : 45 + Math.round(fraction * 45)
        ),
      sourceIdentity,
      // Only where it can pay: a source of an R2 space means the result goes up to one, in
      // parts of this size, and a part is copied whole or not at all.
      bodyFirst:
        deps.bodyFirst?.() && SPACE_CONTENT_ID.test(input.sourceVersion ?? '')
          ? { minLeadingBytes: SPACE_STORAGE_LIMITS.defaultPartBytes }
          : null,
      sharedRepeats:
        deps.sharedRepeats?.() && SPACE_CONTENT_ID.test(input.sourceVersion ?? '')
          ? { minSharedBytes: SHARED_REPEATS_MIN_BYTES }
          : null,
      groupSamples: deps.groupSamples?.() ?? false,
      ...(tailSelection ? { tailVideo: tailSelection.provider } : {}),
      imagePathFor: async id =>
        id === automaticFrameId && automaticFramePath
          ? automaticFramePath
          : (builtinPaths.get(id) ??
            resolved?.find(screen => screen.id === id)?.path ??
            deps.screenCache?.pathFor(id) ??
            (await deps.imagePathFor(id))),
      bodies
    });
    if (!produced.ok) {
      const code =
        produced.error === 'STITCH_CANCELLED'
          ? 'PROCESS_CANCELED'
          : produced.error === 'DISK_FULL'
            ? 'DISK_FULL'
            : (STITCH_ERROR_CODES.find(code => code === produced.error) ?? 'PROCESS_FAILED');
      diagnostics.record('stitcher', 'pipeline_failed', {
        runId: input.operationId,
        errorCode: code
      });
      throw new Error(code);
    }
    const output = await stat(produced.stagedPath);
    if (!output.isFile() || output.size < 1) throw new Error('INVALID_RESPONSE');
    // A delivery is the moment the cache knows what the space still draws from.
    const owner = options.teamId ?? input.teamId;
    if (resolved && deps.screenCache && owner) {
      await deps.screenCache
        .evict(
          owner,
          resolved.map(screen => screen.id)
        )
        .catch(() => undefined);
    }
    input.onProgress(100);
    const tail: RestitchTailSummary | null = tailSelection ? tailSelection.summary() : null;
    if (tail) {
      diagnostics.record('stitcher', 'restitch_tail', {
        runId: input.operationId,
        tailKind: tail.kind,
        ...(tail.source ? { tailSource: tail.source } : {}),
        ...(tail.failures.length > 0 ? { tailFailures: tail.failures.join('+') } : {}),
        ...(tail.prepareMs !== null ? { tailPrepareMs: tail.prepareMs } : {}),
        ...(tail.fitCacheHit !== null ? { tailFitCacheHit: tail.fitCacheHit } : {}),
        ...(tail.fitSource ? { tailFitSource: tail.fitSource } : {})
      });
    }
    return {
      ...(tail ? { tail } : {}),
      file: produced.stagedPath,
      mimeType: 'video/mp4',
      sizeBytes: output.size,
      ...(discovery ? { discovered: discovery } : {})
    };
  };

  return Object.assign(delegate, { lastDiscovery: () => lastDiscovery });
}

/** Why a stored record is not about the file in hand; null when nothing says so. */
export type RestitchPrepMismatch = 'size' | 'content';

/**
 * Whether a stored preparation record describes the downloaded source.
 *
 * Two facts the download verified are compared with what the record claims:
 *
 * - the byte count. A profile carries the size of the file it was read from, and a download
 *   hands over exactly the bytes the storage named;
 * - the content id, in an R2 space, where a record is keyed by it and the download recomputed
 *   it over every byte. A Drive version is not compared: it also moves when only the file's
 *   name or sharing did, and the server has already matched it to its own index.
 *
 * A refusal record has no profile, so only the content id can speak for it.
 */
export function restitchPrepMismatch(
  prepared: Pick<MaterialRestitchPrep, 'driveVersion' | 'profile'>,
  source: { sizeBytes: number; version: string | null }
): RestitchPrepMismatch | null {
  if (prepared.profile && prepared.profile.sizeBytes !== source.sizeBytes) return 'size';
  if (
    source.version !== null &&
    (SPACE_CONTENT_ID.test(source.version) || SPACE_CONTENT_ID.test(prepared.driveVersion)) &&
    prepared.driveVersion !== source.version
  )
    return 'content';
  return null;
}

/** A version as the journal may carry it: a content id or a Drive version, never a name. */
function journalVersion(value: string | null): string {
  return value !== null && /^[A-Za-z0-9_-]{1,64}$/u.test(value) ? value : 'unknown';
}

/** The record when it is about this run's source; otherwise null, and the journal says why. */
function preparedForSource(
  prepared: MaterialRestitchPrep | null,
  input: Pick<TeamProcessDelegateInput, 'operationId' | 'sourceSizeBytes' | 'sourceVersion'>
): MaterialRestitchPrep | null {
  if (!prepared) return null;
  const mismatch = restitchPrepMismatch(prepared, {
    sizeBytes: input.sourceSizeBytes,
    version: input.sourceVersion
  });
  if (!mismatch) return prepared;
  // Both sides of the disagreement, as numbers and ids: enough to find the record and the
  // file it was really read from, and nothing that names either.
  diagnostics.record('stitcher', 'restitch_prep_rejected', {
    runId: input.operationId,
    reason: mismatch,
    preparedBytes: prepared.profile?.sizeBytes ?? -1,
    sourceBytes: input.sourceSizeBytes,
    preparedVersion: journalVersion(prepared.driveVersion),
    sourceVersion: journalVersion(input.sourceVersion)
  });
  return null;
}

/**
 * The step a prepared space never takes.
 *
 * With a record in hand this is a no-op; without one it is the expensive half of the run — a
 * keyframe index and a search for what is already stitched on, measured at six to fourteen
 * seconds depending on the file's length.
 */
type Inspection = {
  profile: SourceProfile;
  detected: { startSeconds: number; endSeconds: number; adjustedByUser: boolean };
};

/**
 * What an inspection found, by the source's verified content identity.
 *
 * Every variation of a catalog restitch inspects the same bytes, downloaded again into a
 * workspace of its own: six to fourteen seconds of keyframe reading per variation for one
 * answer. Kept in memory only — a restart simply looks once more — and only for identities a
 * download verified, so a different file can never borrow another's edges.
 */
const inspections = new Map<string, Inspection>();
const inspecting = new Map<string, Promise<Inspection | null>>();
const INSPECTIONS_KEPT = 16;

/** Drive's MD5 plus the byte count; null when the download could not verify one. */
export function contentIdentity(checksum: string | null, sizeBytes: number): string | null {
  if (!checksum || !/^[a-f0-9]{32}$/iu.test(checksum)) return null;
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) return null;
  return `md5:${checksum.toLowerCase()}:${sizeBytes}`;
}

/** Test seam: forget remembered inspections. */
export function clearRestitchInspections(): void {
  inspections.clear();
}

async function inspect(
  file: string,
  prepared: MaterialRestitchPrep | null,
  signal: AbortSignal,
  sourceIdentity: string | null = null
): Promise<Inspection | null> {
  const key = sourceIdentity ? `${RESTITCH_DETECTOR_VERSION}|${sourceIdentity}` : null;
  if (!prepared && key) {
    const known = inspections.get(key);
    if (known) {
      // Most recently used last, so the oldest is the one forgotten.
      inspections.delete(key);
      inspections.set(key, known);
      return { profile: { ...known.profile, path: file }, detected: { ...known.detected } };
    }
  }
  if (!prepared && key) {
    const running = inspecting.get(key);
    if (running) {
      const shared = await waitForShared(running, signal).catch(error => {
        if (signal.aborted) throw error;
        return null;
      });
      signal.throwIfAborted();
      if (shared)
        return { profile: { ...shared.profile, path: file }, detected: { ...shared.detected } };
      // A failed or canceled leader is not evidence about this consumer.
      return inspect(file, prepared, signal, sourceIdentity);
    }
  }
  const work = inspectUncached(file, prepared, signal);
  if (!prepared && key) inspecting.set(key, work);
  let found: Inspection | null;
  try {
    found = await work;
  } finally {
    if (key && inspecting.get(key) === work) inspecting.delete(key);
  }
  if (found && !prepared && key) {
    inspections.set(key, { profile: { ...found.profile }, detected: { ...found.detected } });
    while (inspections.size > INSPECTIONS_KEPT) {
      const oldest = inspections.keys().next().value;
      if (oldest === undefined) break;
      inspections.delete(oldest);
    }
  }
  return found;
}

async function inspectUncached(
  file: string,
  prepared: MaterialRestitchPrep | null,
  signal: AbortSignal
): Promise<Inspection | null> {
  if (prepared) {
    // Either the record says the fast path cannot serve this file, or it carries no profile to
    // serve it with — both mean the same thing to a delivery.
    if (prepared.unsupportedReason || !prepared.profile) return null;
    return {
      // The path in a stored profile belongs to whichever machine prepared it; this run's copy
      // is somewhere else entirely.
      profile: { ...prepared.profile, path: file },
      detected: {
        startSeconds: prepared.detectedStartSeconds,
        endSeconds: prepared.detectedEndSeconds,
        adjustedByUser: false
      }
    };
  }
  const probed = await probeSource(file, { signal });
  if (!probed.ok) return null;
  if (hevcRestitchSource(probed.value))
    return {
      profile: probed.value,
      detected: { startSeconds: 0, endSeconds: 0, adjustedByUser: false }
    };
  const detected = await detectStitching(probed.value, signal);
  return { profile: probed.value, detected };
}
