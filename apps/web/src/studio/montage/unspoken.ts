/**
 * The inserts the words say nothing of: the plan compared the clips with the talk, found none for
 * the place, and took the least out of place. The person looks through them and decides.
 */

import type { InsertPlacement, InsertWord } from '@video-compressor/shared';
import type { MontageDoc } from './types';

/** An insert the person moved or chose is theirs, and no more by chance. */
export const isUnspoken = (item: Pick<InsertPlacement, 'match' | 'byHand'>) =>
  item.match === 'none' && !item.byHand;

export const unspokenIn = (placements: readonly InsertPlacement[]): InsertPlacement[] =>
  placements.filter(isUnspoken).sort((a, b) => a.startMs - b.startMs);

/** How much of the talk before an insert is played with it: the clip is judged by what leads to it. */
const LEAD_MS = 1500;
export const leadInto = (startMs: number) => Math.max(0, startMs - LEAD_MS);

/**
 * The one after (or before) the selected one, round and round; with none of them selected, the
 * nearest to the playhead that way. `items` in their order.
 */
export function stepAmong<T extends Pick<InsertPlacement, 'slotIndex' | 'startMs'>>(
  items: readonly T[],
  selection: unknown,
  nowMs: number,
  direction: 1 | -1 = 1
): T | undefined {
  const at = items.findIndex(item => item.slotIndex === selection);
  if (at >= 0) return items[(at + direction + items.length) % items.length];
  return direction === 1
    ? (items.find(item => item.startMs >= nowMs) ?? items[0])
    : ([...items].reverse().find(item => item.startMs < nowMs) ?? items.at(-1));
}

/** What is said while an insert is on screen. */
export const saidDuring = (
  words: readonly InsertWord[],
  { startMs, endMs }: Pick<InsertPlacement, 'startMs' | 'endMs'>
): string =>
  words
    .filter(word => word.startMs < endMs && word.endMs > startMs)
    .map(word => word.text.trim())
    .filter(Boolean)
    .join(' ');

/** The person looked at the insert and it is fine: nothing is said of it any more. */
export const approved = (doc: MontageDoc, slot: number): MontageDoc => ({
  ...doc,
  placements: doc.placements.map(item => {
    if (item.slotIndex !== slot) return item;
    const plain = { ...item };
    delete plain.match;
    delete plain.about;
    return plain;
  })
});
