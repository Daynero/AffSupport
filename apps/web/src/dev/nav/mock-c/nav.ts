import { cameFrom } from '../model';
import type { PlaceId, ProtoNav } from '../model';
import { lastPlace } from '../variants/c-pins';
import { readMock } from './store';

/** The `sub` that opens the form of a new thing over its list. */
export const NEW = 'new';

/** Where a space opens: one answer for the switcher, the page of spaces, the palette and the sign-in. */
export function startPlace(spaceId: string): PlaceId {
  const { start } = readMock().me;
  if (start === 'hub') return 'hub';
  return start === 'last' ? lastPlace(spaceId) : 'explorer';
}

export function enterSpace(nav: ProtoNav, spaceId: string): void {
  nav.to({
    spaceId,
    place: startPlace(spaceId),
    state: nav.state === 'gone' ? 'ok' : nav.state
  });
}

/**
 * Puts away what `sub` had opened over a screen. Opened from that same screen, it is one step
 * back, so «Назад» afterwards does not walk through it; opened from elsewhere, the address is
 * rewritten in place.
 */
export function closeOver(nav: ProtoNav, sub: string | null = null): void {
  const from = cameFrom();
  if (from && from.place === nav.place && from.spaceId === nav.spaceId && from.sub === sub) {
    nav.back();
  } else {
    nav.to({ place: nav.place, sub }, true);
  }
}
