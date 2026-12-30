/**
 * «Other clips»: the montage laid again from what is known already, for nothing. The answer about
 * the words is the one that was paid for (a free fill has none), so what changes is which clips
 * stand on the timeline. What the person moved or chose stays as it is, and the whole press is one
 * step to undo in every variation.
 */

import { useCallback, useRef } from 'react';
import type { InsertsAnswer } from '@video-compressor/shared';
import { studioAttempt } from '../studio/diagnostics';
import type { MontageDoc } from '../studio/montage/types';
import type { MontageHandle } from '../studio/montage/useMontage';
import type { InsertsSetup } from './job';
import type { OtherClips } from './model';
import { otherClips } from './plan';
import { NO_ANSWER } from './reinsert/fill';
import type { ReadingHandle } from './useReading';

export interface OtherClipsOptions {
  /** The key the clip journal («do not repeat») is kept under. */
  scope: string;
  setup: InsertsSetup;
  reading: ReadingHandle;
  montage: Pick<MontageHandle, 'snapshot' | 'replace' | 'kept'>;
  /** What was paid for; null when nothing was. */
  answer: InsertsAnswer | null;
  /** The clips were laid on the found places for nothing. */
  filled: boolean;
  /** `reinsert`: the inserts stay on the places they are on. */
  replacing: boolean;
  /** The project keeps the moment: another rhythm is laid from it. */
  onLaid(at: number): void;
  flow: string;
}

/** By the words of the answer, or by the free fill: neither lays what the person put themselves. */
const laidByTool = ({ placements }: Pick<MontageDoc, 'placements'>) =>
  placements.some(item => !item.byHand);

export function useOtherClips(options: OtherClipsOptions): OtherClips | null {
  const { reading, montage, answer, filled } = options;
  const live = useRef(options);
  live.current = options;
  const run = useCallback(() => {
    const now = live.current;
    const { analysis, library, plain } = now.reading;
    if (!analysis) return;
    const at = Date.now();
    now.montage.replace(
      otherClips(
        {
          scope: now.scope,
          setup: now.setup,
          answer: now.answer ?? NO_ANSWER,
          at,
          words: analysis.words,
          durationMs: analysis.durationMs,
          // The fill takes the folders as they were read, as it did the first time.
          clips: now.answer ? library.clips : plain.clips
        },
        now.montage.snapshot(),
        now.replacing
      )
    );
    studioAttempt('edit', now.flow)('applied', 'success');
    now.onLaid(at);
  }, []);
  if ((!answer && !filled) || !montage.kept.some(laidByTool)) return null;
  const ready =
    reading.voice === 'ready' && reading.clips === 'ready' && reading.library.clips.length > 0;
  return { ready, run };
}
