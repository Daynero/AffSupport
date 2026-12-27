import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useOptionalAuth } from '../../auth/AuthContext';
import { requireSupabaseClient, withFreshSession } from '../../lib/supabase';
import {
  NO_PUBLICATION_TIME,
  PUBLICATION_TIME,
  type PublicationTimePreference
} from './publicationTime';

/*
 * «Запам'ятати час» — one per person, kept in the database so it is the same on every computer
 * (user_catalog_publication_time, 20270121100000). A copy in this browser lets a form open with
 * it at once; the database answer replaces it as soon as it comes.
 *
 * Before this, the time used last was kept in this browser per space
 * (`soty.catalog-preference.v1:publication:…`, catalogPreferences.ts). Someone who deferred a
 * link there starts with «remember» on and that time, so nothing they chose is lost.
 */

/** Under the catalog preference prefix: cleared with the rest on sign-out. */
const CACHE_PREFIX = 'soty.catalog-preference.v1:time:';
const LEGACY_PREFIX = 'soty.catalog-preference.v1:publication:';
/** Typing a time saves once it has settled, not on every digit. */
const SAVE_DELAY_MS = 800;

function parse(value: unknown): PublicationTimePreference | null {
  if (!value || typeof value !== 'object') return null;
  const { remember, time } = value as Record<string, unknown>;
  if (typeof remember !== 'boolean') return null;
  const valid = typeof time === 'string' && PUBLICATION_TIME.test(time) ? time : null;
  if (remember && !valid) return null;
  return { remember, time: valid };
}

function readCache(userId: string): PublicationTimePreference | null {
  try {
    return parse(JSON.parse(localStorage.getItem(CACHE_PREFIX + userId) ?? 'null'));
  } catch {
    return null;
  }
}

function writeCache(userId: string, value: PublicationTimePreference): void {
  try {
    localStorage.setItem(CACHE_PREFIX + userId, JSON.stringify(value));
  } catch {
    // Not kept in this browser: the database still has it.
  }
}

/**
 * The time this person picked before, from the per-space memory of 1.8.2: a deferred one first,
 * else any time other than the untouched 12:00. Null for someone who never chose one.
 */
export function legacyPublicationTime(userId: string): string | null {
  let chosen: string | null = null;
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith(`${LEGACY_PREFIX}${userId}:`)) continue;
      const value = JSON.parse(localStorage.getItem(key) ?? 'null') as Record<
        string,
        unknown
      > | null;
      const time = value?.time;
      if (typeof time !== 'string' || !PUBLICATION_TIME.test(time)) continue;
      if (value?.delayed === true) return time;
      if (time !== '12:00') chosen ??= time;
    }
  } catch {
    // Unreadable storage: nothing to carry over.
  }
  return chosen;
}

/** `known`: from the database or this browser's copy; `derived`: worked out from 1.8.2's memory. */
let current: {
  userId: string;
  value: PublicationTimePreference;
  source: 'known' | 'derived';
} | null = null;
const loaded = new Set<string>();
const listeners = new Set<() => void>();
let pendingSave: ReturnType<typeof setTimeout> | null = null;

function publish(userId: string, value: PublicationTimePreference): void {
  current = { userId, value, source: 'known' };
  writeCache(userId, value);
  for (const listener of listeners) listener();
}

/** What this person keeps, at once: the last known answer, else what 1.8.2 remembered. */
export function readPublicationTime(userId: string | null | undefined): PublicationTimePreference {
  if (!userId) return NO_PUBLICATION_TIME;
  if (current?.userId === userId && current.source === 'known') return current.value;
  const cached = readCache(userId);
  if (cached) {
    current = { userId, value: cached, source: 'known' };
    return cached;
  }
  // Worked out again on each read until the database answers, as 1.8.2's memory may still
  // change in this tab; the same answer keeps the same object.
  const legacy = legacyPublicationTime(userId);
  if (
    current?.userId === userId &&
    current.value.time === legacy &&
    current.value.remember === Boolean(legacy)
  )
    return current.value;
  const value = legacy ? { remember: true, time: legacy } : NO_PUBLICATION_TIME;
  current = { userId, value, source: 'derived' };
  return value;
}

async function send(value: PublicationTimePreference): Promise<void> {
  try {
    await withFreshSession(() =>
      requireSupabaseClient().rpc('set_catalog_publication_time', {
        p_remember: value.remember,
        p_time: value.time
      })
    );
  } catch {
    // The next form still has it from this browser; the next change sends it again.
  }
}

/** Reads the database once per person per page; carries the 1.8.2 time over when it has none. */
export async function loadPublicationTime(userId: string): Promise<void> {
  if (loaded.has(userId)) return;
  loaded.add(userId);
  try {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().rpc('get_catalog_publication_time')
    );
    if (error) throw error;
    const stored = parse(data);
    if (stored) {
      publish(userId, stored);
      return;
    }
    if (data !== null) return;
    // Nothing in the database yet: what this browser knew becomes the person's.
    const local = readCache(userId);
    const legacy = legacyPublicationTime(userId);
    const value = local ?? (legacy ? { remember: true, time: legacy } : null);
    if (value) {
      publish(userId, value);
      await send(value);
    }
  } catch {
    // Offline or refused: this browser's copy stands; the next page tries again.
    loaded.delete(userId);
  }
}

export function savePublicationTime(
  userId: string | null | undefined,
  value: PublicationTimePreference
): void {
  if (!userId) return;
  const parsed = parse(value);
  if (!parsed) return;
  publish(userId, parsed);
  if (pendingSave) clearTimeout(pendingSave);
  pendingSave = setTimeout(() => {
    pendingSave = null;
    void send(parsed);
  }, SAVE_DELAY_MS);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For tests: forget what this page read. */
export function resetPublicationTimeStore(): void {
  current = null;
  loaded.clear();
  if (pendingSave) clearTimeout(pendingSave);
  pendingSave = null;
}

/** The person's «remember the time» and the setters every schedule shares. */
export function usePublicationTime() {
  const userId = useOptionalAuth()?.user?.id ?? null;
  useEffect(() => {
    if (userId) void loadPublicationTime(userId);
  }, [userId]);
  const value = useSyncExternalStore(
    subscribe,
    () => readPublicationTime(userId),
    () => NO_PUBLICATION_TIME
  );
  const setRemember = useCallback(
    (remember: boolean, time: string) =>
      savePublicationTime(userId, {
        remember,
        time: PUBLICATION_TIME.test(time) ? time : readPublicationTime(userId).time
      }),
    [userId]
  );
  /** A time typed or picked: kept only while «remember» is on. */
  const rememberTime = useCallback(
    (time: string) => {
      const now = readPublicationTime(userId);
      if (now.remember && PUBLICATION_TIME.test(time) && time !== now.time)
        savePublicationTime(userId, { remember: true, time });
    },
    [userId]
  );
  return { preference: value, setRemember, rememberTime };
}
