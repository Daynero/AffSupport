/**
 * Blur on an insert: how strong a percent is.
 *
 * The preview (a CSS filter) and the export (FFmpeg) both take the strength from
 * `insertBlurShare`, and both blur the clip after its zoom and crop, inside its own box, giving
 * back at the edges what the empty space outside took away. So the same percent hides the same
 * thing in a 360 px preview, on the whole screen and in the finished file.
 */

/** The strongest blur, percent: nothing can be made out. */
export const INSERT_BLUR_MAX = 100;
/** What the switch turns on, and what a wish without a number means. */
export const INSERT_BLUR_DEFAULT = 50;

/** The deviation at 100 %, as a share of the short side of the clip's box. */
const REACH = 0.25;
/** The eye reads blur by ratios: every step of the slider makes it stronger by about as much. */
const CURVE = 2.8;

/** A blur as a document holds it: a whole percent from 1 to 100; undefined is none. */
export function insertBlur(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const percent = Math.min(INSERT_BLUR_MAX, Math.max(0, Math.round(value)));
  return percent > 0 ? percent : undefined;
}

/**
 * The Gaussian's standard deviation as a share of the short side of the clip's box:
 * 25 % about 1/60, 50 % about 1/20, 75 % about 1/9, 100 % a quarter.
 */
export function insertBlurShare(percent: number | undefined): number {
  const part = (insertBlur(percent) ?? 0) / INSERT_BLUR_MAX;
  return (REACH * Math.expm1(CURVE * part)) / Math.expm1(CURVE);
}

/** What can be blurred: its blur, and how much of it is there without the words of the wish. */
export interface Blurred {
  blur?: number;
  /** Left out when all of the blur is the person's own: also in what was stored before it. */
  blurOwn?: number;
}

/** The blur that stays when the words of the wish are gone, percent. */
export const ownBlur = (item: Blurred): number => item.blurOwn ?? item.blur ?? 0;

/** The same thing with another blur; without one the fields are not there at all. */
export function withBlurOf<T extends Blurred>(item: T, blur: number | undefined, own = blur): T {
  const next = insertBlur(blur);
  const mine = next && (insertBlur(own) ?? 0) < next ? (insertBlur(own) ?? 0) : undefined;
  if (item.blur === next && item.blurOwn === mine) return item;
  const changed = { ...item, blur: next, blurOwn: mine };
  if (next === undefined) delete changed.blur;
  if (mine === undefined) delete changed.blurOwn;
  return changed;
}

/** The same thing hidden as much as any of `others` is. */
export const blurredLike = <T extends Blurred>(item: T, ...others: readonly Blurred[]): T =>
  withBlurOf(
    item,
    Math.max(0, ...others.map(other => other.blur ?? 0)),
    Math.max(0, ...others.map(ownBlur))
  );

/**
 * What the words say, over what is the person's own on `had`: they make it stronger, and when they
 * are gone it is as it was.
 */
export const withBlurSaid = <T extends Blurred>(
  item: T,
  said: number | undefined,
  had: Blurred = {}
): T => withBlurOf(item, Math.max(ownBlur(had), said ?? 0), ownBlur(had));
