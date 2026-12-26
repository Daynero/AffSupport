import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  amend,
  commit,
  emptyLandingState,
  endGroup,
  redo,
  startHistory,
  undo,
  type LandingBox,
  type LandingEditState,
  type LandingHistory,
  type LandingMediaFile,
  type LandingProjectView
} from '@video-compressor/shared';
import { openRecent, saveProject } from './api';
import { LandingSaver, type SaveStatus } from './saver';

export interface ProjectHandle {
  view: LandingProjectView;
  state: LandingEditState;
  boxes: Record<string, LandingBox[]>;
  files: Record<string, LandingMediaFile>;
  status: SaveStatus;
  /** Why the last save did not work out; null once one did. */
  failure: string | null;
  canUndo: boolean;
  canRedo: boolean;
  /** The state as it is this moment, for work that ends after a render. */
  current: () => LandingEditState;
  /** One step of Undo; changes with the same `group` are one step together. */
  change: (edit: (state: LandingEditState) => LandingEditState, group?: string) => void;
  /** What was found out about the steps there are: no step of its own. */
  learn: (edit: (state: LandingEditState) => LandingEditState) => void;
  settle: () => void;
  undo: () => void;
  redo: () => void;
  addBoxes: (boxes: Record<string, LandingBox[]>) => void;
  addFile: (file: LandingMediaFile) => void;
  /** Everything is on the disk once this is true. */
  flush: () => Promise<boolean>;
  /** Something is not on the disk yet. */
  dirty: () => boolean;
}

/** The last editor of each landing: a late answer for an older one has nowhere to go. */
const editors = new Map<string, LandingSaver>();

/** An opened landing: its edits, Undo, and the saving of both (097). */
export function useProject(
  view: LandingProjectView,
  onSaveFailed: (code: string) => void,
  /** The local app had closed the project and opened it anew, maybe at another address. */
  onReopened: (previewUrl: string) => void
): ProjectHandle {
  const [history, setHistory] = useState<LandingHistory>(() =>
    // An older Soty leaves out what it does not know of.
    startHistory({ ...emptyLandingState(), ...view.state })
  );
  const [boxes, setBoxes] = useState(view.boxes);
  const [files, setFiles] = useState(view.files);
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [failure, setFailure] = useState<string | null>(null);
  const latest = useRef(history);
  const latestBoxes = useRef(view.boxes);
  const saver = useRef<LandingSaver | null>(null);
  const tell = useRef({ onSaveFailed, onReopened });
  tell.current = { onSaveFailed, onReopened };

  useEffect(() => {
    const made: LandingSaver = new LandingSaver(view.revision, {
      send: body => saveProject(view.id, body),
      read: async () => {
        const there = await openRecent(view.id);
        tell.current.onReopened(there.previewUrl);
        return there;
      },
      alone: () => editors.get(view.id) === made,
      status: (next, code) => {
        setStatus(next);
        if (code) setFailure(code);
        else if (next === 'saved') setFailure(null);
        if (code) tell.current.onSaveFailed(code);
      }
    });
    saver.current = made;
    editors.set(view.id, made);
    return () => made.close();
  }, [view.id, view.revision]);

  const put = useCallback((next: LandingHistory) => {
    const before = latest.current;
    if (next === before) return;
    latest.current = next;
    setHistory(next);
    if (next.present !== before.present) saver.current?.change({ state: next.present });
  }, []);

  const actions = useMemo(
    () => ({
      current: () => latest.current.present,
      change: (edit: (state: LandingEditState) => LandingEditState, group?: string) =>
        put(commit(latest.current, edit(latest.current.present), group ?? null)),
      learn: (edit: (state: LandingEditState) => LandingEditState) =>
        put(amend(latest.current, edit)),
      settle: () => put(endGroup(latest.current)),
      undo: () => put(undo(latest.current)),
      redo: () => put(redo(latest.current)),
      addBoxes: (more: Record<string, LandingBox[]>) => {
        latestBoxes.current = { ...latestBoxes.current, ...more };
        setBoxes(latestBoxes.current);
        saver.current?.change({ state: latest.current.present, boxes: latestBoxes.current });
      },
      addFile: (file: LandingMediaFile) => setFiles(all => ({ ...all, [file.file]: file })),
      flush: () => saver.current?.flush() ?? Promise.resolve(true),
      dirty: () => saver.current?.dirty ?? false
    }),
    [put]
  );

  return {
    view,
    state: history.present,
    boxes,
    files,
    status,
    failure,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    ...actions
  };
}
