/** Where the screen was opened from: by itself after an update, or by a press. */
export type NewsSource = 'update' | 'menu' | 'window';

/** A press on «What's new», and what the focus goes back to when the screen is closed. */
export interface NewsPress {
  source: Exclude<NewsSource, 'update'>;
  from?: HTMLElement | null;
}

let answer: ((press: NewsPress) => void) | null = null;

/** The one who opens the screen; null when it leaves the page. */
export const answerNews = (by: typeof answer) => {
  answer = by;
};

export const openWhatsNew = (source: NewsPress['source'], from?: HTMLElement | null) =>
  answer?.({ source, from });
