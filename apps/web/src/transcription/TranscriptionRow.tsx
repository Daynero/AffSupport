import { useMemo, memo, useEffect, useRef, useState } from 'react';
import {
  Ban,
  Copy,
  Eye,
  FolderOpen,
  Globe,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Trash2
} from 'lucide-react';
import {
  TRANSCRIPTION_LANGUAGE_CODES,
  TRANSCRIPTION_LIFECYCLE,
  confusableLanguages,
  isSettled,
  type TranscriptionJob,
  type TranscriptionQualityMode
} from '@video-compressor/shared';
import { FileFailure, FileRow, FileRun } from '../components/FileRow';
import { StatusBadge } from '../components/StatusBadge';
import { Button, IconButton } from '../components/ui/index';
import { formatDuration } from '../format';
import type { Language, Translate } from '../i18n';
import type { TranscriptExportContent, TranscriptExportFormat } from './export';
import { ExportMenu } from './ExportMenu';
import { LanguageCombobox } from './LanguageCombobox';
import { LanguageDoubt } from './LanguageDoubt';
import { isRtlLanguage } from './language';
import { describeError } from './errors';

/**
 * What a row can ask the page to do. One object, stable for the page's lifetime, keyed by
 * job id — so the row can be memoised and a progress tick on one file leaves the other
 * hundred rows untouched.
 */
export interface TranscriptionRowActions {
  select: (id: string, index: number, checked: boolean, shiftKey: boolean) => void;
  start: (id: string) => void;
  /** Runs one file again on a named quality, leaving the setting alone. */
  startWith: (id: string, quality: TranscriptionQualityMode) => void;
  cancel: (id: string) => void;
  pause: (id: string, paused: boolean) => void;
  retry: (id: string) => void;
  remove: (id: string) => void;
  reveal: (id: string) => void;
  /** Names the spoken language by hand; `auto` hands the question back to the machine. */
  setLanguage: (id: string, language: string) => void;
  view: (id: string, trigger: HTMLElement | null) => void;
  copy: (id: string) => Promise<boolean>;
  export: (id: string, format: TranscriptExportFormat, content: TranscriptExportContent) => void;
}

/**
 * Below this many characters per audible second a fast transcript is called short. Normal
 * speech lands around twelve to fifteen; a music bed the turbo model gave up on lands near
 * zero for the part it missed, and a file that is half silence still clears the bar.
 */
const SHORT_TRANSCRIPT_CHARS_PER_SECOND = 5;

export const TranscriptionRow = memo(function TranscriptionRow({
  job,
  index,
  language,
  connected,
  selected,
  actions,
  t
}: {
  job: TranscriptionJob;
  index: number;
  language: Language;
  connected: boolean;
  selected: boolean;
  actions: TranscriptionRowActions;
  t: Translate;
}) {
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (copyTimer.current && clearTimeout(copyTimer.current)), []);

  const done = job.status === 'completed';
  const running = job.status === 'processing';
  const active = running || job.status === 'queued';
  const settledNotDone = isSettled(TRANSCRIPTION_LIFECYCLE, job.status) && !done;

  const copy = async () => {
    if (await actions.copy(job.id)) {
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1800);
    }
  };

  // A fast run that produced far less text than its recording could hold has probably
  // missed speech under music; the full model is the answer, and it is one click away.
  const suspiciouslyShort =
    done &&
    (job.characters ?? 0) > 0 &&
    job.quality === 'fast' &&
    (job.audibleSeconds ?? 0) > 10 &&
    (job.characters ?? 0) < SHORT_TRANSCRIPT_CHARS_PER_SECOND * (job.audibleSeconds ?? 0);

  // Finished, and nothing in it: whisper heard no speech. Said plainly, with the full
  // model one click away — a green "done" beside "0 characters" read as success.
  const silent = done && (job.characters ?? 0) === 0;

  const meta: string[] = [];
  if (job.durationSeconds) meta.push(formatDuration(job.durationSeconds));
  // The character count lives in the viewer's header; here it pushed the line onto two
  // rows on a laptop, with a lone separator starting the second.
  if (done && job.quality) {
    meta.push(
      job.quality === 'fast' ? t('transcriptionQualityFast') : t('transcriptionQualityAccurate')
    );
  }

  const failed = job.status === 'failed' || job.status === 'interrupted';
  const icon = { size: 18, strokeWidth: 1.75, 'aria-hidden': true } as const;
  const small = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const;

  const removeAction = (
    <IconButton
      color="error"
      label={t('transcriptionRemove')}
      disabled={!connected}
      onClick={() => actions.remove(job.id)}
    >
      <Trash2 {...icon} />
    </IconButton>
  );
  const accurateRetry = job.quality === 'fast' && (
    <Button
      color="neutral"
      variant="ghost"
      size="sm"
      disabled={!connected}
      leading={<RefreshCw {...small} />}
      onClick={() => actions.startWith(job.id, 'accurate')}
    >
      {t('transcriptionRetryAccurate')}
    </Button>
  );

  const phase =
    job.phase === 'extract'
      ? t('transcriptionPhaseExtract')
      : job.phase === 'recover'
        ? t('transcriptionPhaseRecover')
        : job.phase === 'save'
          ? t('transcriptionPhaseSave')
          : null;
  const runNote =
    job.status === 'queued'
      ? t('statusQueued')
      : job.paused
        ? t('jobPaused')
        : (phase ?? t('transcriptionProcessing'));

  return (
    <FileRow
      tone={failed ? 'fail' : active ? 'run' : done ? 'done' : 'idle'}
      name={job.fileName}
      badge={
        running && job.paused ? (
          <span className="status-badge status-processing is-paused">
            <Pause size={11} strokeWidth={2.2} aria-hidden="true" />
            {t('jobPaused')}
          </span>
        ) : (
          <StatusBadge status={job.status} t={t} context="transcription" />
        )
      }
      meta={
        // The language list and the doubt panel are portalled, but their presses still bubble
        // through React to the row, and would pick the file.
        <div className="file-row-note" onClick={event => event.stopPropagation()}>
          <RowLanguage
            job={job}
            language={language}
            connected={connected}
            actions={actions}
            t={t}
          />
          {meta.map((entry, position) => (
            <span key={position}>{entry}</span>
          ))}
        </div>
      }
      selected={selected}
      onSelected={
        job.status === 'analyzing'
          ? null
          : (checked, shiftKey) => actions.select(job.id, index, checked, shiftKey)
      }
      selectLabel={t('fileSelection', { name: job.fileName })}
      actionsLabel={t('fileActions', { name: job.fileName })}
      middle={
        active ? (
          <FileRun
            label={job.fileName}
            value={job.status === 'queued' ? 0 : (job.progress ?? undefined)}
            flowing={running && connected && !job.paused}
            note={<span>{runNote}</span>}
          />
        ) : done ? (
          <div className="file-row-outcome">
            {job.preview && (
              /* The press hands the viewer this element, which takes the focus back when the
                 viewer closes. */
              <Button
                color="neutral"
                variant="ghost"
                block
                className="transcription-row-snippet"
                title={t('transcriptionView')}
                aria-label={t('transcriptionOpenTranscript', { file: job.fileName })}
                onClick={event => actions.view(job.id, event.currentTarget)}
              >
                <span
                  dir={isRtlLanguage(job.detectedLanguage ?? job.requestedLanguage) ? 'rtl' : 'ltr'}
                >
                  {job.preview}
                </span>
              </Button>
            )}
            {(silent || suspiciouslyShort) && (
              <div className="transcription-row-hint" role="note">
                <span>{t(silent ? 'transcriptionNoSpeech' : 'transcriptionShortHint')}</span>
                {accurateRetry}
              </div>
            )}
          </div>
        ) : settledNotDone && job.error ? (
          <div role="alert">
            <FileFailure>{describeError(job.error, t)}</FileFailure>
          </div>
        ) : null
      }
      actions={
        done ? (
          <>
            <Button
              color="neutral"
              variant="outline"
              size="sm"
              disabled={silent}
              leading={<Copy {...small} />}
              onClick={() => void copy()}
            >
              {copied ? t('transcriptionCopied') : t('transcriptionCopy')}
            </Button>
            <IconButton
              label={t('transcriptionView')}
              onClick={event => actions.view(job.id, event.currentTarget)}
            >
              <Eye {...icon} />
            </IconButton>
            <ExportMenu
              compact
              hasTimings={job.timed !== false}
              disabled={silent}
              onExport={(format, content) => actions.export(job.id, format, content)}
              t={t}
            />
            <IconButton
              label={t('transcriptionRepeat')}
              disabled={!connected}
              // The same run again: its own quality, not whatever the panel says now.
              onClick={() =>
                job.quality ? actions.startWith(job.id, job.quality) : actions.start(job.id)
              }
            >
              <RefreshCw {...icon} />
            </IconButton>
            {job.sourceKind === 'local' && (
              <IconButton
                label={t('showInFolder')}
                disabled={!connected}
                onClick={() => actions.reveal(job.id)}
              >
                <FolderOpen {...icon} />
              </IconButton>
            )}
            {removeAction}
          </>
        ) : job.status === 'ready' ? (
          <>
            <Button
              color="neutral"
              variant="outline"
              size="sm"
              disabled={!connected}
              leading={<Play {...small} />}
              onClick={() => actions.start(job.id)}
            >
              {t('transcriptionStart')}
            </Button>
            {removeAction}
          </>
        ) : active ? (
          <>
            {running && (
              <IconButton
                label={t(job.paused ? 'jobResume' : 'jobPause')}
                disabled={!connected}
                onClick={() => actions.pause(job.id, !job.paused)}
              >
                {job.paused ? <Play {...icon} /> : <Pause {...icon} />}
              </IconButton>
            )}
            <IconButton
              color="error"
              label={t('batchStop')}
              disabled={!connected}
              onClick={() => actions.cancel(job.id)}
            >
              <Ban {...icon} />
            </IconButton>
          </>
        ) : settledNotDone ? (
          <>
            <Button
              color="neutral"
              variant="outline"
              size="sm"
              disabled={!connected}
              leading={<RotateCcw {...small} />}
              onClick={() => actions.retry(job.id)}
            >
              {t('transcriptionRetry')}
            </Button>
            {removeAction}
          </>
        ) : null
      }
    />
  );
});

/**
 * What language this file is in — and the one control that can fix it.
 *
 * The guess arrives in three stages: a few seconds after the file is added the probe names
 * a language, the run replaces it with its own if it reached one first, and a person can
 * overrule both. Whisper's detector is genuinely unsure inside a few language families —
 * Uzbek comes back as Azerbaijani, Turkish or Pashto — so a guess it is not confident
 * about says so, and the picker opens with those neighbours already at the top.
 */
function RowLanguage({
  job,
  language,
  connected,
  actions,
  t
}: {
  job: TranscriptionJob;
  language: Language;
  connected: boolean;
  actions: TranscriptionRowActions;
  t: Translate;
}) {
  const detected = job.detectedLanguage;
  const neighbours = useMemo(() => confusableLanguages(detected), [detected]);
  // Only a machine's guess is ever called uncertain: a low posterior, or a language whose
  // whole family the detector mixes up. A person's own answer is never second-guessed.
  const uncertain =
    detected !== null &&
    job.languageSource !== 'manual' &&
    ((job.languageConfidence !== undefined && job.languageConfidence < 0.85) ||
      neighbours.length > 0);

  if (job.languageProbing && !detected) {
    return (
      <span className="transcription-row-language is-probing">
        <span className="soty-spinner" aria-hidden="true" />
        {t('transcriptionLanguageProbing')}
      </span>
    );
  }

  const editable = connected && job.status !== 'processing' && job.status !== 'queued';
  const picker = (
    <LanguageCombobox
      portal
      compact
      value={detected ?? 'auto'}
      codes={TRANSCRIPTION_LANGUAGE_CODES}
      pinned={neighbours}
      language={language}
      label={t('transcriptionSpokenLanguageOf', { file: job.fileName })}
      autoLabel={detected ? t('transcriptionLanguageAuto') : t('transcriptionLanguageUnknown')}
      emptyLabel={t('transcriptionLanguageNoMatch')}
      // Mid-run the answer belongs to the run: changing it here would label a file with a
      // language nothing listened for.
      disabled={!editable}
      onChange={code => actions.setLanguage(job.id, code)}
    />
  );
  return (
    <span
      className={`transcription-row-language${uncertain ? ' is-uncertain' : ''}`}
      title={job.languageSource === 'manual' ? t('transcriptionLanguageManual') : undefined}
    >
      {/* Doubt gets a shape, not just a colour: a question mark where the globe would be,
          and it wraps the picker so the mark before the name and the per cent after it both
          open what the detector actually heard. */}
      {uncertain ? (
        <LanguageDoubt
          job={job}
          language={language}
          disabled={!editable}
          onChoose={code => actions.setLanguage(job.id, code)}
          t={t}
        >
          {picker}
        </LanguageDoubt>
      ) : (
        <>
          <Globe size={14} strokeWidth={1.75} aria-hidden="true" />
          {picker}
        </>
      )}
    </span>
  );
}
