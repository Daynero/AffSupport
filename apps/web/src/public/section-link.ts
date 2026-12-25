import type { MouseEvent } from 'react';

/** Glides to a part of the page already open; the address follows, the Back button does not. */
export function sectionLink(event: MouseEvent<HTMLAnchorElement>, id: string) {
  if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const section = document.getElementById(id);
  if (!section) return;
  event.preventDefault();
  history.replaceState(history.state, '', `/#${id}`);
  const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  section.scrollIntoView({ behavior: calm ? 'auto' : 'smooth' });
  // The next Tab goes on from the section, as after the browser's own jump.
  section.focus({ preventScroll: true });
}
