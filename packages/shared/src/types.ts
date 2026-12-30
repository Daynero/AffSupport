export { GLOBAL_CATALOG_IMAGE_ERROR_CODES } from './team/catalog-global-images.js';
export * from './native-app-updates.js';
export * from './login-item.js';
export * from './interface-language.js';
export * from './space-folder.js';
export {
  STITCH_ERROR_CODES,
  STITCH_FINAL_ERROR_CODES,
  type StitchErrorCode,
  type StitchFinalErrorCode
} from './stitch-errors.js';
export {
  SPACE_LIMIT_ERROR_CODES,
  SPACE_STORAGE_ERROR_CODES,
  type SpaceStorageErrorCode
} from './team/space-storage.js';

export type JobStatus =
  | 'analyzing'
  | 'ready'
  | 'queued'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export type CompressionMode = 'optimal' | 'custom';
export type RateControl = 'crf' | 'bitrate';
export type OutputMode = 'next-to-originals' | 'chosen-folder';
export type EstimateStatus = 'waiting' | 'estimating' | 'estimated' | 'unavailable' | 'cancelled';
export type SourceKind = 'local' | 'uploaded';
/** Who asked for a compression. Absent on a job added from the compressor screen. */
export type CompressionJobOrigin = 'finder';

/** Seconds of visually static picture cut from each edge of a source. */
export interface SourceTrim {
  startSeconds: number;
  endSeconds: number;
}
export type ImageSlot = 'start' | 'end';
export type ImageFitMode = 'cover' | 'contain' | 'stretch';
export type FinalImageDurationMode =
  'random-30-40' | 'random-40-50' | 'random-50-60' | 'random-centered' | 'custom';
/** How long the embedded start image is held: one full frame, a fixed short preset, or a custom value. */
export type StartImageDurationMode = 'one-frame' | 'ms-2' | 'ms-5' | 'ms-10' | 'custom';
export type ImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp';
export type ProcessingStage = 'preparing-images' | 'compressing' | 'finalizing';

export {
  AGENT_API_VERSION,
  AGENT_TOOL_CONTRACTS,
  AGENT_PRODUCT_NAME,
  BUILD_ID,
  BUILD_NUMBER,
  BUNDLE_VERSION,
  HELP_URL,
  CORE_CONTRACT_VERSION,
  MAX_SUPPORTED_AGENT_API_VERSION,
  MIN_SUPPORTED_AGENT_API_VERSION,
  PRODUCT_NAME,
  PRODUCT_VERSION,
  PRODUCTION_BACKEND_ORIGIN,
  PRODUCTION_SITE_ORIGIN,
  PREVIEW_BRANCH,
  PREVIEW_SITE_ORIGIN,
  RELEASE_ARTIFACT_NAME,
  RELEASE_ARTIFACT_NAME_WINDOWS,
  RELEASE_ARTIFACT_NAME_MACOS_X64,
  REQUIRED_RELEASE_PLATFORMS,
  RELEASE_CHANNEL,
  RELEASE_DOWNLOAD_URL,
  RELEASE_DOWNLOAD_URL_WINDOWS,
  RELEASE_DOWNLOAD_URL_MACOS_X64,
  RELEASE_TAG
} from './release.js';

export {
  imageSelectionSupported,
  insertBlurSupported,
  localStitchSupported,
  insertsExportSupported,
  reinsertSupported,
  cleanDeliverySupported,
  compareProductVersions,
  isPinnedReleaseArtifact,
  isSotySiteOrigin,
  normalizeToolContracts,
  powerThrottleSupported,
  releaseManifestSigningPayload,
  releaseArtifactName,
  historicalReleasePlatforms,
  restitchBuiltinScreensSupported,
  restitchSourcesSupported,
  spaceStorageAgentSupported,
  teamPosterFrameSupported,
  teamProcessPauseSupported,
  teamRestitchParallelSupported,
  toolContractCompatible,
  MIN_POWER_CONTRACT,
  SPACE_STORAGE_AGENT_CONTRACT,
  TEAM_LANDING_RENDER_CONTRACT,
  RELEASE_ARTIFACT_ORIGIN,
  RELEASE_ARTIFACT_PATH_PREFIX,
  RELEASE_MANIFEST_PUBLIC_KEY_SPKI_B64,
  WEB_TOOL_REQUIREMENTS
} from './release.js';
export type {
  ReleaseArtifact,
  ReleasePlatform,
  ReleaseSummaryLanguage,
  StableReleaseManifest,
  ToolContractName,
  ToolContracts,
  SotyToolId
} from './release.js';

export * from './team/index.js';
export {
  APP_ENVIRONMENTS,
  appEnvironmentOrProduction,
  isLoopbackOrigin,
  isProductionEndpoint,
  parseAppEnvironment
} from './environment-runtime.js';
export type { AppEnvironment, ParsedAppEnvironment } from './environment-runtime.js';
export * from './environment.js';
export * from './lifecycle.js';
export * from './media-metadata.js';
export * from './native-activity.js';
export * from './soty-load.js';
export * from './inserts.js';
export * from './inserts-ask.js';
export * from './inserts-blur.js';
export * from './inserts-captions.js';
export * from './inserts-mix.js';
export * from './inserts-plan.js';
export * from './inserts-run.js';
export * from './inserts-zoom.js';
export * from './clip-looks.js';
export * from './studio-shadow.js';
export * from './reinsert-ask.js';
export * from './reinsert/index.js';
export * from './landing-editor/index.js';
export * from './stitcher.js';
export * from './totp.js';
export * from './knowledge.js';

export const FRAME_RATE_MIN = 1;
export const FRAME_RATE_MAX = 240;
export const DEFAULT_CUSTOM_FRAME_RATE = 30;
export const CRF_MIN = 16;
export const CRF_MAX = 35;
export const DEFAULT_CRF = 26;
export const OPTIMAL_FRAME_RATE = 30;
export const OPTIMAL_RESOLUTION_LIMIT = 720;
export const VIDEO_BITRATE_MIN_KBPS = 100;
export const VIDEO_BITRATE_MAX_KBPS = 100_000;
export const DEFAULT_VIDEO_BITRATE_KBPS = 2_500;
export const RESOLUTION_MIN = 144;
export const RESOLUTION_MAX = 7680;
export const DEFAULT_CUSTOM_RESOLUTION = 1080;
export const DEFAULT_CUSTOM_FINAL_IMAGE_DURATION_SECONDS = 45 * 60;
export const MIN_CUSTOM_FINAL_IMAGE_DURATION_SECONDS = 1;
export const MAX_CUSTOM_FINAL_IMAGE_DURATION_SECONDS = 99 * 60 * 60 + 59 * 60 + 59;
export const DEFAULT_CUSTOM_START_IMAGE_DURATION_MS = 100;
export const MIN_CUSTOM_START_IMAGE_DURATION_MS = 1;
export const MAX_CUSTOM_START_IMAGE_DURATION_MS = 60_000;

/** Fixed durations (ms) for the non-custom short presets of the start image. */
const START_IMAGE_DURATION_PRESET_MS: Record<'ms-2' | 'ms-5' | 'ms-10', number> = {
  'ms-2': 2,
  'ms-5': 5,
  'ms-10': 10
};

export interface ImageAsset {
  id: string;
  fileName: string;
  width: number;
  height: number;
  size: number;
  mimeType: ImageMimeType;
  extension: '.png' | '.jpg' | '.webp';
}

/** A video the compressor may cut its tail from (086). Kept by the agent, like an image. */
export interface VideoAsset {
  id: string;
  fileName: string;
  size: number;
  /** Measured when the file was added; null when the agent could not read it then. */
  durationSeconds: number | null;
  width: number;
  height: number;
  extension: '.mp4' | '.mov' | '.m4v' | '.webm' | '.mkv';
}

export interface ImageEmbeddingSettings {
  enabled: boolean;
  /** Per-slot switches: the start/final image can be disabled separately. */
  startEnabled: boolean;
  endEnabled: boolean;
  startImages: ImageAsset[];
  endImages: ImageAsset[];
  /** Images excluded from the random pick (toggled off by clicking the tile). */
  disabledImageIds: string[];
  /** Null preserves the random enabled gallery; a missing explicit choice is never replaced. */
  selectedStartImageId?: string | null;
  selectedEndImageId?: string | null;
  replaceExisting: boolean;
  finalDurationMode: FinalImageDurationMode;
  customFinalDurationSeconds: number;
  /**
   * The person's own "from–to" (whole minutes, in seconds). Only with `random-centered`, which
   * without it stays the ±5 minute window; so an older app still draws something close.
   */
  finalDurationRangeSeconds?: readonly [number, number] | null;
  startDurationMode: StartImageDurationMode;
  customStartDurationMs: number;
  fitMode: ImageFitMode;
  /**
   * 086: what follows the video — the final picture (absent, the default) or a video. Its
   * length is the final picture's length; `disabledImageIds` switches videos off too.
   */
  endKind?: 'image' | 'video';
  /** 086: the videos `endKind: 'video'` draws from; absent is none. */
  endVideos?: VideoAsset[];
}

export interface JobImageEmbedding {
  /** Absent on historical frozen jobs: selection mode is then unknown. */
  startImageSelection?: 'explicit' | 'random';
  endImageSelection?: 'explicit' | 'random';
  startImage: ImageAsset | null;
  endImage: ImageAsset | null;
  startDurationMode: StartImageDurationMode;
  customStartDurationMs: number;
  finalDurationMode: FinalImageDurationMode;
  /** A random duration is null while a ready job is only being estimated, then frozen at queue start. */
  finalDurationSeconds: number | null;
  /** Center point used by the launch screen's moving 10-minute random window. */
  finalDurationCenterSeconds?: number | null;
  /** The custom range frozen with the job; absent unless `random-centered` has one. */
  finalDurationRangeSeconds?: readonly [number, number] | null;
  fitMode: ImageFitMode;
  replaceExisting: boolean;
  /** Seconds removed from the source edges before the new images are embedded. */
  sourceTrimStartSeconds: number;
  sourceTrimEndSeconds: number;
  /**
   * 086: the tail is a video. `endVideo` is the drawn own video, or null when the job takes
   * Soty's shared pool (no own video was usable). Absent on every job frozen before 086.
   */
  endKind?: 'video';
  endVideo?: VideoAsset | null;
}

export interface EstimateBreakdown {
  dynamicVideoBytesPerSecond: number;
  staticVideoBytesPerSecond: number;
  audioBytesPerSecond: number;
  uncertainty: number;
}

export interface EncodingSettings {
  mode: CompressionMode;
  stripMetadata: boolean;
  frameRate: number | null;
  resolutionLimit: number | null;
  rateControl: RateControl;
  crf: number;
  videoBitrateKbps: number | null;
}

export interface AgentSettings {
  mode: CompressionMode;
  outputMode: OutputMode;
  outputFolder: string | null;
  /** Appended to every result's name; empty = the historic _compressed[_N]. */
  outputSuffix: string | null;
  stripMetadata: boolean;
  frameRate: number | null;
  resolutionLimit: number | null;
  rateControl: RateControl;
  crf: number;
  videoBitrateKbps: number;
  imageEmbedding: ImageEmbeddingSettings;
}

/**
 * Browser-writable settings. Image assets are deliberately excluded because
 * they can only be changed through the managed image upload/delete endpoints.
 */
export type ImageEmbeddingSettingsPatch = Partial<
  Omit<ImageEmbeddingSettings, 'startImages' | 'endImages' | 'endVideos'>
>;
export type AgentSettingsPatch = Omit<Partial<AgentSettings>, 'imageEmbedding'> & {
  imageEmbedding?: ImageEmbeddingSettingsPatch;
};

export function defaultImageEmbeddingSettings(): ImageEmbeddingSettings {
  return {
    enabled: false,
    startEnabled: true,
    endEnabled: true,
    startImages: [],
    endImages: [],
    disabledImageIds: [],
    selectedStartImageId: null,
    selectedEndImageId: null,
    replaceExisting: true,
    finalDurationMode: 'random-40-50',
    customFinalDurationSeconds: DEFAULT_CUSTOM_FINAL_IMAGE_DURATION_SECONDS,
    startDurationMode: 'one-frame',
    customStartDurationMs: DEFAULT_CUSTOM_START_IMAGE_DURATION_MS,
    fitMode: 'cover'
  };
}

export function clampCustomStartDurationMs(value: unknown): number {
  const number = Math.round(Number(value));
  return Number.isFinite(number)
    ? Math.min(
        MAX_CUSTOM_START_IMAGE_DURATION_MS,
        Math.max(MIN_CUSTOM_START_IMAGE_DURATION_MS, number)
      )
    : DEFAULT_CUSTOM_START_IMAGE_DURATION_MS;
}

/** Resolves the embedded start image hold time (seconds) for the chosen mode and frame rate. */
export function startImageDurationSeconds(
  settings: Pick<JobImageEmbedding, 'startDurationMode' | 'customStartDurationMs'>,
  frameRate: number
): number {
  if (settings.startDurationMode === 'custom') {
    return clampCustomStartDurationMs(settings.customStartDurationMs) / 1000;
  }
  const preset =
    START_IMAGE_DURATION_PRESET_MS[settings.startDurationMode as 'ms-2' | 'ms-5' | 'ms-10'];
  // `one-frame` (and any legacy/absent mode) holds the image for exactly one video frame.
  return preset !== undefined ? preset / 1000 : 1 / frameRate;
}

export function clampFrameRate(value: unknown): number {
  const number = Math.round(Number(value));
  return Number.isFinite(number)
    ? Math.min(FRAME_RATE_MAX, Math.max(FRAME_RATE_MIN, number))
    : DEFAULT_CUSTOM_FRAME_RATE;
}

export function clampCrf(value: unknown): number {
  const number = Math.round(Number(value));
  return Number.isFinite(number) ? Math.min(CRF_MAX, Math.max(CRF_MIN, number)) : DEFAULT_CRF;
}

export function clampVideoBitrateKbps(value: unknown): number {
  const number = Math.round(Number(value));
  return Number.isFinite(number)
    ? Math.min(VIDEO_BITRATE_MAX_KBPS, Math.max(VIDEO_BITRATE_MIN_KBPS, number))
    : DEFAULT_VIDEO_BITRATE_KBPS;
}

export function clampResolutionLimit(value: unknown): number {
  const number = Math.round(Number(value));
  return Number.isFinite(number)
    ? Math.min(RESOLUTION_MAX, Math.max(RESOLUTION_MIN, number))
    : DEFAULT_CUSTOM_RESOLUTION;
}

export function encodingFromSettings(settings: AgentSettings): EncodingSettings {
  if (settings.mode === 'optimal') {
    return {
      mode: 'optimal',
      stripMetadata: settings.stripMetadata,
      frameRate: null,
      resolutionLimit: null,
      rateControl: 'crf',
      crf: DEFAULT_CRF,
      videoBitrateKbps: null
    };
  }

  return {
    mode: 'custom',
    stripMetadata: settings.stripMetadata,
    frameRate: settings.frameRate,
    resolutionLimit: settings.resolutionLimit,
    rateControl: settings.rateControl,
    crf: settings.crf,
    videoBitrateKbps: settings.rateControl === 'bitrate' ? settings.videoBitrateKbps : null
  };
}

export function encodingKey(settings: EncodingSettings): string {
  return JSON.stringify([
    settings.mode,
    settings.stripMetadata,
    settings.frameRate,
    settings.resolutionLimit,
    settings.rateControl,
    settings.crf,
    settings.videoBitrateKbps
  ]);
}

export function imageEmbeddingKey(settings: JobImageEmbedding | null): string {
  if (!settings) return 'none';
  return JSON.stringify([
    settings.startImage?.id ?? null,
    settings.endImage?.id ?? null,
    settings.startDurationMode,
    settings.customStartDurationMs,
    settings.finalDurationMode,
    settings.finalDurationSeconds,
    settings.finalDurationCenterSeconds ?? null,
    settings.fitMode,
    settings.replaceExisting,
    settings.sourceTrimStartSeconds,
    settings.sourceTrimEndSeconds,
    // Added only when set, so existing keys do not move.
    ...(settings.finalDurationRangeSeconds ? [settings.finalDurationRangeSeconds] : []),
    // Only a video tail adds a member, so the key of every picture job is the one it always was.
    ...(settings.endKind === 'video' ? ['video'] : [])
  ]);
}

export function jobConfigurationKey(
  settings: EncodingSettings,
  imageEmbedding: JobImageEmbedding | null
): string {
  return JSON.stringify([encodingKey(settings), imageEmbeddingKey(imageEmbedding)]);
}

export function activeEmbeddingImages(settings: ImageEmbeddingSettings, slot: 'start' | 'end') {
  // A slot switched off contributes nothing — every consumer (draft, freeze,
  // random draw, team delegate) goes through here, so one gate is enough.
  if (slot === 'start' ? settings.startEnabled === false : settings.endEnabled === false) {
    return [];
  }
  const disabled = new Set(settings.disabledImageIds ?? []);
  const assets = slot === 'start' ? settings.startImages : settings.endImages;
  const selected = slot === 'start' ? settings.selectedStartImageId : settings.selectedEndImageId;
  return assets.filter(asset => !disabled.has(asset.id) && (!selected || asset.id === selected));
}

/** A stale explicit choice remains visible for correction, without breaking state snapshots. */
export function imageEmbeddingSelectionError(
  settings: ImageEmbeddingSettings
): 'start' | 'end' | null {
  if (!settings.enabled) return null;
  for (const slot of ['start', 'end'] as const) {
    const enabled = slot === 'start' ? settings.startEnabled : settings.endEnabled;
    const selected = slot === 'start' ? settings.selectedStartImageId : settings.selectedEndImageId;
    if (enabled && selected && !activeEmbeddingImages(settings, slot).length) return slot;
  }
  return null;
}

export function draftImageEmbedding(settings: ImageEmbeddingSettings): JobImageEmbedding | null {
  const startImage = activeEmbeddingImages(settings, 'start')[0] ?? null;
  const endImage = activeEmbeddingImages(settings, 'end')[0] ?? null;
  // 086: a video tail needs no picture at all; the pictures, if any, are what it falls back to.
  const videoTail = settings.endKind === 'video' && settings.endEnabled !== false;
  if (!settings.enabled || (!startImage && !endImage && !videoTail)) return null;
  const hasEnd = Boolean(endImage) || videoTail;
  return {
    startImageSelection: settings.selectedStartImageId ? 'explicit' : 'random',
    endImageSelection: settings.selectedEndImageId ? 'explicit' : 'random',
    startImage: startImage ? { ...startImage } : null,
    endImage: endImage ? { ...endImage } : null,
    startDurationMode: settings.startDurationMode,
    customStartDurationMs: settings.customStartDurationMs,
    finalDurationMode: settings.finalDurationMode,
    finalDurationSeconds:
      hasEnd && settings.finalDurationMode === 'custom'
        ? settings.customFinalDurationSeconds
        : null,
    finalDurationCenterSeconds:
      hasEnd && settings.finalDurationMode === 'random-centered'
        ? settings.customFinalDurationSeconds
        : null,
    ...(hasEnd &&
    settings.finalDurationMode === 'random-centered' &&
    settings.finalDurationRangeSeconds
      ? { finalDurationRangeSeconds: settings.finalDurationRangeSeconds }
      : {}),
    fitMode: settings.fitMode,
    replaceExisting: settings.replaceExisting,
    sourceTrimStartSeconds: 0,
    sourceTrimEndSeconds: 0,
    ...(videoTail ? { endKind: 'video' as const } : {})
  };
}

export function finalImageDurationRange(
  mode: Exclude<FinalImageDurationMode, 'custom'>,
  centerSeconds = DEFAULT_CUSTOM_FINAL_IMAGE_DURATION_SECONDS,
  range?: readonly [number, number] | null
): readonly [number, number] {
  if (mode === 'random-centered') {
    if (range) return range;
    const minimum = 60;
    const maximum = 60 * 60;
    const center = Math.min(maximum, Math.max(minimum, Math.round(centerSeconds / 60) * 60));
    return [Math.max(minimum, center - 5 * 60), Math.min(maximum, center + 5 * 60)];
  }
  if (mode === 'random-30-40') return [30 * 60, 40 * 60];
  if (mode === 'random-50-60') return [50 * 60, 60 * 60];
  return [40 * 60, 50 * 60];
}

export function randomFinalImageDurationSeconds(
  mode: Exclude<FinalImageDurationMode, 'custom'>,
  random = Math.random,
  centerSeconds = DEFAULT_CUSTOM_FINAL_IMAGE_DURATION_SECONDS,
  range?: readonly [number, number] | null
): number {
  const [minimum, maximum] = finalImageDurationRange(mode, centerSeconds, range);
  return (
    minimum + Math.floor(Math.min(0.999999999, Math.max(0, random())) * (maximum - minimum + 1))
  );
}

export function estimatedFinalImageDurationSeconds(settings: JobImageEmbedding | null): number {
  if (!settings) return 0;
  if (!settings.endImage && settings.endKind !== 'video') return 0;
  if (settings.finalDurationSeconds !== null) return settings.finalDurationSeconds;
  if (settings.finalDurationMode === 'custom') return 0;
  const [minimum, maximum] = finalImageDurationRange(
    settings.finalDurationMode,
    settings.finalDurationCenterSeconds ?? DEFAULT_CUSTOM_FINAL_IMAGE_DURATION_SECONDS,
    settings.finalDurationRangeSeconds
  );
  return Math.round((minimum + maximum) / 2);
}

function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

function evenFloor(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2);
}

export function expectedDimensions(
  width: number | null | undefined,
  height: number | null | undefined,
  resolutionLimit: number | null
): { width: number; height: number } | null {
  if (!width || !height) return null;
  const longest = Math.max(width, height);
  if (!resolutionLimit || longest <= resolutionLimit) {
    return { width: evenFloor(width), height: evenFloor(height) };
  }
  const targetLongest = Math.max(2, Math.floor(resolutionLimit / 2) * 2);
  if (width >= height)
    return { width: targetLongest, height: even((height / width) * targetLongest) };
  return { width: even((width / height) * targetLongest), height: targetLongest };
}

export function expectedFrameRate(
  sourceFrameRate: number | null | undefined,
  requestedFrameRate: number | null
): number | null {
  return requestedFrameRate ?? sourceFrameRate ?? null;
}

/**
 * Why a compression stopped, as a code rather than a sentence (031 FR-052). Closed: the web
 * client maps each to an analytics `error_stage`, and nothing outside this list is ever sent.
 */
export const COMPRESSION_ERROR_CODES = [
  'UNSUPPORTED_MEDIA',
  /** The source opened, but FFmpeg has no decoder it can use for its video (AV1 without dav1d). */
  'UNSUPPORTED_CODEC',
  'SOURCE_NOT_FOUND',
  'MEDIA_TOOL_UNAVAILABLE',
  'DISK_FULL',
  'DESTINATION_NOT_WRITABLE',
  'OUTPUT_VALIDATION_FAILED',
  'IMAGE_DAMAGED',
  'IMAGE_UNAVAILABLE',
  'IMAGE_FILTER_GRAPH_INVALID',
  'IMAGE_ADAPT_FAILED',
  'FFMPEG_FAILED',
  'PROCESSING_FAILED'
] as const;
export type CompressionErrorCode = (typeof COMPRESSION_ERROR_CODES)[number];

/**
 * Why a compressor estimate became `unavailable`, as a code (033 FR-007). Closed, like
 * `COMPRESSION_ERROR_CODES`: a failure the estimator cannot name carries no code at all, and
 * the web client reports it as `unknown`.
 */
export const ESTIMATE_ERROR_CODES = [
  /** The source could not be read (`stat` refused: gone, moved or not permitted). */
  'SOURCE_NOT_FOUND',
  /** FFmpeg or FFprobe could not be started. */
  'MEDIA_TOOL_UNAVAILABLE',
  /** FFprobe ran but could not read the source's duration. */
  'ESTIMATE_PROBE_FAILED',
  /** Nothing of the source is left to sample once its trims are taken off. */
  'ESTIMATE_DURATION_UNAVAILABLE',
  /** Fewer than half of the sample encodes produced output. */
  'ESTIMATE_SAMPLES_UNREADABLE',
  /** An end/start image is set but the output frame size is not known yet. */
  'ESTIMATE_IMAGE_DIMENSIONS_UNAVAILABLE',
  /** The screen image is in the library but cannot be decoded. */
  'IMAGE_DAMAGED',
  /** The screen image is missing from the library. */
  'IMAGE_UNAVAILABLE',
  /** The screen image's sample encode failed. */
  'ESTIMATE_IMAGE_SAMPLE_FAILED',
  /** The samples did not add up to an estimate. */
  'ESTIMATE_INSUFFICIENT_DATA',
  /** The temporary sample directory could not be written: the disk is full. */
  'DISK_FULL',
  /** FFmpeg has no decoder it can use for the source's video; the codec is `sourceCodec`. */
  'UNSUPPORTED_CODEC'
] as const;
export type EstimateErrorCode = (typeof ESTIMATE_ERROR_CODES)[number];

/**
 * Why a transcription failed, as a code (033 FR-007). `error` stays the sentence a person
 * reads; this is what analytics and support read.
 */
export const TRANSCRIPTION_ERROR_CODES = [
  /** The speech model the run needs is not on disk and is not arriving. */
  'MODEL_MISSING',
  /** FFmpeg or whisper could not be started. */
  'MEDIA_TOOL_UNAVAILABLE',
  /** FFmpeg could not prepare the audio track. */
  'AUDIO_EXTRACT_FAILED',
  /** The file has no audio track at all (read by ffprobe before anything is extracted). */
  'NO_AUDIO_TRACK',
  /** whisper exited without a transcript. */
  'TRANSCRIBE_FAILED',
  /** The transcript could not be written to disk. */
  'DOCUMENT_WRITE_FAILED',
  /** A completed transcript's saved document is missing or damaged after a restart. */
  'DOCUMENT_UNAVAILABLE',
  /** The run was cut short by the local app stopping. */
  'INTERRUPTED',
  /** The disk filled up during the run. */
  'DISK_FULL',
  'FEATURE_RETIRED'
] as const;
export type TranscriptionErrorCode = (typeof TRANSCRIPTION_ERROR_CODES)[number];

/** Why a landing optimization failed as a whole (033 FR-007). Per-file notes stay notes. */
export const LANDING_ERROR_CODES = [
  /** The prepared working copy is gone before the run could start. */
  'LANDING_WORKSPACE_LOST',
  /** FFmpeg or FFprobe is not available. */
  'MEDIA_TOOL_UNAVAILABLE',
  /** The disk filled up while the landing was being written. */
  'DISK_FULL',
  /** The destination refused the write (permissions, read-only volume). */
  'DESTINATION_NOT_WRITABLE',
  /** The media pass failed outside any single file. */
  'LANDING_OPTIMIZE_FAILED',
  /** Rewriting the landing's references failed. */
  'LANDING_REWRITE_FAILED',
  /** Writing the optimized folder or archive failed. */
  'LANDING_PACKAGE_FAILED'
] as const;
export type LandingErrorCode = (typeof LANDING_ERROR_CODES)[number];

/** Why a step of the landing editor failed (097): the same closed list its API answers with. */
export { LANDING_EDITOR_ERRORS as LANDING_EDITOR_ERROR_CODES } from './landing-editor/project.js';

/** `value` when it is one of `codes`, otherwise null: how a store restores a persisted code. */
export function knownErrorCode<Code extends string>(
  codes: readonly Code[],
  value: unknown
): Code | null {
  return typeof value === 'string' && (codes as readonly string[]).includes(value)
    ? (value as Code)
    : null;
}

export interface CompressionJob {
  id: string;
  /**
   * The encode is suspended (SIGSTOP) and can be resumed where it stopped.
   *
   * Absent on every job that never paused, so an older client simply sees a
   * running job — which it is, just not being scheduled at this instant.
   */
  paused?: boolean;
  /** When the current pause began, so the elapsed timer can stand still. */
  pausedAt?: number | null;
  /** Total time already spent paused, excluded from the elapsed reading. */
  pausedTotalMs?: number;
  inputPath: string;
  outputPath: string;
  fileName: string;
  sourceKind?: SourceKind;
  sourceKey?: string | null;
  durationSeconds: number | null;
  originalSize: number;
  /**
   * Set when the encode finished larger than the source and the original was
   * kept instead.
   *
   * A tool called "compress" handing back a bigger file is a failure whatever
   * the settings said, and it is not a rare edge: a source already encoded with
   * a newer codec needs roughly twice the bitrate to look the same in H.264, so
   * the honest outcome is to keep what the user already had and say why.
   *
   * Absent on every job that compressed normally, so an older client that does
   * not know the field simply sees a completed job — which it is.
   */
  /**
   * Set as soon as the source has been probed, long before any estimate.
   *
   * The application could already say "this may end up larger than the
   * original" — but only once the estimate finished, and estimating a big file
   * takes long enough that a user presses Compress while the row still reads
   * "waiting to be estimated". They found out from a 500 MB result.
   *
   * `codec` means the source uses a more efficient format than the target, so
   * matching its quality costs more bytes. `bitrate` means the requested
   * bitrate is at or above what the source already uses. Both are known from
   * the probe that runs on add, which is fast.
   */
  growthRisk?: 'codec' | 'bitrate';
  sourceWidth: number | null;
  sourceHeight: number | null;
  sourceFrameRate: number | null;
  sourceBitrate: number | null;
  sourceCodec: string | null;
  sourceHasAudio: boolean;
  sourceAudioBitrate: number | null;
  sourceAudioSampleRate: number | null;
  sourceAudioChannels: number | null;
  sourceAudioLayout: string | null;
  finalSize: number | null;
  finalWidth: number | null;
  finalHeight: number | null;
  finalFrameRate: number | null;
  finalBitrate: number | null;
  finalDurationSeconds: number | null;
  finalCodec: string | null;
  progress: number | null;
  processingStage: ProcessingStage | null;
  status: JobStatus;
  error: string | null;
  /**
   * The stable machine code behind `error` (031 FR-052), one of `COMPRESSION_ERROR_CODES`.
   * `error` is the sentence for a person; this is what analytics and support read. Absent on
   * agents older than 031 and on jobs that never failed.
   */
  errorCode?: CompressionErrorCode | null;
  errorDetails: string | null;
  /**
   * 086: a finished job that is not what was asked for. `TAIL_VIDEO_UNAVAILABLE`: the tail was
   * to be a video, none could be read and there was no picture to fall back to, so the file ends
   * with the video. Absent otherwise.
   */
  warningCode?: 'TAIL_VIDEO_UNAVAILABLE' | null;
  encoding: EncodingSettings;
  imageEmbedding: JobImageEmbedding | null;
  batchId: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  estimateStatus: EstimateStatus;
  estimatedOutputBytes: number | null;
  estimatedSavingPercent: number | null;
  estimateRangeMinBytes: number | null;
  estimateRangeMaxBytes: number | null;
  estimateProgress: { completed: number; total: number } | null;
  estimateError: string | null;
  /**
   * The stable machine code behind `estimateError` (033 FR-007), one of `ESTIMATE_ERROR_CODES`.
   * Absent on agents older than 033 and when the estimator could not name the cause.
   */
  estimateErrorCode?: EstimateErrorCode | null;
  estimateKey: string | null;
  /** FIFO position for an estimate requested while the compression queue is running. */
  estimatePriorityOrder: number | null;
  estimateBreakdown: EstimateBreakdown | null;
  /**
   * Set on a job started from the file manager's context menu, so the native activity feed
   * can tell its own jobs from the ones the person queued on the compressor screen. Such a
   * job carries its own settings (the optimal profile, output beside the original) rather
   * than the person's global ones. Absent on every other job.
   */
  origin?: CompressionJobOrigin;
  /**
   * Static edges cut from the source with no images embedded ("compress and trim").
   *
   * Present means the edges are measured when the job runs; the seconds read zero until
   * then. Embedding's replace-existing keeps its own trim inside `imageEmbedding`, so this is
   * absent on every job that is not a trim-only compression.
   */
  sourceTrim?: SourceTrim | null;
}

export interface QueueBatch {
  id: string;
  jobIds: string[];
  startedAt: number;
  finishedAt: number | null;
}

export interface QueueState {
  /**
   * Monotonic within one local-app run, incremented on every broadcast.
   *
   * A snapshot can arrive after a newer one: a request in flight when an event
   * fires resolves second and overwrites it, and the interface then shows a job
   * as running that has already finished. Comparing revisions makes that
   * impossible to miss — the older snapshot is simply dropped.
   *
   * **Resets to zero when the local app restarts**, so a client must key its
   * reset on the reported instance identity rather than treating a lower number
   * as stale; otherwise the first snapshot after a restart is rejected forever.
   * Optional because an older agent omits it: absent normalises to zero and the
   * guard degrades to the behaviour that existed before it.
   */
  revision?: number;
  jobs: CompressionJob[];
  running: boolean;
  tools: { ffmpeg: boolean; ffprobe: boolean };
  settings: AgentSettings;
  batch: QueueBatch | null;
  warning: string | null;
  update?: {
    state: 'none' | 'pending' | 'draining';
    targetBuildId: string | null;
  };
  /**
   * Conversions started from the native file manager.
   *
   * They ride the compressor's stream rather than opening an eighth channel (FR-009b):
   * a conversion is work the machine is doing, and the connection budget is the reason
   * this release exists. Absent on agents built before this release, and on any agent
   * whose platform does not offer the file-manager bridge.
   */
  mediaActions?: MediaActionState;
}

export type AgentEventType =
  | 'state'
  | 'estimate:queued'
  | 'estimate:started'
  | 'estimate:progress'
  | 'estimate:completed'
  | 'estimate:failed'
  | 'estimate:cancelled';
export type AgentEvent = { type: AgentEventType; state: QueueState };

/**
 * Server-issued entitlement state reported by the agent. `enforced` is false
 * for development/unpackaged agents; when true, tool routes require a signed
 * entitlement token (with an offline grace window after the last accepted one).
 */
export interface AgentEntitlementStatus {
  enforced: boolean;
  entitled: boolean;
  reason: 'not-enforced' | 'active' | 'grace' | 'missing' | 'expired';
  graceUntil: string | null;
}

/** Closed diagnostic reasons; revisions and identities never enter the journal. */
export const ENTITLEMENT_PUBLICATION_REJECTIONS = ['missing_revision', 'stale_revision'] as const;
export type EntitlementPublicationRejection = (typeof ENTITLEMENT_PUBLICATION_REJECTIONS)[number];

/** The host operating system as the agent itself reports it (031 FR-053). */
export type AgentHostPlatform = 'macos' | 'windows' | 'linux';

export interface HealthResponse {
  /** Identifies this run of the agent; changes on every restart. */
  instanceId?: string;
  /**
   * The host operating system, authoritative where the browser's user agent is a guess.
   * Absent on agents older than 031 and on hosts outside the three named.
   */
  platform?: AgentHostPlatform;
  /** Native runtime CPU; browser architecture and physical host are independent. */
  architecture?: 'arm64' | 'x64' | 'unknown';
  packageTarget?: 'macos-arm64' | 'macos-x64' | 'windows-x64' | 'unknown';
  nativeStartupId?: string | null;
  nativeAppUpdateStatus?: 'available' | 'recovery_required' | 'unsupported';
  ok: boolean;
  tools: QueueState['tools'];
  version: string;
  buildNumber: string;
  buildId: string;
  apiVersion: number;
  channel: string;
  sourceRevision: string;
  /** Optional tool capabilities the agent supports, e.g. ['landing']. Absent on older agents. */
  capabilities?: string[];
  coreContractVersion?: number;
  toolContracts?: import('./release.js').ToolContracts;
  update?: QueueState['update'];
  /** Absent on agents older than the entitlement rollout. */
  entitlement?: AgentEntitlementStatus;
  /** Paired-only publication fence captured before requesting a signed token. */
  entitlementRevision?: string;
  /** Paired native installation selector; not a credential and absent on older agents. */
  recoveryInstallationId?: string;
  /**
   * How often the live-update stream sends a heartbeat, in milliseconds. A client derives
   * its read watchdog from it. Absent on agents older than 032.
   */
  heartbeatMs?: number;
}

/**
 * A space as a folder of this computer. Here and not beside its contract (space-folder.ts): every
 * page asks whether it is served, and only the window has to read what the program answers.
 */
export const SPACE_FOLDER_CAPABILITY = 'space-folder-v1';

/**
 * Closed set of capabilities an agent may advertise. A given agent publishes a
 * *subset*: entries gated on what the host operating system can actually do are
 * omitted where it cannot (the agent derives its list from its platform layer),
 * so a Windows agent never claims a macOS-only mechanism. Clients must treat an
 * absent entry as "not offered" and an unknown entry as harmless.
 */
export const AGENT_CAPABILITIES = [
  'team-background-recovery',
  'team-background-recovery-actor-bound',
  /**
   * A space whose stored handle this computer lost (it no longer reads back) is reported as
   * needing setup again, and «Налаштувати заново» withdraws it cleanly. Older agents retried
   * the unreadable handle for good and parked a repaired space as «retiring», so the page
   * offers that button on a stalled round only where this is advertised (2026-11-24).
   */
  'team-background-recovery-lost-handle',
  /**
   * This computer keeps background work for 50 spaces, not six (0905983d7). An older one that is
   * full refuses the next space for good, so the page sets up only the space in front of the
   * person there and leaves the others their places.
   */
  'team-background-recovery-many-spaces',
  'catalog-video-foreground-v1',
  /**
   * One connection carries every channel, instead of one connection per tool.
   *
   * Gated rather than assumed because the seven per-tool endpoints are not removed in this
   * release: a client that does not see this keeps using them, and neither side has to be
   * upgraded in step with the other.
   */
  'event-stream',
  'native-app-updates-v1',
  'finder-image-conversion',
  /**
   * `POST /native/actions` accepts `transcription` from the file manager: a `.txt` transcript
   * is written next to the source, and `GET /native/activity` reports its progress.
   */
  'finder-transcription',
  /** `POST /native/actions` accepts `compress` and `compress-trim` from the file manager. */
  'finder-compression',
  'landing',
  'landing-preview',
  /** The landing editor (097): `/api/landing-editor/`. An older agent asks to update Soty. */
  'landing-editor-v1',
  /** It lays pictures and videos out anew: places, added fields, a file of another kind. */
  'landing-layout-v1',
  'local-file-paths',
  'native-file-picker',
  'directory-intake',
  'stitcher',
  'team-workspace',
  /**
   * The page may hand this Soty a part of its own R2 upload that the browser could not send
   * (`POST /api/team/space/part`): a VPN, a blocker or Safari cutting the browser off R2 then
   * costs nothing but the switch (2026-12-07).
   */
  'space-part-relay',
  /**
   * `GET`/`POST /api/login-item`: whether Soty starts when the person signs in, read from and
   * changed through the native host (packages/shared/src/login-item.ts). Advertised only where
   * the host passed the exchange files, so an older host is never offered a switch it ignores.
   */
  'login-item-v1',
  /**
   * `GET`/`POST /api/interface-language`: the page tells the local app the language the person
   * chose (packages/shared/src/interface-language.ts). Only where the host reads the choice.
   */
  'interface-language-v1',
  /**
   * A space as a folder of this computer (packages/shared/src/space-folder.ts). Advertised only
   * where the native host has said that it serves folders.
   */
  SPACE_FOLDER_CAPABILITY,
  'transcription',
  /**
   * The compressor's final frame can be a video (086): the agent takes `/api/end-videos` and the
   * pool session the page hands it. The page shows the picture/video switch only where this is
   * advertised.
   */
  'compressor-end-video-v1',
  /**
   * A re-stitched video may end with a clip cut from a video (086): the agent takes
   * `options.tailVideos` on `/api/team/process` and in its background claims. The page sends
   * `tailVideo` with a variation request only where this is advertised.
   */
  'restitch-tail-video-v1',
  /**
   * The local stitcher takes a final part of its own (`StitchFinalChoice`): a video instead of the
   * picture, and a length of whole minutes, exact or drawn from a range. An older agent ignores the
   * fields and holds a picture, so the page offers both only where this is advertised.
   * The compressor's `finalDurationRangeSeconds` ships in the same app build and has no
   * capability of its own: the page gates it on this one too.
   */
  'stitcher-end-video-v1'
] as const;
export type AgentCapability = (typeof AGENT_CAPABILITIES)[number];
export const STITCHER_END_VIDEO_CAPABILITY = 'stitcher-end-video-v1' satisfies AgentCapability;

/**
 * The closed set of things the agent's local diagnostics journal may speak about (031 FR-054).
 *
 * A category is a subsystem, never a free-form tag: the journal is meant to be copied into a
 * support thread by the user, so every axis of it is a vocabulary rather than text.
 */
export const DIAGNOSTIC_CATEGORIES = [
  'boot',
  'shutdown',
  'stream',
  'auth',
  'entitlement',
  'spawn',
  'picker',
  'drop',
  'update',
  'power',
  'stitcher',
  'transcription',
  'team'
] as const;
export type DiagnosticCategory = (typeof DIAGNOSTIC_CATEGORIES)[number];

/** A property value on a diagnostic record. Strings come only from closed vocabularies. */
export type DiagnosticPropValue = number | boolean | string;

/**
 * One fact in the agent's bounded local journal.
 *
 * `code` is a stable machine code (`^[a-z][a-z0-9_]{1,63}$`); `props` carry buckets, counts and
 * enum values only — never a path, a file name, a URL, a command line or a token. The agent
 * refuses a record that would, so the absence of such things is a property of the type, not of
 * the writers' discipline.
 */
export interface DiagnosticRecord {
  /** Physical journal cursor on disk/bound history; default API pages expose the per-boot sequence. */
  seq: number;
  /** Proven producer boot; absent on legacy retained records. Never inferred on reload. */
  agentInstanceId?: string;
  /** Sequence within the producing boot, used with agentInstanceId for server ingestion. */
  instanceSeq?: number;
  /** Epoch milliseconds. */
  at: number;
  category: DiagnosticCategory;
  code: string;
  props?: Record<string, DiagnosticPropValue>;
}

/** The journal page `GET /api/diagnostics?since=<seq>&limit=<n>` adds to its envelope. */
export interface DiagnosticsLogPage {
  /** Oldest first; every record has `seq > since`. */
  log: DiagnosticRecord[];
  /** The cursor to pass as `since` on the next poll. */
  nextSeq: number;
  /** Records the journal refused because a writer handed it something it may not keep. */
  logRejected: number;
}

export interface SessionResponse {
  token: string;
}
export interface ErrorResponse {
  error: string;
}
export type SelectionIssue =
  'already-compressed' | 'duplicate' | 'unsupported-format' | 'inaccessible';
export interface SelectionWarning {
  id: string;
  fileName: string;
  reason: SelectionIssue;
  message: string;
}
export interface SelectionResponse {
  state: QueueState;
  warnings: SelectionWarning[];
}

export interface QueueSummary {
  successful: number;
  failed: number;
  originalSize: number;
  finalSize: number;
  savedBytes: number;
  savedPercent: number;
}

export function calculateQueueSummary(jobs: CompressionJob[]): QueueSummary {
  const completed = jobs.filter(job => job.status === 'completed' && job.finalSize !== null);
  const originalSize = completed.reduce((total, job) => total + job.originalSize, 0);
  const finalSize = completed.reduce((total, job) => total + (job.finalSize ?? 0), 0);
  const savedBytes = Math.max(0, originalSize - finalSize);
  return {
    successful: completed.length,
    failed: jobs.filter(job => job.status === 'failed').length,
    originalSize,
    finalSize,
    savedBytes,
    savedPercent: originalSize ? Math.max(0, Math.round((savedBytes / originalSize) * 100)) : 0
  };
}

/* -------------------------------------------------------------------------- */
/* Landing Optimizer                                                          */
/*                                                                            */
/* A separate tool that optimizes a whole landing page (a ZIP or a folder):   */
/* it converts raster images to WebP, re-encodes videos with the proven video */
/* pipeline, rewrites every local asset reference, and returns a fully working */
/* optimized copy. It shares the local agent, pairing, and design system with  */
/* the Video Compressor but keeps its own state so the two never interfere.   */
/* -------------------------------------------------------------------------- */

export type LandingImageQuality = 'optimal' | 'high';
export type LandingVideoQuality = 'optimal' | 'high';
export type LandingSourceKind = 'zip' | 'folder';
export type LandingAssetType = 'image' | 'video';
export type LandingAssetStatus = 'pending' | 'processing' | 'optimized' | 'skipped' | 'failed';
export type LandingJobStatus =
  'preparing' | 'ready' | 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';
export type LandingJobPhase =
  | 'preparing'
  | 'ready'
  | 'queued'
  | 'optimizing'
  | 'rewriting'
  | 'packaging'
  | 'completed'
  | 'failed'
  | 'cancelled';

/**
 * The three parts of `processing`, and the only thing a landing job's phase adds to its
 * status.
 *
 * Six of the nine phases are just the status spelled again. Keeping them independently
 * assignable meant nine more states for the lifecycle to cover and six more ways for the two
 * to disagree — and they did: a job could report `phase: 'optimizing'` while its status said
 * `cancelled`, because the two were written at different points in the same teardown.
 */
export type LandingStep = 'optimizing' | 'rewriting' | 'packaging';

/**
 * The phase a job in this status and step is in.
 *
 * `phase` stays on the wire exactly as it was — this is not a contract change. What changes
 * is that it is derived rather than assigned, so it cannot drift from the status it is
 * supposed to describe.
 */
export function phaseOf(status: LandingJobStatus, step: LandingStep | null): LandingJobPhase {
  // Only `processing` has sub-steps; every other status names its own phase. A step recorded
  // against a finished job is stale bookkeeping, not a phase, and is ignored here rather
  // than allowed to outrank the status.
  if (status === 'processing') return step ?? 'optimizing';
  return status;
}

/**
 * Where the media pass ends on a landing's progress bar.
 *
 * Two phases follow it — rewriting every reference in the HTML, CSS and JS, then writing the
 * result — so a bar that reached 100 when the last image was converted would sit there while
 * a landing was still being copied. Shared so the agent's figure and the interface's fallback
 * cannot drift into two different accounts of the same run.
 */
export const LANDING_MEDIA_PROGRESS_SHARE = 88;

/** High Quality re-encode: keep resolution and frame rate, compress gently. */
export const LANDING_HIGH_QUALITY_CRF = 20;

/**
 * The WebP quality each image mode asks for.
 *
 * Here rather than beside the encoder because the settings panel prints them: a control that
 * says "Optimal · WebP 80" and an encoder that asks for 75 would be a lie with a number in it,
 * and the only way to be sure they agree is for there to be one of them.
 */
export const LANDING_IMAGE_QUALITY = { optimal: 80, high: 90 } as const;

/** Where an optimized landing is written — the compressor's own two choices. */
export type LandingOutputMode = 'next-to-originals' | 'chosen-folder';

export interface LandingSettings {
  imageQuality: LandingImageQuality;
  videoQuality: LandingVideoQuality;
  /** When true the result is a `<name>-optimized.zip`, otherwise a folder. */
  archive: boolean;
  /**
   * Which media the run touches. Both on by default, because a landing is normally optimized
   * whole; turning one off leaves those files exactly as they arrived, references included.
   */
  optimizeImages: boolean;
  optimizeVideos: boolean;
  /**
   * Strip camera, editor and location metadata from the landing's media.
   *
   * Re-encoded media already loses it — an image goes through raw pixels on its way to WebP,
   * and the video preset has always asked for it. What this adds is the files the run would
   * otherwise pass through untouched: a video already small enough to leave alone still
   * carries where it was shot.
   */
  stripMetadata: boolean;
  /**
   * Renumber every media file: `img1`, `img2`, …, `vid1`, `vid2`, …
   *
   * Off unless asked for. It rewrites the landing's own file names, which is a change to what
   * the person handed over rather than a smaller version of it, and every reference to them
   * has to be rewritten with it.
   */
  renameMedia: boolean;
  /** Beside the landing it came from, or in one folder the person chose. */
  outputMode: LandingOutputMode;
  /** Absolute path; only meaningful with `chosen-folder`. */
  outputFolder: string | null;
}

export interface LandingAsset {
  id: string;
  /** POSIX path of the asset relative to the landing root. */
  relPath: string;
  fileName: string;
  type: LandingAssetType;
  status: LandingAssetStatus;
  originalSize: number;
  optimizedSize: number | null;
  savedBytes: number | null;
  savedPercent: number | null;
  /** 0–100 while a video is being re-encoded, otherwise null. */
  progress: number | null;
  /** New relative path when the extension changed (e.g. `.jpg` → `.webp`). */
  newRelPath: string | null;
  /** A short, localizable reason a file was skipped or failed. */
  note: string | null;
  /** Local-only before/after content is available through the paired agent. */
  preview: {
    available: boolean;
    /** False when the original was kept and only a single preview is available. */
    comparison: boolean;
    width: number | null;
    height: number | null;
  } | null;
}

export interface LandingJob {
  id: string;
  name: string;
  sourceKind: LandingSourceKind;
  status: LandingJobStatus;
  /** The current end-to-end phase, including work after media encoding. */
  phase: LandingJobPhase;
  /** Authoritative, monotonic job progress. Null while preparation is indeterminate. */
  progress: number | null;
  completedAssets: number;
  totalAssets: number;
  currentAssetId: string | null;
  settings: LandingSettings;
  assets: LandingAsset[];
  imagesOptimized: number;
  videosOptimized: number;
  filesSkipped: number;
  filesFailed: number;
  referencesUpdated: number;
  originalMediaSize: number;
  optimizedMediaSize: number;
  savedBytes: number;
  savedPercent: number;
  outputPath: string | null;
  outputIsArchive: boolean;
  /** Held mid-encode by the person, the way a compression is. */
  paused: boolean;
  /**
   * Can this landing be run again from where it came from?
   *
   * Only when the source is still on this machine. A landing dropped through the browser was
   * uploaded into a working copy that the run deletes, so there is nothing left to repeat —
   * and an offer that cannot be honoured is worse than no offer.
   */
  repeatable: boolean;
  error: string | null;
  /** The stable machine code behind `error` (033 FR-007), one of `LANDING_ERROR_CODES`. */
  errorCode?: LandingErrorCode | null;
  warnings: string[];
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface LandingState {
  /**
   * Monotonic within one local-app run, incremented on every broadcast.
   *
   * A snapshot can arrive after a newer one: a request in flight when an event
   * fires resolves second and overwrites it, and the interface then shows a job
   * as running that has already finished. Comparing revisions makes that
   * impossible to miss — the older snapshot is simply dropped.
   *
   * **Resets to zero when the local app restarts**, so a client must key its
   * reset on the reported instance identity rather than treating a lower number
   * as stale; otherwise the first snapshot after a restart is rejected forever.
   * Optional because an older agent omits it: absent normalises to zero and the
   * guard degrades to the behaviour that existed before it.
   */
  revision?: number;
  /** Every landing currently prepared, queued, processing, or completed. */
  jobs: LandingJob[];
  /** Most recently added landing, retained for compatibility with older clients. */
  job: LandingJob | null;
  settings: LandingSettings;
  tools: { ffmpeg: boolean; ffprobe: boolean };
  running: boolean;
}

export type LandingEventType = 'landing:state' | 'landing:progress';
export interface LandingEvent {
  type: LandingEventType;
  state: LandingState;
}

export function defaultLandingSettings(): LandingSettings {
  return {
    imageQuality: 'optimal',
    videoQuality: 'optimal',
    archive: false,
    optimizeImages: true,
    optimizeVideos: true,
    stripMetadata: true,
    renameMedia: false,
    outputMode: 'next-to-originals',
    outputFolder: null
  };
}

/**
 * One settings object from whatever a client or a stored file offers.
 *
 * Every field an older build never wrote falls back to the default, so a saved settings file
 * from before a field existed reads as "the default for that", not as `undefined` reaching
 * the optimizer.
 */
export function landingSettingsFrom(value: unknown): LandingSettings {
  const base = defaultLandingSettings();
  if (typeof value !== 'object' || value === null) return base;
  const raw = value as Record<string, unknown>;
  const flag = (key: keyof LandingSettings, fallback: boolean) =>
    typeof raw[key] === 'boolean' ? (raw[key] as boolean) : fallback;
  return {
    imageQuality: raw.imageQuality === 'high' ? 'high' : base.imageQuality,
    videoQuality: raw.videoQuality === 'high' ? 'high' : base.videoQuality,
    archive: flag('archive', base.archive),
    optimizeImages: flag('optimizeImages', base.optimizeImages),
    optimizeVideos: flag('optimizeVideos', base.optimizeVideos),
    stripMetadata: flag('stripMetadata', base.stripMetadata),
    renameMedia: flag('renameMedia', base.renameMedia),
    outputMode: raw.outputMode === 'chosen-folder' ? 'chosen-folder' : base.outputMode,
    outputFolder: typeof raw.outputFolder === 'string' && raw.outputFolder ? raw.outputFolder : null
  };
}

export interface LandingSummary {
  imagesOptimized: number;
  videosOptimized: number;
  filesSkipped: number;
  filesFailed: number;
  originalMediaSize: number;
  optimizedMediaSize: number;
  savedBytes: number;
  savedPercent: number;
}

export function calculateLandingSummary(assets: LandingAsset[]): LandingSummary {
  let imagesOptimized = 0;
  let videosOptimized = 0;
  let filesSkipped = 0;
  let filesFailed = 0;
  let originalMediaSize = 0;
  let optimizedMediaSize = 0;
  for (const asset of assets) {
    originalMediaSize += asset.originalSize;
    if (asset.status === 'optimized') {
      if (asset.type === 'image') imagesOptimized += 1;
      else videosOptimized += 1;
      optimizedMediaSize += asset.optimizedSize ?? asset.originalSize;
    } else {
      if (asset.status === 'skipped') filesSkipped += 1;
      else if (asset.status === 'failed') filesFailed += 1;
      // A skipped or failed asset keeps its original bytes in the output.
      optimizedMediaSize += asset.originalSize;
    }
  }
  const savedBytes = Math.max(0, originalMediaSize - optimizedMediaSize);
  return {
    imagesOptimized,
    videosOptimized,
    filesSkipped,
    filesFailed,
    originalMediaSize,
    optimizedMediaSize,
    savedBytes,
    savedPercent: originalMediaSize
      ? Math.max(0, Math.round((savedBytes / originalMediaSize) * 100))
      : 0
  };
}

/* -------------------------------------------------------------------------- */
/* Landing Preview                                                            */
/*                                                                            */
/* A persistent, local catalogue of full-page landing screenshots. A source  */
/* catalogue is a user-selected folder (including a Google Drive for desktop  */
/* mount); individual landings may be folders or one/many roots inside ZIPs.  */
/* -------------------------------------------------------------------------- */

export type LandingPreviewSourceKind = 'folder' | 'zip' | 'team';
/**
 * A conversion started from the native file manager.
 *
 * `skipped` means the output already existed; `cancelled` means the user stopped it. They
 * shared one state until A3, which made a stop indistinguishable from a no-op in the list.
 *
 * Lives here rather than beside the queue because the interface has to render it, and a
 * status the two processes describe separately is a status they will eventually disagree on.
 */
export type MediaActionStatus =
  'queued' | 'processing' | 'completed' | 'failed' | 'skipped' | 'cancelled';

export const IMAGE_CONVERSION_FORMATS = ['png', 'jpeg', 'webp'] as const;
export type ImageConversionFormat = (typeof IMAGE_CONVERSION_FORMATS)[number];

/** One conversion in the media-action list. */
export interface MediaActionJob {
  id: string;
  kind: 'image-conversion';
  inputPath: string;
  /** Where the result will be written; null until a destination is chosen, and for a skip. */
  outputPath: string | null;
  targetFormat: ImageConversionFormat;
  status: MediaActionStatus;
  errorCode: string | null;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

/**
 * Session-scoped: nothing here survives a restart, deliberately. Persisting it would be
 * new capability rather than the hardening this release is.
 */
export interface MediaActionState {
  running: boolean;
  jobs: MediaActionJob[];
}

export type LandingPreviewItemStatus = 'queued' | 'rendering' | 'ready' | 'failed';
export type LandingPreviewPhase =
  | 'idle'
  | 'scanning'
  | 'downloading'
  | 'inspecting'
  | 'extracting'
  | 'rendering'
  | 'completed'
  | 'cancelled'
  | 'failed';

export interface LandingPreviewItem {
  id: string;
  name: string;
  /** POSIX path used to place this leaf in the UI tree. */
  relativePath: string;
  sourceKind: LandingPreviewSourceKind;
  /** Folder or ZIP path relative to the selected catalogue root. */
  sourceRelativePath: string;
  /** Landing root inside a ZIP, or null for folder sources / archive root. */
  archiveRoot: string | null;
  /** A safe cached extraction exists and can be opened locally. */
  extractedAvailable: boolean;
  status: LandingPreviewItemStatus;
  /** The source changed after the last successful preview. */
  stale: boolean;
  previewAvailable: boolean;
  previewWidth: number | null;
  previewHeight: number | null;
  /** Number of seamless full-resolution image slices that form this preview. */
  previewSegments?: number;
  /** A small top-of-page picture was saved beside the preview, for the grid. */
  thumbnailAvailable?: boolean;
  renderedAt: number | null;
  blockedExternalRequests: number;
  warning: string | null;
  error: string | null;
}

export interface LandingPreviewCatalogSummary {
  id: string;
  name: string;
  landingCount: number;
  lastOpenedAt: number;
  sourceAvailable: boolean;
  /** Team snapshots are downloaded through scoped render grants; local catalogues use folders. */
  sourceKind?: 'local' | 'team';
  teamId?: string;
}

export type TeamLandingPreviewSnapshotState =
  'ready' | 'candidate' | 'rendering' | 'needs_agent' | 'agent_outdated' | 'error';

/** Short-lived, browser-authorized snapshot imported into the standalone local previewer. */
export interface TeamLandingPreviewSnapshotItem {
  materialId: string;
  name: string;
  state: TeamLandingPreviewSnapshotState;
  sourceVersion: string;
  fingerprint: string;
  preset: string;
  previewUrls: string[];
  failureReason?: string;
}

export interface TeamLandingPreviewCatalogRequest {
  teamId: string;
  teamName: string;
  items: TeamLandingPreviewSnapshotItem[];
}

export interface LandingPreviewProgress {
  phase: LandingPreviewPhase;
  completed: number;
  total: number;
  currentLandingId: string | null;
}

export type LandingPreviewDevice = 'desktop' | 'tablet' | 'mobile';
export type LandingPreviewColorScheme = 'light' | 'dark';

/** Render options that change the captured image, so they key the preview cache. */
export interface LandingPreviewRenderSettings {
  device: LandingPreviewDevice;
  colorScheme: LandingPreviewColorScheme;
}

export interface LandingPreviewState {
  catalogs: LandingPreviewCatalogSummary[];
  activeCatalogId: string | null;
  activeCatalogName: string | null;
  landings: LandingPreviewItem[];
  running: boolean;
  progress: LandingPreviewProgress;
  renderer: { available: boolean; error: string | null };
  settings: LandingPreviewRenderSettings;
  /** Non-fatal inaccessible/corrupt entries skipped during the last scan. */
  warnings: string[];
  error: string | null;
  updatedAt: number | null;
}

export type LandingPreviewEventType = 'landing-preview:state' | 'landing-preview:progress';
export interface LandingPreviewEvent {
  type: LandingPreviewEventType;
  state: LandingPreviewState;
}

/* -------------------------------------------------------------------------- */
/* Transcription                                                              */
/*                                                                            */
/* A separate local tool that turns speech in audio/video files into plain   */
/* text. It runs whisper.cpp with a bundled multilingual model, detects the  */
/* spoken language automatically (99 languages), and never leaves the         */
/* machine. Like the Landing Optimizer it shares the agent, pairing, and      */
/* design system with the Video Compressor but keeps its own state.           */
/* -------------------------------------------------------------------------- */

/**
 * The same eight states as a compression.
 *
 * `interrupted` closes A12: a run cut short by a restart used to be recorded as `failed`
 * here and as `interrupted` in the compressor, so one tool told the user their work had
 * broken and the other told them it had been interrupted. Existing persisted records are
 * left alone — only new interruptions use it.
 */
export type TranscriptionJobStatus =
  | 'analyzing'
  | 'ready'
  | 'queued'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

/** File extensions the transcriber accepts (audio + video containers). */
export const TRANSCRIBE_EXTENSIONS = [
  '.mp4',
  '.mov',
  '.m4v',
  '.mkv',
  '.webm',
  '.avi',
  '.wmv',
  '.flv',
  '.mpg',
  '.mpeg',
  '.mp3',
  '.m4a',
  '.aac',
  '.wav',
  '.flac',
  '.ogg',
  '.oga',
  '.opus',
  '.wma',
  '.aiff',
  '.aif'
] as const;

export function isTranscribableFileName(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return TRANSCRIBE_EXTENSIONS.some(ext => lower.endsWith(ext));
}

/**
 * Curated language override list for the UI. `auto` is the default and covers
 * every language the model supports through automatic detection — the rest are
 * common explicit choices for when a file is misdetected.
 */
export const TRANSCRIPTION_LANGUAGE_CODES = [
  'auto',
  'uk',
  'en',
  'ru',
  'pl',
  'de',
  'fr',
  'es',
  'it',
  'pt',
  'nl',
  'tr',
  'cs',
  'ro',
  'sk',
  'bg',
  'sv',
  'da',
  'no',
  'fi',
  'el',
  'he',
  'ar',
  'fa',
  'hi',
  'ja',
  'ko',
  'zh',
  'vi',
  'id',
  'th',
  // Turkic, Central Asian and South Asian speech is where automatic detection is at its
  // weakest — Uzbek in particular comes back as Azerbaijani, Turkish or Pashto — so every
  // language of those families a person is likely to be handed is offered by name.
  'az',
  'uz',
  'kk',
  'ky',
  'tk',
  'tg',
  'tt',
  'ba',
  'ug',
  'mn',
  'ps',
  'ur',
  'bn',
  'pa',
  'ta',
  'te',
  'ml',
  'kn',
  'mr',
  'gu',
  'ne',
  'si',
  'my',
  'km',
  'lo',
  'ka',
  'hy',
  'be',
  'sr',
  'hr',
  'bs',
  'sl',
  'mk',
  'sq',
  'hu',
  'et',
  'lv',
  'lt',
  'ms',
  'tl',
  'sw',
  'am',
  'yo',
  'ha'
] as const;

export type TranscriptionLanguageCode = (typeof TRANSCRIPTION_LANGUAGE_CODES)[number];

/**
 * Languages Whisper's own detector routinely mistakes for one another.
 *
 * Its language head was trained on wildly uneven amounts of speech, and for a handful of
 * families the top answer is close to a coin toss: Uzbek reliably comes back as
 * Azerbaijani, Turkish or Turkmen, and the same recording in Arabic script comes back as
 * Pashto or Persian. Measured on a 57-minute Uzbek recording, seven separate 30-second
 * windows produced `az` three times, `fa` twice and `en` twice — and never `uz`.
 *
 * Nothing here changes what the detector answers. It is what the interface uses to say the
 * answer is worth checking, and to put the likely alternatives at the top of the picker so
 * a correction is one click rather than a search through a hundred names.
 */
export const CONFUSABLE_TRANSCRIPTION_LANGUAGES: Readonly<Record<string, readonly string[]>> =
  Object.freeze({
    az: ['uz', 'tr', 'tk', 'kk'],
    uz: ['az', 'tr', 'tk', 'kk'],
    tr: ['az', 'uz', 'tk'],
    tk: ['uz', 'az', 'tr'],
    kk: ['ky', 'uz', 'tt', 'ba'],
    ky: ['kk', 'uz', 'tt'],
    tt: ['ba', 'kk', 'ky'],
    ba: ['tt', 'kk'],
    ug: ['uz', 'kk'],
    ps: ['fa', 'ur', 'tg', 'uz'],
    fa: ['ps', 'tg', 'ur'],
    tg: ['fa', 'uz', 'ps'],
    ur: ['hi', 'fa', 'ps', 'pa'],
    hi: ['ur', 'ne', 'mr', 'pa'],
    ne: ['hi', 'mr'],
    mr: ['hi', 'ne'],
    bs: ['hr', 'sr', 'sl'],
    hr: ['bs', 'sr', 'sl'],
    sr: ['bs', 'hr', 'mk'],
    mk: ['bg', 'sr'],
    bg: ['mk', 'ru'],
    be: ['ru', 'uk'],
    sk: ['cs'],
    cs: ['sk'],
    ms: ['id'],
    id: ['ms']
  });

/**
 * The alternatives worth offering first when this language was detected, most likely one
 * first. Empty for every language the detector gets right, which is most of them.
 */
export function confusableLanguages(code: string | null | undefined): readonly string[] {
  if (!code) return [];
  const base = code.trim().replaceAll('_', '-').split('-')[0].toLowerCase();
  return CONFUSABLE_TRANSCRIPTION_LANGUAGES[base] ?? [];
}

/**
 * Which speech model a transcription runs on.
 *
 * `fast` is large-v3-turbo (a 574 MB 5-bit build, greedy decoding): the same encoder as
 * large-v3 with a four-layer decoder, which on a CPU-only Windows machine is the difference
 * between a usable tool and one that runs slower than the recording. `accurate` is the full
 * large-v3 with beam search, for noisy or accented speech where every word matters.
 */
export type TranscriptionQualityMode = 'fast' | 'accurate';

export const TRANSCRIPTION_QUALITY_MODES: readonly TranscriptionQualityMode[] = [
  'fast',
  'accurate'
];

export function isTranscriptionQualityMode(value: unknown): value is TranscriptionQualityMode {
  return value === 'fast' || value === 'accurate';
}

export interface TranscriptionSettings {
  /** `auto` detects the spoken language; otherwise an ISO 639-1 code. */
  language: string;
  /** Speed/accuracy trade-off; decides which model a new run loads. */
  quality: TranscriptionQualityMode;
}

/** How a job's language was arrived at; see `TranscriptionJob.languageSource`. */
export type TranscriptionLanguageSource = 'probe' | 'run' | 'manual';

/**
 * One language the detector named, and how much of its confidence that language carried.
 *
 * The confidence this language won with, averaged over every fragment the probe listened
 * to. Shares do not add up to one: whisper.cpp publishes only the winner of each
 * thirty-second window, so the rest of each window's probability went to languages it
 * never named, and that remainder is the honest measure of how open the question still is.
 */
export interface TranscriptionLanguageCandidate {
  language: string;
  /** 0–1. */
  share: number;
}

export interface TranscriptionJob {
  id: string;
  /** Fresh opaque identity for each accepted execution, including retries. */
  attemptId?: string;
  inputPath: string;
  fileName: string;
  sourceKind: SourceKind;
  sourceKey: string | null;
  durationSeconds: number | null;
  status: TranscriptionJobStatus;
  /** 0–100 while transcribing, null when indeterminate. */
  progress: number | null;
  phase?: 'extract' | 'transcribe' | 'recover' | 'save';
  /** Language requested when the job started (`auto` or an ISO code). */
  requestedLanguage: string;
  /** Language Whisper actually used, once known. */
  detectedLanguage: string | null;
  /**
   * Where `detectedLanguage` came from.
   *
   * `probe` is the few-second guess taken when the file was added, `run` is what the
   * transcription itself reported, and `manual` is a person's correction — which outranks
   * both and is what the next run is told to listen for.
   */
  languageSource?: TranscriptionLanguageSource;
  /** The probe's own confidence, 0–1, when the language came from one. */
  languageConfidence?: number;
  /**
   * Every language the probe's fragments named, most confident first.
   *
   * Present only where the probe went past its first fragment — that is, where the answer
   * was in doubt. It is what the row's uncertainty popover lists, so a person can see the
   * detector wavering and pick the right language from the same place.
   */
  languageCandidates?: TranscriptionLanguageCandidate[];
  /** How many fragments the probe listened to, so a share can be read for what it is. */
  languageSamples?: number;
  /** True while the quick language probe is still listening. */
  languageProbing?: boolean;
  /** Which model the run used; absent on jobs recorded before the setting existed. */
  quality?: TranscriptionQualityMode;
  /**
   * How much of the source had sound in it, in seconds — the length minus the silent tail
   * the run skipped. With `characters` it says whether a transcript is suspiciously short
   * for its recording, which is the one signal that the fast model has missed speech.
   */
  audibleSeconds?: number;
  /**
   * Whether the document carries word timings. Subtitles need them; a transcript restored
   * from plain text has none, and the export menu should say so before, not after.
   */
  timed?: boolean;
  /**
   * Whether the running transcription is held. Absent on every job that never
   * paused, so an older client simply sees a running job.
   */
  paused?: boolean;
  /** Full plain-text transcript once completed. */
  text: string | null;
  /** Transcript length in characters, for quick UI hints. */
  characters: number | null;
  /**
   * The opening of the transcript, a sentence or two, so the list can show what a file
   * says without a round trip for the whole document. Absent on runs recorded before it.
   */
  preview?: string;
  error: string | null;
  /**
   * The stable machine code behind `error` (033 FR-007), one of `TRANSCRIPTION_ERROR_CODES`.
   * Absent on agents older than 033 and when the run failed for a reason it cannot name.
   */
  errorCode?: TranscriptionErrorCode | null;
  /**
   * Why the run failed, from a closed vocabulary (`failure_cause` of the agent's journal:
   * `input_invalid_data`, `no_audio_stream`, …). Never a line of FFmpeg's output: that can name
   * files. Absent on runs recorded before the field and on runs that did not fail.
   */
  errorCause?: string | null;
  errorDetails: string | null;
  batchId: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface TranscriptionTools {
  /** ffmpeg is required to extract a normalized audio track. */
  ffmpeg: boolean;
  /** The bundled whisper.cpp binary is present and runnable. */
  whisper: boolean;
  /** The speech model file is present (bundled or downloaded). */
  model: boolean;
}

/** First-run download state for the local speech model. */
export interface TranscriptionModelInfo {
  /** The model file exists and is ready to use. */
  present: boolean;
  /** A download is currently in progress. */
  downloading: boolean;
  /** 0–100 while downloading, null otherwise. */
  progress: number | null;
  /** Total download size in bytes (for the confirmation prompt). */
  sizeBytes: number;
  /** Bytes fetched so far in the current download. */
  downloadedBytes: number;
  /**
   * Opaque id shared by every artifact started from the same confirmation.
   * It lets clients keep completed bytes in the weighted aggregate while a
   * slower sibling artifact is still downloading, without counting models
   * that were already installed before the confirmation.
   */
  downloadBatchId?: string | null;
  /** Human-facing model label, e.g. "large-v3". */
  label: string;
  /** Last download error, cleared when a new download starts. */
  error: string | null;
}

export interface TranscriptionState {
  /**
   * Monotonic within one local-app run, incremented on every broadcast.
   *
   * A snapshot can arrive after a newer one: a request in flight when an event
   * fires resolves second and overwrites it, and the interface then shows a job
   * as running that has already finished. Comparing revisions makes that
   * impossible to miss — the older snapshot is simply dropped.
   *
   * **Resets to zero when the local app restarts**, so a client must key its
   * reset on the reported instance identity rather than treating a lower number
   * as stale; otherwise the first snapshot after a restart is rejected forever.
   * Optional because an older agent omits it: absent normalises to zero and the
   * guard degrades to the behaviour that existed before it.
   */
  revision?: number;
  /**
   * Which run of the local app produced this snapshot. `revision` restarts from zero with
   * the process, so a client that only compared numbers would refuse every snapshot after a
   * restart — and freeze on the old one until reloaded. Optional because an older agent
   * omits it; a client then falls back to the number alone.
   */
  instance?: string;
  jobs: TranscriptionJob[];
  running: boolean;
  tools: TranscriptionTools;
  /** The speech model of the selected quality mode. */
  model: TranscriptionModelInfo;
  /**
   * Both speech models, so the mode switch can say what each one costs before it is chosen.
   * Optional because an older agent reports only the one it runs.
   */
  models?: Record<TranscriptionQualityMode, TranscriptionModelInfo>;
  settings: TranscriptionSettings;
}

export type TranscriptionEventType = 'transcription:state' | 'transcription:progress';

export interface TranscriptionEvent {
  type: TranscriptionEventType;
  state: TranscriptionState;
}

export function defaultTranscriptionSettings(): TranscriptionSettings {
  return { language: 'auto', quality: 'fast' };
}

/* -------------------------------------------------------------------------- */
/* Structured transcription document                                          */
/*                                                                            */
/* The flat `TranscriptionJob.text` stays as an in-process fallback.           */
/* The private viewer document retains original segments and word timings.    */
/* It supports karaoke playback without a second text column.                 */
/* The window writes no transcript file beside the source media; only the     */
/* file-manager action does (agent native-activity/transcript-sidecar.ts).     */
/* It is fetched on demand through dedicated endpoints, never streamed inside  */
/* `transcription:progress` SSE events, so the live queue state stays small.    */
/* -------------------------------------------------------------------------- */

/** A single decoded word, timestamped and anchored to its segment text. */
export interface TranscriptWord {
  /** Stable id, unique within the document (e.g. `<segmentId>-<index>`). */
  id: string;
  /** The word exactly as it appears in the segment's `sourceText`. */
  text: string;
  /** Absolute start/end in milliseconds from the beginning of the media. */
  startMs: number;
  endMs: number;
  /** Model confidence 0–1 when Whisper provides it, otherwise null. */
  confidence: number | null;
  /** Character offsets `[sourceStart, sourceEnd)` into `segment.sourceText`. */
  sourceStart: number;
  sourceEnd: number;
}

/** One sentence-ish segment of source speech with its words. */
export interface TranscriptSegment {
  id: string;
  /** Absolute start/end in milliseconds from the beginning of the media. */
  startMs: number;
  endMs: number;
  /** The segment text; word `sourceStart`/`sourceEnd` index into this. */
  sourceText: string;
  words: TranscriptWord[];
  /** A window interval supports navigation but is not a measured subtitle cue. */
  timingSource?: 'words' | 'window';
}

/** The full structured sidecar for one transcription job. */
export interface TranscriptionDocument {
  jobId: string;
  /** Language of the source speech (detected or requested). */
  sourceLanguage: string;
  /** Transcriber (whisper) model version that produced the segments. */
  modelVersion: string;
  segments: TranscriptSegment[];
  /** Local diagnostics; uncertainty is separate from text and timing availability. */
  reliability?: TranscriptionReliability;
}

export interface TranscriptionReliability {
  windows: number;
  retries: number;
  recoveredWindows: number;
  warnings: Array<{
    code: 'SEAM_UNCERTAIN' | 'DECODE_UNCERTAIN' | 'COVERAGE_UNVERIFIED' | 'TIMINGS_PARTIAL';
    startMs: number;
    endMs: number;
  }>;
  timedWords: number;
  totalWords: number;
  ranges?: Array<{ canonicalStart: number; canonicalEnd: number; startMs: number; endMs: number }>;
}

export type TranscriptionMediaPreviewState = 'checking' | 'preparing' | 'ready' | 'failed';

/** Lightweight state for the local browser-compatible playback asset. */
export interface TranscriptionMediaPreview {
  state: TranscriptionMediaPreviewState;
  /** `original` streams the source; `proxy` streams a cached local MP4. */
  variant: 'original' | 'proxy' | null;
  progress: number | null;
  hasVideo: boolean | null;
  mimeType: string | null;
  error: string | null;
}

/* ── Local Agent power throttle ─────────────────────────────────────────── */

/**
 * The user-facing ceiling on how much of the machine Soty's local tools may
 * use, as a share of total system CPU capacity. `POWER_LIMIT_MAX` means
 * unrestricted: at that setting the agent must behave exactly as it did before
 * the throttle existed — no thread arguments, no priority change, no signals.
 *
 * Nothing below `POWER_LIMIT_MIN` is offered because a smaller share risks
 * stalling work outright on a low-core machine.
 */
export const POWER_LIMIT_MIN = 20;
export const POWER_LIMIT_MAX = 100;
export const DEFAULT_POWER_LIMIT = POWER_LIMIT_MAX;

/**
 * The single authority for a valid limit. Every entry point — HTTP body,
 * persisted file, governor setter — goes through this, so the bounds live in
 * exactly one place. Anything that is not already a finite number yields the
 * default rather than throwing: the safe failure direction is "Soty runs at
 * full speed", never "Soty is mysteriously stuck at 20%".
 *
 * This deliberately does NOT use the loose `Number(value)` idiom the other
 * clamp helpers share. `Number(null)` is 0 and `Number('')` is 0, which that
 * idiom would clamp to the *minimum* — turning a missing value into the most
 * restrictive setting, the exact opposite of the safe direction.
 */
export function clampPowerLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_POWER_LIMIT;
  return Math.min(POWER_LIMIT_MAX, Math.max(POWER_LIMIT_MIN, Math.round(value)));
}

export type PowerMode = 'unrestricted' | 'limited';
export type PowerActivity = 'idle' | 'active';

/** Why a consumption figure is missing, when one is. */
export type PowerSampleUnavailable = 'warming-up' | 'unsupported' | 'error';

/**
 * A consumption reading. Modelled as a discriminated union rather than a
 * nullable number so a caller cannot render "unavailable" as 0% — showing a
 * fabricated zero is exactly what the readout must never do.
 */
export type PowerSample =
  | {
      availability: 'ok';
      /** Soty's share of total processor capacity, 0–100, one decimal. */
      systemSharePercent: number;
      /**
       * The machine's graphics utilisation, 0–100, or null where it cannot be read.
       *
       * **The device's figure, not Soty's**: no per-process graphics usage is available
       * without elevated privileges. It is here because speech recognition runs on the GPU,
       * where the processor share above reports a fraction of a percent for work that has the
       * whole machine struggling — and a reading that says "nearly nothing" while the fans are
       * at full is worse than no reading at all.
       */
      graphicsSharePercent: number | null;
      activity: PowerActivity;
      cpuCount: number;
      sampledAt: string;
    }
  | {
      availability: PowerSampleUnavailable;
      activity: PowerActivity;
      cpuCount: number;
      sampledAt: string;
    };

/** Snapshot returned by both power routes and carried by every SSE frame. */
export interface PowerState {
  limitPercent: number;
  mode: PowerMode;
  sample: PowerSample;
  /** False when this host cannot throttle work that is already running. */
  throttlingSupported: boolean;
  /**
   * True while the limit is actually being applied to work in flight.
   *
   * Distinct from `throttlingSupported` and from a limit below 100 — both can be true while
   * nothing is in fact being held. Reported because the alternative is a person moving the
   * lever, seeing no change, and having no way to tell whether the setting failed or the
   * readout is measuring the wrong thing.
   */
  holdingToLimit: boolean;
  activeChildren: number;
  updatedAt: string;
  /**
   * Whether Soty holds off the computer's idle sleep while it works. Absent from a local app
   * that predates it; the interface then shows nothing rather than a switch that does nothing.
   */
  keepAwake?: KeepAwakeState;
}

/**
 * The computer staying awake for the length of a job.
 *
 * Only idle sleep, and only while work is running: the display may still sleep, and a closed
 * lid or the sleep menu still put the computer to sleep.
 */
export interface KeepAwakeState {
  /** The person's choice; on unless they turned it off. */
  enabled: boolean;
  /** True while the system is being asked right now — work is running. */
  holding: boolean;
  /** False where this computer offers no way to ask. */
  supported: boolean;
}

export type PowerEvent = PowerState;

export function powerModeFor(limitPercent: number): PowerMode {
  return limitPercent >= POWER_LIMIT_MAX ? 'unrestricted' : 'limited';
}

export interface PowerLimitRequest {
  limitPercent: number;
}

/**
 * Narrows an untrusted request body. A finite but out-of-range number is
 * accepted and clamped by the caller — a client sending 150 means "maximum",
 * and failing that request would be pedantic. Only a body that carries no
 * usable number at all is rejected.
 */
export function parsePowerLimitRequest(
  input: unknown
): { ok: true; value: PowerLimitRequest } | { ok: false; error: string } {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    return { ok: false, error: 'POWER_LIMIT_INVALID' };
  const raw = (input as Record<string, unknown>).limitPercent;
  if (typeof raw !== 'number' || !Number.isFinite(raw))
    return { ok: false, error: 'POWER_LIMIT_INVALID' };
  return { ok: true, value: { limitPercent: raw } };
}

export interface KeepAwakeRequest {
  enabled: boolean;
}

/** Narrows an untrusted request body; only a real boolean is a choice. */
export function parseKeepAwakeRequest(
  input: unknown
): { ok: true; value: KeepAwakeRequest } | { ok: false; error: string } {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    return { ok: false, error: 'KEEP_AWAKE_INVALID' };
  const raw = (input as Record<string, unknown>).enabled;
  if (typeof raw !== 'boolean') return { ok: false, error: 'KEEP_AWAKE_INVALID' };
  return { ok: true, value: { enabled: raw } };
}

/** On-disk shape of power.json. Read as `unknown` and parsed, never trusted. */
export interface PersistedPowerState {
  limitPercent: number;
  updatedAt: string;
  /** Written only once the person chose; absent means on. */
  keepAwake?: boolean;
}

export function parsePersistedPowerState(
  input: unknown
): { ok: true; value: PersistedPowerState } | { ok: false; error: string } {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    return { ok: false, error: 'POWER_STATE_INVALID' };
  const record = input as Record<string, unknown>;
  if (typeof record.limitPercent !== 'number' || !Number.isFinite(record.limitPercent))
    return { ok: false, error: 'POWER_STATE_INVALID' };
  if (record.limitPercent < POWER_LIMIT_MIN || record.limitPercent > POWER_LIMIT_MAX)
    return { ok: false, error: 'POWER_STATE_OUT_OF_RANGE' };
  return {
    ok: true,
    value: {
      limitPercent: Math.round(record.limitPercent),
      updatedAt:
        typeof record.updatedAt === 'string' ? record.updatedAt : new Date(0).toISOString(),
      // Anything but a real boolean is "never chosen", which is on.
      ...(typeof record.keepAwake === 'boolean' ? { keepAwake: record.keepAwake } : {})
    }
  };
}

/**
 * Whether an arriving snapshot should replace the one already shown.
 *
 * The whole rule in one place, so the thirty-odd writers cannot each get it
 * subtly different. Two cases are deliberately *not* stale: a snapshot from a
 * different local-app instance (a restart resets the counter, and rejecting it
 * would freeze the interface on the previous run's last state), and an equal
 * revision (a re-fetch of the same state is harmless and refusing it would make
 * a manual refresh do nothing).
 */
export function isNewerSnapshot(
  next: { revision?: number },
  current: { revision?: number } | null,
  options: { sameInstance?: boolean } = {}
): boolean {
  if (!current) return true;
  if (options.sameInstance === false) return true;
  return (next.revision ?? 0) >= (current.revision ?? 0);
}

/** Browser acknowledgement can be unknown even after server retirement committed. */
export const RECOVERY_RETIREMENT_ACK_CODES = ['RECOVERY_RETIREMENT_UNCONFIRMED'] as const;
export type RecoveryRetirementAckCode = (typeof RECOVERY_RETIREMENT_ACK_CODES)[number];
export const RECOVERY_RETIREMENT_ACK_REASONS = [
  'missing_scope',
  'configuration',
  'missing_session',
  'session_mismatch',
  'auth_unavailable',
  'timeout',
  'network',
  'server_refused',
  'invalid_receipt',
  'legacy_contract',
  'unknown'
] as const;
export type RecoveryRetirementAckReason = (typeof RECOVERY_RETIREMENT_ACK_REASONS)[number];

/** Closed browser session-coordination failures; never include tokens or provider text. */
export const AUTH_SESSION_MUTATION_CODES = [
  'AUTH_SESSION_LOCK_UNAVAILABLE',
  'AUTH_SESSION_SCOPE_INVALID',
  'AUTH_SESSION_STATE_UNAVAILABLE',
  'AUTH_SESSION_LOCK_TIMEOUT',
  'AUTH_SESSION_MUTATION_FAILED'
] as const;
export type AuthSessionMutationCode = (typeof AUTH_SESSION_MUTATION_CODES)[number];

/** Bounded browser workspace reads; no user content or provider error payloads. */
export const WORKSPACE_READ_CODES = ['WORKSPACE_READ_TIMEOUT'] as const;
export type WorkspaceReadCode = (typeof WORKSPACE_READ_CODES)[number];

/** Profile synchronization has no user content or provider error payload in diagnostics. */
export const PROFILE_SYNC_CODES = [
  'PROFILE_REFRESH_FAILED',
  'PROFILE_REFRESH_TIMEOUT',
  'PROFILE_UPDATE_FAILED'
] as const;
export type ProfileSyncCode = (typeof PROFILE_SYNC_CODES)[number];

/** A renewal withheld because another page of the origin already spent its token. */
export const AUTH_REFRESH_GUARD_CODES = ['AUTH_REFRESH_TOKEN_SUPERSEDED'] as const;
export type AuthRefreshGuardCode = (typeof AUTH_REFRESH_GUARD_CODES)[number];

/** Historical diagnostics only; never produced by the original-only runtime. */
export const HISTORICAL_TRANSCRIPTION_ERROR_CODES = [
  'TRANSLATION_FAILED',
  'TRANSLATOR_UNAVAILABLE'
] as const;

/** Native launcher evidence is local and bounded; it never implies remote OS rejection. */
export const MACOS_STARTUP_CODES = [
  'STARTUP_BEGIN',
  'STARTUP_NODE_MISSING',
  'STARTUP_RUNTIME_MISSING',
  'STARTUP_WRONG_ARCHITECTURE',
  'STARTUP_SPAWN_FAILED',
  'STARTUP_EXITED_BEFORE_READY',
  'STARTUP_INTERRUPTED',
  'STARTUP_READY'
] as const;
export type MacosStartupCode = (typeof MACOS_STARTUP_CODES)[number];
export const MACOS_STARTUP_STAGES = [
  'boot',
  'runtime_check',
  'spawn',
  'readiness',
  'terminal'
] as const;
export interface MacosStartupRecord {
  schemaVersion: 1;
  attemptId: string;
  timeMs: number;
  stage: (typeof MACOS_STARTUP_STAGES)[number];
  code: MacosStartupCode;
  architecture: 'arm64' | 'x64';
  buildId: string;
}

export type {
  GlobalImageDiagnosticMetadata,
  GlobalImageLifecycleStage
} from './team/catalog-global-images.js';
