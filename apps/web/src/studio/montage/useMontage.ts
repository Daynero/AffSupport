/**
 * The variations of a montage and their history, as a hook. The arithmetic is document.ts;
 * this holds the state and keeps it where every caller can read it at once.
 *
 * The state is kept in a ref as well as in React: a tool that replaces the documents and in
 * the next line changes them all must see its own first change, and `snapshot()` must be
 * answered with what is true now, not with what the last render saw. Every function is stable,
 * so a tool can hold on to them.
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import { edited, historyOf, redone, settled, undone, type MontageHistory } from './document';
import type { MontageDoc, MontageEdit, MontageModel } from './types';

export interface MontageHandle extends MontageModel {
  /** A drag or a line being typed is still going: the documents are not settled yet. */
  live: boolean;
  /**
   * A new montage: each variation takes a step of history, so «undo» brings back the one that
   * was there; variations the new montage has no more of are dropped.
   */
  replace(docs: readonly MontageDoc[]): void;
  /**
   * One change to every variation (`index` is the variation's), a step in each. `live`: the
   * change is still going (a line being typed); `settle()` makes it one step in every variation.
   */
  editAll(change: (doc: MontageDoc, index: number) => MontageDoc, live?: boolean): void;
  /** The documents as they are on screen: what is typed or dragged now is in them. */
  snapshot(): MontageDoc[];
}

interface State {
  histories: readonly MontageHistory[];
  index: number;
  /** The tool made the documents. */
  composed: boolean;
}

/** Something stands on the timeline besides the video itself. */
export const isLaid = (doc: MontageDoc): boolean =>
  doc.placements.length > 0 || doc.hook !== null || doc.music !== null;

/**
 * `docs`: the documents the montage opens with (read once, at the first render); with none
 * there is one, `blank`. `composed`: the tool made them, so they are a montage even when the
 * person has taken everything out of them.
 */
export function useMontage(input: {
  docs: readonly MontageDoc[];
  blank: MontageDoc;
  composed: boolean;
  /** The variation to open on (the one the project was left on); kept inside the documents. */
  index?: number;
}): MontageHandle {
  const [state, setState] = useState<State>(() => {
    const docs = input.docs.length ? input.docs : [input.blank];
    const index = Math.min(Math.max(0, Math.trunc(input.index ?? 0) || 0), docs.length - 1);
    return { histories: docs.map(historyOf), index, composed: input.composed };
  });
  const ref = useRef(state);
  const commit = useCallback((next: State) => {
    ref.current = next;
    setState(next);
  }, []);

  const actions = useMemo(() => {
    const change = (step: (history: MontageHistory, at: number) => MontageHistory) => {
      const now = ref.current;
      const histories = now.histories.map(step);
      // Nothing moved: nothing is drawn again.
      if (histories.some((history, at) => history !== now.histories[at]))
        commit({ ...now, histories });
    };
    const onCurrent = (step: (history: MontageHistory) => MontageHistory) =>
      change((history, at) => (at === ref.current.index ? step(history) : history));
    const edit: MontageEdit = (make, live) => onCurrent(history => edited(history, make, live));
    return {
      edit,
      settle: () => change(settled),
      undo: () => onCurrent(undone),
      redo: () => onCurrent(redone),
      show: (index: number) => {
        const now = ref.current;
        const next = Math.min(Math.max(0, Math.trunc(index)), now.histories.length - 1);
        if (next !== now.index && Number.isFinite(next)) commit({ ...now, index: next });
      },
      replace: (docs: readonly MontageDoc[]) => {
        if (!docs.length) return;
        const now = ref.current;
        commit({
          histories: docs.map((doc, at) => {
            const history = now.histories[at];
            return history ? edited(history, () => doc) : historyOf(doc);
          }),
          index: Math.min(now.index, docs.length - 1),
          composed: true
        });
      },
      editAll: (make: (doc: MontageDoc, index: number) => MontageDoc, live?: boolean) =>
        change((history, at) => edited(history, doc => make(doc, at), live)),
      snapshot: () => ref.current.histories.map(history => history.now)
    };
  }, [commit]);

  const history = state.histories[state.index];
  // The same list while the documents in it are the same ones, so it can be compared and kept.
  const docs = useMemo(() => state.histories.map(entry => entry.now), [state.histories]);
  return useMemo<MontageHandle>(
    () => ({
      docs,
      index: state.index,
      doc: history.now,
      made: state.composed || docs.some(isLaid),
      live: state.histories.some(entry => entry.anchor !== null),
      canUndo: history.past.length > 0,
      canRedo: history.future.length > 0,
      ...actions
    }),
    [docs, state, history, actions]
  );
}
