import { useEffect, useSyncExternalStore } from 'react';
import { teamApi } from '../../api/team';
import { projectStore } from '../../studio/project/store';
import { privateCacheActor } from '../private-cache-scope';
import { thingPath, type TaskThingLink } from './taskLaunchLinks';

/*
 * The names of the files, folders and Studio projects a task's brief points at (089): read once
 * for all the chips of a board, kept for the tab, as `useLaunchChipNames` does for launches.
 *
 * Only readers the app already has are used: a folder's name comes from the space's folder tree
 * (one read), a file's from the listing of the folder its address names (one read a folder), a
 * project's from this browser's own Studio list, a catalog's from the space's catalogs. A thing that is not found is `missing`: it was
 * deleted, moved out of the folder the address names, or is not this person's to see.
 */

export type ThingIcon = 'file' | 'folder' | 'project' | 'catalog';
export type ThingChipName = { label: string; icon: ThingIcon } | 'missing';

const names = new Map<string, ThingChipName>();
const asked = new Set<string>();
const queue = new Map<string, Map<string, TaskThingLink>>();
const listeners = new Set<() => void>();
let version = 0;
let flushing: ReturnType<typeof setTimeout> | null = null;

export const thingKey = (teamId: string, link: TaskThingLink) =>
  `${teamId}:${link.thing}:${link.parent ?? ''}:${link.id}`;
const notify = () => {
  version += 1;
  for (const listener of listeners) listener();
};

async function readFolders(teamId: string, links: TaskThingLink[]) {
  const tree = await teamApi.listFolderTree(teamId);
  for (const link of links) {
    const node = tree.find(entry => entry.driveFileId === link.id || entry.id === link.id);
    names.set(thingKey(teamId, link), node ? { label: node.name, icon: 'folder' } : 'missing');
  }
}

async function readItems(teamId: string, links: TaskThingLink[]) {
  const byFolder = new Map<string | null, TaskThingLink[]>();
  for (const link of links) byFolder.set(link.parent, [...(byFolder.get(link.parent) ?? []), link]);
  for (const [folder, wanted] of byFolder) {
    try {
      const rows = await teamApi.listMaterials(teamId, folder);
      for (const link of wanted) {
        const row = rows.find(entry => entry.id === link.id || entry.providerId === link.id);
        names.set(
          thingKey(teamId, link),
          row ? { label: row.name, icon: row.kind === 'folder' ? 'folder' : 'file' } : 'missing'
        );
      }
    } catch {
      for (const link of wanted) asked.delete(thingKey(teamId, link));
    }
  }
}

async function readProjects(teamId: string, links: TaskThingLink[]) {
  const list = await projectStore(JSON.stringify([privateCacheActor(), teamId])).list();
  for (const link of links) {
    const project = list.find(entry => entry.id === link.id && entry.tool === link.parent);
    names.set(
      thingKey(teamId, link),
      project ? { label: project.name, icon: 'project' } : 'missing'
    );
  }
}

async function readCatalogs(teamId: string, links: TaskThingLink[]) {
  const { rows } = await teamApi.listTeamProductCatalogSnapshot(teamId);
  for (const link of links) {
    const row = rows.find(entry => entry.catalogId === link.id);
    names.set(thingKey(teamId, link), row ? { label: row.name, icon: 'catalog' } : 'missing');
  }
}

async function flush() {
  flushing = null;
  const work = [...queue];
  queue.clear();
  for (const [teamId, wanted] of work) {
    const links = [...wanted.values()];
    const of = (thing: TaskThingLink['thing']) => links.filter(link => link.thing === thing);
    const reads: [TaskThingLink[], typeof readFolders][] = [
      [of('folder'), readFolders],
      [of('item'), readItems],
      [of('project'), readProjects],
      [of('catalog'), readCatalogs]
    ];
    for (const [group, read] of reads) {
      if (group.length === 0) continue;
      try {
        await read(teamId, group);
      } catch {
        // Not read now: the chip keeps no name, and a later brief may ask again.
        for (const link of group) asked.delete(thingKey(teamId, link));
      }
      notify();
    }
  }
}

function ask(teamId: string, links: readonly TaskThingLink[]) {
  for (const link of links) {
    const k = thingKey(teamId, link);
    if (names.has(k) || asked.has(k)) continue;
    asked.add(k);
    const wanted = queue.get(teamId) ?? new Map<string, TaskThingLink>();
    wanted.set(k, link);
    queue.set(teamId, wanted);
  }
  if (queue.size && !flushing) flushing = setTimeout(() => void flush(), 0);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The names of the things a brief points at; `undefined` while they are being read. */
export function useThingChipNames(
  teamId: string,
  links: readonly TaskThingLink[]
): (link: TaskThingLink) => ThingChipName | undefined {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version
  );
  const wanted = links.map(thingPath).join(' ');
  useEffect(() => {
    if (links.length) ask(teamId, links);
    // `wanted` stands for the list: the same addresses are not asked again.
  }, [teamId, wanted]);
  return link => names.get(thingKey(teamId, link));
}

/** For tests: forget every name read. */
export function forgetThingChipNames(): void {
  names.clear();
  asked.clear();
  queue.clear();
  notify();
}
