/** Where the screen was opened from: by itself after an update, or by a press. */
export type NewsSource = 'update' | 'menu' | 'window';

/** A press on «What's new», and what the focus goes back to when the screen is closed. */
export interface NewsPress {
  source: Exclude<NewsSource, 'update'>;
  from?: HTMLElement | null;
}

let answer: ((press: NewsPress) => void) | null = null;
let early: NewsPress | null = null;

/** The one who opens the screen; null when it leaves the page. */
export const answerNews = (by: typeof answer) => {
  answer = by;
  if (!by || !early) return;
  by(early);
  early = null;
};

/** The one who answers is code on its way at first: a press made before that waits for it. */
export const openWhatsNew = (source: NewsPress['source'], from?: HTMLElement | null) => {
  if (answer) answer({ source, from });
  else early = { source, from };
};
