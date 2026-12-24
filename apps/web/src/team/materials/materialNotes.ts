import { withReadDeadline } from '../readCoordinator';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { TeamApiError, teamApi } from '../../api/team';
import {
  privateCacheActor,
  privateCacheEpoch,
  privateClientId,
  privateCacheSuperseded,
  registerPrivateCache,
  usePrivateCacheEpoch
} from '../private-cache-scope';
import { tabDrafts } from '../tabDrafts';

/** A private note shared by surfaces in the same authenticated access scope. */
export interface MaterialNoteClient {
  getMaterialNote: (
    teamId: string,
    materialId: string,
    options?: { signal?: AbortSignal }
  ) => Promise<string | null>;
  setMaterialNote: (teamId: string, materialId: string, note: string) => Promise<string | null>;
}
type Entry = { state: 'loading' } | { state: 'ready'; note: string | null } | { state: 'failed' };
const entries = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();
const pending = new Map<
  string,
  { revision: number; promise: Promise<void>; controller: AbortController }
>();
const versions = new Map<string, object>();
const writes = new Map<string, { version: object; promise: Promise<string | null> }>();
let generation = 0;
const keyOf = (teamId: string, materialId: string, client: MaterialNoteClient) =>
  JSON.stringify([privateCacheEpoch(), privateClientId(client), teamId, materialId]);
function put(key: string, entry: Entry) {
  entries.set(key, entry);
  while (entries.size > 200) {
    const oldest = entries.keys().next().value!;
    entries.delete(oldest);
    versions.delete(oldest);
  }
  listeners.get(key)?.forEach(listener => listener());
}
/** Words typed into a note and not saved yet: another file may be chosen before they are. */
export interface NoteDraft {
  text: string;
  /** The note as it was when these words were begun. */
  over: string;
}
const drafts = tabDrafts<NoteDraft>('note-drafts');
// An earlier build kept the words alone: over any note there is now they are asked about, and a
// note that was emptied is over one nobody could have written.
const wordsAlone = tabDrafts<string>('material-notes');
for (const [key, text] of [...wordsAlone]) {
  if (!drafts.has(key)) drafts.set(key, { text, over: text ? '' : '\0' });
  wordsAlone.delete(key);
}
const draftKey = (teamId: string, materialId: string) =>
  JSON.stringify([privateCacheActor(), teamId, materialId]);
export const noteDraft = (teamId: string, materialId: string): NoteDraft | undefined =>
  drafts.get(draftKey(teamId, materialId));
export function keepNoteDraft(teamId: string, materialId: string, draft: NoteDraft | null): void {
  if (draft) drafts.set(draftKey(teamId, materialId), draft);
  else drafts.delete(draftKey(teamId, materialId));
  editors.forEach((_, listener) => listener());
}
/** The open editors, each with the note it is of. */
const editors = new Map<() => void, string>();
export const hasOtherEditor = (teamId: string, materialId: string): boolean =>
  [...editors.values()].filter(key => key === draftKey(teamId, materialId)).length > 1;
/** One text for every editor of the same note: what is typed in one is seen in the other. */
export function useNoteDraft(teamId: string, materialId: string): NoteDraft | undefined {
  const key = draftKey(teamId, materialId);
  const subscribe = useCallback(
    (listener: () => void) => {
      editors.set(listener, key);
      return () => void editors.delete(listener);
    },
    [key]
  );
  return useSyncExternalStore(subscribe, () => drafts.get(key));
}
export const sameNote = (one: string | null, other: string | null): boolean =>
  (one ?? '').trim() === (other ?? '').trim();
/** Somebody else has written the note since; what they wrote is in the shared entry by then. */
export const NOTE_CHANGED = new TeamApiError('SOURCE_CHANGED', false);

export function saveMaterialNote(
  teamId: string,
  materialId: string,
  note: string,
  client: MaterialNoteClient = teamApi,
  /** The note these words were written over. The server holds a note to no version, so it is read. */
  over?: string
): Promise<string | null> {
  const key = keyOf(teamId, materialId, client);
  const epoch = privateCacheEpoch(),
    current = generation,
    version = {};
  versions.set(key, version);
  pending.get(key)?.controller.abort();
  pending.delete(key);
  const precedingWrite = writes.get(key)?.promise;
  const promise = Promise.resolve()
    .then(async () => {
      if (precedingWrite) await precedingWrite.catch(() => {});
      const own = () => {
        if (epoch !== privateCacheEpoch() || current !== generation) throw privateCacheSuperseded();
      };
      own();
      if (over !== undefined) {
        const now = await client.getMaterialNote(teamId, materialId);
        own();
        if (!sameNote(now, over) && !sameNote(now, note)) {
          if (writes.get(key)?.version === version) put(key, { state: 'ready', note: now });
          throw NOTE_CHANGED;
        }
      }
      return client.setMaterialNote(teamId, materialId, note);
    })
    .then(saved => {
      if (epoch !== privateCacheEpoch() || current !== generation) throw privateCacheSuperseded();
      if (writes.get(key)?.version === version) put(key, { state: 'ready', note: saved });
      return saved;
    })
    .finally(() => {
      if (writes.get(key)?.version === version) writes.delete(key);
    });
  writes.set(key, { version, promise });
  return promise;
}
export function resetMaterialNotes() {
  generation += 1;
  entries.clear();
  for (const entry of pending.values()) entry.controller.abort();
  pending.clear();
  versions.clear();
  writes.clear();
}
registerPrivateCache(resetMaterialNotes);
export function useMaterialNote(
  teamId: string,
  materialId: string,
  {
    enabled = true,
    revision = 0,
    client = teamApi
  }: { enabled?: boolean; revision?: number; client?: MaterialNoteClient } = {}
): Entry {
  const epoch = usePrivateCacheEpoch();
  const key = keyOf(teamId, materialId, client);
  const [, bump] = useState(0);
  useEffect(() => {
    if (!enabled || !materialId) return;
    const listener = () => bump(value => value + 1);
    const set = listeners.get(key) ?? new Set();
    set.add(listener);
    listeners.set(key, set);
    return () => {
      set.delete(listener);
      if (!set.size) {
        listeners.delete(key);
        pending.get(key)?.controller.abort();
        pending.delete(key);
        versions.delete(key);
        if (entries.get(key)?.state === 'loading') entries.delete(key);
      }
    };
  }, [enabled, key, materialId]);
  useEffect(() => {
    if (!enabled || !materialId) return;
    if (pending.get(key)?.revision === revision) return;
    pending.get(key)?.controller.abort();
    if (!entries.has(key)) put(key, { state: 'loading' });
    const current = generation,
      version = {};
    versions.set(key, version);
    const owns = () =>
      epoch === privateCacheEpoch() && current === generation && versions.get(key) === version;
    const controller = new AbortController();
    const write = writes.get(key)?.promise;
    const promise = withReadDeadline(async signal => {
      if (write) await write.catch(() => {});
      if (!owns()) throw privateCacheSuperseded();
      return client.getMaterialNote(teamId, materialId, { signal });
    }, controller.signal)
      .then(note => {
        if (owns()) put(key, { state: 'ready', note });
      })
      .catch(() => {
        if (owns() && entries.get(key)?.state !== 'ready') put(key, { state: 'failed' });
      })
      .finally(() => {
        if (pending.get(key)?.promise === promise) pending.delete(key);
      });
    pending.set(key, { revision, promise, controller });
    while (pending.size > 200) {
      const oldest = pending.keys().next().value!;
      pending.get(oldest)?.controller.abort();
      pending.delete(oldest);
      versions.delete(oldest);
    }
  }, [client, enabled, key, materialId, revision, teamId, epoch]);
  return enabled ? (entries.get(key) ?? { state: 'loading' }) : { state: 'loading' };
}
