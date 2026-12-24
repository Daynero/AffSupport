import { useLayoutEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../../lib/navigation';

const RUN_MS = 380;
/** A number as either language writes it: «1 234,5», «1,234.5». */
const NUMBER = /\d(?:[\d\u00a0\u202f]|[.,](?=\d))*/gu;
const UNIT = /ТБ|TB/u;

const fraction = (text: string, comma: boolean) =>
  new RegExp(comma ? ',(\\d+)$' : '\\.(\\d+)$', 'u').exec(text)?.[1]?.length ?? 0;
const read = (text: string, comma: boolean) =>
  Number(comma ? text.replace(/[^\d,]/gu, '').replace(',', '.') : text.replace(/[^\d.]/gu, ''));

/** The words may change with the number («2 баєри», «5 баєрів»); the sentence may not. */
const shape = (text: string) => text.replace(NUMBER, '#').replace(/\p{L}+/gu, 'w');

/** `to` with its numbers on their way from those of `from`; null where they are other sentences. */
export function between(from: string, to: string, part: number, comma: boolean): string | null {
  const before = from.match(NUMBER);
  const after = to.match(NUMBER);
  if (!before || !after || shape(from) !== shape(to) || UNIT.test(from) !== UNIT.test(to))
    return null;
  let index = 0;
  return to.replace(NUMBER, text => {
    const start = read(before[index++]!, comma);
    const end = read(text, comma);
    if (start === end) return text;
    const digits = fraction(text, comma);
    return new Intl.NumberFormat(comma ? 'uk-UA' : 'en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    }).format(start + (end - start) * part);
  });
}

/**
 * A line whose numbers run to their new values; another sentence comes in softly instead. At rest it
 * is the text and nothing else, and a screen reader never hears the numbers in between.
 */
export function Flow({
  text,
  live = false,
  className
}: {
  text: string;
  /** Follows a finger: shown at once. */
  live?: boolean;
  className?: string;
}) {
  const [passing, setPassing] = useState<string | null>(null);
  const shown = useRef(text);
  const node = useRef<HTMLSpanElement>(null);
  // Before the paint: the new numbers are not seen ahead of the run to them.
  useLayoutEffect(() => {
    const from = shown.current;
    if (from === text) return;
    const comma = document.documentElement.lang !== 'en';
    if (live || prefersReducedMotion() || typeof requestAnimationFrame !== 'function') {
      shown.current = text;
      setPassing(null);
      return;
    }
    const first = between(from, text, 0, comma);
    if (first === null) {
      shown.current = text;
      setPassing(null);
      node.current?.animate?.(
        [
          { opacity: 0, transform: 'translateY(6px)' },
          { opacity: 1, transform: 'none' }
        ],
        { duration: 280, easing: 'cubic-bezier(.22,.9,.3,1)' }
      );
      return;
    }
    setPassing(first);
    const start = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const part = Math.min(1, Math.max(0, (now - start) / RUN_MS));
      const line = part < 1 ? between(from, text, 1 - (1 - part) ** 3, comma) : null;
      shown.current = line ?? text;
      setPassing(line);
      if (line !== null) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [live, text]);
  return (
    <span ref={node} className={`expansion-flow${className ? ` ${className}` : ''}`}>
      {passing === null ? (
        text
      ) : (
        <>
          <span aria-hidden="true">{passing}</span>
          <span className="sr-only">{text}</span>
        </>
      )}
    </span>
  );
}
