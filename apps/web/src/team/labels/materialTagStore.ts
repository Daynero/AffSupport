/**
 * Material tags (081) as every screen reads them: one dictionary per space and, per file or
 * folder, the ids it carries — shared, so the explorer, the pickers and a task's attachments
 * cannot disagree about what a file is tagged with.
 *
 * Rows that come with `labels` are taken as they are. What changed since — here, or by another
 * member (realtime) — and what a row does not carry (a task's attachment, a launch's creative)
 * is read from the links table and wins over the row.
 */

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import {
  TEAM_MATERIAL_LABEL_BATCH_MAX,
  sortTeamTaskLabels,
  type TeamTaskLabel
} from '@video-compressor/shared';
import { teamApi } from '../../api/team';
import { realtimeTopic } from '../../lib/realtimeTopic';
import { getSupabaseClient } from '../../lib/supabase';
import { registerPrivateCache } from '../private-cache-scope';

const NO_TAGS: readonly string[] = [];
const NO_LABELS: readonly TeamTaskLabel[] = [];
/** One read of the links table: the ids travel in the address and the answer's rows are capped. */
const READ_BATCH = 50;

interface Space {
  labels: readonly TeamTaskLabel[];
  links: Map<string, readonly string[]>;
  watched: Map<string, number>;
  pending: Set<string>;
  listeners: Set<() => void>;
  version: number;
  disconnect: (() => void) | null;
  reading: boolean;
}

const spaces = new Map<string, Space>();

function spaceOf(teamId: string): Space {
  let space = spaces.get(teamId);
  if (!space) {
    space = {
      labels: NO_LABELS,
      links: new Map(),
      watched: new Map(),
      pending: new Set(),
      listeners: new Set(),
      version: 0,
      disconnect: null,
      reading: false
    };
    spaces.set(teamId, space);
  }
  return space;
}

function notify(space: Space) {
  space.version += 1;
  for (const listener of [...space.listeners]) listener();
}

registerPrivateCache(() => {
  for (const space of spaces.values()) {
    space.disconnect?.();
    space.disconnect = null;
    space.labels = NO_LABELS;
    space.links.clear();
    space.pending.clear();
  }
  spaces.clear();
});

export async function refreshMaterialTagDictionary(teamId: string): Promise<void> {
  const space = spaceOf(teamId);
  try {
    const labels = await teamApi.listTaskLabels(teamId, 'material');
    if (spaces.get(teamId) !== space) return;
    space.labels = sortTeamTaskLabels(labels);
    notify(space);
  } catch {
    // The chips of ids the dictionary does not know are left out; the next change reads again.
  }
}

function queueRead(teamId: string, space: Space, materialId: string) {
  space.pending.add(materialId);
  if (space.reading) return;
  space.reading = true;
  queueMicrotask(() => void flushReads(teamId, space));
}

async function flushReads(teamId: string, space: Space) {
  while (space.pending.size > 0 && spaces.get(teamId) === space) {
    const batch = [...space.pending].slice(0, READ_BATCH);
    for (const id of batch) space.pending.delete(id);
    try {
      const found = await teamApi.listMaterialLabelLinks(teamId, batch);
      if (spaces.get(teamId) !== space) break;
      for (const id of batch) space.links.set(id, found.get(id) ?? NO_TAGS);
      notify(space);
    } catch {
      // What the row said stays on screen.
    }
  }
  space.reading = false;
}

function connect(teamId: string, space: Space): () => void {
  const supabase = getSupabaseClient();
  if (!supabase) return () => undefined;
  // The chips still draw without live changes; a client with no channels (a preview) is one.
  if (typeof supabase.channel !== 'function') return () => undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const dictionary = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void refreshMaterialTagDictionary(teamId);
    }, 300);
  };
  const stale = (materialId: string) => {
    if (space.watched.has(materialId) || space.links.has(materialId))
      queueRead(teamId, space, materialId);
  };
  const linkChange = (payload: { new?: unknown; old?: unknown }) => {
    // An insert names the file in `new`, a delete in `old`; the other one is empty.
    for (const row of [payload.new, payload.old]) {
      const id = (row as { material_id?: unknown } | undefined)?.material_id;
      if (typeof id === 'string') stale(id);
    }
  };
  let joined = false;
  const table = 'team_material_label_links';
  const channel = supabase
    .channel(realtimeTopic(`material-tags:${teamId}`))
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'team_labels', filter: `team_id=eq.${teamId}` },
      dictionary
    )
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table, filter: `team_id=eq.${teamId}` },
      linkChange
    )
    // A delete carries only the key, so it cannot be filtered by space.
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table }, payload => {
      linkChange(payload);
      dictionary();
    })
    .subscribe((status: string) => {
      if (status !== 'SUBSCRIBED') return;
      // What changed while the channel was away is not replayed.
      if (joined) dictionary();
      joined = true;
      for (const id of space.links.keys()) queueRead(teamId, space, id);
    });
  return () => {
    if (timer) clearTimeout(timer);
    void supabase.removeChannel(channel);
  };
}

function subscribe(teamId: string, listener: () => void): () => void {
  if (!teamId) return () => undefined;
  const space = spaceOf(teamId);
  space.listeners.add(listener);
  if (!space.disconnect) {
    space.disconnect = connect(teamId, space);
    void refreshMaterialTagDictionary(teamId);
  }
  return () => {
    space.listeners.delete(listener);
    if (space.listeners.size === 0) {
      space.disconnect?.();
      space.disconnect = null;
    }
  };
}

function useSpace<T>(teamId: string, select: (space: Space) => T): T {
  const listen = useCallback((listener: () => void) => subscribe(teamId, listener), [teamId]);
  const read = () => select(spaceOf(teamId));
  return useSyncExternalStore(listen, read, read);
}

/** The space's material tags, by name. */
export function useMaterialTagDictionary(teamId: string): readonly TeamTaskLabel[] {
  return useSpace(teamId, space => space.labels);
}

/** The ids one file or folder carries; `known` is what its row said, when it said. */
export function useMaterialTagIds(
  teamId: string,
  materialId: string,
  known?: readonly string[]
): readonly string[] {
  const live = useSpace(teamId, space => space.links.get(materialId));
  const unknown = known === undefined;
  useEffect(() => {
    if (!teamId) return;
    const space = spaceOf(teamId);
    space.watched.set(materialId, (space.watched.get(materialId) ?? 0) + 1);
    if (unknown && !space.links.has(materialId)) queueRead(teamId, space, materialId);
    return () => {
      const left = (space.watched.get(materialId) ?? 1) - 1;
      if (left > 0) space.watched.set(materialId, left);
      else space.watched.delete(materialId);
    };
  }, [materialId, teamId, unknown]);
  return live ?? known ?? NO_TAGS;
}

export interface TagTarget {
  id: string;
  labels?: readonly string[];
}

/** The ids each of several carries now, for the menu over a selection. */
export function useTargetTagIds(
  teamId: string,
  targets: readonly TagTarget[]
): readonly (readonly string[])[] {
  useSpace(teamId, space => space.version);
  useEffect(() => {
    if (!teamId) return;
    const space = spaceOf(teamId);
    for (const target of targets) {
      if (target.labels === undefined && !space.links.has(target.id))
        queueRead(teamId, space, target.id);
    }
  }, [targets, teamId]);
  const space = spaceOf(teamId);
  return targets.map(target => space.links.get(target.id) ?? target.labels ?? NO_TAGS);
}

/**
 * Puts tags on and takes them off, painted first: the chips change at the press, and go back if
 * the server refuses (the refusal is thrown to the caller, who says it).
 */
export async function setMaterialTags(
  teamId: string,
  targets: readonly TagTarget[],
  { add = [], remove = [] }: { add?: string[]; remove?: string[] }
): Promise<void> {
  const space = spaceOf(teamId);
  const before = new Map(targets.map(target => [target.id, space.links.get(target.id)]));
  const gone = new Set(remove);
  for (const target of targets) {
    const current = space.links.get(target.id) ?? target.labels;
    // A file whose tags were never read is not guessed at; the answer says what it carries.
    if (current === undefined) continue;
    space.links.set(target.id, [...new Set([...current.filter(id => !gone.has(id)), ...add])]);
  }
  notify(space);
  const ids = targets.map(target => target.id);
  let done = 0;
  try {
    for (; done < ids.length; done += TEAM_MATERIAL_LABEL_BATCH_MAX) {
      const result = await teamApi.setMaterialLabels({
        teamId,
        materialIds: ids.slice(done, done + TEAM_MATERIAL_LABEL_BATCH_MAX),
        add,
        remove
      });
      for (const material of result.materials) space.links.set(material.id, material.labels);
      notify(space);
    }
  } catch (cause) {
    for (const id of ids.slice(done)) {
      const was = before.get(id);
      if (was === undefined) space.links.delete(id);
      else space.links.set(id, was);
    }
    notify(space);
    throw cause;
  }
}

/** For tests: forgets every space. */
export function resetMaterialTagStore(): void {
  for (const space of spaces.values()) space.disconnect?.();
  spaces.clear();
}
