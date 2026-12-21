import { useSyncExternalStore } from 'react';

/**
 * A value of the prototype kept in this browser (pins, what was seen, a switch): one string in
 * `localStorage`, read through `useSyncExternalStore`, so every part of the shell that shows it
 * follows a change at once — and another tab does too.
 */
export interface LocalStore<T> {
  read: () => T;
  write: (value: T) => void;
  subscribe: (listener: () => void) => () => void;
}

/** The store's value, followed. */
export function useLocalStore<T>(store: LocalStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.read);
}

export function createLocalStore<T>(
  key: string,
  parse: (value: unknown) => T | null,
  fallback: T
): LocalStore<T> {
  const event = `soty:nav-proto-store:${key}`;
  let cachedRaw: string | null = null;
  let cached: T = fallback;

  const readRaw = (): string => {
    try {
      return window.localStorage.getItem(key) ?? '';
    } catch {
      return '';
    }
  };
  const read = (): T => {
    const raw = readRaw();
    if (raw === cachedRaw) return cached;
    cachedRaw = raw;
    cached = fallback;
    if (raw) {
      try {
        cached = parse(JSON.parse(raw)) ?? fallback;
      } catch {
        // A corrupt value reads as the default.
      }
    }
    return cached;
  };
  const write = (value: T) => {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Storage may be blocked: the value then lives until the page is closed.
      cachedRaw = readRaw();
      cached = value;
    }
    window.dispatchEvent(new Event(event));
  };
  const subscribe = (listener: () => void) => {
    window.addEventListener(event, listener);
    window.addEventListener('storage', listener);
    return () => {
      window.removeEventListener(event, listener);
      window.removeEventListener('storage', listener);
    };
  };
  return { read, write, subscribe };
}
