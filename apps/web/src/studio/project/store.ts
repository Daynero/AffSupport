/**
 * The projects of one person in one space, kept in the Studio's own browser database
 * (store/db.ts). They are the person's work, so signing out does not erase them; another
 * account never sees them because every key starts with the scope (account and space).
 *
 * Saving is one read-and-write with nothing in between, so a tab that was left behind on an
 * older revision cannot write over a newer one: it is told `stale` and nothing is written.
 */

import { studioDatabase } from '../store/db';
import type {
  ProjectSaveState,
  ProjectStore,
  ReadyVideo,
  StudioProject,
  StudioProjectSummary
} from './types';

const STORE = 'projects';

/** Tabs of one browser share the database but not memory; listeners are told per scope here. */
const listeners = new Map<string, Set<() => void>>();

function announce(scope: string) {
  for (const listener of [...(listeners.get(scope) ?? [])]) listener();
}

/** Projects saved before the «Ready» shelf have no `ready`; they have made nothing it knows of. */
function withReady<T extends { ready?: unknown }>(
  project: T
): T & { ready: StudioProject['ready'] } {
  return { ...project, ready: Array.isArray(project.ready) ? project.ready : [] };
}

/**
 * The name for a new project that is called after its video: the video's own when no project
 * has it, else «<name> (2)», «(3)» … with the smallest number that is free. Compared the way a
 * person reads names, without case or the spaces at the ends.
 */
export function uniqueProjectName(name: string, taken: Iterable<string>): string {
  const key = (value: string) => value.trim().toLocaleLowerCase();
  const used = new Set([...taken].map(key));
  if (!used.has(key(name))) return name;
  let number = 2;
  while (used.has(key(`${name} (${number})`))) number += 1;
  return `${name} (${number})`;
}

/** `name` made free among the other projects of `store`; as it is when they cannot be read. */
export async function freeProjectName(store: ProjectStore, name: string, id: string) {
  try {
    const others = (await store.list()).filter(project => project.id !== id);
    return uniqueProjectName(
      name,
      others.map(project => project.name)
    );
  } catch {
    return name;
  }
}

/** A finished video with the project that made it. */
export interface ReadyEntry extends ReadyVideo {
  project: StudioProjectSummary;
}

/**
 * The «Ready» shelf: what every project made, newest first, each file once. A file two
 * projects both remember stays with the one that finished it last.
 */
export function readyShelf(projects: readonly StudioProjectSummary[]): ReadyEntry[] {
  const newest = new Map<string, ReadyEntry>();
  for (const project of projects)
    for (const video of project.ready ?? []) {
      const known = newest.get(video.id);
      if (!known || video.at > known.at) newest.set(video.id, { ...video, project });
    }
  return [...newest.values()].sort((a, b) => b.at - a.at);
}

export function projectStore(scope: string): ProjectStore {
  const prefix = `${scope}/`;
  const keyOf = (id: string) => `${prefix}${id}`;

  return {
    async list() {
      const all = await studioDatabase().list<StudioProject>(STORE, prefix);
      return all
        .map((project): StudioProjectSummary => {
          const { data, ...summary } = withReady(project);
          void data;
          return summary;
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async open<Data>(id: string) {
      const found = await studioDatabase().get<StudioProject<Data>>(STORE, keyOf(id));
      return found ? withReady(found) : null;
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
