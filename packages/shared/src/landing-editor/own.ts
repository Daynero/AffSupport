import { blockLanguage, blockNodes, editBlock, fillTokens } from './edits.js';
import { printTemplate, type LandingNode } from './template.js';
import type { LandingBlock, LandingEditState } from './types.js';

/** «Знайти своє»: any words of the landing, found whole and replaced everywhere. */

/** Matches the words as they are typed, in any capitals; null for an empty query. */
export function ownPattern(query: string): RegExp | null {
  const words = query.trim().split(/\s+/u).filter(Boolean);
  if (!words.length) return null;
  // A hyphen is no special character outside a class, and with `u` it may not be escaped there.
  const body = words.map(word => word.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&')).join('\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'giu');
}

/** `by` gives the new words of a match by its number in the block; null leaves it as it is. */
function replaceIn(
  nodes: readonly LandingNode[],
  pattern: RegExp,
  by: (index: number) => string | null
): LandingNode[] {
  let index = 0;
  const walk = (list: readonly LandingNode[]): LandingNode[] =>
    list.map(node => {
      if (node.type === 'text')
        return { ...node, text: node.text.replace(pattern, found => by(index++) ?? found) };
      return node.type === 'mark' ? { ...node, children: walk(node.children) } : node;
    });
  return walk(nodes);
}

function filled(state: LandingEditState, block: LandingBlock, language: string): LandingNode[] {
  return fillTokens(
    blockNodes(state, block, language),
    state.entities,
    blockLanguage(state, block, language)
  );
}

/** Where the words stand in the block's text, in order. */
export function findOwn(
  state: LandingEditState,
  block: LandingBlock,
  language: string,
  query: string
): { at: number; was: string }[] {
  const pattern = ownPattern(query);
  const places: { at: number; was: string }[] = [];
  if (!pattern) return places;
  let start = 0;
  const walk = (nodes: readonly LandingNode[]) => {
    for (const node of nodes) {
      if (node.type === 'mark') walk(node.children);
      else if (node.type === 'text') {
        for (const found of node.text.matchAll(pattern))
          places.push({ at: start + found.index, was: found[0] });
        start += node.text.length;
      }
      // An atom reads as a space.
      else start += 1;
    }
  };
  walk(filled(state, block, language));
  return places;
}

export function countOwn(
  state: LandingEditState,
  blocks: readonly LandingBlock[],
  language: string,
  query: string
): number {
  return blocks.reduce((sum, block) => sum + findOwn(state, block, language, query).length, 0);
}

/**
 * Written as ordinary edits, so one Undo takes the whole replacement back. A text not translated
 * yet is changed where its words are: in the original.
 */
export function replaceOwn(
  state: LandingEditState,
  blocks: readonly LandingBlock[],
  language: string,
  query: string,
  by: string,
  /** Whether to pass a match by; `index` is its number in the block. */
  skip: (block: LandingBlock, index: number) => boolean = () => false
): LandingEditState {
  const pattern = ownPattern(query);
  if (!pattern) return state;
  let next = state;
  for (const block of blocks) {
    let changed = false;
    const nodes = replaceIn(filled(next, block, language), pattern, index => {
      if (skip(block, index)) return null;
      changed = true;
      return by;
    });
    if (changed)
      next = editBlock(next, block, blockLanguage(next, block, language), printTemplate(nodes));
  }
  return next;
}
