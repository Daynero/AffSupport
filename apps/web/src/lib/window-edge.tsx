import { Component, type RefObject } from 'react';
import { slideTiming } from '../tools/pane-motion';
import { prefersReducedMotion } from './navigation';

/** The last move of each window, and the height it goes to. */
const seen = new WeakMap<HTMLElement, { to: number; parts: Animation[] }>();
const isRunning = (box: HTMLElement) =>
  Boolean(seen.get(box)?.parts.some(part => part.playState === 'running'));

function windowOf(inside: HTMLElement | null): HTMLElement | null {
  const box = inside?.closest<HTMLElement>('.ui-modal') ?? null;
  return box && typeof box.animate === 'function' && !prefersReducedMotion() ? box : null;
}

/** How tall the window looks this moment: a move under way is measured where it is seen. */
function heightOf(box: HTMLElement): number {
  const matrix =
    isRunning(box) && /matrix\(([^)]+)\)/u.exec(getComputedStyle(box, '::before').transform);
  return box.offsetHeight * (matrix ? Number(matrix[1]!.split(',')[3]) : 1);
}

/**
 * A window as tall as what it holds, whose lower edge travels instead of jumping.
 *
 * The window takes its new height at once and only looks as it did: its ground, drawn on
 * `::before`, is scaled from the old height, the footer rides the edge,
 * and the body is uncovered as the edge passes. The upper edge stands still, so the title and
 * what the eye was on do not move. Rendered inside the window, beside its contents.
 */
export class WindowEdge extends Component<{ within: RefObject<HTMLElement | null> }> {
  override getSnapshotBeforeUpdate(): number | null {
    const box = windowOf(this.props.within.current);
    return box && heightOf(box);
  }

  override componentDidUpdate(_props: unknown, _state: unknown, from: number | null) {
    const box = windowOf(this.props.within.current);
    if (!box || !from) return;
    const to = box.offsetHeight;
    const move = seen.get(box);
    // A move under way is already going to this very height, or nothing has moved.
    const settled = isRunning(box) ? move?.to === to : Math.abs(from - to) < 1;
    if (!to || settled) return;
    move?.parts.forEach(part => part.cancel());
    const timing = slideTiming();
    const share = from / to;
    const { borderRadius } = getComputedStyle(box);
    const [body, footer] = ['.ui-modal-body', '.ui-modal-footer'].map(part =>
      box.querySelector<HTMLElement>(`:scope > ${part}`)
    );
    const parts = [
      box.animate(
        [
          {
            transform: `scaleY(${share})`,
            borderRadius: `${borderRadius} / calc(${borderRadius} / ${share})`
          },
          { transform: 'scaleY(1)', borderRadius: `${borderRadius} / ${borderRadius}` }
        ],
        { ...timing, pseudoElement: '::before' }
      ),
      footer?.animate([{ translate: `0px ${from - to}px` }, { translate: '0px 0px' }], timing)
    ];
    if (to > from)
      parts.push(
        body?.animate(
          [{ clipPath: `inset(0px 0px ${to - from}px)` }, { clipPath: 'inset(0px)' }],
          timing
        )
      );
    seen.set(box, { to, parts: parts.filter(part => part !== undefined) });
  }

  override render() {
    return null;
  }
}
