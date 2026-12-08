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
      // The chord is the form's alone: a focused «Close» must not be pressed by it, and a field
      // that swallows Enter must not swallow this one.
      event.preventDefault();
      event.stopPropagation();
      button.click();
    };
    // Capture: ahead of the focused element's own Enter handling.
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, []);
  return slot;
}
