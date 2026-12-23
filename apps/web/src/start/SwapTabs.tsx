import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { stillCopy, useCalm } from './stage-clock';

/** The tab outline's flight and the content's slide run together, in milliseconds. */
const MOVE = 380;
const FADE = 150;
/** The old picture is gone before the new one shows: two pictures never lie over each other. */
const OUT = 120;
const IN: KeyframeAnimationOptions = { duration: MOVE - OUT, delay: OUT, fill: 'backwards' };
const SIDE = 48;
const STEPS = 30;
const SLIDE: KeyframeAnimationOptions = {
  duration: MOVE,
  easing: 'cubic-bezier(.22,.9,.3,1)'
};

export type SwapTab<Id extends string> = {
  id: Id;
  label: string;
  Icon: LucideIcon;
  /** The tool's own colour for its icon; without it the icon follows the text. */
  tint?: string;
};

type Leaving = { outline: DOMRect; colours: string[]; side: 1 | -1 };

/**
 * The outline flies from one tab to another: at speed it stretches along its way and flattens a
 * little, and it settles without a bounce.
 */
function flight(from: DOMRect, bar: HTMLElement, to: HTMLElement): Keyframe[] {
  const box = bar.getBoundingClientRect();
  const width = to.offsetWidth;
  const height = to.offsetHeight;
  const start = from.left - box.left + bar.scrollLeft + from.width / 2;
  const end = to.offsetLeft + width / 2;
  const top = from.top - box.top;
  const far = Math.abs(end - start);
  const stretch = Math.min(96, far * 0.4);
  return Array.from({ length: STEPS + 1 }, (_, index) => {
    const x = index / STEPS;
    const gone = 1 - (1 - x) ** 4 * (1 + 4 * x);
    const speed = (20 * x * (1 - x) ** 3) / 2.11;
    const w = from.width + (width - from.width) * gone + stretch * speed;
    const h = height * (1 - 0.16 * speed * Math.min(1, far / 160));
    return {
      left: `${start + (end - start) * gone - w / 2}px`,
      top: `${top + (to.offsetTop - top) * gone + (height - h) / 2}px`,
      width: `${w}px`,
      height: `${h}px`
    };
  });
}

/**
 * A row of tabs over one stage. The old picture leaves to one side while the new one comes from
 * the other; the arrow keys walk the row.
 */
export function SwapTabs<Id extends string>({
  label,
  tabs,
  value,
  onPick,
  children
}: {
  label: string;
  tabs: ReadonlyArray<SwapTab<Id>>;
  value: Id;
  onPick: (id: Id) => void;
  children: ReactNode;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const outline = useRef<HTMLElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const ghosts = useRef<HTMLDivElement>(null);
  const leaving = useRef<Leaving | null>(null);
  const calm = useCalm();

  const pick = (id: Id) => {
    if (id === value || !bar.current || !outline.current || !pane.current || !ghosts.current)
      return;
    const order = tabs.map(tab => tab.id);
    const side = order.indexOf(id) > order.indexOf(value) ? 1 : -1;
    leaving.current = {
      outline: outline.current.getBoundingClientRect(),
      colours: [...bar.current.querySelectorAll('button')].map(b => getComputedStyle(b).color),
      side
    };
    if (!calm && typeof pane.current.animate === 'function') {
      // From where the picture is now: a quick second press finds it on its way.
      const { opacity, transform } = getComputedStyle(pane.current);
      const ghost = stillCopy(pane.current.cloneNode(true) as HTMLElement, ghosts.current);
      ghost.animate(
        [
          { transform, opacity },
          { transform: `translateX(${-side * SIDE}px)`, opacity: 0 }
        ],
        { duration: OUT, fill: 'forwards' }
      ).onfinish = () => ghost.remove();
    }
    onPick(id);
  };

  useLayoutEffect(() => {
    const row = bar.current;
    const line = outline.current;
    if (!row || !line) return;
    const settle = () => {
      const current = row.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (!current) return null;
      line.style.cssText = `left:${current.offsetLeft}px;top:${current.offsetTop}px;width:${current.offsetWidth}px;height:${current.offsetHeight}px`;
      return current;
    };
    const current = settle();
    const old = leaving.current;
    leaving.current = null;
    if (current && old && line.animate) {
      if (calm) pane.current?.animate([{ opacity: 0 }, { opacity: 1 }], FADE);
      else {
        line.animate(flight(old.outline, row, current), MOVE);
        row
          .querySelectorAll('button')
          .forEach((button, index) =>
            button.animate(
              [{ color: old.colours[index] }, { color: getComputedStyle(button).color }],
              SLIDE
            )
          );
        pane.current?.animate(
          [{ transform: `translateX(${old.side * SIDE}px)` }, { transform: 'none' }],
          { ...SLIDE, ...IN }
        );
        pane.current?.animate([{ opacity: 0 }, { opacity: 1 }], IN);
      }
      // On a phone the row scrolls sideways: the picked tab comes into view.
      row.scrollTo?.({
        left: current.offsetLeft - (row.clientWidth - current.offsetWidth) / 2,
        behavior: calm ? 'auto' : 'smooth'
      });
    }
    if (typeof ResizeObserver === 'undefined') return;
    const watcher = new ResizeObserver(settle);
    watcher.observe(row);
    for (const button of row.querySelectorAll('button')) watcher.observe(button);
    return () => watcher.disconnect();
  }, [value, calm]);

  const walk = (event: KeyboardEvent) => {
    const way = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    const next = way && tabs[tabs.findIndex(tab => tab.id === value) + way];
    if (!next) return;
    event.preventDefault();
    pick(next.id);
    bar.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
  };

  return (
    <div className="swap">
      <div ref={bar} className="swap-tabs" role="group" aria-label={label} onKeyDown={walk}>
        <i ref={outline} className="swap-line" aria-hidden="true" />
        {tabs.map(({ id, label: name, Icon, tint }) => (
          <button
            key={id}
            type="button"
            data-tab={id}
            aria-pressed={id === value}
            onClick={() => pick(id)}
          >
            <Icon aria-hidden="true" style={tint ? { color: tint } : undefined} />
            <span>{name}</span>
          </button>
        ))}
      </div>
      <div className="swap-stage">
        <div ref={pane} className="swap-pane">
          {children}
        </div>
        <div ref={ghosts} className="swap-ghosts" />
      </div>
    </div>
  );
}
