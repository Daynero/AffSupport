import { useLayoutEffect, useRef, useState } from 'react';
import { cutHead, cutHeadLines, splitName, splitNameLong } from '../../lib/fileName';

/**
 * A file name cut in the middle: the head gives way to an ellipsis and the tail stays, because
 * the end of a name is what tells two takes apart («…_v2.mp4»). On one line (the widget) or on
 * several (a card of the Studio, two lines and the last twelve characters always in view).
 *
 * The cut is measured once per width and redone only when the width or the name changes; until
 * then, and wherever measuring is not possible (a hidden window, a test DOM), the CSS of the
 * caller is the fallback. The box draws the cut text and carries the whole name in `title`; a
 * link or button around it names itself with the whole name (`aria-label`), so a screen reader
 * never reads the ellipsis. The parts are `<className>-head` and `-tail`.
 */

let measuring: CanvasRenderingContext2D | null | undefined;

/** Text width in the element's own font, from one shared canvas: no layout reads per try. */
function textMeasure(element: HTMLElement): ((text: string) => number) | null {
  if (measuring === undefined) measuring = document.createElement('canvas').getContext('2d');
  const context = measuring;
  if (!context) return null;
  const style = getComputedStyle(element);
  context.font = style.font || `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`.trim();
  return text => context.measureText(text).width;
}

/**
 * The width the name may take. In a list the grid gives the cell its width whatever the text;
 * in the widget's pill the name shrinks to its text up to a cap, so the cap is the room —
 * measuring the box there would shrink the cut on every pass.
 */
function roomFor(element: HTMLElement): number {
  const cap = Number.parseFloat(getComputedStyle(element).maxWidth);
  return Number.isFinite(cap) ? cap : element.clientWidth;
}

export interface FileNameProps {
  name: string;
  /** How many characters the tail may take; the default is the widget's. */
  tail?: number;
  /** Lines the name may take. Above one, the tail is the last `tail` characters. */
  lines?: number;
  className?: string;
}

export function FileName({ name, tail, lines = 1, className = 'file-name' }: FileNameProps) {
  const parts = lines > 1 ? splitNameLong(name, tail) : splitName(name, tail);
  const box = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState<string | null>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    let width = -1;
    const fit = () => {
      const room = roomFor(element);
      if (room === width) return;
      width = room;
      // Nothing laid out: leave the CSS cut alone.
      const measure = room > 0 ? textMeasure(element) : null;
      if (!measure) return setCut(null);
      // One pixel of slack: canvas and layout round sub-pixel widths differently.
      setCut(
        lines > 1
          ? cutHeadLines(parts.head, parts.tail, room - 1, lines, measure)
          : cutHead(parts.head, parts.tail, room - 1, measure)
      );
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [parts.head, parts.tail, lines]);
  return (
    <span className={className} title={name} ref={box}>
      <span className={`${className}-head`}>{cut ?? parts.head}</span>
      <span className={`${className}-tail`}>{parts.tail}</span>
    </span>
  );
}
