import { milliseconds, MIN_SHIFT, still, token } from '../../lib/layout-move';

/** The picture's own move, told from any other that runs on it. */
const GROW = 'grow';

/** Where the picture and what lies over it are seen. */
export type PicturePlaces = ReadonlyMap<Element, DOMRect>;

export function placesOf(picture: HTMLElement | null): PicturePlaces | null {
  const layers = [...(picture?.parentElement?.children ?? [])];
  return layers.length
    ? new Map(layers.map(layer => [layer, layer.getBoundingClientRect()]))
    : null;
}

/**
 * The picture comes to its new size and place from the one it had, and with it whatever stood
 * beside or over it: a line under them takes from their height, a second picture from their width.
 */
export function growFrom(places: PicturePlaces | null, delay: number): void {
  if (!places || still()) return;
  // Turned back halfway, it goes from where it is seen to where it now belongs.
  for (const layer of places.keys())
    for (const running of layer.getAnimations()) if (running.id === GROW) running.cancel();
  for (const [layer, from] of places) {
    const to = layer.getBoundingClientRect();
    if (!from.width || !to.width) continue;
    const x = from.left + from.width / 2 - (to.left + to.width / 2);
    const y = from.top + from.height / 2 - (to.top + to.height / 2);
    // A wide picture keeps its size and only stands elsewhere.
    if (Math.max(Math.abs(from.width - to.width), Math.abs(x), Math.abs(y)) < MIN_SHIFT) continue;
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
}
