import { sourceLanguage } from './edits.js';
import {
  LANDING_UNKNOWN_LANGUAGE,
  type LandingEditState,
  type LandingEntityKey,
  type LandingMedia
} from './types.js';

/**
 * Which of the landing's own pictures a person has to replace: the words drawn on them still say
 * what the text no longer says. Worked out here from what a model read once, so another name or
 * another language asks nothing again.
 */

export interface LandingPictureReason {
  why: LandingEntityKey | 'language';
  /** The old name or price as the picture has it; for `language`, the code of its words. */
  was: string;
}

export interface LandingPictureToReplace {
  media: LandingMedia;
  words: string;
  reasons: LandingPictureReason[];
}

const LETTER = '[\\p{L}\\p{N}\\p{M}]';
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const plain = (text: string) =>
  text
    .replace(/['’ʼ`]/gu, "'")
    .replace(/\s+/gu, ' ')
    .trim();

/** The name as it stands in the words, whole and in any capitals; null when it is not there. */
function standing(words: string, name: string): string | null {
  const wanted = escapeRegExp(plain(name));
  if (!wanted) return null;
  return new RegExp(`(?<!${LETTER})${wanted}(?!${LETTER})`, 'iu').exec(plain(words))?.[0] ?? null;
}

const partsOf = (name: string) => plain(name).split(' ');

const replaced = (state: LandingEditState, key: LandingEntityKey) => {
  const { found, value } = state.entities[key];
  return found !== null && found !== value;
};

/** Every spelling the replaced name had in the landing, the longest first. */
function oldNames(state: LandingEditState, key: 'person' | 'product'): string[] {
  const entity = state.entities[key];
  if (!replaced(state, key)) return [];
  const forms = (all: LandingEditState['entities']['person']['short'] = {}) =>
    Object.values(all).flatMap(one => Object.values(one));
  const names = [
    entity.found!,
    ...forms(entity.first?.forms),
    ...(key === 'person' ? forms(entity.first?.short) : [])
  ];
  // A picture often has the surname alone; a word the new name has too says nothing.
  const person = state.entities.person;
  const now = [person.value, ...forms(person.forms), ...forms(person.short)].flatMap(partsOf);
  const kept = new Set(now.map(part => part.toLocaleLowerCase()));
  const parts =
    key === 'person'
      ? names
          .flatMap(partsOf)
          .filter(part => part.length > 2 && !kept.has(part.toLocaleLowerCase()))
      : [];
  return [...new Set([...names, ...parts])]
    .filter(name => !standing(entity.value, name))
    .sort((a, b) => b.length - a.length);
}

const NUMBER = /\d+(?:[\s.,]\d{3})*(?:[.,]\d{1,2})?(?!\d)/gu;
/** The whole part of an amount, however its thousands are set apart: "1 299,00" is 1299. */
const digits = (amount: string) => amount.replace(/[.,]\d{1,2}$/u, '').replace(/\D/gu, '');
const amountOf = (price: string) => digits(price.match(NUMBER)?.[0] ?? '');

/** The old price as the picture has it. A short number is a price only beside its currency. */
function oldPrice(state: LandingEditState, key: 'price' | 'oldPrice', words: string) {
  if (!replaced(state, key)) return null;
  const { price, oldPrice: before } = state.entities;
  const amount = amountOf(state.entities[key].found!);
  if (!amount || [price.value, before.value].some(value => amountOf(value) === amount)) return null;
  const whole = standing(words, state.entities[key].found!);
  if (whole) return whole;
  for (const { 0: found, index } of words.matchAll(NUMBER)) {
    if (digits(found) !== amount) continue;
    const beside =
      /\p{Sc}\s?$/u.test(words.slice(0, index)) ||
      /^\s?\p{Sc}/u.test(words.slice(index + found.length));
    if (amount.length > 2 || beside) return found.trim();
  }
  return null;
}

const base = (language: string) => language.split('-')[0]!;

/** Why this picture does not go with the landing as it reads in `language`; none: it does. */
export function landingPictureReasons(
  state: LandingEditState,
  mediaId: string,
  language: string
): LandingPictureReason[] {
  const drawn = state.drawn[mediaId];
  // The words were read from the landing's own picture, not from the one put in its place.
  if (!drawn || state.media[mediaId]?.file) return [];
  const reasons: LandingPictureReason[] = [];
  for (const why of ['person', 'product'] as const) {
    const was = oldNames(state, why).map(name => standing(drawn.text, name));
    const first = was.find(Boolean);
    if (first) reasons.push({ why, was: first });
  }
  for (const why of ['price', 'oldPrice'] as const) {
    const was = oldPrice(state, why, drawn.text);
    if (was) reasons.push({ why, was });
  }
  const translated = language !== sourceLanguage(state) && language !== LANDING_UNKNOWN_LANGUAGE;
  if (translated && drawn.language && base(drawn.language) !== base(language))
    reasons.push({ why: 'language', was: drawn.language });
  return reasons;
}

/** The pictures worth replacing, each file once, in the order they stand. */
export function landingPicturesToReplace(
  state: LandingEditState,
  media: readonly LandingMedia[],
  language: string
): LandingPictureToReplace[] {
  const files = new Set<string>();
  return media.flatMap(item => {
    const reasons = landingPictureReasons(state, item.id, language);
    if (!reasons.length || (item.file && files.has(item.file))) return [];
    if (item.file) files.add(item.file);
    return [{ media: item, words: state.drawn[item.id]!.text, reasons }];
  });
}

/** Something was replaced or translated, so a picture may have fallen behind the text. */
export function landingReworked(state: LandingEditState, language: string): boolean {
  return (
    language !== sourceLanguage(state) ||
    (['person', 'product', 'price', 'oldPrice'] as const).some(key => replaced(state, key))
  );
}
