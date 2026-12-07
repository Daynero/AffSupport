import { useCallback, useState, type SetStateAction } from 'react';
import { registerPrivateCache } from '../private-cache-scope';

/** What was copied from a run that is still being made: the run's key and the values by field. */
export interface PreviewCopies {
  flowId: string;
  values: Record<string, string>;
}

/*
 * By launch, for as long as the page lives, in memory only like the result's own marks
 * (LaunchCopyHistory), and dropped with the other private caches when the access changes.
 * Production 2026-12-07: «Copied» on the catalog name was gone once the launch came back
 * from its refresh; a mark is the launch's and the field's, not the card's that drew it.
 */
const REMEMBERED_LAUNCHES = 60;
const remembered = new Map<string, PreviewCopies>();
registerPrivateCache(() => remembered.clear());

function keep(key: string, copies: PreviewCopies | null) {
  remembered.delete(key);
  if (!copies) return;
  remembered.set(key, copies);
  while (remembered.size > REMEMBERED_LAUNCHES) remembered.delete(remembered.keys().next().value!);
}

/** Tests only. */
export function forgetPreviewCopies() {
  remembered.clear();
}

export function usePreviewCopies(teamId: string, launchId: string | null | undefined) {
  const key = launchId ? `${teamId}:${launchId}` : null;
  const [state, setState] = useState<{ key: string | null; copies: PreviewCopies | null }>(() => ({
    key,
    copies: key ? (remembered.get(key) ?? null) : null
  }));
  // A launch that only now has its id keeps what was copied before it had one.
  const resolve = (current: { key: string | null; copies: PreviewCopies | null }) =>
    current.key === key
      ? current.copies
      : ((key ? remembered.get(key) : undefined) ?? (current.key === null ? current.copies : null));
  const copies = resolve(state);
  const setCopies = useCallback(
    (next: SetStateAction<PreviewCopies | null>) =>
      setState(current => {
        const base = resolve(current);
        const value = typeof next === 'function' ? next(base) : next;
        if (key) keep(key, value);
        return { key, copies: value };
      }),
    // `resolve` reads only `key`.
    [key]
  );
  return [copies, setCopies] as const;
}
