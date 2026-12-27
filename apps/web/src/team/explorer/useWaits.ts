import { useCallback, useEffect, useRef } from 'react';

/**
 * A `setTimeout` that ends with the screen: what still waits when it closes never runs, and
 * nothing starts to wait after that (an upload goes on behind a closed screen).
 */
export function useWaits(): (run: () => void, ms: number) => void {
  const waits = useRef(new Set<number>());
  const closed = useRef(false);
  useEffect(() => {
    const going = waits.current;
    closed.current = false;
    return () => {
      closed.current = true;
      for (const wait of going) window.clearTimeout(wait);
      going.clear();
    };
  }, []);
  return useCallback((run, ms) => {
    if (closed.current) return;
    const wait = window.setTimeout(() => {
      waits.current.delete(wait);
      run();
    }, ms);
    waits.current.add(wait);
  }, []);
}
