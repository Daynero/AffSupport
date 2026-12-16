import { useCallback, useSyncExternalStore } from 'react';
import type { MontageClock } from './types';

/**
 * One value read from the montage's clock: the component is drawn again only when the value
 * changes, not on every frame, so read something coarse (the phrase being said, whether it is
 * playing) and answer a primitive. A thing that moves with every frame, the playhead or the
 * counter, writes itself to the page from `clock.subscribe` instead.
 */
export function useClock<T extends string | number | boolean | null>(
  clock: MontageClock,
  read: (clock: MontageClock) => T
): T {
  const value = useCallback(() => read(clock), [clock, read]);
  return useSyncExternalStore(clock.subscribe, value, value);
}

export const isPlaying = (clock: MontageClock): boolean => clock.playing();
