import { blockLanguage, blockNodes, editBlock, fillTokens } from './edits.js';
import { escapeLandingHtml, printTemplate, type LandingNode } from './template.js';
import {
  LANDING_ENTITY_KEYS,
  type LandingBlock,
  type LandingEditState,
  type LandingEntities,
  type LandingHiddenField
} from './types.js';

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

/** The words as they are, and no part of a longer word, a number, an address or an e-mail. */
function exactly(words: string, markup: boolean): string {
  const body = words
    .trim()
    .split(/\s+/u)
    .map(word => word.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&'))
    .map(word => (markup ? word.replace(/&/gu, '(?:&amp;|&)') : word))
    .join(markup ? '(?:\\s|&nbsp;|&#160;|&#xa0;)+' : '\\s+');
  // `149` is not the price in `1 149`, `149.99` or `1,149`.
  const before = /^\s*\p{N}/u.test(words) ? '(?<!\\p{N}[.,\\s])' : '';
  const after = /\p{N}\s*$/u.test(words) ? '(?![.,\\s]\\p{N})' : '';
  return `${before}(?<![\\p{L}\\p{N}@/_.])${body}${after}(?![\\p{L}\\p{N}@_]|\\.\\p{L})`;
}

function changedNames(entities: LandingEntities): { found: string; value: string }[] {
  return LANDING_ENTITY_KEYS.flatMap(key => {
    const { found, value } = entities[key];
    return found?.trim() && value && found !== value ? [{ found, value }] : [];
  });
}

/**
 * Puts today's name and price where nobody can type: a page's card for social networks, a
 * picture's hint, what is shown without scripts. Only the very words the landing came with give
 * way; null while nothing is renamed. `markup` is for HTML as written, else for plain text.
 */
export function renameFound(
  entities: LandingEntities,
  markup = false
): ((text: string) => string) | null {
  const names = changedNames(entities).sort((a, b) => b.found.length - a.found.length);
  if (!names.length) return null;
  const pattern = new RegExp(
    names.map(({ found }) => `(${exactly(found, markup)})`).join('|'),
    'gu'
  );
  return text =>
    text.replace(pattern, (whole: string, ...groups: unknown[]) => {
      const name = names[groups.findIndex(one => one !== undefined)];
      if (!name) return whole;
      return markup ? escapeLandingHtml(name.value) : name.value;
    });
}

/** `1 149`, `12 900`, `1.299,00`, `39,99`: thousands apart or together, cents after either sign. */
export const LANDING_AMOUNT = String.raw`(?:[1-9]\d{0,2}(?:[\s.,'’]\d{3})+(?!\d)(?:[.,]\d{1,2}(?!\d))?|\d+(?:[.,]\d+)?)`;

/** The number as a payment writes it, so that two ways to write one sum are one. */
export function landingAmount(written: string): string {
  const cents = /[.,](\d{1,2})$/u.exec(written);
  const whole = written.slice(0, cents?.index ?? written.length).replace(/[\s.,'’]/gu, '');
  return String(Number(`${whole}.${cents?.[1] ?? '0'}`));
}

/** Hidden fields that still carry an old name or price: a person has to see to these themselves. */
export function hiddenWithOldWords(
  entities: LandingEntities,
  hidden: readonly LandingHiddenField[]
): LandingHiddenField[] {
  const rename = renameFound(entities);
  if (!rename) return [];
  // A sum for a payment is written without its currency.
  const sums = new Set(
    (['price', 'oldPrice'] as const).flatMap(key => {
      const { found, value } = entities[key];
      const sum =
        found === value ? undefined : new RegExp(LANDING_AMOUNT, 'u').exec(found ?? '')?.[0];
      return sum ? [landingAmount(sum)] : [];
    })
  );
  const alone = new RegExp(`^${LANDING_AMOUNT}$`, 'u');
  return hidden.filter(({ value }) => {
    const bare = value.trim();
    return (alone.test(bare) && sums.has(landingAmount(bare))) || rename(value) !== value;
  });
}
