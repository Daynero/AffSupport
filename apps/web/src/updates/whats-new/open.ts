/** Where the screen was opened from: by itself after an update, or by a press. */
export type NewsSource = 'update' | 'menu' | 'window';

export const OPEN_NEWS = 'soty:whats-new';

export const openWhatsNew = (source: Exclude<NewsSource, 'update'>) =>
  window.dispatchEvent(new CustomEvent(OPEN_NEWS, { detail: source }));
