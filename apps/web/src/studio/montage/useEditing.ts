/**
 * What is selected in the montage, and what is done to it (087): one place for the buttons, the
 * keys and the clips' tab, so each of them does exactly the same thing.
 *
 * Every action is one step to undo, and leaves selected what the person would go on with. The
 * arithmetic is document.ts; here it meets the playhead, the selection and the words for «there
 * is no room».
 */

import { useCallback, useState } from 'react';
import type { InsertClip } from '@video-compressor/shared';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import {
  blocksOf,
  duplicateInsert,
  neighbourOf,
  putClip,
  replaceClip,
  rerollHook,
  rerollInsert,
  rerollMusic,
  spanOf,
  splitInsert,
  withHookClip,
  without,
  type MontageContext
} from './document';
import type {
  MontageBlock,
  MontageClock,
  MontageDoc,
  MontageModel,
  MontageSelection
} from './types';

/** What can be swapped for another, or taken out. */
export type MontageItem = number | 'hook' | 'music';

export interface Editing {
  selection: MontageSelection;
  /** All that is selected when that is several blocks, `selection` among them; else empty. */
  group: readonly MontageBlock[];
  /** Adds a block to what is selected or takes it out; `through`: with all that lie between. */
  pick(target: MontageBlock, through: boolean): void;
  /** The hook and every insert. */
  selectAll(): void;
  /**
   * What is selected is what the picture shows: the playhead goes to its start. `from`: the
   * document that has just been made, when the selection changes together with it.
   */
  select(target: MontageSelection, from?: MontageDoc): void;
  /** Another clip in its place, picked as the montage picks them. */
  reroll(target: MontageItem): void;
  /** Takes it out; one of several selected goes with the others. */
  remove(target: MontageItem): void;
  /** Puts a clip into what is selected, else where the playhead stands. */
  put(clip: InsertClip): void;
  /** Cuts the insert under the playhead in two and selects the second half. */
  split(): void;
  /** The selected insert again, in the first room after it; selects the copy. */
  duplicate(): void;
  /** A clip let go at a moment, over an insert (`over`), the hook, or the free lane. */
  drop(clip: InsertClip, over: 'hook' | number | null, atMs: number): void;
}

const seed = () => Date.now() % 1_000_000;
const ALONE: readonly MontageBlock[] = [];
/** A number typed and not confirmed is for what was selected: it goes there before the next is. */
const confirmTyped = () => {
  if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
};

export function useEditing({
  montage,
  context,
  clock
}: {
  montage: Pick<MontageModel, 'doc' | 'edit'>;
  context: MontageContext;
  /** Null until the player is made. */
  clock: MontageClock | null;
}): Editing {
  const { t } = useI18n();
  const { push } = useToasts();
  const { doc, edit } = montage;

  const [held, setHeld] = useState<MontageSelection>(null);
  const [several, setSeveral] = useState<readonly MontageBlock[]>(ALONE);
  const there = (target: MontageBlock) =>
    target === 'hook' ? doc.hook !== null : doc.placements.some(item => item.slotIndex === target);
  // A step back may take the selected block away; the selection then is nothing.
  const left = several.every(there) ? several : several.filter(there);
  const group = left.length > 1 ? left : ALONE;
  const isBlock = typeof held === 'number' || held === 'hook';
  const selection: MontageSelection =
    (isBlock && !there(held)) || (held === 'music' && !doc.music) ? (left[0] ?? null) : held;

  const select = useCallback(
    (target: MontageSelection, from: MontageDoc = doc) => {
      confirmTyped();
      setHeld(target);
      setSeveral(ALONE);
      const span = spanOf(from, target, context.facts);
      if (!clock || clock.playing() || !span) return;
      const now = clock.now();
      if (now < span.startMs || now >= span.endMs) clock.seek(span.startMs);
    },
    [doc, context, clock]
  );

  // Several are taken to be changed together: the picture stays on what the person looks at.
  const choose = (blocks: readonly MontageBlock[], lead: MontageBlock | null) => {
    confirmTyped();
    setSeveral(blocks.length > 1 ? blocks : ALONE);
    setHeld(lead);
  };

  const pick = (target: MontageBlock, through: boolean) => {
    const lead = typeof selection === 'number' || selection === 'hook' ? selection : null;
    if (lead === null) return choose([target], target);
    if (through) {
      const all = blocksOf(doc);
      const [from, to] = [all.indexOf(lead), all.indexOf(target)].sort((a, b) => a - b);
      return choose(all.slice(from, to! + 1), lead);
    }
    const had = group.length ? group : [lead];
    if (!had.includes(target)) return choose([...had, target], target);
    const rest = had.filter(block => block !== target);
    choose(rest, lead === target ? (rest.at(-1) ?? null) : lead);
  };

  const selectAll = () => {
    const all = blocksOf(doc);
    if (!all.length) return;
    const lead = all.find(block => block === selection);
    choose(all, lead ?? all[0]!);
  };

  const reroll = (target: MontageItem) => {
    const next =
      target === 'hook'
        ? rerollHook(doc, context, seed())
        : target === 'music'
          ? rerollMusic(doc, context)
          : rerollInsert(doc, target, context, seed());
    if (next === doc) push({ tone: 'info', text: t('studioNoClips') });
    else edit(() => next);
  };

  const remove = (target: MontageItem) => {
    if (group.some(block => block === target)) {
      const rest = group.reduce(without, doc);
      edit(() => rest);
      return select(null, rest);
    }
    const next = without(doc, target);
    edit(() => next);
    select(neighbourOf(doc, target), next);
  };

  const put = (clip: InsertClip) => {
    if (typeof selection === 'number')
      return edit(current => replaceClip(current, selection, clip, context));
    if (selection === 'hook') return edit(current => withHookClip(current, clip, context));
    const laid = putClip(doc, clip, clock?.now() ?? 0, context);
    if (!laid) return push({ tone: 'info', text: t('montageNoRoom') });
    edit(() => laid.doc);
    select(laid.slot, laid.doc);
  };

  const split = () => {
    const cut = splitInsert(doc, clock?.now() ?? 0, context);
    if (!cut) return;
    edit(() => cut.doc);
    select(cut.slot, cut.doc);
  };

  const duplicate = () => {
    if (typeof selection !== 'number') return;
    const copy = duplicateInsert(doc, selection, context);
    if (!copy) return push({ tone: 'info', text: t('montageNoRoom') });
    edit(() => copy.doc);
    select(copy.slot, copy.doc);
  };

  const drop = (clip: InsertClip, over: 'hook' | number | null, atMs: number) => {
    if (over === 'hook') return edit(current => withHookClip(current, clip, context));
    if (typeof over === 'number') {
      edit(current => replaceClip(current, over, clip, context));
      return select(over, replaceClip(doc, over, clip, context));
    }
    const laid = putClip(doc, clip, atMs, context);
    if (!laid) return push({ tone: 'info', text: t('montageNoRoom') });
    edit(() => laid.doc);
    select(laid.slot, laid.doc);
  };

  return { selection, group, pick, selectAll, select, reroll, remove, put, split, duplicate, drop };
}
