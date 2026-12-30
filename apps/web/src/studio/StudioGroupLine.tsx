import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * The part of the home that is under the top bar, kept in sight while its cards go by. The headings
 * stand in the one grid with the cards, so a card changes its part without being drawn anew; a
 * thing in a grid sticks no further than its own row, and this line sticks instead of them. It lies
 * exactly over the first heading until the page is scrolled.
 */
export function StudioGroupLine({
  grid,
  parts
}: {
  grid: RefObject<HTMLUListElement | null>;
  parts: readonly { key: string; title: string }[];
}) {
  const line = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  useLayoutEffect(() => {
    let frame = 0;
    const look = () => {
      frame = 0;
      const list = grid.current;
      const own = line.current;
      if (!list || !own) return;
      // `offsetTop` is where a heading belongs, wherever it is on its way there.
      const reached = own.getBoundingClientRect().top - list.getBoundingClientRect().top;
      const headings = [...list.querySelectorAll<HTMLElement>('.studio-group')];
      const past = headings.filter(one => one.offsetTop - list.offsetTop <= reached + 1).length;
      setAt(Math.max(0, past - 1));
    };
    const ask = () => {
      frame ||= requestAnimationFrame(look);
    };
    look();
    // Whatever scrolls the home, the window or a panel around it.
    window.addEventListener('scroll', ask, { capture: true, passive: true });
    window.addEventListener('resize', ask);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', ask, { capture: true });
      window.removeEventListener('resize', ask);
    };
  }, [grid, parts]);
  return (
    <div ref={line} className="studio-group-line" aria-hidden="true">
      {(parts[at] ?? parts[0])?.title}
    </div>
  );
}
