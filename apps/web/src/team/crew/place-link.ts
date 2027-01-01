import { PRODUCTION_SITE_ORIGIN } from '@video-compressor/shared';
import { configuredSiteUrl, siteChannel } from '../../lib/config';
import { CREW_PLACE_PATH } from '../../lib/redirects';

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu;

/** What the lead sends a person. From `next` it leads to the main site, as every invitation does. */
export function crewPlaceLink(id: string): string {
  const site = siteChannel() === 'next' ? PRODUCTION_SITE_ORIGIN : configuredSiteUrl();
  const url = new URL(CREW_PLACE_PATH, site);
  url.searchParams.set('place', id);
  return url.toString();
}

export function crewPlaceOf(search: string): string | null {
  const id = new URLSearchParams(search).get('place');
  return id && UUID.test(id) ? id.toLowerCase() : null;
}

/**
 * Copies a text that is still being made. A browser lets a page write only right after a press, so
 * the promise is handed over at once; one that takes no promise gets the text when it is there.
 */
export async function copyWhenReady(text: Promise<string>): Promise<boolean> {
  try {
    if (typeof ClipboardItem === 'function' && navigator.clipboard?.write) {
      const blob = text.then(value => new Blob([value], { type: 'text/plain' }));
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      return true;
    }
  } catch {
    // The other way below, unless the text itself failed.
  }
  try {
    await navigator.clipboard.writeText(await text);
    return true;
  } catch {
    return false;
  }
}
