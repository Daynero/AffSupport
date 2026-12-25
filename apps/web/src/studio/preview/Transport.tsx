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
import {
  milliseconds,
  MIN_SHIFT,
  moveFromPlaces,
  rememberPlaces,
  still,
  token
} from '../../lib/layout-move';
import { ChunkFailedActions, recoverableLazy } from '../../lib/recoverable-lazy';
import { chooseShadow, useShadowChoice } from '../shadow/choice';
import type { ShadowLineProps, ShadowSpeech } from '../shadow/ShadowLine';
import { timelineWords } from '../time';
import { isPlaying, useClock } from '../montage/clock';
import type { MontageClock } from '../montage/types';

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

/** The picture's own move, told from any other that runs on it. */
const GROW = 'grow';

/**
 * The picture comes to its new size from the one it had, and with it the box of the chosen clip
 * that lies over it: a line under them takes from their height.
 */
function growFrom(node: HTMLElement | null, from: DOMRect | null, delay: number) {
  if (!node?.parentElement || !from?.width || still()) return;
  const layers = [...node.parentElement.children];
  // Turned back halfway, it goes from where it is seen to where it now belongs.
  for (const layer of layers)
    for (const running of layer.getAnimations()) if (running.id === GROW) running.cancel();
  const to = node.getBoundingClientRect();
  if (!to.width) return;
  const x = from.left + from.width / 2 - (to.left + to.width / 2);
  const y = from.top + from.height / 2 - (to.top + to.height / 2);
  // A wide picture keeps its size and only stands elsewhere.
  if (Math.max(Math.abs(from.width - to.width), Math.abs(x), Math.abs(y)) < MIN_SHIFT) return;
  for (const layer of layers)
    layer.animate(
      [
        { translate: `${x}px ${y}px`, scale: `${from.width / to.width}` },
        { translate: '0px 0px', scale: '1' }
      ],
      {
        id: GROW,
        duration: milliseconds(token('--motion-base'), 220),
        easing: token('--ease-soft-out') || 'ease-out',
        delay,
        fill: 'backwards'
      }
    );
}

export interface TransportProps {
  clock: MontageClock;
  totalMs: number;
  /** The picture, for full screen. */
  picture: RefObject<HTMLElement | null>;
  disabled?: boolean;
  /** What is said in the video, for the shadow subtitles. */
  speech: ShadowSpeech;
}

export function Transport({
  clock,
  totalMs,
  picture,
  disabled,
  speech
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
  const before = useRef<DOMRect | null>(null);
  const switchShadow = () => {
    rememberPlaces(
      strip.current?.parentElement,
      '.montage-transport, .montage-transport-play, .montage-time, .montage-transport-end > *'
    );
    before.current = picture.current?.getBoundingClientRect() ?? null;
    chooseShadow({ on: !shadow.on });
  };
  useLayoutEffect(() => {
    // Back to the middle is across the line: it is gone first.
    const delay = reads ? 0 : milliseconds(token('--motion-fast'), 150);
    moveFromPlaces(strip.current?.parentElement, delay);
    growFrom(picture.current, before.current, delay);
    before.current = null;
  }, [reads, picture]);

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
          onClick={() => void picture.current?.requestFullscreen?.().catch(() => undefined)}
        >
          <Maximize size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </span>
    </div>
  );
}
