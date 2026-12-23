import { blockLanguage, blockNodes, blockTemplate, editBlock, fillTokens } from './edits.js';
import { printTemplate, type LandingNode } from './template.js';
import type { LandingBlock, LandingEditState } from './types.js';

/** «Знайти своє»: any word of the landing, found with its endings and replaced everywhere. */

const VOWEL_END = /[аеєиіїоуюяьйыэёaeiouy]$/iu;

/** Matches the words by their stems with up to three letters of ending; null for an empty query. */
export function ownPattern(query: string): RegExp | null {
  const words = query.trim().split(/\s+/u).filter(Boolean);
  if (!words.length) return null;
  const body = words
    .map(word => {
      const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/-]/gu, '\\$&');
      if (!/^\p{L}{4,}$/u.test(word)) return escape(word);
      const stem = VOWEL_END.test(word) ? word.slice(0, -1) : word;
      return `${escape(stem)}\\p{L}{0,3}`;
    })
    .join('\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'giu');
}

function replaceIn(nodes: readonly LandingNode[], pattern: RegExp, by: string): LandingNode[] {
  return nodes.map(node => {
    if (node.type === 'text') return { ...node, text: node.text.replace(pattern, () => by) };
    if (node.type === 'mark') return { ...node, children: replaceIn(node.children, pattern, by) };
    return node;
  });
}

function filled(state: LandingEditState, block: LandingBlock, language: string): LandingNode[] {
  return fillTokens(
    blockNodes(state, block, language),
    state.entities,
    blockLanguage(state, block, language)
  );
}

function countIn(nodes: readonly LandingNode[], pattern: RegExp): number {
  let count = 0;
  for (const node of nodes) {
    if (node.type === 'text') count += [...node.text.matchAll(pattern)].length;
    if (node.type === 'mark') count += countIn(node.children, pattern);
  }
  return count;
}

export function countOwn(
  state: LandingEditState,
  blocks: readonly LandingBlock[],
  language: string,
  query: string
): number {
  const pattern = ownPattern(query);
  if (!pattern) return 0;
  return blocks.reduce((sum, block) => sum + countIn(filled(state, block, language), pattern), 0);
}

/** Written as ordinary edits of this language, so one Undo takes the whole replacement back. */
export function replaceOwn(
  state: LandingEditState,
  blocks: readonly LandingBlock[],
  language: string,
  query: string,
  by: string
): LandingEditState {
  const pattern = ownPattern(query);
  if (!pattern) return state;
  let next = state;
  for (const block of blocks) {
    const nodes = filled(next, block, language);
    if (!countIn(nodes, pattern)) continue;
    const typed = printTemplate(replaceIn(nodes, pattern, by));
    if (typed !== blockTemplate(next, block, language))
      next = editBlock(next, block, language, typed);
  }
  return next;
}
