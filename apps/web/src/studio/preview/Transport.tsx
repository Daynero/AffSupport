/**
 * The strip under the picture: the time, play and pause, full screen. The time is written to
 * the page from the clock's subscription (a few times a second at most), never through state.
 */

import { useEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import { Maximize, Pause, Play } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { IconButton } from '../../components/ui';
import { useI18n } from '../../i18n';
import { timelineWords } from '../../inserts/timeline';
import { isPlaying, useClock } from '../montage/clock';
import type { MontageClock } from '../montage/types';

/** The counter is rewritten at most this often while playing. */
const TIME_WRITE_MS = 100;

export interface TransportProps {
  clock: MontageClock;
  totalMs: number;
  /** The picture, for full screen. */
  picture: RefObject<HTMLElement | null>;
  disabled?: boolean;
}

export function Transport({ clock, totalMs, picture, disabled }: TransportProps): ReactNode {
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

  return (
    <div className="montage-transport">
      <span className="montage-time">
        <strong ref={counter} /> / {words.at(totalMs)}
      </span>
      <IconButton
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
      <IconButton
        size="sm"
        variant="ghost"
        label={t('montageFullscreen')}
        disabled={disabled}
        onClick={() => void picture.current?.requestFullscreen?.().catch(() => undefined)}
      >
        <Maximize size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
    </div>
  );
}
