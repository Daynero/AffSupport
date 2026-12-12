import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useOptionalAuth } from '../auth/AuthContext';
import { getSupabaseClient } from '../lib/supabase';
import { isR2Space } from '../api/space-storage';

/**
 * «Видалити назавжди, без кошика» — a choice that stays.
 *
 * Ticked once, it is ticked in every deletion dialog of every R2 space until the person clears it.
 * It lives with the person, not the space: in the account's metadata on the server (so a second
 * device agrees) and in this browser (so the first dialog after a reload is right before the
 * account answers). The server's value wins when the session is read; a write goes to both.
 */

const STORAGE_KEY = 'soty.delete-forever.v1';
const METADATA_KEY = 'delete_forever';

const listeners = new Set<() => void>();
let current = readLocal();
let hydratedFor: string | null = null;

function readLocal(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeLocal(value: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(value));
  } catch {
    // Blocked storage: the choice still holds for this page and the account.
  }
}

function publish(value: boolean): void {
  if (current === value) return;
  current = value;
  for (const listener of listeners) listener();
}

/** Sets the choice everywhere: this page, this browser, the account. */
export function setDeleteForever(value: boolean): void {
  writeLocal(value);
  publish(value);
  void getSupabaseClient()
    ?.auth.updateUser({ data: { [METADATA_KEY]: value } })
    .catch(() => undefined);
}

/** What the account says, read once per signed-in person. */
export function hydrateDeleteForever(userId: string | null, metadata: unknown): void {
  if (userId === null || hydratedFor === userId) return;
  hydratedFor = userId;
  if (typeof metadata !== 'object' || metadata === null) return;
  const stored = (metadata as Record<string, unknown>)[METADATA_KEY];
  if (typeof stored !== 'boolean') return;
  writeLocal(stored);
  publish(stored);
}

/** For tests: forget what was read. */
export function resetDeleteForeverForTests(): void {
  hydratedFor = null;
  current = readLocal();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export interface DeleteForeverChoice {
  /** The checkbox is offered: an R2 space (Google spaces are frozen and have no such choice). */
  available: boolean;
  /** Delete for good, past the trash: offered and ticked. */
  checked: boolean;
  setChecked: (value: boolean) => void;
}

export function useDeleteForever(teamId: string | null | undefined): DeleteForeverChoice {
  const auth = useOptionalAuth();
  const userId = auth?.user?.id ?? null;
  const metadata = auth?.user?.user_metadata;
  useEffect(() => hydrateDeleteForever(userId, metadata), [userId, metadata]);
  const stored = useSyncExternalStore(
    subscribe,
    () => current,
    () => false
  );
  const available = typeof teamId === 'string' && isR2Space(teamId);
  const setChecked = useCallback((value: boolean) => setDeleteForever(value), []);
  return { available, checked: available && stored, setChecked };
}
