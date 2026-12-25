import { useEffect, useState } from 'react';

/** A motion token in milliseconds; one millisecond when less motion is asked for. */
export function motionMs(token: `--motion-${string}`): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  const number = Number.parseFloat(value) || 0;
  return value.endsWith('ms') ? number : number * 1000;
}

/** A value that is still shown while its surface fades away. */
export function useLingering<T>(value: T | null, token: `--motion-${string}` = '--motion-base') {
  const [held, setHeld] = useState(value);
  useEffect(() => {
    if (value !== null) {
      setHeld(value);
      return;
    }
    const timer = window.setTimeout(() => setHeld(null), motionMs(token));
    return () => window.clearTimeout(timer);
  }, [token, value]);
  return { shown: value ?? held, leaving: value === null };
}
