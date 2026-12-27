import { useCallback, useEffect, useRef } from 'react';

/** Resolves when no button of the mouse and no finger is down: at once, or when it is let go. */
export function usePointerRelease(): () => Promise<void> {
  const down = useRef(false);
  const waiting = useRef<(() => void)[]>([]);
  useEffect(() => {
    const press = () => {
      down.current = true;
    };
    const release = () => {
      down.current = false;
      // After what ends the drag itself.
      const ready = waiting.current.splice(0);
      if (ready.length) setTimeout(() => ready.forEach(go => go()), 0);
    };
    // Let go outside of the window: the first move back tells.
    const move = (event: PointerEvent) => {
      if (down.current && event.pointerType === 'mouse' && event.buttons === 0) release();
    };
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    window.addEventListener('pointermove', move);
    return () => {
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('pointermove', move);
    };
  }, []);
  return useCallback(
    () => (down.current ? new Promise<void>(go => waiting.current.push(go)) : Promise.resolve()),
    []
  );
}
