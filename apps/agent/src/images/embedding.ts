import {
  draftImageEmbedding,
  estimatedFinalImageDurationSeconds,
  expectedDimensions,
  expectedFrameRate,
  jobConfigurationKey,
  randomFinalImageDurationSeconds,
  type CompressionJob,
  type ImageAsset,
  type ImageEmbeddingSettings,
  type JobImageEmbedding,
  type SourceTrim
} from '@video-compressor/shared';

export function freezeImageEmbedding(
  settings: ImageEmbeddingSettings,
  random = Math.random,
  selectedImages?: { startImage: ImageAsset | null; endImage: ImageAsset | null }
): JobImageEmbedding | null {
  const draft = draftImageEmbedding(
    selectedImages
      ? {
          ...settings,
          startImages: selectedImages.startImage ? [selectedImages.startImage] : [],
          endImages: selectedImages.endImage ? [selectedImages.endImage] : []
        }
      : settings
  );
  if (!draft) return null;
  if (!draft.endImage && draft.endKind !== 'video') return draft;
  const frozen: JobImageEmbedding = {
    ...draft,
    finalDurationSeconds:
      draft.finalDurationMode === 'custom'
        ? settings.customFinalDurationSeconds
        : randomFinalImageDurationSeconds(
            draft.finalDurationMode,
            random,
            settings.customFinalDurationSeconds,
            draft.finalDurationRangeSeconds
          )
  };
  if (draft.endKind !== 'video') return frozen;
  // 086: the job's own video, drawn like a picture is; none left means the shared pool.
  const disabled = new Set(settings.disabledImageIds ?? []);
  const active = (settings.endVideos ?? []).filter(video => !disabled.has(video.id));
  const drawn = active.length
    ? active[Math.min(active.length - 1, Math.floor(Math.max(0, random()) * active.length))]!
    : null;
  return { ...frozen, endVideo: drawn ? { ...drawn } : null };
}

export function outputFrameRate(job: CompressionJob) {
  return expectedFrameRate(job.sourceFrameRate, job.encoding.frameRate) ?? 30;
}

export function outputDimensions(job: CompressionJob) {
  return expectedDimensions(job.sourceWidth, job.sourceHeight, job.encoding.resolutionLimit);
}

export function outputDurationSeconds(job: CompressionJob) {
  const source = sourceDurationSeconds(job);
  if (!job.imageEmbedding) return source;
  const start = job.imageEmbedding.startImage ? 1 / outputFrameRate(job) : 0;
  const end = estimatedFinalImageDurationSeconds(job.imageEmbedding);
  return source + start + end;
}

/**
 * The static edges this job cuts from its source, whichever feature asked for the cut.
 *
 * Two features cut them: embedding with "replace existing" (the cut makes room for the new
 * images) and the Finder's "compress and trim" (the cut is the whole point, nothing is
 * embedded). An embedding owns the trim whenever it is present, so a job that embeds behaves
 * exactly as it did before trim-only compression existed.
 */
export function sourceTrimSeconds(job: CompressionJob): SourceTrim {
  if (job.imageEmbedding) {
    return job.imageEmbedding.replaceExisting
      ? {
          startSeconds: job.imageEmbedding.sourceTrimStartSeconds,
          endSeconds: job.imageEmbedding.sourceTrimEndSeconds
        }
      : { startSeconds: 0, endSeconds: 0 };
  }
  return job.sourceTrim
    ? { startSeconds: job.sourceTrim.startSeconds, endSeconds: job.sourceTrim.endSeconds }
    : { startSeconds: 0, endSeconds: 0 };
}

export function sourceDurationSeconds(job: CompressionJob) {
  const source = job.durationSeconds ?? 0;
  const trim = sourceTrimSeconds(job);
  if (!trim.startSeconds && !trim.endSeconds) return source;
  return Math.max(0, source - trim.startSeconds - trim.endSeconds);
}

export function refreshEstimateFromBreakdown(job: CompressionJob) {
  const breakdown = job.estimateBreakdown;
  const sourceDuration = sourceDurationSeconds(job);
  if (!breakdown || !sourceDuration) return false;
  const staticDuration = job.imageEmbedding
    ? (job.imageEmbedding.startImage ? 1 / outputFrameRate(job) : 0) +
      estimatedFinalImageDurationSeconds(job.imageEmbedding)
    : 0;
  const audioDuration = job.imageEmbedding ? sourceDuration + staticDuration : sourceDuration;
  const midpoint = Math.max(
    1,
    Math.round(
      (breakdown.dynamicVideoBytesPerSecond * sourceDuration +
        breakdown.staticVideoBytesPerSecond * staticDuration +
        breakdown.audioBytesPerSecond * audioDuration) *
        1.005 +
        2048
    )
  );
  job.estimatedOutputBytes = midpoint;
  job.estimatedSavingPercent = job.originalSize
    ? Math.round((1 - midpoint / job.originalSize) * 100)
    : null;
  job.estimateRangeMinBytes = Math.round(midpoint * (1 - breakdown.uncertainty));
  job.estimateRangeMaxBytes = Math.round(midpoint * (1 + breakdown.uncertainty));
  job.estimateKey = jobConfigurationKey(job.encoding, job.imageEmbedding);
  job.estimateStatus = 'estimated';
  job.estimateProgress = null;
  job.estimateError = null;
  return true;
}
