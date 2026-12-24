import { randomUUID } from 'node:crypto';
import { stat, access, chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { applicationSupportRoot } from '../files/support-dir.js';
import {
  DEFAULT_CRF,
  DEFAULT_CUSTOM_FINAL_IMAGE_DURATION_SECONDS,
  DEFAULT_VIDEO_BITRATE_KBPS,
  MAX_CUSTOM_FINAL_IMAGE_DURATION_SECONDS,
  MIN_CUSTOM_FINAL_IMAGE_DURATION_SECONDS,
  clampCrf,
  clampCustomStartDurationMs,
  clampFrameRate,
  clampResolutionLimit,
  clampVideoBitrateKbps,
  encodingFromSettings,
  defaultImageEmbeddingSettings,
  draftImageEmbedding,
  parseFinalDurationRange,
  COMPRESSION_ERROR_CODES,
  ESTIMATE_ERROR_CODES,
  RESTITCH_TAIL_VIDEO_EXTENSIONS,
  type AgentSettings,
  type CompressionErrorCode,
  type EstimateErrorCode,
  type CompressionJob,
  type EncodingSettings,
  type EstimateBreakdown,
  type ImageAsset,
  type ImageEmbeddingSettings,
  type JobImageEmbedding,
  type QueueBatch,
  type VideoAsset
} from '@video-compressor/shared';
import { currentPlatform } from '../platform/platform.js';

export interface PersistedState {
  jobs: CompressionJob[];
  settings: AgentSettings;
  batch: QueueBatch | null;
}

/** One ordered write chain per destination, so overlapping saves never race a replace. */
const pendingSaves = new Map<string, Promise<void>>();

export const defaultSettings: AgentSettings = {
  mode: 'optimal',
  outputMode: 'next-to-originals',
  outputFolder: null,
  outputSuffix: null,
  stripMetadata: true,
  frameRate: null,
  resolutionLimit: null,
  rateControl: 'crf',
  crf: DEFAULT_CRF,
  videoBitrateKbps: DEFAULT_VIDEO_BITRATE_KBPS,
  imageEmbedding: defaultImageEmbeddingSettings()
};

export function defaultStatePath() {
  return process.env.AGENT_STATE_PATH ?? path.join(applicationSupportRoot(), 'state.json');
}

/**
 * `awaited` are the jobs that go on after a crash: they stay in the list even when their source
 * cannot be reached, because the drive it is on may only be late (crash-resume.ts).
 */
export async function loadState(
  file = defaultStatePath(),
  awaited: readonly string[] = []
): Promise<PersistedState> {
  try {
    const data = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    const settings = migrateSettings(data.settings);
    const rawJobs = Array.isArray(data.jobs) ? data.jobs : [];
    const jobs = (
      await Promise.all(
        rawJobs.map(async value => {
          const job = migrateJob(value, settings);
          if (!job) return null;
          const pathToCheck = job.status === 'completed' ? job.outputPath : job.inputPath;
          try {
            await access(pathToCheck);
          } catch {
            return job.status !== 'completed' && awaited.includes(job.id) ? job : null;
          }
          // A2(ii). A record still saying `processing` is one whose agent died mid-encode:
          // nothing got the chance to clean up, so a truncated file is sitting next to the
          // user's source and every quit mid-batch leaves another one. This is the point at
          // which the code has already concluded the run died — `migrateJob` just turned it
          // into `interrupted` — so it is the point to remove the partial.
          //
          // Only `processing`. A record already saying `interrupted` was written by the
          // runtime-recovery path, and when its phase is output-validation the encode had
          // actually finished: that file is a complete output the recovery re-probes and
          // completes. Unlinking it would destroy finished work and force a re-encode.
          if ((value as Record<string, unknown>).status === 'processing' && job.outputPath)
            await unlink(job.outputPath).catch(() => {});
          return job;
        })
      )
    ).filter((job): job is CompressionJob => Boolean(job));

    const rawBatch = data.batch as Partial<QueueBatch> | null | undefined;
    const batch =
      rawBatch && typeof rawBatch.id === 'string' && Array.isArray(rawBatch.jobIds)
        ? {
            id: rawBatch.id,
            jobIds: rawBatch.jobIds.filter(
              (id): id is string => typeof id === 'string' && jobs.some(job => job.id === id)
            ),
            startedAt: Number(rawBatch.startedAt) || Date.now(),
            // A8. `Number(null) || Date.now()` made this always truthy, so the drain
            // watchdog's `!batch.finishedAt` guard could never be true for a restored batch
            // and the documented "agent died mid-drain" recovery was unreachable. An
            // unfinished batch comes back unfinished, which is what the watchdog is for.
            // `Number(null)` is 0, not NaN, so a finiteness check alone would turn an
            // unfinished batch into one that finished at the epoch.
            finishedAt:
              rawBatch.finishedAt === null ||
              rawBatch.finishedAt === undefined ||
              !Number.isFinite(Number(rawBatch.finishedAt))
                ? null
                : Number(rawBatch.finishedAt)
          }
        : null;
    return { jobs, settings, batch };
  } catch {
    return {
      jobs: [],
      settings: { ...defaultSettings, imageEmbedding: defaultImageEmbeddingSettings() },
      batch: null
    };
  }
}

/**
 * Owner-only, on both the file and the directory holding it.
 *
 * The queue state names every file the user has worked on, and on a shared
 * machine the default mode makes that list readable by every other account.
 * The directory matters as much as the file: 0o700 on the parent is what stops
 * another user listing the names even when they cannot open the contents.
 *
 * Ignored on Windows, where these bits mean nothing and the ACL inherited from
 * the user's profile directory is the real control.
 */
const OWNER_ONLY_FILE = 0o600;
const OWNER_ONLY_DIRECTORY = 0o700;

/**
 * Removes group and other access, and changes nothing else.
 *
 * Deliberately not `chmod(0o700)`: setting the mode outright would *restore*
 * owner permissions somebody had removed on purpose — a read-only state
 * directory is a legitimate thing for an administrator, or a test, to arrange,
 * and quietly making it writable again would defeat both. Only the bits that
 * leak to other accounts are cleared.
 */
async function tightenDirectory(directory: string): Promise<void> {
  if (currentPlatform() === 'win32') return;
  try {
    const current = (await stat(directory)).mode & 0o777;
    if ((current & 0o077) === 0) return;
    await chmod(directory, current & ~0o077);
  } catch {
    // Best effort: a directory we cannot inspect is one we cannot tighten, and
    // failing the save over it would trade a privacy nicety for lost work.
  }
}

async function writeState(state: PersistedState, file: string): Promise<void> {
  const directory = path.dirname(file);
  await mkdir(directory, { recursive: true, mode: OWNER_ONLY_DIRECTORY });
  // Also applied to a directory that already existed, since `mkdir`'s mode is
  // only honoured on creation and most runs are not the first.
  await tightenDirectory(directory);
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    // The mode is set at creation rather than after: a file that exists for a
    // moment at 0o644 is a file that can be read in that moment.
    await writeFile(temporary, JSON.stringify(state, null, 2), {
      encoding: 'utf8',
      mode: OWNER_ONLY_FILE
    });
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

export function saveState(state: PersistedState, file = defaultStatePath()): Promise<void> {
  const previous = pendingSaves.get(file) ?? Promise.resolve();
  // A failed write must reject its own caller, but must not poison every later
  // save to the same file. Each replacement starts only after its predecessor
  // has released Windows' handle on the destination.
  const current = previous.catch(() => {}).then(() => writeState(state, file));
  pendingSaves.set(file, current);
  return current.finally(() => {
    if (pendingSaves.get(file) === current) pendingSaves.delete(file);
  });
}

function migrateSettings(value: unknown): AgentSettings {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const legacyPreset = raw.preset;
  const mode =
    raw.mode === 'custom' || raw.mode === 'optimal'
      ? raw.mode
      : legacyPreset === 'quality'
        ? 'custom'
        : 'optimal';
  const outputMode = raw.outputMode === 'chosen-folder' ? 'chosen-folder' : 'next-to-originals';
  const frameRate =
    raw.frameRate === null || raw.frameRate === undefined ? null : clampFrameRate(raw.frameRate);
  const legacyKeepResolution = raw.keepResolution;
  const resolutionLimit =
    raw.resolutionLimit === null ||
    raw.resolutionLimit === undefined ||
    (legacyKeepResolution !== undefined && legacyKeepResolution !== false)
      ? null
      : clampResolutionLimit(raw.resolutionLimit);
  // Modern settings retain a bitrate value even while CRF is selected.
  // Infer the mode from that value only for records predating rateControl.
  const hasLegacyBitrate = raw.rateControl === undefined && Number(raw.videoBitrateKbps) > 0;
  const rateControl = raw.rateControl === 'bitrate' || hasLegacyBitrate ? 'bitrate' : 'crf';
  return {
    mode,
    outputMode,
    outputFolder:
      outputMode === 'chosen-folder' && typeof raw.outputFolder === 'string' && raw.outputFolder
        ? raw.outputFolder
        : null,
    outputSuffix: typeof raw.outputSuffix === 'string' ? raw.outputSuffix : null,
    stripMetadata: raw.stripMetadata !== false,
    frameRate,
    resolutionLimit,
    rateControl,
    crf: raw.crf === undefined ? DEFAULT_CRF : clampCrf(raw.crf),
    videoBitrateKbps: clampVideoBitrateKbps(raw.videoBitrateKbps),
    imageEmbedding: migrateImageEmbeddingSettings(raw.imageEmbedding)
  };
}

function migrateJob(value: unknown, settings: AgentSettings): CompressionJob | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.id !== 'string' ||
    typeof raw.inputPath !== 'string' ||
    typeof raw.outputPath !== 'string' ||
    typeof raw.fileName !== 'string'
  ) {
    return null;
  }
  const legacyStatus = typeof raw.status === 'string' ? raw.status : 'ready';
  const status =
    legacyStatus === 'processing'
      ? 'interrupted'
      : legacyStatus === 'queued'
        ? 'ready'
        : legacyStatus === 'analyzing' ||
            legacyStatus === 'ready' ||
            legacyStatus === 'completed' ||
            legacyStatus === 'failed' ||
            legacyStatus === 'cancelled' ||
            legacyStatus === 'interrupted'
          ? legacyStatus
          : 'ready';
  const encoding = isEncoding(raw.encoding)
    ? normalizeEncoding(raw.encoding)
    : encodingFromSettings(settings);
  const numberOrNull = (input: unknown) => {
    if (input === null || input === undefined || input === '') return null;
    const number = Number(input);
    return Number.isFinite(number) ? number : null;
  };
  return {
    id: raw.id,
    inputPath: raw.inputPath,
    outputPath: raw.outputPath,
    fileName: raw.fileName,
    sourceKind: raw.sourceKind === 'uploaded' ? 'uploaded' : 'local',
    sourceKey: typeof raw.sourceKey === 'string' ? raw.sourceKey : null,
    durationSeconds: numberOrNull(raw.durationSeconds),
    originalSize: Math.max(0, numberOrNull(raw.originalSize) ?? 0),
    sourceWidth: numberOrNull(raw.sourceWidth),
    sourceHeight: numberOrNull(raw.sourceHeight),
    sourceFrameRate: numberOrNull(raw.sourceFrameRate),
    sourceBitrate: numberOrNull(raw.sourceBitrate),
    sourceCodec: typeof raw.sourceCodec === 'string' ? raw.sourceCodec : null,
    sourceHasAudio: raw.sourceHasAudio === true,
    sourceAudioBitrate: numberOrNull(raw.sourceAudioBitrate),
    sourceAudioSampleRate: numberOrNull(raw.sourceAudioSampleRate),
    sourceAudioChannels: numberOrNull(raw.sourceAudioChannels),
    sourceAudioLayout: typeof raw.sourceAudioLayout === 'string' ? raw.sourceAudioLayout : null,
    finalSize: numberOrNull(raw.finalSize),
    finalWidth: numberOrNull(raw.finalWidth),
    finalHeight: numberOrNull(raw.finalHeight),
    finalFrameRate: numberOrNull(raw.finalFrameRate),
    finalBitrate: numberOrNull(raw.finalBitrate),
    finalDurationSeconds: numberOrNull(raw.finalDurationSeconds),
    finalCodec: typeof raw.finalCodec === 'string' ? raw.finalCodec : null,
    progress: numberOrNull(raw.progress),
    processingStage: null,
    status,
    // An interrupted job already says so in its status; carrying an English
    // sentence about the agent stopping only turns a restart into a red alarm.
    error: status === 'interrupted' ? null : typeof raw.error === 'string' ? raw.error : null,
    // Kept only when it is one of the closed codes; absent otherwise, as on an older record.
    ...(status !== 'interrupted' &&
    (COMPRESSION_ERROR_CODES as readonly unknown[]).includes(raw.errorCode)
      ? { errorCode: raw.errorCode as CompressionErrorCode }
      : {}),
    errorDetails: typeof raw.errorDetails === 'string' ? raw.errorDetails : null,
    ...(raw.warningCode === 'TAIL_VIDEO_UNAVAILABLE'
      ? { warningCode: 'TAIL_VIDEO_UNAVAILABLE' as const }
      : {}),
    encoding,
    imageEmbedding:
      migrateJobImageEmbedding(raw.imageEmbedding) ??
      (status === 'ready' || status === 'analyzing'
        ? draftImageEmbedding(settings.imageEmbedding)
        : null),
    batchId: null,
    // A pause lives in the running process (SIGSTOP), so it cannot survive a
    // restart: restoring the flag left a card claiming "На паузі" while ffmpeg
    // ran, and a restored pausedTotalMs froze the elapsed timer at zero.
    paused: false,
    pausedAt: null,
    pausedTotalMs: 0,
    startedAt: numberOrNull(raw.startedAt),
    finishedAt: status === 'interrupted' ? Date.now() : numberOrNull(raw.finishedAt),
    estimateStatus:
      status === 'completed'
        ? 'cancelled'
        : raw.estimateStatus === 'estimated' || raw.estimateStatus === 'unavailable'
          ? raw.estimateStatus
          : // Anything unfinished — including a stale 'cancelled' left by an
            // older build that stopped a compression — goes back in the queue,
            // instead of animating "estimation paused" for the rest of the
            // session with nothing able to move it on.
            'waiting',
    estimatedOutputBytes: numberOrNull(raw.estimatedOutputBytes),
    estimatedSavingPercent: numberOrNull(raw.estimatedSavingPercent),
    estimateRangeMinBytes: numberOrNull(raw.estimateRangeMinBytes),
    estimateRangeMaxBytes: numberOrNull(raw.estimateRangeMaxBytes),
    estimateProgress: null,
    estimateError: typeof raw.estimateError === 'string' ? raw.estimateError : null,
    // Only a closed code survives, and only beside the `unavailable` it explains (033 FR-007).
    ...(raw.estimateStatus === 'unavailable' &&
    status !== 'completed' &&
    (ESTIMATE_ERROR_CODES as readonly unknown[]).includes(raw.estimateErrorCode)
      ? { estimateErrorCode: raw.estimateErrorCode as EstimateErrorCode }
      : {}),
    estimateKey: typeof raw.estimateKey === 'string' ? raw.estimateKey : null,
    estimatePriorityOrder: null,
    estimateBreakdown: migrateEstimateBreakdown(raw.estimateBreakdown),
    // A Finder job keeps its origin across a restart: the queue derives its settings from it,
    // so a retry after a restart still writes beside the original with the optimal profile.
    ...(raw.origin === 'finder' ? { origin: 'finder' as const } : {}),
    ...(raw.sourceTrim && typeof raw.sourceTrim === 'object'
      ? {
          sourceTrim: {
            startSeconds: nonNegativeNumber(
              (raw.sourceTrim as Record<string, unknown>).startSeconds
            ),
            endSeconds: nonNegativeNumber((raw.sourceTrim as Record<string, unknown>).endSeconds)
          }
        }
      : {})
  };
}

function migrateImageEmbeddingSettings(value: unknown): ImageEmbeddingSettings {
  const defaults = defaultImageEmbeddingSettings();
  if (!value || typeof value !== 'object') return defaults;
  const raw = value as Record<string, unknown>;
  const duration = Number(raw.customFinalDurationSeconds);
  const range =
    raw.finalDurationMode === 'random-centered'
      ? parseFinalDurationRange(raw.finalDurationRangeSeconds)
      : null;
  return {
    enabled: raw.enabled === true,
    selectedStartImageId:
      typeof raw.selectedStartImageId === 'string' ? raw.selectedStartImageId : null,
    selectedEndImageId: typeof raw.selectedEndImageId === 'string' ? raw.selectedEndImageId : null,
    startEnabled: raw.startEnabled !== false,
    endEnabled: raw.endEnabled !== false,
    startImages: migrateImageAssets(raw.startImages, raw.startImage),
    endImages: migrateImageAssets(raw.endImages, raw.endImage),
    replaceExisting: raw.replaceExisting === true,

    disabledImageIds: Array.isArray((value as Record<string, unknown>).disabledImageIds)
      ? ((value as Record<string, unknown>).disabledImageIds as unknown[]).filter(
          (id): id is string => typeof id === 'string'
        )
      : [],
    finalDurationMode:
      raw.finalDurationMode === 'random-30-40' ||
      raw.finalDurationMode === 'random-40-50' ||
      raw.finalDurationMode === 'random-50-60' ||
      raw.finalDurationMode === 'random-centered' ||
      raw.finalDurationMode === 'custom'
        ? raw.finalDurationMode
        : defaults.finalDurationMode,
    customFinalDurationSeconds:
      Number.isInteger(duration) &&
      duration >= MIN_CUSTOM_FINAL_IMAGE_DURATION_SECONDS &&
      duration <= MAX_CUSTOM_FINAL_IMAGE_DURATION_SECONDS
        ? duration
        : DEFAULT_CUSTOM_FINAL_IMAGE_DURATION_SECONDS,
    ...(range ? { finalDurationRangeSeconds: range } : {}),
    startDurationMode:
      raw.startDurationMode === 'ms-2' ||
      raw.startDurationMode === 'ms-5' ||
      raw.startDurationMode === 'ms-10' ||
      raw.startDurationMode === 'custom' ||
      raw.startDurationMode === 'one-frame'
        ? raw.startDurationMode
        : defaults.startDurationMode,
    customStartDurationMs: clampCustomStartDurationMs(raw.customStartDurationMs),
    fitMode:
      raw.fitMode === 'contain' || raw.fitMode === 'stretch' || raw.fitMode === 'cover'
        ? raw.fitMode
        : defaults.fitMode,
    // 086: both keys exist only when the person chose a video, so settings that never did are
    // exactly what they were.
    ...(raw.endKind === 'video' ? { endKind: 'video' as const } : {}),
    ...(migrateVideoAssets(raw.endVideos).length
      ? { endVideos: migrateVideoAssets(raw.endVideos) }
      : {})
  };
}

function migrateJobImageEmbedding(value: unknown): JobImageEmbedding | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const startImage = migrateImageAsset(raw.startImage);
  const endImage = migrateImageAsset(raw.endImage);
  const videoTail = raw.endKind === 'video';
  if (!startImage && !endImage && !videoTail) return null;
  const settings = migrateImageEmbeddingSettings({ ...raw, enabled: true });
  const rawDuration = Number(raw.finalDurationSeconds);
  return {
    startImage,
    endImage,
    ...(raw.startImageSelection === 'explicit' || raw.startImageSelection === 'random'
      ? { startImageSelection: raw.startImageSelection }
      : {}),
    ...(raw.endImageSelection === 'explicit' || raw.endImageSelection === 'random'
      ? { endImageSelection: raw.endImageSelection }
      : {}),
    startDurationMode: settings.startDurationMode,
    customStartDurationMs: settings.customStartDurationMs,
    finalDurationMode: settings.finalDurationMode,
    finalDurationSeconds:
      (endImage || videoTail) && Number.isInteger(rawDuration) && rawDuration > 0
        ? Math.min(MAX_CUSTOM_FINAL_IMAGE_DURATION_SECONDS, rawDuration)
        : // The zero a finished job writes when its video tail could not be made.
          videoTail && raw.finalDurationSeconds === 0
          ? 0
          : (endImage || videoTail) && settings.finalDurationMode === 'custom'
            ? settings.customFinalDurationSeconds
            : null,
    finalDurationCenterSeconds:
      (endImage || videoTail) && settings.finalDurationMode === 'random-centered'
        ? settings.customFinalDurationSeconds
        : null,
    ...((endImage || videoTail) && settings.finalDurationRangeSeconds
      ? { finalDurationRangeSeconds: settings.finalDurationRangeSeconds }
      : {}),
    fitMode: settings.fitMode,
    replaceExisting: raw.replaceExisting === true,
    sourceTrimStartSeconds: nonNegativeNumber(raw.sourceTrimStartSeconds),
    sourceTrimEndSeconds: nonNegativeNumber(raw.sourceTrimEndSeconds),
    ...(videoTail ? { endKind: 'video' as const, endVideo: migrateVideoAsset(raw.endVideo) } : {})
  };
}

function migrateVideoAssets(value: unknown): VideoAsset[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.map(migrateVideoAsset).filter((asset): asset is VideoAsset => {
    if (!asset || seen.has(asset.id)) return false;
    seen.add(asset.id);
    return true;
  });
}

function migrateVideoAsset(value: unknown): VideoAsset | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const width = Number(raw.width);
  const height = Number(raw.height);
  const size = Number(raw.size);
  const duration = Number(raw.durationSeconds);
  if (
    typeof raw.id !== 'string' ||
    typeof raw.fileName !== 'string' ||
    !Number.isFinite(width) ||
    width <= 0 ||
    !Number.isFinite(height) ||
    height <= 0 ||
    !Number.isFinite(size) ||
    size <= 0 ||
    !(RESTITCH_TAIL_VIDEO_EXTENSIONS as readonly unknown[]).includes(raw.extension)
  )
    return null;
  return {
    id: raw.id,
    fileName: raw.fileName,
    size,
    durationSeconds: Number.isFinite(duration) && duration > 0 ? duration : null,
    width,
    height,
    extension: raw.extension as VideoAsset['extension']
  };
}

function migrateImageAssets(value: unknown, legacy: unknown): ImageAsset[] {
  const values = Array.isArray(value) ? value : [legacy];
  const seen = new Set<string>();
  return values.map(migrateImageAsset).filter((asset): asset is ImageAsset => {
    if (!asset || seen.has(asset.id)) return false;
    seen.add(asset.id);
    return true;
  });
}

function migrateImageAsset(value: unknown): ImageAsset | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const width = Number(raw.width);
  const height = Number(raw.height);
  const size = Number(raw.size);
  if (
    typeof raw.id !== 'string' ||
    typeof raw.fileName !== 'string' ||
    !Number.isFinite(width) ||
    width <= 0 ||
    !Number.isFinite(height) ||
    height <= 0 ||
    !Number.isFinite(size) ||
    size <= 0 ||
    !['image/png', 'image/jpeg', 'image/webp'].includes(String(raw.mimeType)) ||
    !['.png', '.jpg', '.webp'].includes(String(raw.extension))
  ) {
    return null;
  }
  return {
    id: raw.id,
    fileName: raw.fileName,
    width,
    height,
    size,
    mimeType: raw.mimeType as ImageAsset['mimeType'],
    extension: raw.extension as ImageAsset['extension']
  };
}

function nonNegativeNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function migrateEstimateBreakdown(value: unknown): EstimateBreakdown | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const dynamicVideoBytesPerSecond = Number(raw.dynamicVideoBytesPerSecond);
  const staticVideoBytesPerSecond = Number(raw.staticVideoBytesPerSecond);
  const audioBytesPerSecond = Number(raw.audioBytesPerSecond);
  const uncertainty = Number(raw.uncertainty);
  if (
    ![
      dynamicVideoBytesPerSecond,
      staticVideoBytesPerSecond,
      audioBytesPerSecond,
      uncertainty
    ].every(Number.isFinite)
  ) {
    return null;
  }
  return {
    dynamicVideoBytesPerSecond,
    staticVideoBytesPerSecond,
    audioBytesPerSecond,
    uncertainty
  };
}

function isEncoding(value: unknown): value is EncodingSettings {
  if (!value || typeof value !== 'object') return false;
  const raw = value as Partial<EncodingSettings>;
  return (
    (raw.mode === 'optimal' || raw.mode === 'custom') &&
    (raw.rateControl === 'crf' || raw.rateControl === 'bitrate')
  );
}

function normalizeEncoding(value: EncodingSettings): EncodingSettings {
  if (value.mode === 'optimal') return encodingFromSettings({ ...defaultSettings });
  return {
    mode: 'custom',
    stripMetadata: value.stripMetadata !== false,
    frameRate: value.frameRate === null ? null : clampFrameRate(value.frameRate),
    resolutionLimit:
      value.resolutionLimit === null ? null : clampResolutionLimit(value.resolutionLimit),
    rateControl: value.rateControl,
    crf: clampCrf(value.crf),
    videoBitrateKbps:
      value.rateControl === 'bitrate' ? clampVideoBitrateKbps(value.videoBitrateKbps) : null
  };
}
