/**
 * Shadow subtitles: what is said right now, in the reader's language, on the strip under the
 * picture. Outside the picture and in another voice than the captions, so one is never taken for
 * the other; and nothing here can write into the montage — it is given the words and the clock.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  heardLanguage,
  readShadowAnswer,
  sameTranslationLanguage,
  shadowAsk,
  shadowAskPrice,
  shadowCueAt,
  shadowCues,
  speechSentences,
  type CaptionFix,
  type InsertWord,
  type TranslationTargetLanguage
} from '@video-compressor/shared';
import { useOptionalAuth } from '../../auth/AuthContext';
import { Spinner } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { leaveCopy } from '../../lib/auto-crossfade';
import { isRtlLanguage, languageDisplayName } from '../../transcription/language';
import { PaidButton } from '../ai/PaidButton';
import { useMissingCredits, usePaidStep } from '../ai/usePaidStep';
import { useClock } from '../montage/clock';
import type { MontageClock } from '../montage/types';
import {
  keepTranslations,
  recallTranslations,
  subscribeTranslations,
  translationOf,
  translationsVersion
} from './translations';

export interface ShadowSpeech {
  /** The space the montage is open in, and the visit in the journal of attempts. */
  teamId: string;
  flow: string;
  /** The words of the video; null while it was not listened to. */
  words: readonly InsertWord[] | null;
  /** The person's lines written over the recognised ones. */
  fixes: readonly CaptionFix[] | undefined;
  /** What the video is spoken in; null when it was not told. */
  language: string | null;
}

export interface ShadowLineProps extends ShadowSpeech {
  clock: MontageClock;
  target: TranslationTargetLanguage;
  /** Switched off after it was on: a translation on its way still arrives and is kept. */
  on: boolean;
}

const NO_WORDS: readonly InsertWord[] = [];
/** What goes fades where it stood while the next thing comes in. */
const leaving = (node: HTMLElement | null) => () => leaveCopy(node, 'is-leaving');

export default function ShadowLine({
  clock,
  words,
  fixes,
  language,
  teamId,
  flow,
  target,
  on
}: ShadowLineProps) {
  const { t, language: ui } = useI18n();
  const person = useOptionalAuth()?.user?.id ?? null;
  const version = useSyncExternalStore(
    subscribeTranslations,
    translationsVersion,
    translationsVersion
  );
  const sentences = useMemo(() => speechSentences(words ?? NO_WORDS, fixes), [words, fixes]);
  const spoken = useMemo(() => language ?? heardLanguage(sentences), [language, sentences]);
  const same = sameTranslationLanguage(spoken, target);

  // The price is not shown before it is known what was paid for already.
  const [recalled, setRecalled] = useState<string | null>(null);
  useEffect(() => {
    if (!on || same || !sentences.length) return;
    let live = true;
    void recallTranslations(
      target,
      sentences.map(sentence => sentence.text)
    ).then(() => live && setRecalled(target));
    return () => {
      live = false;
    };
  }, [on, same, sentences, target]);

  const { cues, ask, begun } = useMemo(() => {
    const known = (text: string) => translationOf(target, text);
    return {
      cues: shadowCues(sentences, known),
      ask: shadowAsk(sentences, text => known(text) !== undefined, language, target),
      begun: sentences.some(sentence => known(sentence.text) !== undefined)
    };
    // `version`: a translation came in or was found.
  }, [sentences, target, language, version]);
  const at = useClock(
    clock,
    useCallback(now => shadowCueAt(cues, now.now()), [cues])
  );

  const paid = usePaidStep('translate', flow);
  const [running, setRunning] = useState<TranslationTargetLanguage | null>(null);
  const [repriced, setRepriced] = useState<{ ask: unknown; price: number } | null>(null);
  const price = ask && (repriced?.ask === ask ? repriced.price : shadowAskPrice(ask));
  const missing = useMissingCredits(price);
  const translate = () => {
    if (!ask || price === null) return;
    const texts = ask.wanted.map(index => ask.lines[index]!);
    const started = paid.run({
      fn: 'studio-translate',
      body: { ...ask },
      about: ['studio-shadow', person],
      beside: { teamId },
      price,
      read: answer => {
        const made = readShadowAnswer(ask, answer.translations);
        if (!made) throw new Error('SHADOW_ANSWER_REJECTED');
        return made;
      },
      // It is kept by its own words and language, whatever is on screen when it comes.
      stands: () => true,
      done: made => {
        keepTranslations(
          ask.language,
          texts.map((text, index) => [text, made[index]!] as const)
        );
        setRunning(null);
      },
      failed: () => setRunning(null),
      repriced: next => setRepriced({ ask, price: next })
    });
    if (started) setRunning(ask.language);
  };

  if (!on) return null;

  const cue = at >= 0 ? cues[at] : undefined;
  const note = !words
    ? t('studioShadowWaits')
    : !sentences.length
      ? t('studioShadowSilent')
      : same
        ? t('studioShadowSame')
        : null;
  // Of another language's translation only its own strip speaks.
  const busy = paid.running && running === target;
  const offered = note === null && recalled === target && ask !== null && !busy;
  const said = note === null && (begun || busy) ? cue : undefined;
  const words_ = said?.original ? (spoken ?? undefined) : target;

  return (
    <div className="montage-shadow" role="group" aria-label={t('studioShadow')}>
      <div className="montage-shadow-said">
        {note !== null ? (
          <p key={note} ref={leaving} className="montage-shadow-part montage-muted" role="status">
            {note}
          </p>
        ) : paid.error && !busy ? (
          <p key="error" ref={leaving} className="montage-shadow-part montage-muted" role="alert">
            {paid.error}
          </p>
        ) : busy && !begun ? (
          <p key="busy" ref={leaving} className="montage-shadow-part montage-muted" role="status">
            <Spinner /> {t('textTranslationInProgress', { language: languageDisplayName(target, ui) })}
          </p>
        ) : (
          said && (
            <p
              key={`${target}:${said.startMs}:${said.text}`}
              ref={leaving}
              className={`montage-shadow-part${said.original ? ' montage-muted' : ''}`}
              lang={words_}
              dir={words_ ? (isRtlLanguage(words_) ? 'rtl' : 'ltr') : 'auto'}
            >
              {said.text}
            </p>
          )
        )}
      </div>
      {offered && (
        <div key="offer" ref={leaving} className="montage-shadow-offer">
          <PaidButton
            label={begun ? 'studioShadowRest' : 'textTranslatePrice'}
            price={price}
            missing={missing}
            quiet
            foot
            disabled={paid.running}
            onPress={translate}
          />
        </div>
      )}
      {busy && begun && (
        <span ref={leaving} className="montage-shadow-offer" role="status">
          <Spinner />
          <span className="sr-only">
            {t('textTranslationInProgress', { language: languageDisplayName(target, ui) })}
          </span>
        </span>
      )}
    </div>
  );
}
