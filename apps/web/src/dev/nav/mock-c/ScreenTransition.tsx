import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { routeMove } from '../model';
import { Leaving } from './store';

/**
 * One screen giving way to another.
 *
 * The one that leaves stays in its place as a layer and fades; the one that comes stands over
 * it at once, takes presses at once, and settles into place. Both are transitions, not
 * keyframes: a press in the middle turns the movement round from where it is. Neither ever
 * takes part in the other's layout, so nothing under them can move.
 *
 * Every layer scrolls by itself. Where a screen was left is kept by its key, and «Назад»
 * returns to that line; a new visit starts from the top.
 */
export type Move = 'deeper' | 'back' | 'level';

interface Layer {
  key: string;
  node: ReactNode;
  /** Which side it stands off to while it is not on screen. */
  side: Move;
  leaving: boolean;
}

const LEAVE_FALLBACK_MS = 600;
const scrollPlaces = new Map<string, number>();

function scrollerOf(layer: HTMLElement): HTMLElement {
  return layer.querySelector<HTMLElement>('.np-page-body') ?? layer;
}

function LayerView({
  layer,
  scope,
  className,
  onGone
}: {
  layer: Layer;
  scope: string;
  className?: string;
  onGone: (key: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const { key, leaving } = layer;
  const address = `${scope}|${key}`;

  useLayoutEffect(() => {
    if (!root.current) return;
    const move = routeMove();
    if (move === 'back' || move === 'forward') {
      scrollerOf(root.current).scrollTop = scrollPlaces.get(address) ?? 0;
    }
  }, [address]);

  // The keyboard goes with the screen: what was pressed is in the layer that has just left.
  useLayoutEffect(() => {
    if (leaving || document.activeElement !== document.body) return;
    root.current?.focus({ preventScroll: true });
  }, [leaving]);

  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => onGone(key), LEAVE_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [leaving, key, onGone]);

  return (
    <div
      ref={root}
      tabIndex={-1}
      className={['np-c-layer', className].filter(Boolean).join(' ')}
      data-side={layer.side}
      data-leaving={leaving ? 'true' : undefined}
      inert={leaving}
      aria-hidden={leaving || undefined}
      onScrollCapture={event => {
        if (leaving || !root.current) return;
        const target = event.target as HTMLElement;
        if (target === scrollerOf(root.current)) scrollPlaces.set(address, target.scrollTop);
      }}
      onTransitionEnd={event => {
        if (leaving && event.target === root.current && event.propertyName === 'opacity') {
          onGone(key);
        }
      }}
    >
      <Leaving value={leaving}>{layer.node}</Leaving>
    </div>
  );
}

const OPPOSITE: Record<Move, Move> = { deeper: 'back', back: 'deeper', level: 'level' };

export function ScreenTransition({
  screenKey,
  scope,
  move,
  className,
  layerClassName,
  children
}: {
  screenKey: string;
  /** Keeps the scroll of one pane apart from another's. */
  scope: string;
  /** From the screen that was here to the one that comes. */
  move: Move;
  className?: string;
  layerClassName?: string;
  children: ReactNode;
}) {
  const [layers, setLayers] = useState<ReadonlyArray<Layer>>([
    { key: screenKey, node: children, side: 'level', leaving: false }
  ]);
  const gone = useCallback(
    (key: string) => setLayers(now => now.filter(layer => layer.key !== key || !layer.leaving)),
    []
  );

  // What this screen last drew: the layer that leaves keeps it, not what it was first given.
  const drawn = useRef(children);

  // Worked out while rendering, so the screen that comes is in the very first frame after a press.
  let shown = layers;
  const current = layers.find(layer => !layer.leaving);
  if (current && current.key !== screenKey) {
    const left: Layer = { ...current, node: drawn.current, side: OPPOSITE[move], leaving: true };
    const returning = layers.some(layer => layer.key === screenKey);
    // Only the last screen is seen leaving: with quick presses the older ones go at once. The
    // order never changes — a node that is moved in the page loses its scroll and its movement.
    shown = returning
      ? layers.flatMap(layer =>
          layer.key === screenKey
            ? [{ ...layer, node: children, leaving: false }]
            : layer === current
              ? [left]
              : []
        )
      : [left, { key: screenKey, node: children, side: move, leaving: false }];
    setLayers(shown);
  }
  useLayoutEffect(() => {
    drawn.current = children;
  });

  return (
    <div className={['np-c-stage', className].filter(Boolean).join(' ')}>
      {shown.map(layer => (
        <LayerView
          key={layer.key}
          layer={layer.key === screenKey ? { ...layer, node: children } : layer}
          scope={scope}
          className={layerClassName}
          onGone={gone}
        />
      ))}
    </div>
  );
}
