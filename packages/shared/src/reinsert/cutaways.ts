/**
 * The shots a caption style is learned from, before anybody has said which shots are inserts.
 *
 * A style is learned where the picture behind the words changes all the time. The presenter does
 * the opposite: the same coat and the same wall stand there in every shot of them and would read
 * as a colour of the captions. The presenter is the picture that comes back, so the largest group
 * of shots that look alike is left out, when enough other shots remain to learn from.
 */
import { CUT_FRAME_BYTES, type CutSegment } from './cuts.js';

/** Shots alike in at least this share of their colours are one place; a zoom keeps them so. */
export const ALIKE_SHARE = 0.72;
/** A place that comes back in at least this many shots is the presenter's... */
export const PRESENTER_MIN_SHOTS = 3;
/** ...and is left out only while at least this many other shots remain. */
export const CUTAWAY_MIN_SHOTS = 3;
/** Shots shorter than this many frames say nothing. */
const MIN_FRAMES = 6;
const BINS = 512;

type Shot = Pick<CutSegment, 'i' | 'start' | 'end' | 'tail'>;

/** The shots to learn from; `frameAt` answers a small frame of the video (`CUT_FRAME_BYTES`). */
export function cutawayShots<T extends Shot>(
  segments: readonly T[],
  frameAt: (n: number) => Uint8Array
): T[] {
  const shots = segments.filter(s => !s.tail && s.end - s.start >= MIN_FRAMES);
  const pixels = CUT_FRAME_BYTES / 3;
  const colours = shots.map(s => {
    const frame = frameAt(s.start + ((s.end - s.start) >> 1));
    const bins = new Uint16Array(BINS);
    for (let q = 0; q < CUT_FRAME_BYTES; q += 3)
      bins[((frame[q] >> 5) << 6) | ((frame[q + 1] >> 5) << 3) | (frame[q + 2] >> 5)]++;
    return bins;
  });
  // Each shot joins the first place it looks like: a place is known by its first shot.
  const places: number[][] = [];
  colours.forEach((bins, i) => {
    const home = places.find(place => {
      const first = colours[place[0]];
      let common = 0;
      for (let b = 0; b < BINS; b++) common += Math.min(bins[b], first[b]);
      return common / pixels >= ALIKE_SHARE;
    });
    if (home) home.push(i);
    else places.push([i]);
  });
  const presenter = places.reduce<number[]>((a, b) => (b.length > a.length ? b : a), []);
  if (presenter.length < PRESENTER_MIN_SHOTS || shots.length - presenter.length < CUTAWAY_MIN_SHOTS)
    return shots;
  const out = new Set(presenter);
  return shots.filter((_, i) => !out.has(i));
}
