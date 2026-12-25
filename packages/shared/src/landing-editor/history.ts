import type { LandingEditState } from './types.js';

/** Undo and Redo: snapshots of the edits. Files stay on disk, so a snapshot only names them. */
export interface LandingHistory {
  past: LandingEditState[];
  present: LandingEditState;
  future: LandingEditState[];
  /** Changes with the same group become one step: a drag, or a run of arrow presses. */
  group: string | null;
}

const MAX_STEPS = 200;

export function startHistory(present: LandingEditState): LandingHistory {
  return { past: [], present, future: [], group: null };
}

export function commit(
  history: LandingHistory,
  next: LandingEditState,
  group: string | null = null
): LandingHistory {
  if (next === history.present) return history;
  if (group !== null && group === history.group) return { ...history, present: next, future: [] };
  return {
    past: [...history.past, history.present].slice(-MAX_STEPS),
    present: next,
    future: [],
    group
  };
}

/**
 * Something found out about what the steps already say, such as the case forms of a name put in
 * before: every step that has it learns it, and none is added.
 */
export function amend(
  history: LandingHistory,
  edit: (state: LandingEditState) => LandingEditState
): LandingHistory {
  const present = edit(history.present);
  const past = history.past.map(edit);
  const future = history.future.map(edit);
  const same =
    present === history.present &&
    past.every((state, index) => state === history.past[index]) &&
    future.every((state, index) => state === history.future[index]);
  return same ? history : { ...history, past, present, future };
}

/** The next change starts a step of its own, even in the same group. */
export function endGroup(history: LandingHistory): LandingHistory {
  return history.group === null ? history : { ...history, group: null };
}

export function undo(history: LandingHistory): LandingHistory {
  const present = history.past[history.past.length - 1];
  if (!present) return history;
  return {
    past: history.past.slice(0, -1),
    present,
    future: [history.present, ...history.future],
    group: null
  };
}

export function redo(history: LandingHistory): LandingHistory {
  const [present, ...future] = history.future;
  if (!present) return history;
  return { past: [...history.past, history.present], present, future, group: null };
}
