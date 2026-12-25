import { useEffect, useSyncExternalStore } from 'react';
import { privateCacheActor } from '../team/private-cache-scope';

/**
 * What the Studio is doing right now, per project: the work of one project is its own, so two
 * projects of a space never hide each other's label, and a closed project that is still
 * working is found by its id (the Studio keeps it mounted until it is done).
 */

export interface StudioWork {
  label: string;
  /** How far it is, 0–100; null for work that cannot say. */
  percent: number | null;
  /** The project that is working, and the tool it is opened in. */
  projectId: string;
  tool: string;
}

interface Entry extends StudioWork {
  scope: string;
  at: number;
}

const NONE: StudioWork = { label: '', percent: null, projectId: '', tool: '' };
const NO_WORK: ReadonlyMap<string, string> = new Map();
const NO_PERCENT: ReadonlyMap<string, number> = new Map();

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
// Snapshots are rebuilt only when something changed, so a reader is drawn again only then.
const latest = new Map<string, StudioWork>();
const labels = new Map<string, ReadonlyMap<string, string>>();
const percents = new Map<string, ReadonlyMap<string, number>>();
let tick = 0;

/** Told whenever something about the work of some project changes. */
export function subscribeStudioWork(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function change(scope: string, projectId: string, work: StudioWork | null) {
  const key = JSON.stringify([scope, projectId]);
  if (work) entries.set(key, { ...work, scope, at: ++tick });
  else entries.delete(key);
  const mine = [...entries.values()].filter(entry => entry.scope === scope);
  const newest = mine.reduce<Entry | null>((a, b) => (!a || b.at > a.at ? b : a), null);
  if (newest) latest.set(scope, newest);
  else latest.delete(scope);
  if (mine.length) labels.set(scope, new Map(mine.map(entry => [entry.projectId, entry.label])));
  else labels.delete(scope);
  const counted = mine.flatMap(entry =>
    entry.percent === null ? [] : [[entry.projectId, entry.percent] as const]
  );
  if (counted.length) percents.set(scope, new Map(counted));
  else percents.delete(scope);
  guardLeaving();
  for (const listener of listeners) listener();
}

// A page that is closed or reloaded by hand ends the work it carries (the montage's export is
// prepared and sent from here), so the browser asks first — for as long as anything is working.
let guarded = false;
const askBeforeLeaving = (event: BeforeUnloadEvent) => {
  event.preventDefault();
  event.returnValue = true;
};
function guardLeaving() {
  if (typeof window === 'undefined' || guarded === entries.size > 0) return;
  guarded = entries.size > 0;
  if (guarded) window.addEventListener('beforeunload', askBeforeLeaving);
  else window.removeEventListener('beforeunload', askBeforeLeaving);
}

const scopeOf = (teamId: string) => JSON.stringify([privateCacheActor(), teamId]);

/** Whether any project is working, on screen or not: the page must not reload itself now. */
export const studioWorking = (): boolean => entries.size > 0;

export const projectWorking = (projectId: string): boolean =>
  [...entries.values()].some(entry => entry.projectId === projectId);

/** The newest work of the space, with the project it belongs to; an empty label for none. */
export function useStudioActivity(teamId: string): StudioWork {
  const scope = scopeOf(teamId);
  return useSyncExternalStore(
    subscribeStudioWork,
    () => latest.get(scope) ?? NONE,
    () => NONE
  );
}

/** The label of every project of the space that is working, by project id. */
export function useStudioWork(teamId: string): ReadonlyMap<string, string> {
  const scope = scopeOf(teamId);
  return useSyncExternalStore(
    subscribeStudioWork,
    () => labels.get(scope) ?? NO_WORK,
    () => NO_WORK
  );
}

/** How far each working project of the space is, by project id; only the ones that can say. */
export function useStudioPercent(teamId: string): ReadonlyMap<string, number> {
  const scope = scopeOf(teamId);
  return useSyncExternalStore(
    subscribeStudioWork,
    () => percents.get(scope) ?? NO_PERCENT,
    () => NO_PERCENT
  );
}

/** Says what a tool is doing in a project for as long as `label` is not empty. */
export function usePublishStudioActivity(
  scope: string,
  tool: string,
  projectId: string,
  label: string,
  percent: number | null = null
): void {
  useEffect(() => {
    if (!label) return;
    change(scope, projectId, { label, percent, projectId, tool });
    return () => change(scope, projectId, null);
  }, [scope, tool, projectId, label, percent]);
}
