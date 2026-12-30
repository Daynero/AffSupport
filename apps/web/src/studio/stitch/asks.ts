/**
 * «Stitch» pressed on the home's shelf of finished videos. The project that made the video does
 * the work, out of sight: it knows how to show how far it is, to stop it and to keep the result.
 * The Studio mounts it for as long as one of its videos is here.
 */

import { useSyncExternalStore } from 'react';
import type { StitchSource } from './stitch';

export interface StitchOnShelf {
  projectId: string;
  /** The tool the project is opened with. */
  tool: string;
  source: StitchSource;
  /** The project has taken it. */
  taken: boolean;
}

let asked: readonly StitchOnShelf[] = [];
const listeners = new Set<() => void>();
const set = (next: readonly StitchOnShelf[]) => {
  asked = next;
  for (const listener of listeners) listener();
};

export function askStitch(projectId: string, tool: string, source: StitchSource): void {
  if (!asked.some(entry => entry.source.id === source.id))
    set([...asked, { projectId, tool, source, taken: false }]);
}

/** What the project has not taken yet; it is its own from now on. */
export function takeStitches(projectId: string): StitchSource[] {
  const mine = asked.filter(entry => entry.projectId === projectId && !entry.taken);
  if (mine.length)
    set(asked.map(entry => (mine.includes(entry) ? { ...entry, taken: true } : entry)));
  return mine.map(entry => entry.source);
}

/** The video is stitched, or is not going to be; without `sourceId` nothing of the project is. */
export function endStitch(projectId: string, sourceId?: string): void {
  const rest = asked.filter(
    entry => entry.projectId !== projectId || (sourceId && entry.source.id !== sourceId)
  );
  if (rest.length !== asked.length) set(rest);
}

export function useStitchesAsked(): readonly StitchOnShelf[] {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => asked,
    () => asked
  );
}
