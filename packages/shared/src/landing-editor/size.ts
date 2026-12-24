/** The size of a picture or a video: 10–300 % of what it was on the landing, 100 in the middle. */

export const LANDING_SCALE_MIN = 10;
export const LANDING_SCALE_MAX = 300;
const SNAP = 0.04;
const STEP = 5;

export function clampScale(scale: number): number {
  return Math.min(LANDING_SCALE_MAX, Math.max(LANDING_SCALE_MIN, Math.round(scale)));
}

/** Slider position −1…1 to per cent; each half has an even scale of its own. */
export function sliderToScale(position: number, snap = true): number {
  const t = Math.min(1, Math.max(-1, position));
  if (snap && Math.abs(t) < SNAP) return 100;
  return clampScale(100 + (t < 0 ? 100 - LANDING_SCALE_MIN : LANDING_SCALE_MAX - 100) * t);
}

export function scaleToSlider(scale: number): number {
  const value = clampScale(scale) - 100;
  return value / (value < 0 ? 100 - LANDING_SCALE_MIN : LANDING_SCALE_MAX - 100);
}

/** A key: to the next multiple of `step` in that direction. */
export function stepScale(scale: number, direction: 1 | -1, step = STEP): number {
  const steps = scale / step;
  return clampScale((direction > 0 ? Math.floor(steps) + 1 : Math.ceil(steps) - 1) * step);
}

/** Screen widths a landing's pictures are measured at. */
export const LANDING_MEASURE_WIDTHS = [360, 390, 720, 768, 1024, 1280, 1920] as const;

/** One picture's original box on a screen `v` wide: its size and the middle of it, in pixels. */
export interface LandingBox {
  v: number;
  w: number;
  h: number;
  /** The middle of the box from the left edge of the page. */
  x: number;
}

/** A picture not loaded or not shown yet has no size to start from; one pixel is a stand-in. */
export const hasSize = ({ w, h }: { w: number; h: number }) => w > 1 && h > 1;

/**
 * The box at this scale on that screen. It grows around its own middle and stops where it would
 * leave the screen, so an enlarged picture never makes the page scroll sideways.
 */
export function scaledBox(box: LandingBox, scale: number): { w: number; h: number } {
  const room = Math.max(0, 2 * Math.min(box.x, box.v - box.x));
  const w = Math.min((box.w * scale) / 100, Math.max(room, Math.min(box.w, box.v)));
  return { w, h: box.w > 0 ? (box.h * w) / box.w : 0 };
}

const round = (value: number) => Number(value.toFixed(3));

/** A length going evenly from `a` at screen width `from` to `b` at `to`. */
function between(a: number, b: number, from: number, to: number): string {
  const slope = to === from ? 0 : (b - a) / (to - from);
  const px = round(a - slope * from);
  const vw = round(slope * 100);
  if (!vw) return `${px}px`;
  return `calc(${px}px + ${vw}vw)`;
}

/**
 * The size as CSS, the same text for the preview and for the exported page. "Per cent of the
 * original" has no CSS of its own (a picture can be `auto`, `50%` or `320px` wide, and each screen
 * its own), so the original box is measured at a few widths and the size runs evenly between them.
 *
 * `replaced`: another file stands there, and its height comes from its own proportions.
 */
export function scaleCss(
  selector: string,
  scale: number,
  measured: readonly LandingBox[],
  replaced = false
): string {
  const boxes = measured
    .filter(box => hasSize(box) && box.v > 0)
    .slice()
    .sort((a, b) => a.v - b.v);
  if (scale === 100 || !boxes.length) return '';
  const sized = boxes.map(box => ({ v: box.v, ...scaledBox(box, scale) }));
  const rule = (a: (typeof sized)[number], b: (typeof sized)[number]) => {
    // Known on one screen only: a narrower one keeps the share of itself and the proportions.
    const alone = a === b;
    const share = alone ? round(Math.min(100, Math.max(scale, (a.w / a.v) * 100))) : 100;
    const width = `min(${between(a.w, b.w, a.v, b.v)}, ${share}vw)`;
    const height = replaced || alone ? 'auto' : between(a.h, b.h, a.v, b.v);
    return (
      `${selector}{width:${width}!important;height:${height}!important;` +
      `min-width:0!important;max-width:none!important;min-height:0!important;` +
      `max-height:none!important;flex-shrink:0!important;flex-basis:auto!important;` +
      (alone && !replaced ? `aspect-ratio:${round(a.w)}/${round(a.h)}!important;` : '') +
      // Wider than its own column: step out evenly on both sides instead of to the right.
      (scale > 100 ? `margin-left:min(0px, calc((100% - ${width}) / 2))!important` : '') +
      '}'
    );
  };
  const first = sized[0]!;
  if (sized.length === 1) return rule(first, first);
  let css = '';
  for (let index = 0; index < sized.length - 1; index += 1) {
    const [a, b] = [sized[index]!, sized[index + 1]!];
    const text = rule(a, b);
    css += index === 0 ? text : `@media (min-width:${a.v}px){${text}}`;
  }
  return css;
}
