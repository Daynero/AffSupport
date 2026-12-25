/**
 * Shadow subtitles: what is said right now, in the reader's language, on the strip under the
 * picture. Outside the picture and in another voice than the captions, so one is never taken for
 * the other; and nothing here can write into the montage — it is given the words and the clock.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  heardLanguage,
  isTranslationTargetLanguage,
  readShadowAnswer,
  sameTranslationLanguage,
  shadowAsk,
  shadowAskPrice,
  shadowCueAt,
  shadowCues,
  speechSentences,
  TRANSLATION_TARGET_LANGUAGES,
  type CaptionFix,
  type InsertWord,
  type TranslationTargetLanguage
} from '@video-compressor/shared';
import { useOptionalAuth } from '../../auth/AuthContext';
import { Spinner } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { leaveCopy } from '../../lib/auto-crossfade';
import { privateCacheActor } from '../../team/private-cache-scope';
import { isRtlLanguage, languageDisplayName } from '../../transcription/language';
import { LanguageCombobox } from '../../transcription/LanguageCombobox';
import { PaidButton } from '../ai/PaidButton';
import { useMissingCredits, usePaidStep } from '../ai/usePaidStep';
import { useClock } from '../montage/clock';
import type { MontageClock } from '../montage/types';
import { chooseShadow } from './choice';
import {
  keepTranslations,
  recallTranslations,
  subscribeTranslations,
  translationOf,
  translationsRecalled,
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
/** Those most asked for here stand first in the list of languages. */
const PINNED = ['uk', 'en', 'ru'];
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

  const texts = useMemo(() => sentences.map(sentence => sentence.text), [sentences]);
  useEffect(() => {
    if (on && !same) void recallTranslations(target, texts);
  }, [on, same, texts, target]);

  const { cues, ask, begun, recalled, part } = useMemo(() => {
    const known = (text: string) => translationOf(target, text);
    const ask = shadowAsk(sentences, text => known(text) !== undefined, language, target);
    const missing = new Set(texts.filter(text => text && known(text) === undefined));
    return {
      // The price is not shown before it is known what was paid for already.
      recalled: translationsRecalled(target, texts),
      cues: shadowCues(sentences, known),
      ask,
      // One press takes so much; when that is not all of it, the button says so.
      part: ask !== null && ask.wanted.length < missing.size,
      begun: texts.some(text => known(text) !== undefined)
    };
    // `version`: a translation came in or was found.
  }, [sentences, texts, target, language, version]);
  const at = useClock(
    clock,
    useCallback(now => shadowCueAt(cues, now.now()), [cues])
  );

  const paid = usePaidStep('translate', flow);
  /** The language that was asked for last: how it goes, and what went wrong, is about it alone. */
  const [asked, setAsked] = useState<TranslationTargetLanguage | null>(null);
  const [repriced, setRepriced] = useState<{ ask: unknown; price: number } | null>(null);
  const price = ask && (repriced?.ask === ask ? repriced.price : shadowAskPrice(ask));
  const missing = useMissingCredits(price);
  // Once told, the price stays in its place while a corrected phrase is looked up.
  const [told, setTold] = useState<TranslationTargetLanguage | null>(null);
  if (recalled && told !== target) setTold(target);
  const strip = useRef<HTMLDivElement>(null);
  const offer = useRef<HTMLDivElement>(null);
  const stripRef = useCallback((node: HTMLDivElement | null) => {
    strip.current = node;
    return leaving(node);
  }, []);
  const offerRef = useCallback((node: HTMLDivElement | null) => {
    offer.current = node;
    return leaving(node);
  }, []);
  const translate = () => {
    if (!ask || price === null) return;
    const payer = privateCacheActor();
    const wanted = ask.wanted.map(index => ask.lines[index]!);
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
          payer,
          ask.language,
          wanted.map((text, index) => [text, made[index]!] as const)
        );
      },
      repriced: next => setRepriced({ ask, price: next })
    });
    if (!started) return;
    setAsked(ask.language);
    // The button goes away with the press: the keyboard stays on the line it belongs to.
    if (offer.current?.contains(document.activeElement))
      strip.current?.focus({ preventScroll: true });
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
  // One translation at a time, so while one into another language is made it is that one's name.
  const busy = note === null && paid.running && ask !== null;
  const offered = note === null && (recalled || told === target) && ask !== null && !busy;
  const said = note === null && (begun || busy) ? cue : undefined;
  const problem = offered && asked === target ? paid.error : null;
  // It stands where the translation is missing and not over what is translated already.
  const failure = !said || said.original ? problem : null;
  const spokenIn = said?.original ? (spoken ?? undefined) : target;
  const progress = t('textTranslationInProgress', {
    language: languageDisplayName(asked ?? target, ui)
  });

  return (
    <>
      <div
        ref={stripRef}
        className="montage-shadow"
        role="group"
        tabIndex={-1}
        aria-label={t('studioShadow')}
      >
        {/* Said once each, whatever comes and goes under the picture while the video plays. */}
        <span className="sr-only" role="status">
          {note ?? (busy ? progress : '')}
        </span>
        <span className="sr-only" role="alert">
          {problem}
        </span>
        <div className="montage-shadow-said">
          {note !== null ? (
            <p key={note} ref={leaving} className="montage-shadow-part montage-muted" aria-hidden>
              {note}
            </p>
          ) : failure ? (
            <p key="error" ref={leaving} className="montage-shadow-part montage-muted" aria-hidden>
              {failure}
            </p>
          ) : busy && !begun ? (
            <p key="busy" ref={leaving} className="montage-shadow-busy montage-muted" aria-hidden>
              <Spinner />
              {progress}
            </p>
          ) : (
            said && (
              <p
                key={`${target}:${said.startMs}:${said.text}`}
                ref={leaving}
                className={`montage-shadow-part${said.original ? ' montage-muted' : ''}`}
                lang={spokenIn}
                dir={spokenIn ? (isRtlLanguage(spokenIn) ? 'rtl' : 'ltr') : 'auto'}
              >
                {said.text}
              </p>
            )
          )}
        </div>
        {offered && (
          <div key="offer" ref={offerRef} className="montage-shadow-offer">
            <PaidButton
              label={part ? 'studioShadowPart' : begun ? 'studioShadowRest' : 'textTranslatePrice'}
              price={price}
              missing={missing}
              quiet
              foot
              disabled={!recalled}
              onPress={translate}
            />
          </div>
        )}
        {busy && begun && (
          <span key="busy" ref={leaving} className="montage-shadow-offer montage-muted" aria-hidden>
            <Spinner />
            {asked !== target && progress}
          </span>
        )}
      </div>
      <div ref={leaving} className="montage-shadow-language">
        <LanguageCombobox
          compact
          value={target}
          codes={TRANSLATION_TARGET_LANGUAGES}
          pinned={PINNED}
          language={ui}
          label={t('textTranslationLanguageLabel')}
          emptyLabel={t('textTranslationSearchEmpty')}
          onChange={code => {
            if (isTranslationTargetLanguage(code)) chooseShadow({ language: code });
          }}
        />
      </div>
    </>
  );
}
