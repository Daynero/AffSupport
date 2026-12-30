/**
 * «Стало / Було / Поруч»: the finished video as it was given, against the montage made of it. The
 * player's main video is the given one, so nothing is loaded for it: "before" takes everything the
 * montage laid off the picture, "side by side" shows the main video's own frames once more
 * (`mirror.ts`). One clock, one sound.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject
} from 'react';
import { SegmentedControl } from '../../components/ui';
import { useI18n } from '../../i18n';
import { leaveCopy } from '../../lib/auto-crossfade';
import { studioAttempt } from '../diagnostics';
import type { MontagePlayer } from '../montage/types';
import { growFrom, placesOf, type PicturePlaces } from './grow';
import '../../styles/montage-compare.lazy.css';

export type CompareView = 'after' | 'before' | 'side';

/** The width the Studio is one column at (montage.css). */
const NARROW = '(max-width: 640px)';
const narrowQuery = () => window.matchMedia?.(NARROW);
const followNarrow = (change: () => void) => {
  const query = narrowQuery();
  query?.addEventListener('change', change);
  return () => query?.removeEventListener('change', change);
};
const isNarrow = () => narrowQuery()?.matches ?? false;

export interface Compare {
  view: CompareView;
  /** On a phone a wide video has no room for two: there it is one or the other. */
  sides: boolean;
  /** The switch has a row of its own there. */
  narrow: boolean;
  choose: (view: CompareView) => void;
}

export function useCompare(
  player: MontagePlayer | null,
  picture: RefObject<HTMLElement | null>,
  /** Width over height of the picture. */
  ratio: number,
  /** There is a video to compare with: the montage lies over a finished one. */
  able: boolean
): Compare {
  const narrow = useSyncExternalStore(followNarrow, isNarrow);
  const sides = !narrow || ratio < 1;
  const [asked, setAsked] = useState<CompareView>('after');
  const view = !able || (asked === 'side' && !sides) ? 'after' : asked;

  const places = useRef<PicturePlaces | null>(null);
  const noted = useRef(false);
  const choose = useCallback(
    (next: CompareView) => {
      places.current = placesOf(picture.current);
      setAsked(next);
      if (next === 'after' || noted.current) return;
      noted.current = true;
      studioAttempt('edit', 'was-now')('compare', 'success');
    },
    [picture]
  );
  useLayoutEffect(() => {
    growFrom(places.current, 0);
    places.current = null;
  }, [view]);

  useEffect(() => player?.showOriginal(view === 'before'), [player, view]);

  return { view, sides, narrow, choose };
}

export function CompareSwitch({
  compare: { view, sides, choose },
  disabled
}: {
  compare: Compare;
  /** Nothing is replaced yet: it stands where it will stand, and nothing moves when it wakes. */
  disabled: boolean;
}): ReactNode {
  const { t } = useI18n();
  return (
    <SegmentedControl<CompareView>
      className="montage-compare"
      size="sm"
      label={t('studioCompare')}
      value={view}
      disabled={disabled && view === 'after'}
      options={[
        { value: 'after', label: t('catalogReinsertAfter') },
        { value: 'before', label: t('catalogReinsertBefore') },
        ...(sides ? [{ value: 'side' as const, label: t('studioCompareSide') }] : [])
      ]}
      onChange={choose}
    />
  );
}

/** The given video beside the montage, and the name of each. It is gone with its canvas. */
export function CompareSides({
  player,
  poster
}: {
  player: MontagePlayer;
  poster: string | null;
}): ReactNode {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const name = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const [before, after] = [box.current, name.current];
    return () => {
      leaveCopy(before, 'is-leaving');
      leaveCopy(after, 'is-leaving');
    };
  }, []);
  useEffect(() => (canvas.current ? player.mirror(canvas.current) : undefined), [player]);
  return (
    <>
      <div
        ref={box}
        className="montage-side is-before"
        role="img"
        aria-label={t('catalogReinsertBefore')}
        style={poster ? { backgroundImage: `url("${poster}")` } : undefined}
      >
        <canvas ref={canvas} />
        <span className="montage-side-name">{t('catalogReinsertBefore')}</span>
      </div>
      <span ref={name} className="montage-side is-after" aria-hidden="true">
        <span className="montage-side-name">{t('catalogReinsertAfter')}</span>
      </span>
    </>
  );
}
