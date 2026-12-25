import { clamp, ease, easeOut, mix } from './math';
import { STILL_NAMES, STILL_SIZE, stillImage, type StillName } from './stills';

/**
 * The drawing tools of the wall's pictures. Coordinates run −1…1 with the cell's centre at zero;
 * the name lies on the glass below 0.33. Colours are drawing data, not interface tokens.
 */
export type Ctx = CanvasRenderingContext2D;

export const COLOR = {
  ink: '#f6f2f8',
  muted: '#b8adbe',
  violet: '#9b7aee',
  honey: '#ffb51b',
  honeyLight: '#ffcf52',
  honeyInk: '#2d1a05',
  done: '#56d597',
  doneInk: '#0d1f18',
  pink: '#ec84bd',
  teal: '#3cc3c0',
  sky: '#6ba5ee',
  red: '#f4776a',
  floor: '#050407'
} as const;

const FONT = "Inter, system-ui, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
/** Text is set a hundred times larger and scaled down: browsers round small font sizes. */
const TEXT_SCALE = 100;

type Fill = string | CanvasGradient;

/** An action runs from `from` to `to`, and at the end of the loop quietly returns by itself. */
export const during = (
  t: number,
  from: number,
  to: number,
  curve: (share: number) => number = ease
): number => curve((t - from) / (to - from)) * (1 - ease((t - 0.87) / 0.11));

export function roundRect(x: Ctx, X: number, Y: number, w: number, h: number, r: number): void {
  x.beginPath();
  x.roundRect(X, Y, w, h, Math.min(r, w / 2, h / 2));
}

export function box(
  x: Ctx,
  X: number,
  Y: number,
  w: number,
  h: number,
  r: number,
  fill?: Fill | null,
  stroke?: string | null,
  lineWidth = 0.008
): void {
  roundRect(x, X, Y, w, h, r);
  if (fill) {
    x.fillStyle = fill;
    x.fill();
  }
  if (stroke) {
    x.strokeStyle = stroke;
    x.lineWidth = lineWidth;
    x.stroke();
  }
}

function withStops(gradient: CanvasGradient, colors: string[]): CanvasGradient {
  colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
  return gradient;
}

export const vertical = (x: Ctx, y0: number, y1: number, ...colors: string[]): CanvasGradient =>
  withStops(x.createLinearGradient(0, y0, 0, y1), colors);

export const radial = (
  x: Ctx,
  X: number,
  Y: number,
  r: number,
  ...colors: string[]
): CanvasGradient => withStops(x.createRadialGradient(X, Y, 0, X, Y, r), colors);

export function text(
  x: Ctx,
  value: string,
  X: number,
  Y: number,
  size: number,
  color: string = COLOR.ink,
  weight = 650,
  align: CanvasTextAlign = 'center'
): void {
  x.font = `${weight} ${size * TEXT_SCALE}px ${FONT}`;
  x.save();
  x.translate(X, Y);
  x.scale(1 / TEXT_SCALE, 1 / TEXT_SCALE);
  x.textAlign = align;
  x.textBaseline = 'middle';
  x.fillStyle = color;
  x.fillText(value, 0, 0);
  x.restore();
}

/** Width of text in the cell's coordinates. */
export function textWidth(x: Ctx, value: string, size: number, weight: number): number {
  x.font = `${weight} ${size * TEXT_SCALE}px ${FONT}`;
  return x.measureText(value).width / TEXT_SCALE;
}

export function clipped(
  x: Ctx,
  X: number,
  Y: number,
  w: number,
  h: number,
  r: number,
  draw: () => void
): void {
  x.save();
  roundRect(x, X, Y, w, h, r);
  x.clip();
  draw();
  x.restore();
}

/** A glass card: a gradient, and light along its upper edge. */
export function card(
  x: Ctx,
  X: number,
  Y: number,
  w: number,
  h: number,
  r = 0.05,
  top = '#30264a',
  bottom = '#150f22'
): void {
  box(x, X, Y, w, h, r, vertical(x, Y, Y + h, top, bottom));
  clipped(x, X, Y, w, h, r, () => {
    x.strokeStyle = 'rgba(255,255,255,.34)';
    x.lineWidth = 0.012;
    x.beginPath();
    x.moveTo(X, Y + 0.002);
    x.lineTo(X + w, Y + 0.002);
    x.stroke();
  });
  box(x, X, Y, w, h, r, null, 'rgba(220,205,255,.20)', 0.006);
}

export function faded(x: Ctx, alpha: number, draw: () => void): void {
  if (alpha <= 0.003) return;
  x.save();
  x.globalAlpha *= clamp(alpha);
  draw();
  x.restore();
}

export function placed(
  x: Ctx,
  X: number,
  Y: number,
  scale: number,
  turn: number,
  draw: () => void
): void {
  x.save();
  x.translate(X, Y);
  x.rotate(turn);
  x.scale(scale, scale);
  draw();
  x.restore();
}

export function tick(
  x: Ctx,
  X: number,
  Y: number,
  size: number,
  share = 1,
  color: string = COLOR.done
): void {
  if (share <= 0) return;
  x.save();
  x.strokeStyle = color;
  x.lineWidth = size * 0.26;
  x.lineCap = 'round';
  x.lineJoin = 'round';
  x.setLineDash([size * 2.6 * share, 9]);
  x.beginPath();
  x.moveTo(X - size * 0.55, Y + 0.02 * size);
  x.lineTo(X - size * 0.12, Y + size * 0.45);
  x.lineTo(X + size * 0.62, Y - size * 0.45);
  x.stroke();
  x.restore();
}

export function disc(x: Ctx, X: number, Y: number, r: number, fill: Fill): void {
  x.fillStyle = fill;
  x.beginPath();
  x.arc(X, Y, r, 0, 7);
  x.fill();
}

/** A green disc with a tick that draws itself. */
export function badge(x: Ctx, X: number, Y: number, r: number, share: number): void {
  faded(x, share * 3, () =>
    placed(x, X, Y, mix(0.5, 1, easeOut(share)), 0, () => {
      disc(x, 0, 0, r, COLOR.done);
      tick(x, 0, 0, r * 0.62, ease(share * 1.4 - 0.3), COLOR.doneInk);
    })
  );
}

export function playMark(x: Ctx, X: number, Y: number, size: number, color = '#fff'): void {
  x.fillStyle = color;
  x.beginPath();
  x.moveTo(X - size * 0.4, Y - size * 0.55);
  x.lineTo(X + size * 0.6, Y);
  x.lineTo(X - size * 0.4, Y + size * 0.55);
  x.closePath();
  x.lineJoin = 'round';
  x.strokeStyle = color;
  x.lineWidth = size * 0.2;
  x.stroke();
  x.fill();
}

export function hexagon(x: Ctx, X: number, Y: number, r: number): void {
  x.beginPath();
  for (let i = 0; i < 6; i++) {
    x.lineTo(X + r * Math.sin((i * Math.PI) / 3), Y - r * Math.cos((i * Math.PI) / 3));
  }
  x.closePath();
}

/** A row of `count` bars, `height(share, index)` of the full height each. */
export function bars(
  x: Ctx,
  X: number,
  Y: number,
  w: number,
  h: number,
  count: number,
  height: (share: number, index: number) => number,
  color: (share: number) => string
): void {
  const step = w / count;
  for (let i = 0; i < count; i++) {
    const k = Math.max(0.08, height(i / count, i));
    x.fillStyle = color(i / count);
    roundRect(x, X + i * step + step * 0.2, Y - (h * k) / 2, step * 0.6, h * k, step * 0.3);
    x.fill();
  }
}

/** A line of text too small to read. */
export const line = (x: Ctx, X: number, Y: number, w: number, h: number, color: string): void =>
  box(x, X, Y, w, h, h / 2, color);

export const speech = (i: number): number =>
  0.25 + 0.75 * Math.abs(Math.sin(i * 1.7) * Math.sin(i * 0.61 + 1.1));

const softened = (color: string): string =>
  '#' +
  [1, 3, 5]
    .map(at => Math.round(parseInt(color.slice(at, at + 2), 16) * 0.86))
    .map(channel => channel.toString(16).padStart(2, '0'))
    .join('');

/** Paints over the whole picture. */
export function wash(x: Ctx, fill: Fill): void {
  x.fillStyle = fill;
  x.fillRect(-1, -1, 2, 2);
}

/** A dark floor with the soft light of the scene's colour. */
export function bed(x: Ctx, color: string, X = 0, Y = -0.25, strength = 1): void {
  const c = softened(color);
  wash(x, COLOR.floor);
  x.globalAlpha = strength * 0.95;
  wash(x, radial(x, X, Y, 1.2, c, `${c}70`, `${c}00`));
  x.globalAlpha = 1;
}

/** A still by name, or by its place in the set. */
type StillRef = StillName | number;

export function still(
  x: Ctx,
  ref: StillRef,
  X: number,
  Y: number,
  w: number,
  h: number,
  r = 0.04,
  zoom = 1
): void {
  const image = stillImage(typeof ref === 'number' ? STILL_NAMES[ref % STILL_NAMES.length] : ref);
  if (!image) return;
  clipped(x, X, Y, w, h, r, () => {
    const aspect = w / h;
    const side = STILL_SIZE / zoom;
    const sw = aspect > 1 ? side : side * aspect;
    const sh = aspect > 1 ? side / aspect : side;
    x.drawImage(image, (STILL_SIZE - sw) / 2, (STILL_SIZE - sh) / 2, sw, sh, X, Y, w, h);
  });
}

/** A still over the whole floor, darkened. */
export function backdrop(x: Ctx, ref: StillRef, zoom: number, dark: number): void {
  wash(x, COLOR.floor);
  still(x, ref, -1, -1, 2, 2, 0, zoom);
  wash(x, `rgba(3,2,5,${dark * 0.62})`);
}

/** A still with a thin light rim: a clip on the table. */
export function clip(
  x: Ctx,
  ref: StillRef,
  X: number,
  Y: number,
  w: number,
  h: number,
  r = 0.05
): void {
  still(x, ref, X, Y, w, h, r);
  box(x, X, Y, w, h, r, null, 'rgba(255,255,255,.30)', 0.008);
}

/** A small landing page, `scroll` of its height scrolled; `heading` replaces its two top lines. */
export function landing(
  x: Ctx,
  X: number,
  Y: number,
  w: number,
  h: number,
  first: number,
  scroll = 0,
  paper = '#efe9fb',
  heading?: (width: number) => void
): void {
  clipped(x, X, Y, w, h, w * 0.09, () => {
    box(x, X, Y, w, h, 0, paper);
    x.save();
    x.translate(X, Y - scroll * h);
    if (heading) heading(w);
    else {
      line(x, w * 0.1, w * 0.1, w * 0.62, w * 0.075, '#33215f');
      line(x, w * 0.1, w * 0.21, w * 0.4, w * 0.05, '#a897cc');
    }
    still(x, first, w * 0.1, w * 0.32, w * 0.8, w * 0.56, w * 0.05);
    box(x, w * 0.1, w * 0.95, w * 0.8, w * 0.15, w * 0.05, COLOR.honey);
    for (let i = 0; i < 6; i++) {
      line(x, w * 0.1, w * (1.2 + i * 0.09), w * (0.8 - (i % 3) * 0.14), w * 0.035, '#c5b8e2');
    }
    still(x, first + 1, w * 0.1, w * 1.8, w * 0.38, w * 0.4, w * 0.04);
    still(x, first + 2, w * 0.52, w * 1.8, w * 0.38, w * 0.4, w * 0.04);
    x.restore();
  });
}

export function ring(
  x: Ctx,
  X: number,
  Y: number,
  r: number,
  share: number,
  color: string = COLOR.honey,
  lineWidth = 0.05,
  track = 'rgba(255,255,255,.14)'
): void {
  x.lineWidth = lineWidth;
  x.lineCap = 'round';
  x.strokeStyle = track;
  x.beginPath();
  x.arc(X, Y, r, 0, 7);
  x.stroke();
  if (share <= 0.002) return;
  x.strokeStyle = color;
  x.beginPath();
  x.arc(X, Y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * share);
  x.stroke();
}

export function chip(
  x: Ctx,
  value: string,
  X: number,
  Y: number,
  color: string,
  share = 1,
  size = 0.095
): void {
  faded(x, share * 2, () =>
    placed(x, X, Y, mix(0.8, 1, easeOut(share)), 0, () => {
      const w = textWidth(x, value, size, 600) + size * 1.5;
      box(x, -w / 2, -size * 0.95, w, size * 1.9, size * 0.95, '#241b38', color, 0.011);
      text(x, value, 0, 0.004, size, color, 600);
    })
  );
}

/** A straight stroke with the current style. */
export function stroke(x: Ctx, x0: number, y0: number, x1: number, y1: number): void {
  x.beginPath();
  x.moveTo(x0, y0);
  x.lineTo(x1, y1);
  x.stroke();
}
