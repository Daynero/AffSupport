import { useCallback } from 'react';
import { createLocalStore, useLocalStore } from './local-store';

/** The video hints: one switch for all of them, and which places' hints were opened. */
const enabled = createLocalStore<boolean>(
  'soty.nav-proto.hints',
  value => (typeof value === 'boolean' ? value : null),
  true
);

const seen = createLocalStore<ReadonlyArray<string>>(
  'soty.nav-proto.hints-seen',
  value =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : null,
  []
);

export function useHints(): {
  on: boolean;
  setOn: (next: boolean) => void;
  isSeen: (place: string) => boolean;
  markSeen: (place: string) => void;
} {
  const on = useLocalStore(enabled);
  const opened = useLocalStore(seen);
  const isSeen = useCallback((place: string) => opened.includes(place), [opened]);
  const markSeen = useCallback((place: string) => {
    const now = seen.read();
    if (!now.includes(place)) seen.write([...now, place]);
  }, []);
  return { on, setOn: enabled.write, isSeen, markSeen };
}
