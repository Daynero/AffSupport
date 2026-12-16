/**
 * The zooms of an insert: each is one curve, used by the preview and by the render.
 *
 * The slow ones grow (`in`) or shrink (`out`) the picture by SLOW_ZOOM_AMOUNT over the insert.
 *
 * The "combo zoom": `comboZoomScale(p)` is the picture's scale at `p`, the share (0..1) of the insert's time that
 * has passed. It is symmetric around p = 0.5: it starts close (COMBO_ZOOM_START), backs off
 * very fast (about 96% of the way to 1.0 in the first 11% of the time), then crawls to exactly
 * 1.0 at p = 0.5; the second half mirrors it: it crawls first and ends with a fast push in.
 *
 * With x = min(p, 1 - p), the excess over 1.0 is
 *   g(x) = (1 - T) * (e^(-K x) - e^(-K/2)) / (1 - e^(-K/2)) + T * (1 - 2x)
 * The exponential makes the fast part; the linear tail T keeps the speed away from zero
 * everywhere except the single point p = 0.5 (there it is a V: the zoom reverses direction,
 * at a speed of 2 * T * (START - 1) per unit of p, never a standstill on either side).
 *
 * `comboZoomExpression` is the same formula as an FFmpeg expression, built from the same
 * constants, so the render cannot drift from the preview. `insertZoomScale` and
 * `insertZoomExpression` are that pair for every zoom; nothing else spells a zoom's numbers.
 */

/** The zoom one placed insert has: the alternation of a recipe is settled by then. */
export type PlacedZoom = 'in' | 'out' | 'combo' | 'none';

/** How much bigger the picture gets at the far end of a slow zoom. Subtle reads as motion. */
export const SLOW_ZOOM_AMOUNT = 0.12;

/** The scale at p = 0 and p = 1. */
export const COMBO_ZOOM_START = 1.7;
/** Steepness of the fast part; 96% of it is gone by x = 0.11. */
export const COMBO_ZOOM_STEEPNESS = 37;
/** Share of the excess that decays linearly instead, so the movement never dies out. */
export const COMBO_ZOOM_TAIL = 0.03;

const FLOOR = Math.exp(-COMBO_ZOOM_STEEPNESS / 2);

export function comboZoomScale(progress: number): number {
  const p = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  const x = Math.min(p, 1 - p);
  const fast = (Math.exp(-COMBO_ZOOM_STEEPNESS * x) - FLOOR) / (1 - FLOOR);
  const excess = (1 - COMBO_ZOOM_TAIL) * fast + COMBO_ZOOM_TAIL * (1 - 2 * x);
  return 1 + (COMBO_ZOOM_START - 1) * excess;
}

/**
 * FFmpeg expression of the scale, for a progress expression (e.g. `min(t/2.5,1)`).
 * Contains commas: put it inside a quoted filter option.
 */
export function comboZoomExpression(progress: string): string {
  const x = `min(${progress},1-${progress})`;
  const f = FLOOR.toPrecision(12);
  const k = COMBO_ZOOM_STEEPNESS;
  const tail = COMBO_ZOOM_TAIL;
  const fast = `((exp(-${k}*${x})-${f})/${(1 - FLOOR).toPrecision(12)})`;
  return `(1+${COMBO_ZOOM_START - 1}*((1-${tail})*${fast}+${tail}*(1-2*${x})))`;
}

/** The picture's scale when the share `progress` (0..1) of the insert's time has passed. */
export function insertZoomScale(zoom: PlacedZoom, progress: number): number {
  if (zoom === 'none') return 1;
  if (zoom === 'combo') return comboZoomScale(progress);
  const p = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  return 1 + SLOW_ZOOM_AMOUNT * (zoom === 'in' ? p : 1 - p);
}

/** The same scale as an FFmpeg expression; see `comboZoomExpression` about its commas. */
export function insertZoomExpression(zoom: Exclude<PlacedZoom, 'none'>, progress: string): string {
  if (zoom === 'combo') return comboZoomExpression(progress);
  return `(1+${SLOW_ZOOM_AMOUNT}*${zoom === 'in' ? progress : `(1-${progress})`})`;
}
