/**
 * The strip under the picture: the time, play and pause, full screen, and the shadow subtitles
 * when the person reads them. The time is written to the page from the clock's subscription (a
 * few times a second at most), never through state.
 */

import {
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type RefObject
} from 'react';
import { Languages, Maximize, Pause, Play } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { IconButton } from '../../components/ui';
import { useAiWithheld } from '../../credits/access';
import { useI18n } from '../../i18n';
import { milliseconds, moveFromPlaces, rememberPlaces, token } from '../../lib/layout-move';
import { ChunkFailedActions, recoverableLazy } from '../../lib/recoverable-lazy';
import { chooseShadow, useShadowChoice } from '../shadow/choice';
import type { ShadowLineProps, ShadowSpeech } from '../shadow/ShadowLine';
import '../../styles/montage-shadow.lazy.css';
import { timelineWords } from '../time';
import { isPlaying, useClock } from '../montage/clock';
import type { MontageClock } from '../montage/types';
import { growFrom, placesOf, type PicturePlaces } from './grow';

/** The counter is rewritten at most this often while playing. */
const TIME_WRITE_MS = 100;

/** Loaded when it is first switched on. */
const { Component: ShadowLine } = recoverableLazy(
  () => import('../shadow/ShadowLine'),
  (module): ComponentType<ShadowLineProps> => module.default,
  ({ on }, retry) =>
    on && (
      <div className="montage-shadow">
        <ChunkFailedActions onRetry={retry} />
      </div>
    )
);

export interface TransportProps {
  clock: MontageClock;
  totalMs: number;
  /** The picture, for full screen. */
  picture: RefObject<HTMLElement | null>;
  disabled?: boolean;
  /** What is said in the video, for the shadow subtitles. */
  speech: ShadowSpeech;
  /** Stands before the buttons at the end (the comparison's switch). */
  children?: ReactNode;
}

export function Transport({
  clock,
  totalMs,
  picture,
  disabled,
  speech,
  children
}: TransportProps): ReactNode {
  const { t, language } = useI18n();
  const playing = useClock(clock, isPlaying);
  const counter = useRef<HTMLElement>(null);
  const words = useMemo(() => timelineWords(language), [language]);

  useEffect(() => {
    let wroteAt = Number.NEGATIVE_INFINITY;
    let text = '';
    const write = () => {
      const stamp = performance.now();
      if (clock.playing() && stamp - wroteAt < TIME_WRITE_MS) return;
      wroteAt = stamp;
      const next = words.at(clock.now());
      if (next === text || !counter.current) return;
      text = next;
      // The same text node takes the new words: another one in its place empties the element for
      // a moment, and every rule that asks what is inside something is worked out again.
      const { firstChild } = counter.current;
      if (firstChild instanceof Text) firstChild.data = next;
      else counter.current.textContent = next;
    };
    write();
    return clock.subscribe(write);
  }, [clock, words]);

  /** The pair is shown whole, not one picture of it. */
  const enlarge = () => {
    const pair = picture.current?.closest('[data-view="side"]') ?? picture.current;
    void pair?.requestFullscreen?.().catch(() => undefined);
  };

  const toggle = () => (playing ? clock.pause() : clock.play());

  // ------------------------------------------------------------ the shadow subtitles

  const strip = useRef<HTMLDivElement>(null);
  const shadow = useShadowChoice();
  // Without a bought space there is no translation to offer (free tools have no AI).
  const withheld = useAiWithheld();
  const reads = shadow.on && !withheld;
  // It stays once it was on: a translation on its way still arrives and is kept.
  const [asked, setAsked] = useState(reads);
  if (reads && !asked) setAsked(true);
  // Play gives its place in the middle up to the line and goes there and back in one move. The
  // strip moves whole where the line has a row of its own, and what fades on it goes with it.
  const before = useRef<PicturePlaces | null>(null);
  const switchShadow = () => {
    rememberPlaces(strip.current?.parentElement, '.montage-transport, .montage-transport-play');
    before.current = placesOf(picture.current);
    chooseShadow({ on: !shadow.on });
  };
  useLayoutEffect(() => {
    // Back to the middle is across the line: it is gone first.
    const delay = reads ? 0 : milliseconds(token('--motion-fast'), 150);
    moveFromPlaces(strip.current?.parentElement, delay);
    growFrom(before.current, delay);
    before.current = null;
  }, [reads]);

  return (
    <div
      ref={strip}
      className="montage-transport"
      data-shadow={reads || undefined}
      data-crossfade="off"
    >
      <span className="montage-time">
        <strong ref={counter} /> / {words.at(totalMs)}
      </span>
      <IconButton
        className="montage-transport-play"
        size="md"
        variant="soft"
        label={playing ? t('insertsPause') : t('insertsPlay')}
        disabled={disabled}
        onClick={toggle}
      >
        {playing ? (
          <Pause size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        ) : (
          <Play size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        )}
      </IconButton>
      {asked && (
        // Its place is taken at once, so the line does not push anything when it has loaded.
        <Suspense fallback={reads && <div className="montage-shadow" />}>
          <ShadowLine {...speech} clock={clock} target={shadow.language} on={reads} />
        </Suspense>
      )}
      <span className="montage-transport-end">
        {children}
        {!withheld && (
          <IconButton
            size="sm"
            variant="ghost"
            label={t('studioShadow')}
            pressed={shadow.on}
            onClick={switchShadow}
          >
            <Languages size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        )}
        <IconButton
          size="sm"
          variant="ghost"
          label={t('montageFullscreen')}
          disabled={disabled}
          onClick={enlarge}
        >
          <Maximize size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </span>
    </div>
  );
}
