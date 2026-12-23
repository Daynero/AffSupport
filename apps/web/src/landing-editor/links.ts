import {
  linkHref,
  type LandingEditState,
  type LandingLink,
  type LandingPage
} from '@video-compressor/shared';

export interface LinkTarget {
  /** The landing's page it opens; null for everything else. */
  to: string | null;
  /** A page of the landing that is not there. */
  broken: boolean;
}

/** Where a link leads now: the local app knows it for the address it came with, not for a new one. */
export function linkTarget(
  state: LandingEditState,
  pages: readonly LandingPage[],
  link: LandingLink
): LinkTarget {
  const href = linkHref(state, link);
  if (href === link.href) return { to: link.to, broken: link.broken };
  // Another site, a macro of a tracker, a place on the same page.
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\?)/iu.test(href) || /[{}]/u.test(href))
    return { to: null, broken: false };
  let path: string;
  try {
    const base = `http://landing/${link.page.split('/').map(encodeURIComponent).join('/')}`;
    path = decodeURIComponent(new URL(href, base).pathname).slice(1);
  } catch {
    return { to: null, broken: false };
  }
  const folder = path && !path.endsWith('/') ? `${path}/` : path;
  const to = [path, `${folder}index.html`].find(one => pages.some(page => page.path === one));
  return { to: to ?? null, broken: to === undefined && /\.html?$/iu.test(path) };
}
