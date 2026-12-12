import { useEffect, useMemo, useRef, useState } from 'react';
import { recordOriginalResultDelivery } from './original-result-analytics';
import {
  splitTranscriptLines,
  type LibraryVideoTextVariant,
  type LibraryVideoTextVariants
} from '@video-compressor/shared';
import { teamApi } from '../../api/team';
import { Modal } from '../../components/Modal';
import { Alert, Button } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { useOptionalToasts } from '../../components/toast';
import { translationClient, type TranslationClient } from '../../translation/api';
import { allowanceFigures, formatMinutes } from '../../translation/format';
import { TranslateLauncher } from '../../translation/TranslateLauncher';
import { TranslationProgress } from '../../translation/TranslationProgress';
import {
  CopyVariantButton,
  DeleteTranslationButton,
  TextVariantReader,
  TextVariantTabs,
  variantName
} from '../../translation/TextVariantViews';
import { useTextVariants, type TextVariant } from '../../translation/useTextVariants';
import { MediaActionIcon } from './mediaActionIcons';
import { Eye, RotateCcw } from 'lucide-react';
import { ICON_STROKE } from '../../components/icons';

export interface VideoTextActionsClient {
  listVideoTextVariants(teamId: string, videoId: string): Promise<LibraryVideoTextVariants>;
}

const defaultClient: VideoTextActionsClient = teamApi;

const INGEST_POLL_MS = 3000;
const INGEST_POLLS = 40;

function currentText(variant: LibraryVideoTextVariant | undefined): string | null {
  return variant?.ingestState === 'full' && !variant.truncated && variant.text
    ? variant.text
    : null;
}

/**
 * The text of one space video, where the video is (012, 024, 063): view, copy, translate and
 * redo, and every translation of it beside the original.
 */
export function VideoTextActions({
  teamId,
  videoId,
  videoName,
  client = defaultClient,
  translations = translationClient,
  onTranscribe,
  onRetranscribe,
  onCopied,
  compact = false,
  reloadKey = 0
}: {
  teamId: string;
  videoId: string;
  /** Shown as the viewer's title, so a person knows which video's text is open. */
  videoName?: string;
  client?: VideoTextActionsClient;
  translations?: TranslationClient;
  /** Absent where the space cannot process (read-only storage): the text stays readable. */
  onTranscribe?: () => void;
  /** Re-run the transcription when text already exists (shown beside View/Copy). */
  onRetranscribe?: () => void;
  /** Notified after a successful copy, with the name of the text copied. */
  onCopied?: (variant: string) => void;
  /**
   * Under a heading that already says "transcript", in a narrow pane: the
   * buttons drop the word "text" and fit one line (024, round 8).
   */
  compact?: boolean;
  /**
   * Grows when the queue has just made this video's transcript: the text is read again, without
   * the loading line in between, until it is there.
   */
  reloadKey?: number;
}) {
  const { t, language } = useI18n();
  const toasts = useOptionalToasts();
  const push = (input: { tone: 'success' | 'error'; text: string }) => toasts?.push(input);
  const [payload, setPayload] = useState<LibraryVideoTextVariants | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const visibleAttempts = useRef(new Set<string>());
  /** A translation started here opens by itself when it is ready (US1). */
  const [awaiting, setAwaiting] = useState<string | null>(null);

  /** Which video the loaded text is of: a refresh of the same one keeps what is shown. */
  const loadedFor = useRef<string | null>(null);
  /**
   * A transcript is saved before its words are: the file lands, then the server reads it into
   * the index (`ingestState: 'pending'`). In between this view had no text and offered
   * «Transcribe» again (owner, 2026-12-05). It says the text is coming and reads again.
   */
  const [poll, setPoll] = useState(0);
  useEffect(() => {
    let active = true;
    const sameVideo = loadedFor.current === `${teamId}:${videoId}`;
    if (!sameVideo) setLoading(true);
    void client
      .listVideoTextVariants(teamId, videoId)
      .then(value => {
        if (!active) return;
        loadedFor.current = `${teamId}:${videoId}`;
        setPayload({
          ...value,
          variants: value.variants.filter(variant => variant.kind === 'original')
        });
      })
      .catch(() => {
        // A failed re-read keeps the text already on screen; a first read has nothing to keep.
        if (active && !sameVideo) setPayload(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client, teamId, videoId, reloadKey, poll]);

  const selected = payload?.variants.find(variant => currentText(variant) !== null);
  const text = currentText(selected);
  /*
   * Or the queue has just made it (`reloadKey`): on Soty storage the run reads as finished a moment
   * before its text is read in and the transcript is linked to the video, so the first read can
   * find nothing at all.
   */
  const ingesting =
    !text &&
    (reloadKey > 0 || Boolean(payload?.variants.some(item => item.ingestState === 'pending')));
  useEffect(() => {
    setPoll(0);
  }, [teamId, videoId, reloadKey]);
  useEffect(() => {
    // Every 3 s, for up to two minutes: past that the text is not on its way.
    if (!ingesting || poll >= INGEST_POLLS) return;
    const timer = window.setTimeout(() => setPoll(value => value + 1), INGEST_POLL_MS);
    return () => window.clearTimeout(timer);
  }, [ingesting, poll]);
  const segments = useMemo(() => (text ? splitTranscriptLines(text) : null), [text]);
  const source = useMemo(
    () =>
      segments && segments.length > 0
        ? {
            scope: 'team_video' as const,
            teamId,
            videoId,
            language: selected?.language ?? null,
            segments,
            rawText: text ?? undefined
          }
        : null,
    [segments, selected?.language, teamId, text, videoId]
  );
  const state = useTextVariants(source, translations);
  const shownVariant: TextVariant =
    (viewing && viewing !== 'original'
      ? state.translations.find(item => item.key === viewing)
      : undefined) ?? state.original;

  useEffect(() => {
    if (!awaiting) return;
    const done = state.translations.find(
      item => item.language === awaiting && item.status === 'ready' && !item.stale
    );
    const failed = state.translations.find(
      item => item.language === awaiting && item.status === 'failed'
    );
    if (done) {
      setAwaiting(null);
      setViewing(done.key);
    } else if (failed) setAwaiting(null);
  }, [awaiting, state.translations]);

  useEffect(() => {
    if (
      viewing !== 'original' ||
      !text ||
      !selected?.attemptId ||
      visibleAttempts.current.has(selected.attemptId)
    )
      return;
    visibleAttempts.current.add(selected.attemptId);
    recordOriginalResultDelivery(selected, 'visible');
  }, [viewing, text, selected]);

  const copied = (variant: TextVariant, name: string) => {
    if (variant.kind === 'original' && selected) recordOriginalResultDelivery(selected, 'copied');
    onCopied?.(name);
  };

  if (loading) return <small>{t('creativeLibraryTextLoading')}</small>;
  if (!text && ingesting && poll < INGEST_POLLS)
    return (
      <small role="status" aria-live="polite">
        {t('teamTranscriptIngesting')}
      </small>
    );
  if (!text) {
    return payload?.canProcess !== false && onTranscribe ? (
      <Button
        color="neutral"
        variant="ghost"
        className="team-media-action is-transcribe"
        leading={<MediaActionIcon kind="transcribe" />}
        onClick={onTranscribe}
      >
        {t('creativeLibraryTranscribe')}
      </Button>
    ) : null;
  }

  const ready = state.translations.filter(item => item.status === 'ready');
  const strips = state.translations.filter(
    item => item.status === 'processing' || item.status === 'failed'
  );
  const shownChips = ready.slice(0, 3);
  const stale = shownVariant.kind === 'translation' && shownVariant.stale;
  const refresh = allowanceFigures(
    state.units,
    state.allowance?.usedUnits ?? 0,
    state.allowance?.limitUnits ?? 0
  );

  return (
    <div className="video-text-actions">
      {/* Four equal actions, each an icon and a word (063, owner 2026-11-21: an icon alone
          beside labelled buttons read as an afterthought). */}
      <div className="video-text-actions-grid">
        <Button
          block
          color="neutral"
          variant="outline"
          size="sm"
          aria-label={t('creativeLibraryViewText')}
          leading={<Eye size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          onClick={() => setViewing('original')}
        >
          {t(compact ? 'teamTranscriptViewShort' : 'creativeLibraryViewText')}
        </Button>
        <CopyVariantButton
          block
          state={state}
          scope="team_video"
          variant="outline"
          label={t(compact ? 'teamTranscriptCopyShort' : 'creativeLibraryCopyText')}
          ariaLabel={t('creativeLibraryCopyText')}
          onCopied={copied}
        />
        <TranslateLauncher
          block
          state={state}
          trigger="button"
          onOpenTranslation={target => setViewing(`translation:${target}`)}
          onStarted={target => setAwaiting(target)}
        />
        {onRetranscribe && (
          <Button
            block
            color="neutral"
            variant="outline"
            size="sm"
            aria-label={t('teamTranscriptRedoLong')}
            leading={<RotateCcw size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={onRetranscribe}
          >
            {t(compact ? 'teamTranscriptRedoShort' : 'teamTranscriptRedo')}
          </Button>
        )}
      </div>
      {shownChips.length > 0 && (
        <div className="video-text-translations">
          <span className="video-text-translations-label" id={`${videoId}-translations`}>
            {t('textTranslationList')}
          </span>
          <div
            className="video-text-chips"
            role="group"
            aria-labelledby={`${videoId}-translations`}
          >
            {shownChips.map(item => (
              <Button
                key={item.key}
                size="xs"
                color="neutral"
                variant="soft"
                title={item.stale ? t('textTranslationStale') : undefined}
                trailing={
                  item.stale ? (
                    <span className="text-variant-stale-badge">
                      {t('textTranslationStaleBadge')}
                    </span>
                  ) : undefined
                }
                onClick={() => setViewing(item.key)}
              >
                {variantName(item, language, t('textTranslationOriginal'))}
              </Button>
            ))}
            {ready.length > shownChips.length && (
              <Button
                size="xs"
                color="neutral"
                variant="ghost"
                onClick={() => setViewing(ready[shownChips.length]!.key)}
              >
                {t('textTranslationMore', { count: ready.length - shownChips.length })}
              </Button>
            )}
          </div>
        </div>
      )}
      {strips.length > 0 && (
        <div className="video-text-translating">
          {strips.map(item => (
            <TranslationProgress
              key={item.translationId}
              variant={item}
              compact
              onRetry={item.status === 'failed' ? () => void state.start(item.language) : undefined}
            />
          ))}
        </div>
      )}
      {viewing && (
        <Modal
          labelledBy="creative-library-text-title"
          onClose={() => setViewing(null)}
          closeLabel={t('teamCancel')}
          size="xl"
        >
          <div className="creative-library-text-viewer video-text-viewer">
            <div className="video-text-viewer-head">
              <h2 id="creative-library-text-title" title={videoName}>
                {videoName ?? t('creativeLibraryTranscriptTitle')}
              </h2>
              <TextVariantTabs
                state={state}
                value={shownVariant.key}
                onChange={setViewing}
                scope="team_video"
              />
            </div>
            <div>
              {shownVariant.kind === 'translation' && shownVariant.status !== 'ready' && (
                <TranslationProgress
                  variant={shownVariant}
                  onRetry={
                    shownVariant.status === 'failed'
                      ? () => void state.start(shownVariant.language)
                      : undefined
                  }
                />
              )}
              {stale && (
                <Alert
                  color="warning"
                  variant="soft"
                  live="none"
                  action={
                    refresh.fits ? (
                      <Button
                        size="sm"
                        color="neutral"
                        variant="outline"
                        onClick={() => void state.start(shownVariant.language)}
                      >
                        {t('textTranslationRefresh', {
                          need: formatMinutes(refresh.need, language)
                        })}
                      </Button>
                    ) : undefined
                  }
                >
                  {t('textTranslationStale')}
                </Alert>
              )}
            </div>
            <div className="video-text-viewer-body">
              <TextVariantReader variant={shownVariant} />
            </div>
            <div className="video-text-viewer-actions">
              {shownVariant.kind === 'translation' && shownVariant.status !== 'processing' && (
                <DeleteTranslationButton
                  state={state}
                  variant={shownVariant}
                  onDeleted={name => {
                    setViewing('original');
                    push({
                      tone: 'success',
                      text: t('textTranslationDeleted', { language: name })
                    });
                  }}
                  onFailed={() => push({ tone: 'error', text: t('textTranslationDeleteFailed') })}
                />
              )}
              <CopyVariantButton
                state={state}
                only={shownVariant}
                scope="team_video"
                size="md"
                label={t('creativeLibraryCopyText')}
                onCopied={copied}
              />
              <Button color="primary" variant="solid" onClick={() => setViewing(null)}>
                {t('creativeLibraryDone')}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
