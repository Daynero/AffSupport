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
