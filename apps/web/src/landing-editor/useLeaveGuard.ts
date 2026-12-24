import { useEffect, useRef, useState } from 'react';
import { BEFORE_NAVIGATION_EVENT, navigateTo } from '../lib/navigation';

/** `working`: a paid step or a file is under way; `unsaved`: the edits could not be written. */
export type LeaveQuestion = 'working' | 'unsaved';

/**
 * Leaving the editor, by its own button, by a link of Soty or by closing the page (097): what is
 * unfinished is finished first, and only what cannot be is asked about.
 */
export function useLeaveGuard({
  unfinished,
  finish,
  stays,
  left
}: {
  /** An address that keeps the editor on the page: going there loses nothing. */
  stays?: (path: string) => boolean;
  /** Soty's own move is taking the editor off the screen, with nothing left to ask. */
  left?: () => void;
  /** Something would be lost, or stopped, by leaving this moment. */
  unfinished: () => boolean;
  /** Saves what can be saved; null when nothing is left to ask about. */
  finish: () => Promise<LeaveQuestion | null>;
}) {
  /** Where the person is going, once they say so. */
  const [asking, setAsking] = useState<{ why: LeaveQuestion; go: () => void } | null>(null);
  const trying = useRef(false);
  const passing = useRef(false);
  const live = useRef(true);

  const leave = (go: () => void) => {
    if (!unfinished()) return go();
    if (trying.current) return;
    trying.current = true;
    void finish().then(why => {
      trying.current = false;
      if (!live.current) return;
      if (why) setAsking({ why, go });
      else go();
    });
  };
  const latest = useRef({ unfinished, leave, stays, left });
  latest.current = { unfinished, leave, stays, left };

  useEffect(() => {
    live.current = true;
    const unload = (event: BeforeUnloadEvent) => {
      if (!latest.current.unfinished()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const navigate = (event: Event) => {
      if (passing.current || !(event instanceof CustomEvent)) return;
      const { path, replace, animate } = event.detail as {
        path: string;
        replace: boolean;
        animate: boolean;
      };
      if (latest.current.stays?.(path)) return;
      if (!latest.current.unfinished()) return latest.current.left?.();
      event.preventDefault();
      latest.current.leave(() => {
        latest.current.left?.();
        passing.current = true;
        navigateTo(path, replace, animate);
        passing.current = false;
      });
    };
    window.addEventListener('beforeunload', unload);
    window.addEventListener(BEFORE_NAVIGATION_EVENT, navigate);
    return () => {
      live.current = false;
      window.removeEventListener('beforeunload', unload);
      window.removeEventListener(BEFORE_NAVIGATION_EVENT, navigate);
    };
  }, []);

  return { asking, leave, stay: () => setAsking(null) };
}
