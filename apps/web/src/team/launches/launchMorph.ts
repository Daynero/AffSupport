/**
 * A launch's card and its window are one surface (096, MOTION-REVIEW 1): the window grows out of
 * its card and folds back into it as the card stands then. The content is see-through while the
 * plate is stretched; the veil fades on its own layer (`::before`); folding, the plate dissolves
 * into the card. Transform and opacity only, on the live elements — nothing is copied. Still
 * under reduced motion and on a stuttering machine; with no card, the usual entrance and exit.
 * In the board's own chunk: the budget counts a lazy child of Launches all the same.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { isLiteMotion } from '../../lib/motion-quality';

export const still = () =>
  !Element.prototype.animate ||
  document.hidden ||
  isLiteMotion() ||
  !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** A card to grow from or fold into: drawn, and partly on screen. */
export const usableRect = (rect?: DOMRect): rect is DOMRect =>
  !!rect?.width && rect.bottom > 0 && rect.top < innerHeight;

/** The transform about the centre that lays a surface standing at `to` over `from`. */
export const transformBetween = (from: DOMRect, to: DOMRect) =>
  `translate(${from.x + from.width / 2 - to.x - to.width / 2}px,${
    from.y + from.height / 2 - to.y - to.height / 2
  }px) scale(${from.width / to.width},${from.height / to.height})`;

const token = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue('--' + name);
const ms = (name: string) => parseFloat(token('motion-' + name)) || 0;

/** Grows the window out of its card, or with `closing` folds it back in. Returns what it plays. */
export function morph(surface: HTMLElement, tile: Element, closing?: boolean) {
  const overlay = surface.parentElement!;
  if (closing) {
    overlay.style.pointerEvents = 'none';
    // The inventory's exit copies a closing surface unless it holds a canvas (Overlay.tsx).
    surface.append(Object.assign(document.createElement('canvas'), { hidden: true }));
    // Under the veil, unseen: the card is brought into view before it is measured.
    if (!usableRect(tile.getBoundingClientRect())) tile.scrollIntoView({ block: 'nearest' });
  }
  const rect = tile.getBoundingClientRect();
  if (!usableRect(rect)) return [];
  // Its own entrance would be measured and played twice.
  [surface, overlay].forEach(node => node.getAnimations().forEach(css => css.cancel()));
  const card = transformBetween(rect, surface.getBoundingClientRect());
  const play = (
    node: Element,
    frame: Keyframe,
    duration: string,
    easing: string,
    delay = 0,
    pseudoElement?: string
  ) =>
    node.animate(closing ? [{}, frame] : [frame, {}], {
      duration: ms(duration),
      easing: token('ease-' + easing),
      fill: closing ? 'forwards' : 'backwards',
      delay,
      pseudoElement
    });
  return closing
    ? [
        play(surface, { transform: card }, 'base', 'out-curve'),
        play(surface, { opacity: 0 }, 'fast', 'fade', ms('base') - ms('fast')),
        play(surface.querySelector('.ui-modal-body')!, { opacity: 0 }, 'fast', 'fade'),
        play(overlay, { opacity: 0 }, 'base', 'fade', 0, '::before')
      ]
    : [
        tile.animate([{ opacity: 0 }], { fill: 'forwards' }),
        play(surface, { transform: card }, 'slow', 'soft-out'),
        play(
          surface.querySelector('.ui-modal-body')!,
          { opacity: 0 },
          'base',
          'fade',
          ms('slow') - ms('base')
        ),
        play(overlay, { opacity: 0 }, 'slow', 'fade', 0, '::before')
      ];
}

/**
 * The launch window's life (096): `open` as the address has it; closed onto its card, the window
 * stays as it last stood for its fold (`leaving`); opened from closed it is a new window
 * (`epoch`, its key) — a launch that takes its id in place of `new` is the same one. `closed`
 * gets the id once the window is gone, out of sight by then, so nothing is drawn twice.
 */
export function useLaunchFold(
  open: string | null,
  tileFor: (id: string) => Element | null,
  closed: (id: string) => void
) {
  const [fold, setFold] = useState({ open, leaving: null as string | null, epoch: 0 });
  const surface = useRef<HTMLElement | null>(null);
  const playing = useRef<Animation[]>([]);
  const stop = () => playing.current.forEach(animation => animation.cancel());
  if (fold.open !== open) {
    const leaving = !open && fold.open && tileFor(fold.open) && !still() ? fold.open : null;
    if (fold.open && !open && !leaving) closed(fold.open);
    setFold({ open, leaving, epoch: open && !fold.open ? fold.epoch + 1 : fold.epoch });
  }
  // Before the opening below: what the last window played ends first, its card shown again.
  useLayoutEffect(() => {
    const { leaving } = fold;
    const node = surface.current;
    const tile = leaving && tileFor(leaving);
    stop();
    if (!leaving) return;
    let live = true;
    playing.current = node && tile ? morph(node, tile, true) : [];
    const done = () => {
      if (!live) return;
      if (node) node.parentElement!.style.opacity = '0';
      setFold(current => ({ ...current, leaving: null }));
      closed(leaving);
    };
    void Promise.all(playing.current.map(animation => animation.finished)).then(done, done);
    return () => {
      live = false;
      stop();
    };
  }, [fold.leaving, open]);
  useLayoutEffect(() => {
    surface.current = document.querySelector('.ui-modal.team-launch-modal');
    const tile = open && tileFor(open);
    if (surface.current && tile && !still()) playing.current = morph(surface.current, tile);
  }, [fold.epoch]);
  return fold;
}
