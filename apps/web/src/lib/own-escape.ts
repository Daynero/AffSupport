import type { KeyboardEvent } from 'react';

/** Escape undoes what is open or typed here first; the window around it closes on the next one. */
export const ownEscape = (busy: boolean, undo: () => void) => (event: KeyboardEvent) => {
  if (event.key !== 'Escape' || !busy) return;
  event.stopPropagation();
  undo();
};
