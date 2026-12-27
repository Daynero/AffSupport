import { useEffect, useRef, useSyncExternalStore } from 'react';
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
  /** The viewer stepped to another file: the explorer follows in the address (a replacement). */
  onStepped?: (materialId: string) => void;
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
  const present = Boolean(input);
  /* The callbacks are read at call time: callers build them inline, and a new function on every
     render of the explorer must not republish — the viewer would redraw each time. What is
     published changes only with the files, the space and the client. */
  const callbacks = useRef({ onChanged: input?.onChanged, onStepped: input?.onStepped });
  callbacks.current = { onChanged: input?.onChanged, onStepped: input?.onStepped };
  useEffect(() => {
    if (!rows || !teamId || !browseClient || !present) {
      publish(null);
      return;
    }
    publish({
      teamId,
      rows: rows.filter(row => row.kind !== 'folder'),
      browseClient,
      onChanged: () => callbacks.current.onChanged?.(),
      onStepped: id => callbacks.current.onStepped?.(id)
    });
  }, [rows, teamId, browseClient, present]);
  useEffect(() => () => publish(null), []);
}

/** For tests: sets or clears the list without a mounted explorer. */
export function setPreviewNeighborsForTest(next: PreviewNeighbors | null) {
  publish(next);
}

/**
 * The viewer was left on a file other than the one it was opened on (it was stepped with ←/→).
 * The address goes back to the file it was opened from, so the explorer is told which one was
 * looked at last and puts its highlight there instead (090, FR-035).
 */
export interface PreviewClosed {
  /** The file the viewer was opened on. */
  opened: string;
  /** The file it showed when it closed. */
  last: string;
}

const closedListeners = new Set<(event: PreviewClosed) => void>();

export function announcePreviewClosed(opened: string, last: string) {
  for (const listener of closedListeners) listener({ opened, last });
}

export function onPreviewClosed(listener: (event: PreviewClosed) => void): () => void {
  closedListeners.add(listener);
  return () => {
    closedListeners.delete(listener);
  };
}
