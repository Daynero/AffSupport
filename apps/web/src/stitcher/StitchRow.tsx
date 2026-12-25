import { Ban, ExternalLink, FolderOpen, Play, RefreshCw, Trash2 } from 'lucide-react';
import type {
  JobStatus,
  StitchJob,
  StitchMeasurements,
  StitchOperation
} from '@video-compressor/shared';
import { FileFacts, FileFailure, FileRow, FileRun, FileSizes } from '../components/FileRow';
import { StatusBadge } from '../components/StatusBadge';
import { Button, IconButton } from '../components/ui/index';
import { formatCodec, formatDuration, formatFps, formatSize } from '../format';
import type { Language, Translate, TranslationKey } from '../i18n';

export const OPERATION_KEYS = {
  stitch: 'stitcherOpStitch',
  restitch: 'stitcherOpRestitch',
  unstitch: 'stitcherOpUnstitch'
} as const satisfies Record<StitchOperation, TranslationKey>;

/** One video of the stitcher: what it was on the left, what it became beside it. */
export function StitchRow({
  job,
  operation,
  language,
  disabled,
  selected,
  onSelected,
  onCancel,
  onStart,
  onReveal,
  onOpen,
  onRepeat,
  onRemove,
  t
}: {
  job: StitchJob;
  operation: StitchOperation;
  language: Language;
  disabled: boolean;
  selected: boolean;
  onSelected: (checked: boolean, shiftKey: boolean) => void;
  onCancel: () => void;
  onStart: () => void;
  onReveal: () => void;
  onOpen: () => void;
  onRepeat: () => void;
  onRemove: () => void;
  t: Translate;
}) {
  const running = job.status === 'running' || job.status === 'queued';
  const done = job.status === 'done';
  const icon = { size: 18, strokeWidth: 1.75, 'aria-hidden': true } as const;
  const small = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const;
  return (
    <FileRow
      tone={job.status === 'failed' ? 'fail' : running ? 'run' : done ? 'done' : 'idle'}
      name={job.sourceName}
      title={job.sourcePath}
      badge={<StatusBadge status={badgeStatus(job.status)} t={t} context="stitch" />}
      meta={<FileFacts label={t('originalVideoInfo')} items={facts(job.source, language, t)} />}
      selected={selected}
      onSelected={running || disabled ? null : onSelected}
      selectLabel={job.sourceName}
      actionsLabel={t('fileActions', { name: job.sourceName })}
      middle={
        running ? (
          // The agent reports the stage and no share, so the bar claims none.
          <FileRun
            label={t('stitcherProcessing')}
            value={job.status === 'queued' ? 0 : undefined}
            flowing={job.status === 'running' && !disabled}
            note={
              <>
                <span>{sizeText(job.source, language)}</span>
                {job.status === 'running' && job.stage && <span>{t(STAGE_KEYS[job.stage])}</span>}
              </>
            }
          />
        ) : job.status === 'failed' ? (
          <div className="file-row-outcome">
            <FileFailure>{failureText(job, t)}</FileFailure>
            <div className="file-row-note">
              <span>{sizeText(job.source, language)}</span>
            </div>
          </div>
        ) : done && job.result ? (
          <Result job={job} result={job.result} language={language} t={t} />
        ) : (
          <div className="file-row-outcome">
            <FileSizes from={sizeText(job.source, language)} />
            <div className="file-row-note">
              <span>{stateText(job, t)}</span>
            </div>
          </div>
        )
      }
      actions={
        running ? (
          <IconButton color="error" label={t('cancel')} disabled={disabled} onClick={onCancel}>
            <Ban {...icon} />
          </IconButton>
        ) : (
          <>
            {done ? (
              <Button
                color="neutral"
                variant="outline"
                size="sm"
                disabled={disabled}
                leading={<ExternalLink {...small} />}
                onClick={onOpen}
              >
                {t('openFile')}
              </Button>
            ) : (
              <Button
                color="neutral"
                variant="outline"
                size="sm"
                disabled={disabled}
                leading={job.status === 'ready' ? <Play {...small} /> : <RefreshCw {...small} />}
                onClick={job.status === 'ready' ? onStart : onRepeat}
              >
                {t(job.status === 'ready' ? OPERATION_KEYS[operation] : 'retry')}
              </Button>
            )}
            {/* These two point at the source until there is a result. */}
            <IconButton label={t('showInFolder')} disabled={disabled} onClick={onReveal}>
              <FolderOpen {...icon} />
            </IconButton>
            {done ? (
              <IconButton label={t('repeatCompression')} disabled={disabled} onClick={onRepeat}>
                <RefreshCw {...icon} />
              </IconButton>
            ) : (
              <IconButton label={t('openFile')} disabled={disabled} onClick={onOpen}>
                <ExternalLink {...icon} />
              </IconButton>
            )}
            <IconButton color="error" label={t('remove')} disabled={disabled} onClick={onRemove}>
              <Trash2 {...icon} />
            </IconButton>
          </>
        )
      }
    />
  );
}

function Result({
  job,
  result,
  language,
  t
}: {
  job: StitchJob;
  result: StitchMeasurements;
  language: Language;
  t: Translate;
}) {
  // A job from an older build may carry no figures of its source.
  const before = facts(job.source, language, t);
  const saving = job.source?.sizeBytes
    ? Math.round((1 - result.sizeBytes / job.source.sizeBytes) * 100)
    : null;
  const change =
    saving === null || saving === 0
      ? undefined
      : t(saving > 0 ? 'actualSaving' : 'largerActual', { value: Math.abs(saving) });
  return (
    <section className="file-row-outcome" aria-label={t('finalVideoInfo')}>
      <h4 className="sr-only">{t('readyFile')}</h4>
      {/* Growing is what this tool is for — the file gained its screens — so it is said under
          the pointer and not in the compressor's warning colour. */}
      <div className="file-row-line" title={change}>
        <FileSizes
          from={sizeText(job.source, language)}
          to={formatSize(result.sizeBytes, language)}
          percent={saving !== null && saving > 0 ? saving : null}
          percentLabel={change}
        />
        {saving !== null && saving < 0 && <span className="sr-only">{change}</span>}
        <FileFacts
          items={facts(result, language, t).map((fact, index) => ({
            ...fact,
            quiet: fact.value === before[index]?.value || fact.value === '—'
          }))}
        />
      </div>
      {job.tail?.kind === 'image' && <p className="file-row-warning">{t('stitcherTailImage')}</p>}
      {job.tail?.source === 'global' && job.tail.failures.includes('VIDEO_UNAVAILABLE') && (
        <p className="file-row-warning">{t('stitcherTailGlobal')}</p>
      )}
      <div className="file-row-note">
        {job.outputPath && (
          <span className="file-row-output" title={job.outputPath}>
            <span className="sr-only">{t('outputPath')} </span>
            {job.outputPath.split(/[\\/]/u).pop()}
          </span>
        )}
        <span className="job-timer">{stateText(job, t)}</span>
      </div>
    </section>
  );
}

function sizeText(measure: StitchMeasurements | null | undefined, language: Language) {
  return measure?.sizeBytes ? formatSize(measure.sizeBytes, language) : '—';
}

function facts(measure: StitchMeasurements | null | undefined, language: Language, t: Translate) {
  return [
    {
      label: t('videoResolution'),
      value: measure?.width ? `${measure.width}×${measure.height}` : '—'
    },
    {
      label: t('videoFps'),
      value: measure?.frameRate ? `${formatFps(measure.frameRate, language)} FPS` : '—'
    },
    { label: t('duration'), value: formatDuration(measure?.durationSeconds ?? 0) },
    { label: t('codec'), value: formatCodec(measure?.codec ?? '') }
  ];
}

/** Reuses the compressor's own badge, so the two queues cannot drift apart. */
function badgeStatus(status: StitchJob['status']): JobStatus {
  if (status === 'running') return 'processing';
  if (status === 'done') return 'completed';
  return status;
}

const STAGE_KEYS = {
  inspecting: 'stitcherInspecting',
  preparing: 'stitcherStagePreparing',
  screens: 'stitcherStageScreens',
  joining: 'stitcherStageJoining',
  verifying: 'stitcherStageVerifying'
} as const satisfies Record<NonNullable<StitchJob['stage']>, TranslationKey>;

const FAILURE_KEYS: Record<string, TranslationKey> = {
  STITCH_VERIFICATION_FAILED: 'stitcherFailedVerification',
  STITCH_AUDIO_MISMATCH: 'stitcherFailedAudioMismatch',
  STITCH_OUTPUT_UNWRITABLE: 'stitcherFailedUnwritable',
  STITCH_IMAGE_UNAVAILABLE: 'imageUnavailable',
  STITCH_VIDEO_UNAVAILABLE: 'stitcherFailedEndVideo',
  STITCH_VIDEO_UNKNOWN: 'stitcherFailedEndVideo',
  STITCH_DURATION_INVALID: 'stitcherFailedDuration',
  STITCH_PATH_INVALID: 'stitcherFailedPath',
  STITCH_INTERRUPTED: 'stitcherFailedInterrupted',
  STITCH_PLAN_VIDEO_CODEC: 'stitcherUnsupportedVideoCodec',
  STITCH_PLAN_AUDIO_CODEC: 'stitcherUnsupportedAudioCodec',
  STITCH_PLAN_VARIABLE_FRAME_RATE: 'stitcherUnsupportedVariableFrameRate',
  STITCH_PLAN_CONTAINER: 'stitcherUnsupportedContainer',
  STITCH_PLAN_UNREADABLE: 'stitcherUnsupportedUnreadable',
  STITCH_PLAN_NOTHING_TO_REMOVE: 'stitcherNothingToRemove',
  STITCH_PLAN_NO_SCREENS: 'stitcherNoScreensChosen',
  MEDIA_TOOL_UNAVAILABLE: 'errorToolUnavailable',
  DISK_FULL: 'errorDiskFull'
};

/** The raw code of an older agent carries hyphens inside: `STITCH_PLAN_VIDEO-CODEC`. */
function failureText(job: StitchJob, t: Translate): string {
  const code = job.errorCode ?? job.error?.replaceAll('-', '_') ?? '';
  return t(FAILURE_KEYS[code] ?? 'stitcherFailedTool');
}

/**
 * What the search found, or how the run ended.
 *
 * The edges are lengths, and the detector routinely returns a single duplicated frame at the end
 * of ordinary footage. A screen this tool made is minutes long, so a second is the line between
 * a screen and that noise.
 */
function stateText(job: StitchJob, t: Translate): string {
  if (job.status === 'done')
    return t('stitcherDone', { seconds: ((job.elapsedMs ?? 0) / 1000).toFixed(1) });
  if (job.status === 'cancelled') return t('stitcherCancelled');
  // The search happens when the row is started, so before a run there is nothing to report.
  if (job.status !== 'ready' || !job.detected) return '';
  const found = job.detected.startSeconds + job.detected.endSeconds;
  return t(found >= 1 ? 'stitcherFoundScreens' : 'stitcherFoundNone');
}
