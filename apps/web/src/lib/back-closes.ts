import { useEffect, useRef } from 'react';
import {
  carryAddress,
  currentRoute,
  entryPosition,
  entryRoute,
  overEntry,
  pathnameOf,
  pushOverEntry,
  settleOverEntry
} from './navigation';

/**
 * Back puts away what was opened over the screen, before it leaves the screen — for a surface
 * that has no address of its own. (A launch and a task have one, and close on Back by it.)
 *
 * Opening writes one entry of the same address; Back takes it away and the surface closes. Closed
 * any other way, the surface takes the entry with it, so Back is never pressed for nothing. An
 * entry met with its surface gone — come back to from another folder — is passed by, in the
 * direction the person was going. What was changed in place meanwhile (a search, a filter) stays.
 *
 * `covered`: something with an address of its own is open over the surface. Back is that one's
 * until it has gone; only then does the surface write its entry.
 */
export function useBackCloses(open: boolean, close: () => void, covered = false): void {
  const state = useRef({ open, close, covered });
  state.current = { open, close, covered };
  /** Where the surface's entry stands; null while there is none. */
  const at = useRef<number | null>(null);
  /** The step back this made itself, not yet arrived. */
  const leaving = useRef(false);
  const last = useRef<number | null>(null);

  useEffect(() => {
    if (open) {
      if (covered || leaving.current) return;
      if (overEntry() === null) {
        pushOverEntry();
        last.current = entryPosition();
      }
      at.current = entryPosition();
      return;
    }
    // After whatever closed it: a press that leaves for another screen writes its own entry first.
    const timer = window.setTimeout(() => {
      at.current = null;
      const under = overEntry();
      if (state.current.open || leaving.current || under === null) return;
      if (samePage(under, currentRoute())) {
        leaving.current = true;
        history.back();
      } else settleOverEntry();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, covered]);

  useEffect(() => {
    last.current = entryPosition();
    const moved = () => {
      const from = last.current;
      const here = entryPosition();
      last.current = here;
      const own = leaving.current;
      leaving.current = false;
      const over = overEntry();
      if (over !== null) {
        if (state.current.open) at.current = here;
        // Its surface is gone, but the address was changed on it: it is a place now.
        else if (over !== currentRoute()) settleOverEntry();
        // On, the way the person was going — while there is somewhere to go.
        else if (from !== null && here !== null && here > from && entryRoute(here + 1) !== null)
          history.forward();
        else history.back();
        return;
      }
      const surface = own ? from : at.current;
      if (surface !== null && here === surface - 1) carryAddress(entryRoute(surface) ?? '');
      if (!state.current.open) return;
      if (own) {
        // Opened again while the step back was on its way.
        if (state.current.covered) return;
        pushOverEntry();
        at.current = last.current = entryPosition();
      } else if (at.current !== null && here !== null && here < at.current) {
        at.current = null;
        state.current.close();
      }
    };
    // Before the screens hear of the step, so none of them sees the address of a moment.
    window.addEventListener('popstate', moved, true);
    return () => window.removeEventListener('popstate', moved, true);
  }, []);
}

const samePage = (one: string, other: string) => pathnameOf(one) === pathnameOf(other);
