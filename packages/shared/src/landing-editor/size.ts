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

/** Screen widths a landing's pictures are measured at; the three of the stage are among them. */
export const LANDING_MEASURE_WIDTHS = [
  320, 360, 390, 480, 600, 768, 834, 1024, 1280, 1440, 1920
] as const;

/** One picture's original box on a screen `v` wide: its size and the middle of it, in pixels. */
export interface LandingBox {
  v: number;
  w: number;
  h: number;
  /** The middle of the box from the left edge of the page. */
  x: number;
  /** The widest it gets whole: nothing cuts it and it lies over nothing. Unknown to an old agent. */
  m?: number;
  /** What stays in place as it changes: 0 what the page itself keeps, 1 its middle, 2 its right. */
  a?: number;
}

/** How far a picture may grow, if it is told and makes sense: it comes from the landing's frame. */
export function readLandingRoom({ m, a }: { m?: unknown; a?: unknown }): {
  m?: number;
  a?: number;
} {
  if (typeof m !== 'number' || !(m >= 0 && m <= 1e6) || (a !== 0 && a !== 1 && a !== 2)) return {};
  return { m, a };
}

/** A picture not loaded or not shown yet has no size to start from; one pixel is a stand-in. */
export const hasSize = ({ w, h }: { w: number; h: number }) => w > 1 && h > 1;

/**
 * The rules of a size, one text for the CSS and for the unseen twin that tries the sizes on.
 * `flex`: a slide has a basis of its own, or grows to fill the row, and would win over the width.
 * The width is also its own least and most: a landing's script that keeps writing an important width
 * into the style attribute beats every rule, but not these two.
 */
export const LANDING_SIZE_RULES =
  'box-sizing:border-box;width:{w};height:{h};min-width:{w};max-width:{w};min-height:0;' +
  'max-height:none;flex:0 0 auto;';
/**
 * Of important rules the first layer wins over the later ones and over what is in none, so the page
 * has to name this one before anything of its own.
 */
export const LANDING_SIZE_LAYER = 'soty-size';
/** By `a` of the box. The two margins and the width are always the width of the column. */
export const LANDING_SIZE_MARGINS = [
  '',
  'margin-left:calc((100% - {w}) / 2);margin-right:calc((100% - {w}) / 2);',
  'margin-left:calc(100% - {w});margin-right:0;'
] as const;

/** The widest a picture gets on this screen. */
function widest(box: LandingBox): number {
  if (box.m !== undefined) return Math.max(box.w, box.m);
  const room = Math.max(0, 2 * Math.min(box.x, box.v - box.x));
  return Math.max(room, Math.min(box.w, box.v));
}

/** The box at this scale on that screen: no wider than there is room for, in the same proportions. */
export function scaledBox(box: LandingBox, scale: number): { w: number; h: number } {
  const w = Math.min((box.w * scale) / 100, widest(box));
  return { w, h: box.w > 0 ? (box.h * w) / box.w : 0 };
}

/** The original on a screen of any width: as the sizes do, it goes evenly between the measured. */
export function boxAt(boxes: readonly LandingBox[], v: number): LandingBox | undefined {
  const known = boxes.filter(hasSize).sort((a, b) => a.v - b.v);
  const after = known.find(box => box.v >= v);
  const before = known.filter(box => box.v <= v).at(-1);
  if (!after || !before) return undefined;
  if (after.v === before.v) return after;
  const t = (v - before.v) / (after.v - before.v);
  const mix = (a: number, b: number) => a + (b - a) * t;
  return {
    ...before,
    v,
    w: mix(before.w, after.w),
    h: mix(before.h, after.h),
    x: mix(before.x, after.x),
    ...(before.m !== undefined && after.m !== undefined ? { m: mix(before.m, after.m) } : {})
  };
}

/** The largest per cent that still changes something on that screen. */
export function scaleLimit(box: LandingBox): number {
  return Math.min(LANDING_SCALE_MAX, Math.max(100, Math.floor((widest(box) / box.w) * 100)));
}

/** Where one kind of screen ends and the next begins: a phone, a tablet, a computer. */
export const LANDING_PHONE_TO = 600;
export const LANDING_WIDE_FROM = 1024;
const KINDS = [LANDING_PHONE_TO, LANDING_WIDE_FROM] as const;

/** The screens a size is written for: from the kind of the narrowest known to that of the widest. */
export function reach(boxes: readonly { v: number }[]): { from: number; to: number } {
  const widths = boxes.map(({ v }) => v);
  return {
    from: [...KINDS].reverse().find(edge => Math.min(...widths) >= edge) ?? 0,
    to: KINDS.find(edge => Math.max(...widths) < edge) ?? Infinity
  };
}

/** Whether a changed size is written for a screen `v` wide; where not, the original is seen. */
export function sizeReaches(boxes: readonly LandingBox[], v: number): boolean {
  const known = boxes.filter(hasSize);
  const { from, to } = reach(known);
  return known.length > 0 && v >= from && v < to;
}

export const onScreens = (from: number, to: number, text: string) => {
  const parts = [
    ...(from ? [`(min-width:${from}px)`] : []),
    ...(to < Infinity ? [`(max-width:${to - 0.02}px)`] : [])
  ];
  return parts.length ? `@media ${parts.join(' and ')}{${text}}` : text;
};

export const round = (value: number) => Number(value.toFixed(3));

/** A length going evenly from `a` at screen width `from` to `b` at `to`. */
export function between(a: number, b: number, from: number, to: number): string {
  const slope = to === from ? 0 : (b - a) / (to - from);
  const px = round(a - slope * from);
  const vw = round(slope * 100);
  if (!vw) return `${px}px`;
  return `calc(${px}px + ${vw}vw)`;
}

/** A landing's own `!important` under its ids must not win: no page has an element with this one. */
export const stronger = (selector: string) => selector + ':not(#_)'.repeat(4);

/** In the layer for the pages that have layers, and plain for browsers that have none. */
export const inBoth = (css: string) => css && `${css}@layer ${LANDING_SIZE_LAYER}{${css}}`;

/**
 * The size as CSS, the same text for the preview and for the exported page. "Per cent of the
 * original" has no CSS of its own (a picture can be `auto`, `50%` or `320px` wide, and each screen
 * its own), so the original box is measured at a few widths and the size runs evenly between them.
 *
 * It is written only for the kinds of screens it is known on and those between them: what the picture
 * is on the others nobody knows, and there it stays as the landing has it.
 *
 * `replaced`: another file stands there, and its height comes from its own proportions. A hundred is
 * then a size as well: the width of the original, which the file by itself need not have.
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
  if ((scale === 100 && !replaced) || !boxes.length) return '';
  const sized = boxes.map(box => ({ v: box.v, a: box.a, ...scaledBox(box, scale) }));
  const strong = stronger(selector);
  const rule = (a: (typeof sized)[number], b: (typeof sized)[number]) => {
    // Known on one screen only: one a little narrower keeps its share of it and the proportions.
    const alone = a === b;
    // One drawn smaller by a transform is laid out wider than the screen, and may stay so.
    const share = alone
      ? round(Math.min(100, Math.max(scale, (a.w / a.v) * 100)))
      : Math.max(100, Math.ceil((a.w / a.v) * 100), Math.ceil((b.w / b.v) * 100));
    const width = `min(${between(a.w, b.w, a.v, b.v)}, ${share}vw)`;
    const height = replaced || alone ? 'auto' : between(a.h, b.h, a.v, b.v);
    const margins =
      a.a !== undefined
        ? (LANDING_SIZE_MARGINS[a.a] ?? '')
        : // Told by an old agent: only that it is wider than its own column.
          scale > 100
          ? 'margin-left:min(0px, calc((100% - {w}) / 2));'
          : '';
    const rules =
      LANDING_SIZE_RULES +
      (alone && !replaced ? `aspect-ratio:${round(a.w)}/${round(a.h)};` : '') +
      margins;
    const text = rules
      .replaceAll('{w}', width)
      .replaceAll('{h}', height)
      .replaceAll(';', '!important;');
    return `${strong}{${text}}`;
  };
  const first = sized[0]!;
  const { from, to } = reach(sized);
  if (sized.length === 1) return inBoth(onScreens(from, to, rule(first, first)));
  let css = '';
  for (let index = 0; index < sized.length - 1; index += 1) {
    const [a, b] = [sized[index]!, sized[index + 1]!];
    const text = rule(a, b);
    css += onScreens(index === 0 ? from : a.v, to, text);
  }
  return inBoth(css);
}
