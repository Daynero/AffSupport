/**
 * What is said, in lines along the captions lane. A line's text is shown when at least a few
 * letters fit; narrower, it is an empty plate (the line is still its label). The line being
 * said is marked from the clock, and only the lane hears the clock: it is drawn again when the
 * phrase changes, and only the two lines involved follow.
 */

import { memo, useCallback, useContext, type CSSProperties, type PointerEvent } from 'react';
import type { CaptionCue } from '@video-compressor/shared';
import { useClock } from '../montage/clock';
import type { MontageClock } from '../montage/types';
import { ViewContext } from './view';

/** A line narrower than this shows no text. */
export const PHRASE_TEXT_MIN_PX = 56;

/** The index of the line being said at a moment, or -1. Lines are in time order. */
export function phraseIndexAt(phrases: readonly { startMs: number; endMs: number }[], ms: number) {
  let low = 0;
  let high = phrases.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const cue = phrases[middle]!;
    if (ms < cue.startMs) high = middle - 1;
    else if (ms >= cue.endMs) low = middle + 1;
    else return middle;
  }
  return -1;
}

interface PhraseProps {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
  now: boolean;
  onPick: (index: number) => void;
}

const stop = (event: PointerEvent<HTMLElement>) => event.stopPropagation();

const Phrase = memo(function Phrase({ index, startMs, endMs, text, now, onPick }: PhraseProps) {
  const { scale } = useContext(ViewContext);
  const wide = (endMs - startMs) * scale >= PHRASE_TEXT_MIN_PX;
  return (
    <button
      type="button"
      tabIndex={-1}
      className={`montage-phrase${now ? ' is-now' : ''}`}
      style={{ '--montage-start': startMs, '--montage-length': endMs - startMs } as CSSProperties}
      aria-label={text}
      onPointerDown={stop}
      onClick={() => onPick(index)}
    >
      {wide ? text : ''}
    </button>
  );
});

export function PhraseLane({
  phrases,
  clock,
  onPick
}: {
  phrases: readonly CaptionCue[];
  clock: MontageClock;
  onPick: (cue: CaptionCue) => void;
}) {
  const read = useCallback(
    (source: MontageClock) => phraseIndexAt(phrases, source.now()),
    [phrases]
  );
  const current = useClock(clock, read);
  const pick = useCallback(
    (index: number) => phrases[index] && onPick(phrases[index]),
    [phrases, onPick]
  );
  return (
    <>
      {phrases.map((cue, index) => (
        <Phrase
          key={`${cue.startMs}-${index}`}
          index={index}
          startMs={cue.startMs}
          endMs={cue.endMs}
          text={cue.words.join(' ')}
          now={index === current}
          onPick={pick}
        />
      ))}
    </>
  );
}
