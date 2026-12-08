import { useEffect, useRef } from 'react';
import { matches } from '../palette/shortcuts';

/**
 * ⌘↵ / Ctrl↵ presses the form's own primary button, with everything that greys it out or
 * locks it. The ref goes on an element around that button.
 *
 * A chord that finds the button greyed (typing was just saved, the form has just opened) waits
 * up to three seconds for it: longer than the autosave. Anything else the person does drops it.
 */
export function useGenerateShortcut<T extends HTMLElement>() {
  const slot = useRef<T>(null);
  useEffect(() => {
    let waiting = 0;
    // A pressed Generate is not pressed again by a waiting chord until something new is typed.
    let spent = false;
    const shown = () => {
      const button = slot.current?.querySelector('button');
      return button?.closest('[hidden], [inert], [aria-hidden="true"]') ? null : button;
    };
    const drop = (event?: Event) => {
      window.clearInterval(waiting);
      if (event?.type === 'input') spent = false;
      if (event?.type === 'click' && slot.current?.contains(event.target as Node)) spent = true;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || ['Meta', 'Control', 'Shift', 'Alt'].includes(event.key)) return;
      drop();
      if (event.defaultPrevented || !matches(event, 'mod+enter')) return;
      const button = shown();
      if (!button) return;
      // A window over the form (accounts, a confirmation) keeps its own keys.
      const focused = event.target instanceof Element ? event.target : null;
      const dialog = focused?.closest('[role="dialog"], [role="alertdialog"]');
      if (dialog && !dialog.contains(button)) return;
      // The chord is the form's alone: a focused «Close» must not be pressed by it, and a field
      // that swallows Enter must not swallow this one.
      event.preventDefault();
      event.stopPropagation();
      if (!button.disabled) return button.click();
      if (spent) return;
      let left = 30;
      waiting = window.setInterval(() => {
        const ready = shown();
        if (ready && !ready.disabled) {
          drop();
          ready.click();
        } else if (!--left) drop();
      }, 100);
    };
    // Capture: ahead of the focused element's own handling.
    document.addEventListener('keydown', onKeyDown, true);
    const others = ['click', 'input', 'pointerdown'];
    for (const type of others) document.addEventListener(type, drop, true);
    return () => {
      drop();
      document.removeEventListener('keydown', onKeyDown, true);
      for (const type of others) document.removeEventListener(type, drop, true);
    };
  }, []);
  return slot;
}
