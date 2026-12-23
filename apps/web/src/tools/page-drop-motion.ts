import { prefersReducedMotion } from '../lib/navigation';
import { slideTiming } from './pane-motion';

export interface Point {
  x: number;
  y: number;
}

/** One cell of the wave, corner to centre; the columns and rows follow from it. */
const CELL = 27.71;
const COLUMN = CELL * Math.sqrt(3);
const ROW = CELL * 1.5;

/**
 * The honeycomb lighting up outward from the pointer, on one canvas.
 *
 * Cells near the pointer hold their light, and rings run out from it. Returns
 * the function that stops the wave and wipes the canvas.
 */
export function runWave(canvas: HTMLCanvasElement, pointer: () => Point): () => void {
  const context = canvas.getContext('2d');
  if (!context) return () => {};
  const started = performance.now();
  let frame = 0;
  const draw = (now: number) => {
    const { innerWidth: width, innerHeight: height } = window;
    const scale = window.devicePixelRatio || 1;
    const pixels = { width: Math.round(width * scale), height: Math.round(height * scale) };
    if (canvas.width !== pixels.width || canvas.height !== pixels.height)
      Object.assign(canvas, pixels);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, width, height);
    // The canvas wears the effect's own colour: honey, or red when the files do not fit.
    context.strokeStyle = context.fillStyle = getComputedStyle(canvas).color;
    context.lineWidth = 1.5;
    const age = (now - started) / 1000;
    const from = pointer();
    for (let row = 0, y = 0; y < height + CELL; y = ++row * ROW) {
      for (let x = row % 2 ? COLUMN / 2 : 0; x < width + COLUMN / 2; x += COLUMN) {
        const away = Math.hypot(x - from.x, y - from.y);
        const near = Math.exp(-((away / 230) ** 2));
        const ring = Math.max(0, Math.cos(away / 55 - age * 5)) ** 6 * Math.exp(-away / 700);
        const reached = Math.min(1, Math.max(0, age * 2600 - away) / 120);
        const light = Math.min(1, near * 0.75 + ring * 0.4) * reached;
        if (light < 0.03) continue;
        context.beginPath();
        for (let corner = 0; corner < 6; corner++) {
          const angle = (Math.PI / 3) * corner - Math.PI / 2;
          context.lineTo(x + Math.cos(angle) * (CELL - 1), y + Math.sin(angle) * (CELL - 1));
        }
        context.closePath();
        context.globalAlpha = light;
        context.stroke();
        context.globalAlpha = light * 0.16;
        context.fill();
      }
    }
    context.globalAlpha = 1;
    frame = requestAnimationFrame(draw);
  };
  frame = requestAnimationFrame(draw);
  return () => {
    cancelAnimationFrame(frame);
    context.clearRect(0, 0, canvas.width, canvas.height);
  };
}

const moves = (node: Element | null | undefined): node is HTMLElement =>
  node instanceof HTMLElement && typeof node.animate === 'function' && !prefersReducedMotion();

/** The part of `box` that `other` covers, as a clip of it. */
function clipTo(box: DOMRect, other: DOMRect, radius: string): string {
  const cut = [
    other.top - box.top,
    box.right - other.right,
    box.bottom - other.bottom,
    other.left - box.left
  ].map(edge => `${Math.max(0, edge)}px`);
  return `inset(${cut.join(' ')} round ${radius})`;
}

const MORPH = 'tool-morph';

/** An element that stands in a new box opens out of the one it had, or closes into it. */
function growFrom(node: HTMLElement, from: DOMRect, leaving = false) {
  if (!moves(node) || !from.width) return;
  const box = node.getBoundingClientRect();
  if (!box.width) return;
  const { borderRadius } = getComputedStyle(node);
  const shift = `0px ${from.top - box.top}px`;
  const apart = {
    clipPath: clipTo(new DOMRect(box.x, from.y, box.width, box.height), from, borderRadius),
    translate: shift
  };
  const whole = { clipPath: `inset(0px round ${borderRadius})`, translate: '0px 0px' };
  node.animate(leaving ? [whole, apart] : [apart, whole], { ...slideTiming(), id: MORPH });
}

/** What the card of an empty page and the page over a list share, each in its own shape. */
export const MORPHS = ['.add-files-section', '.settings-panel'];

/** Where a part comes to rest: settings that fold as the first file arrives end as their strip. */
function restOf(node: HTMLElement): DOMRect {
  const box = node.getBoundingClientRect();
  const fold = node.querySelector<HTMLElement>(':scope > .settings-fold:not(.is-open)');
  return new DOMRect(box.x, box.y, box.width, box.height - (fold?.offsetHeight ?? 0));
}

/**
 * The card of an empty page and the line over a list are one surface: the shape that left
 * (`leaveCopy`) closes into the box of the other while the other opens out of its own.
 */
export function morphPage(page: HTMLElement) {
  for (const part of MORPHS) {
    const [left, now] = ['.is-leaving', ':not(.is-leaving)'].map(which =>
      page.querySelector<HTMLElement>(`${part}${which}`)
    );
    if (!left || !now) continue;
    // A move still under way is ended first, so that `now` is read where it belongs.
    now.getAnimations?.().forEach(move => move.id === MORPH && move.cancel());
    const from = left.getBoundingClientRect();
    // A long list cleared far down the page: the card is a window or more away, not a move.
    if (Math.abs(from.top - now.getBoundingClientRect().top) > window.innerHeight) {
      left.remove();
      continue;
    }
    growFrom(left, restOf(now), true);
    growFrom(now, from);
  }
}

/** The gold frame: out of the zone's own box to the window's edges, and back into it. */
export function stretchFrame(frame: HTMLElement | null, zone: Element | null, out: boolean) {
  if (!moves(frame) || !zone) return;
  const seen = getComputedStyle(frame).transform;
  for (const running of frame.getAnimations()) running.cancel();
  const [from, to] = [zone, frame].map(node => node.getBoundingClientRect()) as [DOMRect, DOMRect];
  if (!from.width || !to.width) return;
  const small = `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`;
  const start = seen === 'none' ? (out ? small : 'none') : seen;
  frame.animate([{ transform: start }, { transform: out ? 'none' : small }], slideTiming());
}

/** The released files, as a handful of cells drawn in to where the rows will appear. */
export function flyTo(target: Element | null, from: Point) {
  if (!target || typeof target.animate !== 'function') return;
  const box = target.getBoundingClientRect();
  const to = {
    x: box.left + Math.min(160, box.width / 2),
    y: Math.max(0, Math.min(window.innerHeight - 30, box.top + 30))
  };
  const { duration } = slideTiming();
  const easing =
    getComputedStyle(document.documentElement).getPropertyValue('--ease-in-out-curve').trim() ||
    'ease-in-out';
  for (let index = 0; index < 7; index++) {
    const cell = document.createElement('i');
    cell.className = 'page-drop-cell';
    cell.setAttribute('aria-hidden', 'true');
    document.body.append(cell);
    const reach = index ? 90 : 0;
    const x = from.x + Math.cos(index * 0.9) * reach;
    const y = from.y + Math.sin(index * 0.9) * reach;
    const flight = cell.animate(
      [
        { transform: `translate(${x}px, ${y}px)`, opacity: 1 },
        { transform: `translate(${to.x}px, ${to.y}px) scale(0.25)`, opacity: 0 }
      ],
      { duration, delay: index * 18, easing, fill: 'both' }
    );
    const remove = () => cell.remove();
    flight.finished.then(remove, remove);
  }
}
