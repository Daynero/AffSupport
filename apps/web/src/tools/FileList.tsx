import {
  Children,
  isValidElement,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject
} from 'react';
import { leaveCopy } from '../lib/auto-crossfade';
import { BeforeChange } from '../lib/before-change';
import { moveFromPlaces, rememberPlaces } from '../lib/layout-move';
import { MORPHS, morphPage } from './page-drop-motion';

/** What gives way when a file comes or goes, or the bar gains and loses its second line. */
const ROW = '.file-row:not([data-auto-ghost])';
const REST = `.batch-toolbar, ${ROW}, .batch-chips > *, .primary-actions > *`;
const MOVERS = `.settings-panel, ${REST}`;
/** A cleared queue leaves as the handful of rows on screen, not as hundreds of copies. */
const MAX_LEAVING = 12;

const pageOf = (inside: HTMLElement | null) => inside?.closest('main');

/** Everything on a tool's page that `of` pushes aside travels to its new place. */
export function MoveAside({
  of,
  inside,
  movers = MOVERS
}: {
  of: string;
  inside: RefObject<HTMLElement | null>;
  movers?: string;
}) {
  useLayoutEffect(() => {
    moveFromPlaces(pageOf(inside.current));
  }, [of, inside]);
  return <BeforeChange of={of} run={() => rememberPlaces(pageOf(inside.current), movers)} />;
}

/**
 * The files of a free tool, the same list in every one.
 *
 * A file that arrives fades in where it belongs (tool-bench.css), one that is removed fades out
 * where it stood, and the others slide to close or open the gap. Its children are keyed rows.
 */
export function FileList({
  label,
  className = '',
  children
}: {
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  const list = useRef<HTMLElement>(null);
  const keys = Children.toArray(children).map(child => isValidElement(child) && child.key);
  const before = useRef(keys);
  const of = keys.join('|');
  // The first file, or the last one gone: the page changes between its card and its list.
  const turns = !keys.length !== !before.current.length;
  useLayoutEffect(() => {
    before.current = keys;
    const page = pageOf(list.current);
    if (turns && page) morphPage(page);
  });
  const letGo = () => {
    if (turns) {
      const page = pageOf(list.current);
      for (const part of MORPHS) {
        // Turned back before the last turn ended: one shape leaves at a time.
        page?.querySelectorAll(`${part}.is-leaving`).forEach(copy => copy.remove());
        leaveCopy(page?.querySelector<HTMLElement>(part), 'is-leaving');
      }
    }
    const rows = [...(list.current?.querySelectorAll<HTMLElement>(`:scope > ${ROW}`) ?? [])];
    const stay = new Set(keys);
    rows
      .filter((row, index) => {
        const { top, bottom } = row.getBoundingClientRect();
        return !stay.has(before.current[index]!) && bottom > 0 && top < window.innerHeight;
      })
      .slice(0, MAX_LEAVING)
      .forEach(row => leaveCopy(row, 'is-leaving'));
  };
  return (
    <section
      ref={list}
      className={`video-list ${className}`.trim()}
      data-file-list
      aria-label={label}
    >
      <MoveAside of={of} inside={list} movers={turns ? REST : MOVERS} />
      <BeforeChange of={of} run={letGo} />
      {children}
    </section>
  );
}
