/** When the header's button last asked for the manager; read once as the manager opens. */
let headerPressedAt: number | null = null;

/** Longer than the manager's first download; a press that led nowhere is forgotten by then. */
const HEADER_PRESS_MS = 10_000;

export function noteManagerHeaderPress(
  event: Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>
): void {
  // A press that opens another tab, or saves the link, opens no manager here.
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  headerPressedAt = Date.now();
}

/** Call as the manager mounts, before the `catalog=` address is consumed. */
export function takeManagerEntry(): 'header' | 'address' | 'other' {
  const pressedAt = headerPressedAt;
  headerPressedAt = null;
  if (pressedAt !== null && Date.now() - pressedAt < HEADER_PRESS_MS) return 'header';
  return new URLSearchParams(window.location.search).has('catalog') ? 'address' : 'other';
}
