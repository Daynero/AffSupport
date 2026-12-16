/**
 * The projects of one person in one space, kept in the Studio's own browser database
 * (store/db.ts). They are the person's work, so signing out does not erase them; another
 * account never sees them because every key starts with the scope (account and space).
 *
 * Saving is one read-and-write with nothing in between, so a tab that was left behind on an
 * older revision cannot write over a newer one: it is told `stale` and nothing is written.
 */

import { studioDatabase } from '../store/db';
import type { ProjectSaveState, ProjectStore, StudioProject, StudioProjectSummary } from './types';

const STORE = 'projects';

/** Tabs of one browser share the database but not memory; listeners are told per scope here. */
const listeners = new Map<string, Set<() => void>>();

function announce(scope: string) {
  for (const listener of [...(listeners.get(scope) ?? [])]) listener();
}

export function projectStore(scope: string): ProjectStore {
  const prefix = `${scope}/`;
  const keyOf = (id: string) => `${prefix}${id}`;

  return {
    async list() {
      const all = await studioDatabase().list<StudioProject>(STORE, prefix);
      return all
        .map((project): StudioProjectSummary => {
          const { data, ...summary } = project;
          void data;
          return summary;
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async open<Data>(id: string) {
      return (await studioDatabase().get<StudioProject<Data>>(STORE, keyOf(id))) ?? null;
    },

    async save<Data>(project: Omit<StudioProject<Data>, 'updatedAt'>) {
      let state = 'saved' as ProjectSaveState;
      const revision = project.revision + 1;
      try {
        await studioDatabase().update<StudioProject<Data>>(STORE, keyOf(project.id), current => {
          // A project that is gone was removed elsewhere: saving would bring it back.
          if ((current?.revision ?? 0) !== project.revision) {
            state = 'stale';
            return undefined;
          }
          return { ...project, revision, updatedAt: Date.now() };
        });
      } catch {
        return { state: 'failed' as const, revision: project.revision };
      }
      if (state === 'stale') return { state, revision: project.revision };
      announce(scope);
      return { state, revision };
    },

    async remove(id: string) {
      await studioDatabase().delete(STORE, keyOf(id));
      announce(scope);
    },

    subscribe(listener) {
      const set = listeners.get(scope) ?? new Set<() => void>();
      set.add(listener);
      listeners.set(scope, set);
      return () => {
        set.delete(listener);
      };
    }
  };
}
