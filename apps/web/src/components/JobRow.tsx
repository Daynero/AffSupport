import { useEffect, useState } from 'react';
import { Ban, ExternalLink, FolderOpen, Pause, Play, RefreshCw, Trash2 } from 'lucide-react';
import {
  COMPRESSION_LIFECYCLE,
  isSettled,
  estimatedFinalImageDurationSeconds,
  isHeldScreen,
  expectedDimensions,
  expectedFrameRate,
  jobConfigurationKey,
  type CompressionErrorCode,
  type CompressionJob
} from '@video-compressor/shared';
import { estimatePriorityAction } from '../estimate-priority';
import { prefersReducedMotion } from '../lib/navigation';
import {
  formatBitrate,
  formatCodec,
  formatDuration,
  formatElapsed,
  formatFps,
  formatSize
} from '../format';
import type { Language, Translate, TranslationKey } from '../i18n';
import { elapsedMilliseconds, stoppable, timerState } from '../queue-ui';
import { StatusBadge } from './StatusBadge';
import { FileFacts, FileFailure, FileRow, FileRun, FileSizes, type FileFact } from './FileRow';
import { Button, IconButton, Spinner, fillRatio } from './ui/index';

/** Keep in sync with --dur-complete in styles.css: the estimate → result
 * morph (row-track transition + size count-up) runs on this clock. */
const MORPH_DURATION_MS = 450;

export function JobRow({
  job,
  selected,
  disabled,
  compressionRunning,
  language,
  onSelected,
  action,
  t,
  fresh,
  connected = true
}: {
  job: CompressionJob;
  selected: boolean;
  disabled: boolean;
  compressionRunning: boolean;
  language: Language;
  onSelected: (checked: boolean, shiftKey: boolean) => void;
  action: (url: string, method?: string, body?: unknown) => void;
  t: Translate;
  /**
   * Whether the local app is answering right now.
   *
   * Passed in rather than read from the context so this component stays a
   * presentational one — it is rendered in tests without a provider — and
   * defaults to true so no existing caller changes behaviour by omission.
   */
  connected?: boolean;
  /** One-second honey glow right after the file was added. */
  fresh?: boolean;
}) {
  const priority = estimatePriorityAction(job, compressionRunning);
  const togglePriority = () =>
    action(`/api/jobs/${job.id}/estimate-priority`, priority === 'cancel' ? 'DELETE' : 'POST');
  const running = job.status === 'processing' || job.status === 'queued';
  const analysisBlocked = job.status === 'analyzing' && job.error === 'MEDIA_TOOLS_UNAVAILABLE_JOB';
  const failed = job.status === 'failed' || job.status === 'interrupted';
  return (
    <FileRow
      tone={
        failed || analysisBlocked
          ? 'fail'
          : running
            ? 'run'
            : job.status === 'completed'
              ? 'done'
              : 'idle'
      }
      name={job.fileName}
      badge={<StatusBadge status={analysisBlocked ? 'failed' : job.status} t={t} />}
      meta={<SourceFacts job={job} language={language} t={t} />}
      selected={selected}
      onSelected={job.status === 'analyzing' ? null : onSelected}
      selectLabel={t('fileSelection', { name: job.fileName })}
      fresh={fresh}
      actionsLabel={t('fileActions', { name: job.fileName })}
      actions={
        <JobActions
          job={job}
          disabled={disabled}
          compressionRunning={compressionRunning}
          action={action}
          t={t}
        />
      }
      middle={
        analysisBlocked ? (
          <FileFailure>{t('errorToolUnavailable')}</FileFailure>
        ) : running ? (
          <FileRun
            label={t('compressionProgress', { name: job.fileName })}
            value={job.status === 'queued' ? 0 : (job.progress ?? undefined)}
            /* The flowing animation says "work is happening right now". With no connection
               that claim cannot be checked, so the bar holds its last known value. */
            flowing={job.status === 'processing' && connected && !job.paused}
            note={
              <>
                <span>
                  {formatSize(job.originalSize, language)}
                  {job.estimatedOutputBytes ? (
                    <>
                      {' → ~'}
                      {formatSize(job.estimatedOutputBytes, language)}
                    </>
                  ) : null}
                </span>
                {job.paused && <span>{t('jobPaused')}</span>}
                <JobTimer job={job} t={t} live={connected} />
              </>
            }
          />
        ) : failed ? (
          <div className="file-row-outcome">
            <FileFailure>{failureText(job, t)}</FileFailure>
            <div className="file-row-note">
              <span>{formatSize(job.originalSize, language)}</span>
              <JobTimer job={job} t={t} showRunning={false} />
            </div>
          </div>
        ) : (
          <OutcomePanel
            job={job}
            disabled={disabled}
            priority={priority ? { kind: priority, run: togglePriority } : null}
            language={language}
            t={t}
          />
        )
      }
    />
  );
}

/** Why a run did not finish. Older agents send no code; the row still says something true. */
const FAILURE_KEYS: Record<CompressionErrorCode, TranslationKey> = {
  UNSUPPORTED_MEDIA: 'errorUnsupportedFormat',
  UNSUPPORTED_CODEC: 'codecUnsupportedUnnamed',
  SOURCE_NOT_FOUND: 'errorFileUnavailable',
  MEDIA_TOOL_UNAVAILABLE: 'errorToolUnavailable',
  DISK_FULL: 'errorDiskFull',
  DESTINATION_NOT_WRITABLE: 'stitcherFailedUnwritable',
  OUTPUT_VALIDATION_FAILED: 'compressFailedValidation',
  IMAGE_DAMAGED: 'damagedImage',
  IMAGE_UNAVAILABLE: 'imageUnavailable',
  IMAGE_FILTER_GRAPH_INVALID: 'compressFailedImage',
  IMAGE_ADAPT_FAILED: 'compressFailedImage',
  FFMPEG_FAILED: 'compressFailedEngine',
  PROCESSING_FAILED: 'compressFailedEngine'
};

function failureText(job: CompressionJob, t: Translate) {
  if (job.errorCode === 'UNSUPPORTED_CODEC' && job.sourceCodec)
    return t('codecUnsupported', { codec: formatCodec(job.sourceCodec) });
  const key = job.errorCode ? FAILURE_KEYS[job.errorCode] : undefined;
  if (key) return t(key);
  return t(job.status === 'interrupted' ? 'compressInterrupted' : 'compressFailedEngine');
}

/**
 * The single slot to the right of the original panel that hosts either the
 * estimate or the final result. When a job completes while mounted, both
 * phases render for one --dur-complete beat: the row tracks morph
 * (1fr 0fr → 0fr 1fr, the Collapse pattern) so the slot height flows from the
 * estimate panel to the result panel, the contents crossfade, and the size
 * figure counts from the ≈ estimate to the actual bytes. Static renders of a
 * completed job (SSR, fresh mounts) skip straight to the result panel.
 */
function OutcomePanel({
  job,
  disabled,
  priority,
  language,
  t
}: {
  job: CompressionJob;
  disabled: boolean;
  priority: Priority | null;
  language: Language;
  t: Translate;
}) {
  const completed = job.status === 'completed';
  const hasEstimate =
    job.status !== 'analyzing' && job.sourceWidth !== null && job.sourceHeight !== null;
  const [wasCompleted, setWasCompleted] = useState(completed);
  const [morph, setMorph] = useState<{ fromBytes: number | null } | null>(null);
  const [running, setRunning] = useState(false);

  // Derived-from-props state transition (no effect): the completed flag
  // flipping on while the estimate is visible arms the morph.
  if (completed !== wasCompleted) {
    setWasCompleted(completed);
    if (completed && hasEstimate) {
      setMorph({
        fromBytes: job.estimateStatus === 'estimated' ? job.estimatedOutputBytes : null
      });
      setRunning(false);
    } else {
      setMorph(null);
    }
  }

  useEffect(() => {
    if (!morph) return;
    if (prefersReducedMotion()) {
      setMorph(null);
      return;
    }
    // Double rAF: let the two-phase layout commit first, then flip the row
    // tracks so the grid-template-rows transition actually runs.
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setRunning(true));
    });
    const timer = window.setTimeout(() => setMorph(null), MORPH_DURATION_MS + 80);
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
      window.clearTimeout(timer);
    };
  }, [morph]);

  const showEstimate = (!completed || morph !== null) && hasEstimate;
  const showResult = completed;
  if (!showEstimate && !showResult)
    return <FileSizes from={formatSize(job.originalSize, language)} />;

  return (
    <div
      className={`outcome-slot ${morph ? 'is-morphing' : ''} ${running && morph ? 'is-run' : ''}`.trim()}
    >
      {showEstimate && (
        <div
          key="estimate"
          className="outcome-phase outcome-phase-estimate"
          aria-hidden={completed || undefined}
        >
          <EstimatePanel
            job={job}
            disabled={disabled}
            priority={priority}
            language={language}
            t={t}
          />
        </div>
      )}
      {showResult && (
        <div key="result" className="outcome-phase outcome-phase-result">
          <ResultPanel
            job={job}
            language={language}
            t={t}
            morphFromBytes={morph?.fromBytes ?? null}
          />
        </div>
      )}
    </div>
  );
}

/** Counts the displayed byte figure from the last shown estimate to the
 * actual output while the morph runs; renders the target directly otherwise
 * (static mounts, no estimate, reduced motion). */
function useMorphedBytes(target: number | null, from: number | null) {
  const [display, setDisplay] = useState(from ?? target);
  useEffect(() => {
    if (from === null || target === null || from === target || prefersReducedMotion()) {
      setDisplay(target);
      return;
    }
    let frame = 0;
    const start = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - start) / MORPH_DURATION_MS);
      const eased = 1 - Math.pow(1 - progress, 3); // matches --ease-enter's decelerate feel
      setDisplay(Math.round(from + (target - from) * eased));
      if (progress < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, from]);
  return from === null ? target : display;
}

interface Priority {
  kind: NonNullable<ReturnType<typeof estimatePriorityAction>>;
  run: () => void;
}

function SourceFacts({
  job,
  language,
  t
}: {
  job: CompressionJob;
  language: Language;
  t: Translate;
}) {
  if (job.status === 'analyzing')
    return job.error === 'MEDIA_TOOLS_UNAVAILABLE_JOB' ? null : (
      <div className="file-row-note">
        <Spinner /> {t('statusAnalyzing')}
      </div>
    );
  return (
    <FileFacts
      label={t('originalVideoInfo')}
      items={[
        { label: t('videoResolution'), value: dimensions(job.sourceWidth, job.sourceHeight) },
        { label: t('videoFps'), value: `${formatFps(job.sourceFrameRate, language)} FPS` },
        { label: t('duration'), value: formatDuration(job.durationSeconds) },
        { label: t('videoBitrate'), value: formatBitrate(job.sourceBitrate, language) },
        { label: t('codec'), value: formatCodec(job.sourceCodec) }
      ]}
    />
  );
}

/** What the source says about itself is already in the row's left half: here only what changes
 * is shown, and a reader still gets every value. */
function changed(label: string, value: string, source: string, hint?: string): FileFact {
  return { label, value, hint, quiet: value === source || value === '—' };
}

function EstimatePanel({
  job,
  disabled,
  priority,
  language,
  t
}: {
  job: CompressionJob;
  disabled: boolean;
  priority: Priority | null;
  language: Language;
  t: Translate;
}) {
  const output = expectedDimensions(
    job.sourceWidth,
    job.sourceHeight,
    job.encoding.resolutionLimit
  );
  const fps = expectedFrameRate(job.sourceFrameRate, job.encoding.frameRate);
  const current = job.estimateKey === jobConfigurationKey(job.encoding, job.imageEmbedding);
  const estimated =
    job.estimateStatus === 'estimated' && current && job.estimatedOutputBytes !== null;
  const saving = job.estimatedSavingPercent;
  const share = job.estimateProgress
    ? (job.estimateProgress.completed / Math.max(1, job.estimateProgress.total)) * 100
    : null;

  return (
    <section className="file-row-outcome" aria-label={t('expectedVideoInfo')}>
      {/* The heading is for a reader; the eye has the "≈" (070, the tools pass). */}
      <h4 className="sr-only">{t('expectedResult')}</h4>
      <div className="file-row-line" title={estimated ? t('estimateTooltip') : undefined}>
        <FileSizes
          from={formatSize(job.originalSize, language)}
          to={estimated ? `≈ ${formatSize(job.estimatedOutputBytes, language)}` : null}
          percent={estimated ? saving : null}
          percentLabel={
            saving !== null && saving >= 0 ? t('estimatedSaving', { value: saving }) : undefined
          }
          estimate
        />
        <FileFacts
          items={[
            changed(
              t('videoResolution'),
              output ? dimensions(output.width, output.height) : '—',
              dimensions(job.sourceWidth, job.sourceHeight)
            ),
            changed(
              t('videoFps'),
              `${formatFps(fps, language)} FPS`,
              `${formatFps(job.sourceFrameRate, language)} FPS`
            ),
            changed(
              t('duration'),
              formatDuration(expectedOutputDurationSeconds(job)),
              formatDuration(job.durationSeconds)
            ),
            // In CRF mode the bitrate is the encoder's to decide, so there is none to show.
            ...(job.encoding.rateControl === 'bitrate' && job.encoding.videoBitrateKbps
              ? [
                  {
                    label: t('videoBitrate'),
                    value: `${job.encoding.videoBitrateKbps} ${t('bitrateUnit')}`
                  }
                ]
              : []),
            { label: t('qualityMode'), value: qualityMode(job, t), hint: qualityModeHint(job, t) }
          ]}
        />
      </div>
      {estimated ? (
        saving !== null && saving < 0 && <p className="file-row-warning">{t('largerEstimate')}</p>
      ) : (
        <>
          <div className="file-row-note">
            <span>{estimateStatus(job, current, t)}</span>
            {share !== null && (
              <>
                <span className="estimate-bar" aria-hidden="true">
                  <span style={fillRatio(share)} />
                </span>
                <span>{Math.round(share)}%</span>
              </>
            )}
            {priority && (
              <Button
                color="neutral"
                variant="link"
                size="sm"
                disabled={disabled}
                title={t(
                  priority.kind === 'cancel'
                    ? 'cancelPriorityEstimateHint'
                    : 'prioritizeEstimateHint'
                )}
                onClick={priority.run}
              >
                {t(priority.kind === 'cancel' ? 'cancelPriorityEstimate' : 'prioritizeEstimate')}
              </Button>
            )}
          </div>
          {/* Known from the probe, so it is on screen while the estimate is still running —
              which is when people press Compress. */}
          {job.growthRisk && (
            <p className="file-row-warning">
              {t(job.growthRisk === 'codec' ? 'growthRiskCodec' : 'growthRiskBitrate')}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function ResultPanel({
  job,
  language,
  t,
  morphFromBytes = null
}: {
  job: CompressionJob;
  language: Language;
  t: Translate;
  /** Estimate figure to count up from while the estimate → result morph runs. */
  morphFromBytes?: number | null;
}) {
  const displayedSize = useMorphedBytes(job.finalSize, morphFromBytes);
  const saving =
    job.finalSize === null || !job.originalSize
      ? null
      : Math.round((1 - job.finalSize / job.originalSize) * 100);
  const bitrate = formatBitrate(job.finalBitrate, language);
  const codec = formatCodec(job.finalCodec);
  return (
    <section className="file-row-outcome" aria-label={t('finalVideoInfo')}>
      <h4 className="sr-only">{t('readyFile')}</h4>
      <div className="file-row-line" title={`${bitrate} · ${codec}`}>
        {/* A result that came back bigger is reported as such rather than replaced by the
            source: silently restoring the original hid what had happened. */}
        <FileSizes
          from={formatSize(job.originalSize, language)}
          to={formatSize(displayedSize, language)}
          percent={saving}
          percentLabel={
            saving === null
              ? undefined
              : t(saving >= 0 ? 'actualSaving' : 'largerActual', { value: Math.abs(saving) })
          }
        />
        <FileFacts
          items={[
            changed(
              t('videoResolution'),
              dimensions(job.finalWidth, job.finalHeight),
              dimensions(job.sourceWidth, job.sourceHeight)
            ),
            changed(
              t('videoFps'),
              `${formatFps(displayedResultFrameRate(job), language)} FPS`,
              `${formatFps(job.sourceFrameRate, language)} FPS`
            ),
            changed(
              t('duration'),
              formatDuration(job.finalDurationSeconds),
              formatDuration(job.durationSeconds)
            ),
            { label: t('videoBitrate'), value: bitrate, quiet: true },
            { label: t('codec'), value: codec, quiet: true }
          ]}
        />
      </div>
      {job.warningCode === 'TAIL_VIDEO_UNAVAILABLE' && (
        <p className="file-row-warning">{t('tailVideoUnavailable')}</p>
      )}
      <div className="file-row-note">
        {job.outputPath && (
          <span className="file-row-output" title={job.outputPath}>
            <span className="sr-only">{t('outputPath')} </span>
            {job.outputPath.split(/[\\/]/u).pop()}
          </span>
        )}
        <JobTimer job={job} t={t} showRunning={false} />
      </div>
    </section>
  );
}

/**
 * A held final image used to be sparse (at most one stored picture per second),
 * so a file's average FPS was not the rate of the moving video, and agents of
 * that time persisted the misleading average. The card shows the rate of the
 * video for every held image, which is also what a current agent measures.
 */
function displayedResultFrameRate(job: CompressionJob): number | null {
  const embedding = job.imageEmbedding;
  const bodyFrameRate = expectedFrameRate(job.sourceFrameRate, job.encoding.frameRate);
  const finalSeconds = embedding?.finalDurationSeconds;
  if (embedding?.endImage && finalSeconds && bodyFrameRate && isHeldScreen(finalSeconds)) {
    return bodyFrameRate;
  }
  return job.finalFrameRate;
}

/**
 * One order on every row: its own verb with the word, then the rest by their icon — so the
 * same action is always in the same place whatever state the file is in.
 */
function JobActions({
  job,
  disabled,
  compressionRunning,
  action,
  t
}: {
  job: CompressionJob;
  disabled: boolean;
  compressionRunning: boolean;
  action: (url: string, method?: string, body?: unknown) => void;
  t: Translate;
}) {
  const icon = { size: 18, strokeWidth: 1.75, 'aria-hidden': true } as const;
  const open = () => action(`/api/jobs/${job.id}/open`);
  const again = isSettled(COMPRESSION_LIFECYCLE, job.status);
  const completed = job.status === 'completed';
  return (
    <>
      {job.status === 'processing' && (
        <IconButton
          variant="outline"
          label={t(job.paused ? 'jobResume' : 'jobPause')}
          disabled={disabled}
          onClick={() => action(`/api/jobs/${job.id}/pause`, 'POST', { paused: !job.paused })}
        >
          {job.paused ? <Play {...icon} /> : <Pause {...icon} />}
        </IconButton>
      )}
      {(job.status === 'processing' || job.status === 'queued') && (
        <IconButton
          color="error"
          label={t('cancel')}
          disabled={disabled}
          onClick={() => action(`/api/jobs/${job.id}/cancel`)}
        >
          <Ban {...icon} />
        </IconButton>
      )}
      {/* Secondary, not primary: the page's one primary action is the bar's (FR-022). */}
      {job.status === 'ready' && (
        <Button
          color="neutral"
          variant="outline"
          size="sm"
          disabled={disabled || compressionRunning}
          leading={<Play size={16} strokeWidth={1.75} aria-hidden="true" />}
          onClick={() => action('/api/queue/start', 'POST', { ids: [job.id] })}
        >
          {t('compressOne')}
        </Button>
      )}
      {completed && (
        <Button
          color="neutral"
          variant="outline"
          size="sm"
          disabled={disabled}
          leading={<ExternalLink size={16} strokeWidth={1.75} aria-hidden="true" />}
          onClick={open}
        >
          {t('openFile')}
        </Button>
      )}
      {again && !completed && (
        <Button
          color="neutral"
          variant="outline"
          size="sm"
          disabled={disabled || compressionRunning}
          leading={<RefreshCw size={16} strokeWidth={1.75} aria-hidden="true" />}
          onClick={() => action(`/api/jobs/${job.id}/retry`)}
        >
          {t('retry')}
        </Button>
      )}
      {/* Folder and open work before a run too — they point at the source until there is a
          result. While the encode runs the row keeps only pause and cancel. */}
      {(job.status === 'ready' || again) && (
        <IconButton
          label={t('showInFolder')}
          disabled={disabled}
          onClick={() => action(`/api/jobs/${job.id}/reveal`)}
        >
          <FolderOpen {...icon} />
        </IconButton>
      )}
      {(job.status === 'ready' || (again && !completed)) && (
        <IconButton label={t('openFile')} disabled={disabled} onClick={open}>
          <ExternalLink {...icon} />
        </IconButton>
      )}
      {completed && (
        <IconButton
          label={t('repeatCompression')}
          disabled={disabled || compressionRunning}
          onClick={() => action(`/api/jobs/${job.id}/repeat`)}
        >
          <RefreshCw {...icon} />
        </IconButton>
      )}
      {!stoppable(job) &&
        (job.status !== 'analyzing' || job.error === 'MEDIA_TOOLS_UNAVAILABLE_JOB') && (
          <IconButton
            color="error"
            label={t('remove')}
            disabled={disabled}
            onClick={() => action(`/api/jobs/${job.id}`, 'DELETE')}
          >
            <Trash2 {...icon} />
          </IconButton>
        )}
    </>
  );
}

function JobTimer({
  job,
  t,
  showRunning = true,
  live = true
}: {
  job: CompressionJob;
  t: Translate;
  showRunning?: boolean;
  /** False while the local app is unreachable; see the effect below. */
  live?: boolean;
}) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (job.status !== 'processing' || job.startedAt === null) return;
    // D6/FR-036. While the connection is down the interface has no idea whether
    // this job is still running, so a ticking elapsed timer is not a live
    // reading — it is an animation asserting something nobody knows. It stops
    // and resumes from the truth when the connection does.
    if (!live) return;
    const timer = window.setInterval(() => setTick(value => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [job.status, job.startedAt, live]);
  if (job.startedAt === null) return null;
  const state = timerState(job);
  if (!state || (state === 'running' && !showRunning)) return null;
  const keys = {
    running: 'ongoingTimer',
    completed: 'completedTimer',
    failed: 'failedTimer',
    cancelled: 'cancelledTimer'
  } as const;
  return (
    <span className="job-timer">
      {t(keys[state], { time: formatElapsed(elapsedMilliseconds(job) ?? 0) })}
    </span>
  );
}

function estimateStatus(job: CompressionJob, current: boolean, t: Translate) {
  // Said before anything about settings: no setting makes a codec decodable. The estimate
  // finds it first, so the person reads it before pressing Compress; a compression that
  // finds it on its own says the same in the same place.
  if (
    job.estimateErrorCode === 'UNSUPPORTED_CODEC' ||
    (job.status === 'failed' && job.errorCode === 'UNSUPPORTED_CODEC')
  ) {
    return job.sourceCodec
      ? t('codecUnsupported', { codec: formatCodec(job.sourceCodec) })
      : t('codecUnsupportedUnnamed');
  }
  if (!current && job.estimateKey) return t('staleEstimate');
  if (job.estimateStatus === 'estimating') return t('estimatingResult');
  if (job.estimateStatus === 'cancelled') return t('estimatePaused');
  if (job.estimateStatus === 'unavailable') return t('estimateUnavailable');
  return t('waitingEstimate');
}

/**
 * The short label for the control column, and the long one for its hint.
 *
 * The cell is one grid column wide, so the full sentence ("Фіксуєш розмір
 * (бітрейт) — якість підлаштовується · 2500 kbps") could only be shown
 * truncated. The value now says what was chosen; the explanation waits under
 * the pointer.
 */
function qualityMode(job: CompressionJob, t: Translate) {
  if (job.encoding.rateControl === 'bitrate' && job.encoding.videoBitrateKbps) {
    return t('qualityModeFixed');
  }
  return job.encoding.mode === 'optimal' ? t('qualityModeOptimal') : `CRF ${job.encoding.crf}`;
}

function qualityModeHint(job: CompressionJob, t: Translate) {
  if (job.encoding.rateControl === 'bitrate' && job.encoding.videoBitrateKbps) {
    return `${t('targetBitrate')} · ${job.encoding.videoBitrateKbps} ${t('bitrateUnit')}`;
  }
  return `${t('constantQuality')} · CRF ${job.encoding.crf}`;
}

function dimensions(width: number | null | undefined, height: number | null | undefined) {
  return width && height ? `${width}×${height}` : '—';
}

/** Mirrors the agent's outputDurationSeconds calculation so the duration shown
 * while encoding is the duration that FFmpeg is actually asked to produce. */
function expectedOutputDurationSeconds(job: CompressionJob): number | null {
  if (job.durationSeconds === null) return null;
  const embedding = job.imageEmbedding;
  if (!embedding) return job.durationSeconds;
  const source = embedding.replaceExisting
    ? Math.max(
        0,
        job.durationSeconds - embedding.sourceTrimStartSeconds - embedding.sourceTrimEndSeconds
      )
    : job.durationSeconds;
  const fps = expectedFrameRate(job.sourceFrameRate, job.encoding.frameRate) ?? 30;
  const start = embedding.startImage ? 1 / fps : 0;
  return source + start + estimatedFinalImageDurationSeconds(embedding);
}
