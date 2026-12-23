import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  commit,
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
import { saveProject } from './api';
import { LandingSaver, type SaveStatus } from './saver';

export interface ProjectHandle {
  view: LandingProjectView;
  state: LandingEditState;
  boxes: Record<string, LandingBox[]>;
  files: Record<string, LandingMediaFile>;
  status: SaveStatus;
  canUndo: boolean;
  canRedo: boolean;
  /** The state as it is this moment, for work that ends after a render. */
  current: () => LandingEditState;
  /** One step of Undo; changes with the same `group` are one step together. */
  change: (edit: (state: LandingEditState) => LandingEditState, group?: string) => void;
  settle: () => void;
  undo: () => void;
  redo: () => void;
  addBoxes: (boxes: Record<string, LandingBox[]>) => void;
  addFile: (file: LandingMediaFile) => void;
  /** Everything is on the disk once this is true. */
  flush: () => Promise<boolean>;
}

/** An opened landing: its edits, Undo, and the saving of both (097). */
export function useProject(
  view: LandingProjectView,
  onSaveFailed: (code: string) => void
): ProjectHandle {
  const [history, setHistory] = useState<LandingHistory>(() => startHistory(view.state));
  const [boxes, setBoxes] = useState(view.boxes);
  const [files, setFiles] = useState(view.files);
  const [status, setStatus] = useState<SaveStatus>('saved');
  const latest = useRef(history);
  const latestBoxes = useRef(view.boxes);
  const saver = useRef<LandingSaver | null>(null);
  const failed = useRef(onSaveFailed);
  failed.current = onSaveFailed;

  useEffect(() => {
    const made = new LandingSaver(
      view.revision,
      body => saveProject(view.id, body),
      (next, code) => {
        setStatus(next);
        if (code) failed.current(code);
      }
    );
    saver.current = made;
    const warn = (event: BeforeUnloadEvent) => {
      if (!made.dirty) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      made.close();
    };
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
      settle: () => put(endGroup(latest.current)),
      undo: () => put(undo(latest.current)),
      redo: () => put(redo(latest.current)),
      addBoxes: (more: Record<string, LandingBox[]>) => {
        latestBoxes.current = { ...latestBoxes.current, ...more };
        setBoxes(latestBoxes.current);
        saver.current?.change({ state: latest.current.present, boxes: latestBoxes.current });
      },
      addFile: (file: LandingMediaFile) => setFiles(all => ({ ...all, [file.file]: file })),
      flush: () => saver.current?.flush() ?? Promise.resolve(true)
    }),
    [put]
  );

  return {
    view,
    state: history.present,
    boxes,
    files,
    status,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    ...actions
  };
}
