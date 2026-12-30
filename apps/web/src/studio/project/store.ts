/**
 * The projects of one person in one space, kept in the Studio's own browser database
 * (store/db.ts). They are the person's work, so signing out does not erase them; another
 * account never sees them because every key starts with the scope (account and space).
 *
 * Saving is one read-and-write with nothing in between, so a tab that was left behind on an
 * older revision cannot write over a newer one: it is told `stale` and nothing is written.
 *
 * `projectStore` is this browser alone. The Studio works with `SyncedProjects` (sync.ts), which
 * is the same store kept level with the server's.
 */

import { studioDatabase } from '../store/db';
import { begunId, wasBegun } from './begun';
import type { ProjectStore, ReadyVideo, StudioProject, StudioProjectSummary } from './types';

const STORE = 'projects';

/** A project as this browser keeps it, with what it knows of the copy on the server. */
export interface KeptProject extends Omit<StudioProject, 'data'> {
  /** Absent while only the server has the contents: the list knows of the project already. */
  data?: unknown;
  /** The server's revision when the two were last level; absent for one that was never sent. */
  base?: number;
  /** The revision here when they were; a higher one waits to be sent. */
  sent?: number;
  /** The project as it was then, kept while this one is ahead of it: what was changed since. */
  was?: { name: string; data: unknown };
  /** The server has come to this revision, which was not read yet. */
  newer?: number;
  /** Taken away here; the server is still to be told. */
  removed?: true;
}

/** The records themselves, for what keeps them level with the server. */
export interface KeptProjects {
  all(): Promise<KeptProject[]>;
  get(id: string): Promise<KeptProject | undefined>;
  /** One read and write: null takes the record away, undefined leaves it. */
  change(
    id: string,
    make: (found: KeptProject | undefined) => KeptProject | null | undefined
  ): Promise<unknown>;
  /** The list is another one; `arrived` is a project put in place of the one kept here. */
  announce(arrived?: string): void;
  /** Project `id` was changed in this tab: for the others it has arrived. */
  changed(id: string): void;
  subscribe(listener: (arrived?: string) => void): () => void;
}

const listeners = new Map<string, Set<(arrived?: string) => void>>();

function tell(scope: string, arrived?: string) {
  for (const listener of [...(listeners.get(scope) ?? [])]) listener(arrived);
}

/**
 * Tabs of one browser share the database but not memory, so each is told what the others changed.
 * One that is behind another hears it when it is looked at: whoever works in front of it saves
 * after every change, and a project is not made again on a screen nobody sees.
 */
const ARRIVED = 'soty.studio.arrived';

const unheard = new Map<string, readonly [scope: string, arrived: string | undefined]>();

function tellTabs(scope: string, arrived?: string) {
  try {
    localStorage.setItem(ARRIVED, JSON.stringify([scope, arrived ?? null, Date.now()]));
  } catch {
    // The other tab finds out when it saves.
  }
}

function heardFromTab(event: StorageEvent) {
  if (event.key !== ARRIVED || !event.newValue) return;
  try {
    const [scope, id] = JSON.parse(event.newValue) as unknown[];
    if (typeof scope !== 'string') return;
    unheard.set(`${scope}/${String(id)}`, [scope, typeof id === 'string' ? id : undefined]);
  } catch {
    return; // not ours
  }
  hearTabs();
}

function hearTabs() {
  if (document.visibilityState !== 'visible') return;
  const news = [...unheard.values()];
  unheard.clear();
  for (const [scope, arrived] of news) tell(scope, arrived);
}

function listenToTabs(on: boolean) {
  if (typeof window === 'undefined') return;
  const change = on ? 'addEventListener' : 'removeEventListener';
  window[change]('storage', heardFromTab as EventListener);
  document[change]('visibilitychange', hearTabs);
}

export function keptProjects(scope: string): KeptProjects {
  const prefix = `${scope}/`;
  return {
    all: () => studioDatabase().list<KeptProject>(STORE, prefix),
    get: id => studioDatabase().get<KeptProject>(STORE, prefix + id),
    change: (id, make) => studioDatabase().update<KeptProject>(STORE, prefix + id, make),
    announce(arrived) {
      tell(scope, arrived);
      tellTabs(scope, arrived);
    },
    changed(id) {
      tell(scope);
      tellTabs(scope, id);
    },
    subscribe(listener) {
      if (!listeners.size) listenToTabs(true);
      const set = listeners.get(scope) ?? new Set<(arrived?: string) => void>();
      set.add(listener);
      listeners.set(scope, set);
      return () => {
        set.delete(listener);
        if (!set.size && listeners.get(scope) === set) listeners.delete(scope);
        if (!listeners.size) listenToTabs(false);
      };
    }
  };
}

/** What the list shows of a project. One saved before the «Ready» shelf has made nothing. */
export function summaryOf(project: Omit<StudioProject, 'data'>): StudioProjectSummary {
  return {
    id: project.id,
    tool: project.tool,
    name: project.name,
    cover: project.cover,
    variations: project.variations,
    durationMs: project.durationMs,
    ready: Array.isArray(project.ready) ? project.ready : [],
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    revision: project.revision
  };
}

/** A project is called after its video until the person gives it a name of their own. */
export const withoutExtension = (name: string) => name.replace(/\.[A-Za-z0-9]{1,5}$/u, '').trim();

/**
 * The name for a new project that is called after its video: the video's own when no project
 * has it, else «<name> (2)», «(3)» … with the smallest number that is free; a name that has a
 * number already counts on from it. Compared the way a person reads names, without case or the
 * spaces at the ends.
 */
export function uniqueProjectName(name: string, taken: Iterable<string>): string {
  const key = (value: string) => value.trim().toLocaleLowerCase();
  const used = new Set([...taken].map(key));
  if (!used.has(key(name))) return name;
  const [, base = name, own = '1'] = /^(.*\S) \((\d{1,3})\)$/u.exec(name.trim()) ?? [];
  let number = Number(own) + 1;
  while (used.has(key(`${base} (${number})`))) number += 1;
  return `${base} (${number})`;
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

/**
 * Puts another version of a project beside it, as a project of its own. `mark` tells one version
 * from another: however often it is put there, it is one project, and null the second time.
 */
export async function putBeside(
  kept: KeptProjects,
  mark: string,
  version: KeptProject
): Promise<StudioProjectSummary | null> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(mark));
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0'));
  const id = `beside-${hex.join('').slice(0, 24)}`;
  const taken = (await kept.all()).flatMap(({ name, removed }) => (removed ? [] : name));
  const copy = { ...version, id, name: uniqueProjectName(version.name, taken) };
  let made = false;
  await kept.change(id, found => {
    made = !found;
    return found ? undefined : copy;
  });
  if (!made) return null;
  kept.announce();
  return summaryOf(copy);
}

/**
 * Keeps `project` as a new one: how what is on the screen outlives the project it was opened
 * from. The name is its own unless another project has it by now. The new project's id.
 */
export async function saveAsNew(
  store: ProjectStore,
  project: StudioProject,
  copy?: (data: unknown) => unknown
): Promise<string> {
  const id = store.begin();
  const { state } = await store.save({
    ...project,
    id,
    name: await freeProjectName(store, project.name, project.id),
    revision: 0,
    createdAt: Date.now(),
    data: copy ? await copy(project.data) : project.data
  });
  if (state !== 'saved') throw new Error('NOT_SAVED');
  return id;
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

export function projectStore(scope: string, kept = keptProjects(scope)): ProjectStore {
  const begun = new Set<string>();
  return {
    async list() {
      return (await kept.all())
        .filter(project => !project.removed)
        .map(summaryOf)
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async open<Data>(id: string) {
      const found = await kept.get(id);
      return found && !found.removed && found.data !== undefined
        ? { ...summaryOf(found), data: found.data as Data }
        : null;
    },

    async save<Data>(project: Omit<StudioProject<Data>, 'updatedAt'>) {
      let state = 'saved' as 'saved' | 'stale';
      const revision = project.revision + 1;
      try {
        await kept.change(project.id, found => {
          const current = found?.removed ? undefined : found;
          // A project that is gone was removed elsewhere: saving would bring it back.
          if ((current?.revision ?? 0) !== project.revision) {
            state = 'stale';
            return undefined;
          }
          const level = current?.sent !== undefined && current.sent === current.revision;
          return {
            ...project,
            revision,
            updatedAt: Date.now(),
            base: found?.base,
            sent: current?.sent,
            was: level ? { name: current.name, data: current.data } : current?.was
          };
        });
      } catch {
        return { state: 'failed' as const, revision: project.revision };
      }
      if (state === 'stale') return { state, revision: project.revision };
      kept.changed(project.id);
      return { state, revision };
    },

    beside: version =>
      putBeside(kept, `${version.id}/${JSON.stringify(version.data)}`, { ...version, revision: 1 }),

    async remove(id: string) {
      await kept.change(id, () => null);
      kept.changed(id);
    },

    begin: () => {
      const id = begunId();
      begun.add(id);
      return id;
    },
    begun: id => begun.has(id) || wasBegun(id),
    refresh: () => undefined,
    subscribe: kept.subscribe
  };
}
