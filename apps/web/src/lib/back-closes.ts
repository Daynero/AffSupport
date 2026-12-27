import { useEffect, useRef } from 'react';
import {
  currentRoute,
  entryPosition,
  overEntry,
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
 * direction the person was going.
 */
export function useBackCloses(open: boolean, close: () => void): void {
  const state = useRef({ open, close });
  state.current = { open, close };
  /** Where the surface's entry stands; null while there is none. */
  const at = useRef<number | null>(null);
  /** The step back this made itself, not yet arrived. */
  const leaving = useRef(false);
  const last = useRef<number | null>(null);

  useEffect(() => {
    const enter = () => {
      pushOverEntry();
      at.current = last.current = entryPosition();
    };
    if (open) {
      if (!leaving.current && overEntry() === null) enter();
      else at.current = entryPosition();
      return;
    }
    // After whatever closed it: a press that leaves for another screen writes its own entry first.
    const timer = window.setTimeout(() => {
      at.current = null;
      const under = overEntry();
      if (state.current.open || under === null) return;
      if (under === currentRoute()) {
        leaving.current = true;
        history.back();
      } else settleOverEntry();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    last.current = entryPosition();
    const moved = () => {
      const from = last.current;
      const here = entryPosition();
      last.current = here;
      const own = leaving.current;
      leaving.current = false;
      if (overEntry() !== null) {
        if (state.current.open) at.current = here;
        // Its surface is gone: on, the way the person was going.
        else if (from !== null && here !== null && here > from) history.forward();
        else history.back();
        return;
      }
      if (!state.current.open) return;
      if (own) {
        // Opened again while the step back was on its way.
        pushOverEntry();
        at.current = last.current = entryPosition();
      } else if (at.current !== null && here !== null && here < at.current) {
        at.current = null;
        state.current.close();
      }
    };
    window.addEventListener('popstate', moved);
    return () => window.removeEventListener('popstate', moved);
  }, []);
}
