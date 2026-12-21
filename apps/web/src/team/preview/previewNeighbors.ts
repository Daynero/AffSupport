import { useEffect, useSyncExternalStore } from 'react';
import type { TeamMaterialRow } from '@video-compressor/shared';
import type { FolderPickerClient } from '../catalog/FolderPicker';

/**
 * The files the viewer can step through, in the order the explorer shows them (090, FR-035).
 *
 * The viewer is mounted by the workspace shell, outside the explorer that knows the open folder,
 * so it cannot ask the explorer for its neighbours. The explorer says them instead: while it shows
 * a folder it keeps this list current, and the viewer reads it. Nothing is published when the
 * explorer is not on screen, and the viewer then steps nowhere — a file opened from a task or a
 * search result has no folder to walk.
 */
export interface PreviewNeighbors {
  teamId: string;
  /** The folder's files, folders left out, in screen order. */
  rows: readonly TeamMaterialRow[];
  /** Reads the folder tree for the move picker behind the viewer's «…» menu. */
  browseClient: FolderPickerClient;
  /** A change made from the viewer: the explorer reads its page again. */
  onChanged: () => void;
}

let current: PreviewNeighbors | null = null;
const listeners = new Set<() => void>();

function publish(next: PreviewNeighbors | null) {
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The files beside the one in the viewer, or null where there is no folder to walk. */
export function usePreviewNeighbors(teamId: string): PreviewNeighbors | null {
  const value = useSyncExternalStore(
    subscribe,
    () => current,
    () => null
  );
  return value && value.teamId === teamId ? value : null;
}

/**
 * Called by the explorer with the rows it is showing. Folders are dropped here, so the order and
 * the «3 of 36» count are those of the files alone. Clears itself when the explorer goes away.
 */
export function usePublishPreviewNeighbors(input: PreviewNeighbors | null) {
  const rows = input?.rows;
  const teamId = input?.teamId;
  const browseClient = input?.browseClient;
  const onChanged = input?.onChanged;
  useEffect(() => {
    if (!rows || !teamId || !browseClient || !onChanged) {
      publish(null);
      return;
    }
    publish({
      teamId,
      rows: rows.filter(row => row.kind !== 'folder'),
      browseClient,
      onChanged
    });
  }, [rows, teamId, browseClient, onChanged]);
  useEffect(() => () => publish(null), []);
}

/** For tests: sets or clears the list without a mounted explorer. */
export function setPreviewNeighborsForTest(next: PreviewNeighbors | null) {
  publish(next);
}
