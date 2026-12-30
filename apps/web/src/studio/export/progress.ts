/**
 * One scale for a whole export, 0 to 100, from the first grant to the file in the space. Before
 * there were two: the agent's own (the clips are read in the first 30 of its 100, the render is
 * the rest) and the space bridge's (the same 100 squeezed between 20 and 70), shown as 33 and 23
 * for the same moment.
 *
 * The bands, in the person's order of waiting:
 *   0..5    what the page does first: grants, captions
 *   5..15   the agent fetches the video
 *   15..    the agent reads the clips and renders: up to 80 into the space, 95 onto this computer
 *   80..95  the file goes up into the space
 *   97, 100 the file is checked, the file is there
 */

const clamp = (value: number, low = 0, high = 100) => Math.min(high, Math.max(low, value));

/** The share of the agent's render that is reading the clips; the rest is drawing the video. */
export const CLIPS_SHARE = 30;

/**
 * The agent's own number for `stage`, as the page is told it, on the one scale. `local`: the
 * file is made on this computer (the number is the agent's 0..100); otherwise it goes through
 * the space bridge, where `processing` runs from 20 to 70 and `uploading` from 70 to 95.
 * Null when the stage is not one the page knows or there is nothing to say yet.
 */
export function overallPercent(
  stage: string | null | undefined,
  progress: number | null | undefined,
  local: boolean
): number | null {
  const amount = clamp(Number.isFinite(progress) ? (progress as number) : 0);
  switch (stage) {
    case 'preparing':
      return progress == null ? null : amount * 0.05;
    case 'downloading':
      return 5 + (10 * clamp(local ? amount : (amount / 20) * 100)) / 100;
    case 'processing': {
      if (progress == null) return null;
      const raw = clamp(local ? amount : (amount - 20) * 2);
      return 15 + raw * (local ? 0.8 : 0.65);
    }
    case 'uploading':
      return 80 + (clamp(((amount - 70) / 25) * 100) / 100) * 15;
    case 'finalizing':
      return 97;
    case 'completed':
      return 100;
    default:
      return null;
  }
}

/**
 * How far the render itself is, 0 to 100, once the clips are read; null before that. It is
 * what a time left can be told from, which the whole export's number cannot.
 */
export function renderShare(
  stage: string | null | undefined,
  progress: number | null | undefined,
  local: boolean
): number | null {
  if (stage !== 'processing' || progress == null || !Number.isFinite(progress)) return null;
  const raw = local ? progress : (progress - 20) * 2;
  if (raw < CLIPS_SHARE) return null;
  return Math.min(100, Math.round(((raw - CLIPS_SHARE) / (100 - CLIPS_SHARE)) * 100));
}

/** A percentage that only ever goes up: a step of the agent that reports less than before is ignored. */
export function neverBack(before: number | null, next: number | null): number | null {
  if (next === null) return before;
  return before === null ? next : Math.max(before, next);
}

/** How much of an export with a stitch after it is the render. */
const RENDER_PART = 0.75;

/** One number for a render and the stitch that follows it, out of what each says of itself. */
export function chainedPercent(percent: number | null, part: 'render' | 'stitch'): number | null {
  if (part === 'stitch') return Math.round(100 * RENDER_PART + (percent ?? 0) * (1 - RENDER_PART));
  return percent === null ? null : Math.round(percent * RENDER_PART);
}
