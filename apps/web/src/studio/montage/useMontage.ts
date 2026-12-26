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
import {
  byHand,
  edited,
  historyOf,
  redone,
  rewritten,
  settled,
  undone,
  type MontageHistory
} from './document';
import type { MontageDoc, MontageEdit, MontageModel } from './types';

export interface MontageHandle extends MontageModel {
  /** A drag or a line being typed is still going: the documents are not settled yet. */
  live: boolean;
  /**
   * Every document there is. `docs` are the ones on screen; the others are variations the person
   * does not want now, kept with their history for when they are wanted again.
   */
  kept: readonly MontageDoc[];
  /**
   * A new montage: each variation takes a step of history, so «undo» brings back the one that
   * was there; variations the new montage has no more of are dropped.
   */
  replace(docs: readonly MontageDoc[]): void;
  /**
   * One change to every variation (`index` is the variation's), a step in each. `live`: the
   * change is still going (a line being typed); `settle()` makes it one step in every variation.
   * It is one change, so «undo» takes it back wherever it is still the last one.
   */
  editAll(change: (doc: MontageDoc, index: number) => MontageDoc, live?: boolean): void;
  /** Ends a live `editAll`, and leaves alone what the person is dragging or typing. */
  settleAll(): void;
  /**
   * The files behind the documents changed: every step of the history, and no step of its own.
   * It stays in force: a drag that began before it goes on from the document of its start, and
   * what that makes is changed the same way.
   */
  rewrite(change: (doc: MontageDoc, index: number) => MontageDoc): void;
  /** Every document (`kept`) as it is now: what is typed or dragged at the moment is in them. */
  snapshot(): MontageDoc[];
}

interface State {
  histories: readonly MontageHistory[];
  index: number;
  /** The tool made the documents. */
  composed: boolean;
}

/** The variation on screen: the one that was chosen, or the last one there is to show. */
const shownIndex = ({ histories, index }: State, count: number): number =>
  Math.max(0, Math.min(index, histories.length - 1, count - 1));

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
  /** How many variations are wanted; the documents past it are kept and not shown. */
  count?: number;
}): MontageHandle {
  const [state, setState] = useState<State>(() => {
    const docs = input.docs.length ? input.docs : [input.blank];
    const index = Math.min(Math.max(0, Math.trunc(input.index ?? 0) || 0), docs.length - 1);
    return { histories: docs.map(historyOf), index, composed: input.composed };
  });
  const ref = useRef(state);
  const { count = Infinity } = input;
  const wanted = useRef(count);
  wanted.current = count;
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
    /** Every `rewrite` so far, for the documents still made out of older ones. */
    const rewrites: ((doc: MontageDoc, index: number) => MontageDoc)[] = [];
    const mended = (doc: MontageDoc, at: number) =>
      rewrites.reduce((next, make) => make(next, at), doc);
    const onCurrent = (step: (history: MontageHistory, at: number) => MontageHistory) => {
      const current = shownIndex(ref.current, wanted.current);
      change((history, at) => (at === current ? step(history, at) : history));
    };
    /** One change made in several variations: the documents it ended in, and what it was. */
    const together = new WeakMap<MontageDoc, symbol>();
    const changeTogether = (step: (history: MontageHistory, at: number) => MontageHistory) => {
      const made = Symbol('change');
      change((history, at) => {
        const next = step(history, at);
        if (next.past !== history.past) together.set(next.now, made);
        return next;
      });
    };
    /** A change to every variation is still going (a number being stepped). */
    let going = false;
    /** What the person does next is a step of its own, and is never taken for a part of it. */
    const settleAll = () => {
      if (!going) return;
      going = false;
      changeTogether(settled);
    };
    // A change to one variation is the person's own: what it does to an insert is their choice.
    const edit: MontageEdit = (make, live) => {
      settleAll();
      onCurrent((history, at) =>
        edited(history, doc => byHand(history.anchor ?? doc, mended(make(doc), at)), live)
      );
    };
    /** Undo and redo: where the step on screen was one of several, the others go with it. */
    const travel = (
      step: (history: MontageHistory) => MontageHistory,
      /** The document a step ended in, which is what it is known by. */
      endOf: (history: MontageHistory) => MontageDoc | undefined
    ) => {
      settleAll();
      const now = ref.current;
      const current = shownIndex(now, wanted.current);
      const end = endOf(now.histories[current]);
      const shared = end && together.get(end);
      change((history, at) => {
        if (at === current) return step(history);
        const other = shared && endOf(history);
        return other && together.get(other) === shared ? step(history) : history;
      });
    };
    return {
      edit,
      settle: () => {
        going = false;
        changeTogether(settled);
      },
      settleAll,
      undo: () => travel(undone, history => (history.past.length ? history.now : undefined)),
      redo: () => travel(redone, history => history.future.at(-1)),
      show: (index: number) => {
        const now = ref.current;
        const next = shownIndex({ ...now, index: Math.trunc(index) }, wanted.current);
        if (next !== now.index && Number.isFinite(next)) commit({ ...now, index: next });
      },
      replace: (docs: readonly MontageDoc[]) => {
        if (!docs.length) return;
        going = false;
        const now = ref.current;
        commit({
          histories: docs.map((doc, at) => {
            const history = now.histories[at];
            const next = mended(doc, at);
            return history ? edited(history, () => next) : historyOf(next);
          }),
          index: Math.min(now.index, docs.length - 1),
          composed: true
        });
      },
      editAll: (make: (doc: MontageDoc, index: number) => MontageDoc, live?: boolean) => {
        if (!live) settleAll();
        // Under a drag it is a part of the drag: that one ends it, and is still told by its start.
        const dragged = !going && ref.current.histories.some(entry => entry.anchor !== null);
        going = Boolean(live) && !dragged;
        changeTogether((history, at) => edited(history, doc => mended(make(doc, at), at), live));
      },
      rewrite: (make: (doc: MontageDoc, index: number) => MontageDoc) => {
        rewrites.push(make);
        const of = (doc: MontageDoc, at: number) => {
          const next = make(doc, at);
          // A step several variations took together stays one.
          const shared = together.get(doc);
          if (shared) together.set(next, shared);
          return next;
        };
        change((history, at) => rewritten(history, doc => of(doc, at)));
      },
      snapshot: () => ref.current.histories.map(history => history.now)
    };
  }, [commit]);

  const index = shownIndex(state, count);
  const history = state.histories[index];
  // The same list while the documents in it are the same ones, so it can be compared and kept.
  const kept = useMemo(() => state.histories.map(entry => entry.now), [state.histories]);
  const docs = useMemo(
    () => (count < kept.length ? kept.slice(0, Math.max(1, count)) : kept),
    [kept, count]
  );
  return useMemo<MontageHandle>(
    () => ({
      docs,
      kept,
      index,
      doc: history.now,
      made: state.composed || docs.some(isLaid),
      live: state.histories.some(entry => entry.anchor !== null),
      canUndo: history.past.length > 0,
      canRedo: history.future.length > 0,
      ...actions
    }),
    [docs, kept, index, state, history, actions]
  );
}
