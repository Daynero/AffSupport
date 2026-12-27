import { flushSync } from 'react-dom';
import { dropAutoGhost } from './auto-crossfade';

/**
 * A change of the whole page at once — the language, the holiday look — drawn as one dissolve.
 *
 * Such a change moves everything a little (a word gets longer, a garland takes room), so a copy
 * of one section laid over it stands in the wrong place and is seen as a jump. The browser's own
 * picture of the page has no such problem: old and new are two pictures of one window. `is-theming`
 * tells every smaller motion (auto-crossfade, layout-move, route transitions) to keep out.
 */
let running = false;

export function repaint(change: () => void): void {
  const still =
    typeof document === 'undefined' ||
    running ||
    typeof document.startViewTransition !== 'function' ||
    document.visibilityState === 'hidden' ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  if (still) {
    change();
    return;
  }
  dropAutoGhost();
  const root = document.documentElement;
  running = true;
  root.classList.add('is-theming');
  const done = () => {
    running = false;
    root.classList.remove('is-theming');
  };
  try {
    const transition = document.startViewTransition(() => flushSync(change));
    transition.finished.then(done, done);
    // A skipped transition (a second one, a hidden tab) still makes the change.
    transition.ready.catch(() => undefined);
  } catch {
    done();
    change();
  }
}

let askedAt = 0;
/** The change was just asked for, but what draws it is still on its way (a look's own sheet). */
export function askRepaint(): void {
  askedAt = Date.now();
}
/** Whether what has arrived was just asked for, rather than coming with the page. */
export function repaintAsked(): boolean {
  return Date.now() - askedAt < 5_000;
}
