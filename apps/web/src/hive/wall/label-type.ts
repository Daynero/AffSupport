import { clamp } from './math';

/**
 * How a name is set on its hexagon, worked out without asking the browser for layout.
 *
 * A label's width matters only for how many lines it takes. The thresholds are measured once per
 * name, and the width is written when the number of lines changes: otherwise every label would be
 * laid out and painted again on each frame of an approach.
 */
export interface LabelFitter {
  /** The narrowest width, in em, that holds the text in 1, 2, 3… lines. */
  thresholds(text: string): readonly number[];
  /** Lines at the width `em`, and the width to write: the same lines, away from the thresholds. */
  wrap(text: string, em: number): [lines: number, width: number];
}

/** Letter spacing of a label, em; `.hive-wall-label` in styles/hive-wall.css says the same. */
const TRACKING = -0.018;
/** Weight of a label's name; `--hive-label-weight` in styles/tokens.css says the same. */
const WEIGHT = 680;

/** `measure` gives a text's width in em, without letter spacing. */
export function createLabelFitter(measure: (text: string) => number): LabelFitter {
  const known = new Map<string, readonly number[]>();
  const width = (text: string) => measure(text) + TRACKING * text.length;

  /** The pieces a line may break between: words, and the parts of a hyphenated word. */
  const pieces = (text: string) => {
    const list: { width: number; gap: number }[] = [];
    for (const word of text.split(' ')) {
      const parts = word.split('-');
      parts.forEach((part, i) => {
        const piece = i < parts.length - 1 ? `${part}-` : part;
        if (piece) list.push({ width: width(piece), gap: i ? 0 : width(' ') });
      });
    }
    return list;
  };

  const thresholds = (text: string) => {
    const cached = known.get(text);
    if (cached) return cached;
    const list = pieces(text);
    const narrowest = (lines: number, from: number): number => {
      if (from >= list.length) return 0;
      let best = Infinity;
      let line = 0;
      for (let i = from; i < list.length; i++) {
        line += list[i].width + (i > from ? list[i].gap : 0);
        if (lines === 1) {
          if (i === list.length - 1) best = Math.min(best, line);
        } else best = Math.min(best, Math.max(line, narrowest(lines - 1, i + 1)));
      }
      return best;
    };
    const result = list.map((_, i) => narrowest(i + 1, 0));
    known.set(text, result);
    return result;
  };

  return {
    thresholds,
    wrap(text, em) {
      const limits = thresholds(text);
      let index = 0;
      while (index < limits.length && limits[index] > em) index++;
      // The longest word is wider than the label: keep the width as it is.
      if (index === limits.length) return [-em, em];
      const low = limits[index];
      const high = index ? limits[index - 1] : low + 9;
      return [index + 1, high - low < 0.5 ? (low + high) / 2 : clamp(em, low + 0.25, high - 0.25)];
    }
  };
}

/** Measures with a canvas in the page's own typeface. */
export function canvasMeasure(): (text: string) => number {
  let context: CanvasRenderingContext2D | null = null;
  return text => {
    if (!context) {
      context = document.createElement('canvas').getContext('2d');
      if (!context) throw new Error('No 2D canvas to measure the labels with');
      context.font = `${WEIGHT} 100px ${getComputedStyle(document.body).fontFamily}`;
    }
    return context.measureText(text).width / 100;
  };
}

/** Font sizes a label may take, px; the rest is covered by the scale in its matrix. */
const FONT_STEPS = [13, 14, 15, 16, 18, 21, 25, 30, 40] as const;
/** How many labels may change their font step within one frame. */
export const STEP_CHANGES_PER_FRAME = 3;

/** The step for a wanted size: the first one not noticeably smaller. */
export const fontStep = (size: number): number =>
  FONT_STEPS.find(step => step >= size - 0.35) ?? FONT_STEPS[FONT_STEPS.length - 1];

/**
 * Decides whether a label takes a new font step in this frame.
 *
 * A new step repaints the label with its blurred shadow, about 1.5 ms of raster each. So only
 * three labels change per frame and the others live on the old step for a few frames. Two do not
 * wait: a new label, and one stretched by more than 10 % or squeezed by more than 40 %.
 */
export function createStepBudget(): (current: number, size: number) => number {
  let changes = 0;
  return (current, size) => {
    const wanted = fontStep(size);
    if (wanted === current) return current;
    const urgent = !current || size > current * 1.1 || size < current * 0.6;
    if (urgent || changes++ < STEP_CHANGES_PER_FRAME) return wanted;
    return current;
  };
}
