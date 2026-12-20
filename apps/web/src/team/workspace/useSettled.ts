import { useRef } from 'react';

/**
 * The same object as last render while nothing in it has changed (092, W1C).
 *
 * A hook that hands back a fresh object literal every render — a list re-filtered, an empty
 * `new Map()`, a closure written inline — makes any context carrying it new on every render of
 * its provider. The space's providers render with the shell, so each tab press re-drew every
 * reader of that context: the hidden Files board, all its tiles, three times per press.
 *
 * Fields compare by identity, except: arrays compare item by item, an empty Map or Set equals
 * another empty one, and the functions named in `inline` (closures the hook writes afresh each
 * render) keep one identity that always calls the latest closure.
 */
export function useSettled<T extends object>(value: T, inline: readonly (keyof T)[] = []): T {
  const latest = useRef(value);
  latest.current = value;
  const wrappers = useRef(new Map<keyof T, unknown>());
  for (const key of inline)
    if (!wrappers.current.has(key))
      wrappers.current.set(key, (...args: unknown[]) =>
        (latest.current[key] as (...args: unknown[]) => unknown)(...args)
      );
  const next = { ...value };
  for (const key of inline)
    if (typeof value[key] === 'function') next[key] = wrappers.current.get(key) as T[keyof T];
  const kept = useRef<T | null>(null);
  if (!kept.current || !sameFields(kept.current, next)) kept.current = next;
  return kept.current;
}

function sameFields<T extends object>(a: T, b: T): boolean {
  const keys = Object.keys(a) as (keyof T)[];
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(key => sameValue(a[key], b[key]));
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((item, index) => Object.is(item, b[index]));
  if ((a instanceof Map && b instanceof Map) || (a instanceof Set && b instanceof Set))
    return a.size === 0 && b.size === 0;
  return false;
}
