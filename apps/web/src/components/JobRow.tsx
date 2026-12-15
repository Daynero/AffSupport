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
  type CompressionJob
} from '@video-compressor/shared';
import { estimatePriorityAction } from '../estimate-priority';
import { prefersReducedMotion } from '../lib/navigation';
import {
  compactPath,
  formatBitrate,
  formatCodec,
  formatDuration,
  formatElapsed,
  formatFps,
  formatSize
} from '../format';
import type { Language, Translate } from '../i18n';
import { elapsedMilliseconds, stoppable, timerState } from '../queue-ui';
import { StatusBadge } from './StatusBadge';
import { Button, Checkbox, IconButton, Progress, Spinner, fillRatio } from './ui/index';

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
  const running = job.status === 'processing' || job.status === 'queued';
  const analysisBlocked = job.status === 'analyzing' && job.error === 'MEDIA_TOOLS_UNAVAILABLE_JOB';
  return (
    <article
      className={`job-row compressor-job ${selected ? 'is-selected' : ''} ${
        job.status === 'processing' ? 'is-processing' : ''
      } ${fresh ? 'is-fresh' : ''}`.trim()}
      data-state={job.status}
      /* The whole card toggles its checkbox — except where a real control
         lives, so buttons, links and the box itself keep their own click. */
      onClick={event => {
        if (job.status === 'analyzing') return;
        const target = event.target as HTMLElement;
        if (
          target.closest(
            'button, a, input, label, [role="button"], [role="checkbox"], .ui-checkbox, details, summary'
          )
        )
          return;
        onSelected(!selected, (event.nativeEvent as MouseEvent).shiftKey === true);
      }}
    >
      <div className="job-main">
        <div className="job-header">
          <Checkbox
            checked={selected}
            disabled={job.status === 'analyzing'}
            aria-label={t('fileSelection', { name: job.fileName })}
            /* Selection happens on change, not on click: Shift+Space — the
               keyboard way to extend a selection — goes through the same path
               as a shift-click, and the inventory's checkbox hands over the
               modifier whichever one caused it. */
            onChange={(checked, { shiftKey }) => onSelected(checked, shiftKey)}
          />
          <div className="job-title-block">
            <div className="job-title-line">
              <h3 title={job.fileName}>{job.fileName}</h3>
              <StatusBadge status={analysisBlocked ? 'failed' : job.status} t={t} />
              <JobTimer job={job} t={t} showRunning={false} live={connected} />
            </div>
            {/* The source in one line under its name (070, the tools pass): six labelled cells
                in a grid read as a form; the values say what they are. */}
            <OriginalPanel job={job} language={language} t={t} />
          </div>
        </div>
      </div>

      <div className="job-side">
        {running ? (
          <div className="job-progress-panel">
            <strong className="job-progress-title">
              {t(job.paused ? 'jobPaused' : 'jobCompressingNow')}
            </strong>
            <div className="job-progress-line">
              <Progress
                value={job.status === 'queued' ? 0 : (job.progress ?? undefined)}
                label={t('compressionProgress', { name: job.fileName })}
                /* The flowing animation says "work is happening right now". With
                   no connection that claim cannot be checked, so the bar holds its
                   last known value instead of continuing to flow. */
                flowing={job.status === 'processing' && connected}
              />
              <strong className="job-progress-value">
                {job.status === 'queued' ? '0%' : `${Math.round(job.progress ?? 0)}%`}
              </strong>
            </div>
            <div className="job-progress-meta">
              <span className="job-progress-sizes">
                {formatSize(job.originalSize, language)}
                {job.estimatedOutputBytes ? (
                  <>
                    {' → ~'}
                    {formatSize(job.estimatedOutputBytes, language)}
                  </>
                ) : null}
              </span>
              <JobTimer job={job} t={t} live={connected} />
              <JobActions
                job={job}
                disabled={disabled}
                compressionRunning={compressionRunning}
                action={action}
                t={t}
              />
            </div>
          </div>
        ) : (
          <>
            <OutcomePanel job={job} language={language} t={t} />
            <JobActions
              job={job}
              disabled={disabled}
              compressionRunning={compressionRunning}
              action={action}
              t={t}
            />
          </>
        )}
      </div>

      {/* Errors expand softly (fade-rise inside an animated row track), so
          failed/cancelled jobs never jump the layout. */}
    </article>
  );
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
  language,
  t
}: {
  job: CompressionJob;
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
  if (!showEstimate && !showResult) return null;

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
          <EstimatePanel job={job} language={language} t={t} />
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

function OriginalPanel({
  job,
  language,
  t
}: {
  job: CompressionJob;
  language: Language;
  t: Translate;
}) {
  return (
    <section className="media-panel original-panel" aria-label={t('originalVideoInfo')}>
      {job.status === 'analyzing' && job.error === 'MEDIA_TOOLS_UNAVAILABLE_JOB' ? (
        <div className="panel-loading ui-color-error">{t('errorToolUnavailable')}</div>
      ) : job.status === 'analyzing' ? (
        <div className="panel-loading">
          <Spinner /> {t('statusAnalyzing')}
        </div>
      ) : (
        <MediaGrid
          items={[
            [t('fileSize'), formatSize(job.originalSize, language)],
            [t('videoResolution'), dimensions(job.sourceWidth, job.sourceHeight)],
            [t('videoFps'), `${formatFps(job.sourceFrameRate, language)} FPS`],
            [t('videoBitrate'), formatBitrate(job.sourceBitrate, language)],
            [t('duration'), formatDuration(job.durationSeconds)],
            [t('codec'), formatCodec(job.sourceCodec)]
          ]}
        />
      )}
    </section>
  );
}

function EstimatePanel({
  job,
  language,
  t
}: {
  job: CompressionJob;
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
  const status = estimateStatus(job, current, t);

  return (
    <section
      className={`media-panel estimate-panel ${
        // Amber only for the one thing a person can act on: the result would
        // be larger than the source. A codec that merely *might* grow is not
        // worth colouring a whole panel over.
        saving !== null && saving < 0 ? 'has-warning' : ''
      }`}
      aria-label={t('expectedVideoInfo')}
    >
      {/* Shown from the probe, so it is on screen while the estimate is still
          running — which is when people press Compress. */}
      {job.growthRisk && !estimated ? (
        <p className="estimate-growth-warning">
          {t(job.growthRisk === 'codec' ? 'growthRiskCodec' : 'growthRiskBitrate')}
        </p>
      ) : null}
      {/* The heading is for a reader; the eye has the "≈" and the tag (070, the tools pass). */}
      <h4 className="sr-only">{t('expectedResult')}</h4>
      {estimated ? (
        <>
          <div className="estimate-size">
            <strong>≈ {formatSize(job.estimatedOutputBytes, language)}</strong>
            {saving !== null && saving >= 0 && (
              <span>{t('estimatedSaving', { value: saving })}</span>
            )}
            {/* The badge carries the explanation itself — no separate question
                mark beside it. */}
            <span className="estimate-tag" title={t('estimateTooltip')}>
              {t('estimateLabel')}
            </span>
          </div>
          {saving !== null && saving < 0 && (
            <p className="inline-warning ui-color-warning">{t('largerEstimate')}</p>
          )}
        </>
      ) : (
        <div className="estimate-state">
          <span className="estimate-tag" title={t('estimateTooltip')}>
            {t('estimateLabel')}
          </span>
          <span>{status}</span>
          {job.estimateProgress && (
            <>
              {/* A small, plain bar instead of the shimmering placeholder: it
                  says how far the sampling has got, which the shimmer never
                  did. */}
              <span className="estimate-bar" aria-hidden="true">
                <span
                  style={fillRatio(
                    (job.estimateProgress.completed / Math.max(1, job.estimateProgress.total)) * 100
                  )}
                />
              </span>
              <small>
                {Math.round(
                  (job.estimateProgress.completed / Math.max(1, job.estimateProgress.total)) * 100
                )}
                %
              </small>
            </>
          )}
        </div>
      )}
      {/* Same five metrics, in the same order, as the finished panel — so the
          estimate and the result read as one before/after pair. */}
      <MediaGrid
        items={[
          [t('videoResolution'), output ? dimensions(output.width, output.height) : '—'],
          [t('videoFps'), `${formatFps(fps, language)} FPS`],
          // In CRF mode the bitrate is the encoder's to decide, so the column
          // is dropped rather than shown as a dash.
          ...(job.encoding.rateControl === 'bitrate' && job.encoding.videoBitrateKbps
            ? [
                [t('videoBitrate'), `${job.encoding.videoBitrateKbps} ${t('bitrateUnit')}`] as [
                  string,
                  string
                ]
              ]
            : []),
          [t('duration'), formatDuration(expectedOutputDurationSeconds(job))],
          [t('qualityMode'), qualityMode(job, t), qualityModeHint(job, t)]
        ]}
      />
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
  const finalFrameRate = displayedResultFrameRate(job);
  const displayedSize = useMorphedBytes(job.finalSize, morphFromBytes);
  const saving =
    job.finalSize === null || !job.originalSize
      ? null
      : Math.round((1 - job.finalSize / job.originalSize) * 100);
  return (
    <section className="media-panel result-panel" aria-label={t('finalVideoInfo')}>
      <h4 className="sr-only">{t('readyFile')}</h4>
      <div className="result-size">
        <strong>{formatSize(displayedSize, language)}</strong>
        {/* A result that came back bigger is reported as such rather than
            replaced by the source: the never-larger ceiling was removed in
            e32f988 because silently restoring the original hid what had
            happened. `keptOriginalReason` has had no writer since. */}
        {saving !== null && saving >= 0 && <span>{t('actualSaving', { value: saving })}</span>}
        {saving !== null && saving < 0 && (
          <span className="warning-text ui-color-warning">
            {t('largerActual', { value: Math.abs(saving) })}
          </span>
        )}
        {job.warningCode === 'TAIL_VIDEO_UNAVAILABLE' && (
          <span className="warning-text ui-color-warning">{t('tailVideoUnavailable')}</span>
        )}
      </div>
      <MediaGrid
        items={[
          // Duration sits where the estimate keeps it, so the two panels line
          // up column for column.
          [t('videoResolution'), dimensions(job.finalWidth, job.finalHeight)],
          [t('videoFps'), `${formatFps(finalFrameRate, language)} FPS`],
          [t('duration'), formatDuration(job.finalDurationSeconds)],
          [t('videoBitrate'), formatBitrate(job.finalBitrate, language)],
          [t('codec'), formatCodec(job.finalCodec)]
        ]}
      />
      <div className="output-path" title={job.outputPath}>
        <span>{t('outputPath')}</span>
        <strong>{compactPath(job.outputPath)}</strong>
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

function MediaGrid({
  items
}: {
  items: (readonly [string, string] | readonly [string, string, string])[];
}) {
  return (
    <dl className="media-grid">
      {/* Values in a line; each label stays in the list for a reader and names the value
          under the pointer (070, the tools pass). */}
      {items.map(([label, value, hint]) => (
        <div key={label} title={hint ?? label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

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
  const priority = estimatePriorityAction(job, compressionRunning);
  const settled =
    job.status !== 'analyzing' && job.status !== 'processing' && job.status !== 'queued';
  // One order on every card: the row's own verb first, then folder, open, delete — so the
  // same action is always in the same place whatever state the file is in. Only the verb
  // carries a word (070, the tools pass): four full-width buttons stacked down the card
  // were its tallest part, and the three that are always the same are known by their icon.
  return (
    <div className="job-actions" aria-label={t('fileActions', { name: job.fileName })}>
      {job.status === 'processing' && (
        <>
          <IconButton
            variant="outline"
            label={t(job.paused ? 'jobResume' : 'jobPause')}
            disabled={disabled}
            onClick={() => action(`/api/jobs/${job.id}/pause`, 'POST', { paused: !job.paused })}
          >
            {job.paused ? (
              <Play size={16} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Pause size={16} strokeWidth={1.75} aria-hidden="true" />
            )}
          </IconButton>
          <IconButton
            color="error"
            label={t('cancel')}
            disabled={disabled}
            onClick={() => action(`/api/jobs/${job.id}/cancel`)}
          >
            <Ban size={16} strokeWidth={1.75} aria-hidden="true" />
          </IconButton>
        </>
      )}
      {/* Secondary, not primary: the surface here is the page, and its one
          primary action is the toolbar's — a queue of forty rows each raising
          its own filled button leaves nothing leading anywhere (FR-022). */}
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
      {job.status === 'completed' && (
        <Button
          color="neutral"
          variant="outline"
          size="sm"
          disabled={disabled || compressionRunning}
          leading={<RefreshCw size={16} strokeWidth={1.75} aria-hidden="true" />}
          onClick={() => action(`/api/jobs/${job.id}/repeat`)}
        >
          {t('repeatCompression')}
        </Button>
      )}
      {isSettled(COMPRESSION_LIFECYCLE, job.status) && job.status !== 'completed' && (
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
      {priority && (
        <Button
          color="neutral"
          variant="ghost"
          size="sm"
          disabled={disabled}
          title={t(priority === 'cancel' ? 'cancelPriorityEstimateHint' : 'prioritizeEstimateHint')}
          onClick={() =>
            action(
              `/api/jobs/${job.id}/estimate-priority`,
              priority === 'cancel' ? 'DELETE' : 'POST'
            )
          }
        >
          {t(priority === 'cancel' ? 'cancelPriorityEstimate' : 'prioritizeEstimate')}
        </Button>
      )}
      {/* Folder and open work before a run too — they point at the source
          until there is a result. While the encode runs the row keeps only
          pause and cancel, so nothing competes with them. */}
      {settled && (
        <>
          <IconButton
            label={t('showInFolder')}
            disabled={disabled}
            onClick={() => action(`/api/jobs/${job.id}/reveal`)}
          >
            <FolderOpen size={18} strokeWidth={1.75} aria-hidden="true" />
          </IconButton>
          <IconButton
            label={t('openFile')}
            disabled={disabled}
            onClick={() => action(`/api/jobs/${job.id}/open`)}
          >
            <ExternalLink size={18} strokeWidth={1.75} aria-hidden="true" />
          </IconButton>
        </>
      )}
      {!stoppable(job) &&
        (job.status !== 'analyzing' || job.error === 'MEDIA_TOOLS_UNAVAILABLE_JOB') && (
          <IconButton
            color="error"
            label={t('remove')}
            disabled={disabled}
            onClick={() => action(`/api/jobs/${job.id}`, 'DELETE')}
          >
            <Trash2 size={18} strokeWidth={1.75} aria-hidden="true" />
          </IconButton>
        )}
    </div>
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
