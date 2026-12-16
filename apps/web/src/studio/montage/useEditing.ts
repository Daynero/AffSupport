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
import type { MontageClock, MontageDoc, MontageModel, MontageSelection } from './types';

/** What can be swapped for another, or taken out. */
export type MontageItem = number | 'hook' | 'music';

export interface Editing {
  selection: MontageSelection;
  /**
   * What is selected is what the picture shows: the playhead goes to its start. `from`: the
   * document that has just been made, when the selection changes together with it.
   */
  select(target: MontageSelection, from?: MontageDoc): void;
  /** Another clip in its place, picked as the montage picks them. */
  reroll(target: MontageItem): void;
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
  // A step back may take the selected block away; the selection then is nothing.
  const selection: MontageSelection =
    (typeof held === 'number' && !doc.placements.some(item => item.slotIndex === held)) ||
    (held === 'hook' && !doc.hook) ||
    (held === 'music' && !doc.music)
      ? null
      : held;

  const select = useCallback(
    (target: MontageSelection, from: MontageDoc = doc) => {
      setHeld(target);
      const span = spanOf(from, target, context.facts);
      if (!clock || clock.playing() || !span) return;
      const now = clock.now();
      if (now < span.startMs || now >= span.endMs) clock.seek(span.startMs);
    },
    [doc, context, clock]
  );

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
    const next = without(doc, target);
    edit(() => next);
    select(neighbourOf(doc, target), next);
  };

  const put = (clip: InsertClip) => {
    if (typeof selection === 'number')
      return edit(current => replaceClip(current, selection, clip));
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
      edit(current => replaceClip(current, over, clip));
      return select(over, replaceClip(doc, over, clip));
    }
    const laid = putClip(doc, clip, atMs, context);
    if (!laid) return push({ tone: 'info', text: t('montageNoRoom') });
    edit(() => laid.doc);
    select(laid.slot, laid.doc);
  };

  return { selection, select, reroll, remove, put, split, duplicate, drop };
}
