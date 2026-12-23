import { PRODUCT_VERSION } from '@video-compressor/shared';

/**
 * The release these news belong to. Null while it is being made: its number is the build's own.
 * The release that ships them writes its number here, or the first hotfix, which brings no news,
 * would show them as its own.
 */
const RELEASE: string | null = null;
export const newsVersion = () => RELEASE ?? PRODUCT_VERSION;

/** Where the screen was opened from: by itself after an update, or by a press. */
export type NewsSource = 'update' | 'menu' | 'window';

export const OPEN_NEWS = 'soty:whats-new';

/** A press on «What's new», and what the focus goes back to when the screen is closed. */
export interface NewsPress {
  source: Exclude<NewsSource, 'update'>;
  from?: HTMLElement | null;
}

export const openWhatsNew = (source: NewsPress['source'], from?: HTMLElement | null) =>
  window.dispatchEvent(new CustomEvent<NewsPress>(OPEN_NEWS, { detail: { source, from } }));
