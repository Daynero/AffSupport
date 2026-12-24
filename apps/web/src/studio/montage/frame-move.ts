import { milliseconds, MIN_SHIFT, still, token } from '../../lib/layout-move';

/**
 * The one size that is carried through a change of layout is a frame's: an empty box drawn behind
 * a row, with nothing in it to smear (`seenWidth` before the change, `moveEdgeFrom` after it).
 *
 * Apart from `lib/layout-move`, which every page downloads: only the studio has such a frame.
 */

interface Edge {
  animation: Animation;
  /** How much of the frame is cut off at its end: at the start of the run, and at its end. */
  from: number;
  to: number;
  end(): void;
}
const edges = new WeakMap<HTMLElement, Edge>();

/** How wide a frame is on screen now, on its way to another width or not. */
export function seenWidth(frame: HTMLElement | null | undefined): number {
  if (!frame) return 0;
  const { width } = frame.getBoundingClientRect();
  const edge = edges.get(frame);
  if (!edge) return width;
  const gone = edge.animation.effect?.getComputedTiming().progress ?? 1;
  return width - edge.from - (edge.to - edge.from) * gone;
}

/** Stops a frame at the width it is seen at now: the copy made of it is drawn as it was. */
export function holdEdge(frame: HTMLElement | null | undefined): void {
  if (!frame || !edges.has(frame)) return;
  const seen = seenWidth(frame);
  edges.get(frame)!.end();
  frame.style.insetInlineEnd = `${frame.getBoundingClientRect().width - seen}px`;
}

/**
 * A frame that has just become wider or narrower: its end travels from where it was seen, at the
 * pace of `moveFromPlaces`. It is cut (`clip-path`) and not stretched or laid out anew, so its
 * corners are the same round all the way. The frame is an empty box placed by its insets, its
 * edge the box's own ground and its surface a `::before` a line smaller: a border would be cut
 * off with the end.
 */
export function moveEdgeFrom(frame: HTMLElement | null | undefined, was: number): boolean {
  if (!frame) return false;
  edges.get(frame)?.end();
  const shift = was - frame.getBoundingClientRect().width;
  if (!(was > 0) || Math.abs(shift) < MIN_SHIFT || still()) return false;
  // A frame that narrows is drawn as wide as it was, and what is past its new end is cut away.
  const over = Math.max(0, shift);
  const from = over - shift;
  if (over) frame.style.insetInlineEnd = `${-over}px`;
  const options = {
    duration: milliseconds(token('--motion-base'), 220),
    easing: token('--ease-soft-out') || 'ease-out'
  };
  const run = (pseudoElement?: string) => {
    const round = getComputedStyle(frame, pseudoElement).borderTopLeftRadius || '0px';
    const cut = (end: number) => ({ clipPath: `inset(0px ${end}px 0px 0px round ${round})` });
    return frame.animate([cut(from), cut(over)], {
      ...options,
      ...(pseudoElement ? { pseudoElement } : {})
    });
  };
  const runs = [run(), run('::before')];
  const edge: Edge = {
    animation: runs[0]!,
    from,
    to: over,
    end: () => {
      if (edges.get(frame) !== edge) return;
      edges.delete(frame);
      frame.style.insetInlineEnd = '';
      for (const animation of runs) animation.cancel();
    }
  };
  edges.set(frame, edge);
  runs[0]!.finished.then(edge.end, edge.end);
  return true;
}
