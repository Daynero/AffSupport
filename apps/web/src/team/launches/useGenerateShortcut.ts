import { useEffect, useRef } from 'react';
import { matches } from '../palette/shortcuts';

/**
 * ⌘↵ / Ctrl↵ presses the form's own primary button, with everything that greys it out or
 * locks it. The ref goes on an element around that button.
 */
export function useGenerateShortcut<T extends HTMLElement>() {
  const slot = useRef<T>(null);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented || !matches(event, 'mod+enter')) return;
      const button = slot.current?.querySelector('button');
      if (!button || button.closest('[hidden], [inert], [aria-hidden="true"]')) return;
      // A window over the form (accounts, a confirmation) keeps its own keys.
      const focused = event.target instanceof Element ? event.target : null;
      const dialog = focused?.closest('[role="dialog"], [role="alertdialog"]');
      if (dialog && !dialog.contains(button)) return;
      event.preventDefault();
      button.click();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);
  return slot;
}
