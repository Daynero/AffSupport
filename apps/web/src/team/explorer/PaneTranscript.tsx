import { AudioLines, Clock } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { WorkStrip } from '../../translation/TranslationProgress';
import { VideoTextActions } from '../library/VideoTextActions';
import type { MaterialCompanions } from '../materials/actions';
import { PaneFold } from './PaneFold';
import type { AgentQueueFileState } from './useAgentQueue';

/**
 * A video's text, in the card of the video (024, 063): its line says whether there is one or how
 * far the making of it is, and what can be done with it — read, copy, translate, make — is under
 * the line. The one surface that shows the original transcript directly.
 */
export function PaneTranscript({
  teamId,
  video,
  companions,
  transcription,
  textRefresh = 0,
  onTranscribe
}: {
  teamId: string;
  video: { id: string; name: string };
  companions: MaterialCompanions | undefined;
  /** This video's place in the transcription queue; while it has one, there is no second start. */
  transcription?: AgentQueueFileState | null;
  /** Grows when the queue finishes this video, so its text is read again. */
  textRefresh?: number;
  /** `fresh` is a re-transcribe (012, T007): never reuse an identical transcript. */
  onTranscribe?: (options?: { fresh?: boolean }) => void;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  const text = companions?.transcript;
  // Nothing to read and nobody who may make it: no line about it either.
  if (companions && !text && !onTranscribe && !transcription) return null;
  const summary =
    transcription?.state === 'running'
      ? `${t('teamTranscriptInProgress')} · ${Math.round(transcription.progress ?? 0)}%`
      : transcription?.state === 'queued'
        ? t('teamTranscriptQueued', { position: transcription.position })
        : text
          ? t(text.ready ? 'materialCompanionText' : 'materialCompanionTextPending')
          : null;
  return (
    <PaneFold
      icon={<AudioLines size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      title={t('teamTranscriptSection')}
      summary={summary}
    >
      {transcription?.state === 'running' ? (
        <div className="team-explorer-pane-transcribing">
          <WorkStrip
            compact
            icon={<AudioLines size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            label={t('teamTranscriptInProgress')}
            percent={transcription.progress}
          />
        </div>
      ) : transcription?.state === 'queued' ? (
        // Waiting its turn: said where the button was, with no bar, because nothing moves yet.
        <div className="team-explorer-pane-transcribing">
          <div className="translation-progress is-compact" role="status">
            <div className="translation-progress-head">
              <Clock size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              <span className="translation-progress-text">
                {t('teamTranscriptQueued', { position: transcription.position })}
              </span>
            </div>
          </div>
        </div>
      ) : (
        <VideoTextActions
          teamId={teamId}
          videoId={video.id}
          videoName={video.name}
          reloadKey={textRefresh}
          onTranscribe={onTranscribe ? () => onTranscribe() : undefined}
          onRetranscribe={onTranscribe ? () => onTranscribe({ fresh: true }) : undefined}
          onCopied={variant =>
            push({ tone: 'success', text: t('textTranslationCopied', { variant }) })
          }
          compact
        />
      )}
    </PaneFold>
  );
}
