import { sourceLanguage } from './edits.js';
import { LANDING_AMOUNT, landingAmount } from './own.js';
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

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const plain = (text: string) =>
  text
    .replace(/['’ʼ`]/gu, "'")
    .replace(/\s+/gu, ' ')
    .trim();
/**
 * One letter as names are compared: capitals lose accents in Greek, Turkish has two letters i, and
 * a designer leaves a mark out anywhere.
 */
const foldLetter = (letter: string) =>
  letter
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/ı/gu, 'i')
    .replace(/ς/gu, 'σ')
    .replace(/ß/gu, 'ss');
const fold = (text: string) => Array.from(plain(text), foldLetter).join('');

/** The name as it stands in the words, whole and in any capitals; null when it is not there. */
function standing(words: string, name: string): string | null {
  const wanted = fold(name);
  if (!wanted) return null;
  const text = plain(words);
  let folded = '';
  /** Where in `text` each sign of `folded` comes from. */
  const from: number[] = [];
  let at = 0;
  for (const letter of text) {
    const same = foldLetter(letter);
    for (let index = 0; index < same.length; index += 1) from.push(at);
    folded += same;
    at += letter.length;
  }
  const whole = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(wanted)}(?![\\p{L}\\p{N}])`, 'u');
  const found = whole.exec(folded);
  if (!found) return null;
  return text.slice(from[found.index], from[found.index + wanted.length] ?? text.length);
}

const partsOf = (name: string) => plain(name).split(' ');
/** «del», «von» and «dos» are words of their language, not somebody's name. */
const isNamePart = (part: string) => part.length > 2 && /^[\p{Lu}\p{Lo}]/u.test(part);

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
  const kept = new Set(now.map(fold));
  const parts =
    key === 'person'
      ? names.flatMap(partsOf).filter(part => isNamePart(part) && !kept.has(fold(part)))
      : [];
  return [...new Set([...names, ...parts])]
    .filter(name => !standing(entity.value, name))
    .sort((a, b) => b.length - a.length);
}

const NUMBER = new RegExp(LANDING_AMOUNT, 'gu');
const CURRENCY =
  '\\p{Sc}|(?<!\\p{L})(?:грн|гривень|гривні|uah|руб|rub|лв|лева|bgn|тг|kzt|сом|лей|леев|mdl|zł|zl|pln|kč|kc|czk|lei|ron|eur|euro|euros|usd|chf|gbp|huf|ft|tl|kr|sek|nok|dkk|rsd|дин|rm|rp|php|aed)(?!\\p{L})';
const CURRENCY_BEFORE = new RegExp(`(?:${CURRENCY})\\s?$`, 'iu');
const CURRENCY_AFTER = new RegExp(`^\\s?(?:${CURRENCY})`, 'iu');
/** A share, a dose, a weight or a count is no price. */
const MEASURE =
  /^\s?(?:[%‰°]|(?:мг|мл|мкг|г|кг|л|мм|см|м|шт|ккал|mg|ml|mcg|g|kg|l|mm|cm|m|kcal|pcs|szt|stk|st|adet|ks|db)(?!\p{L}))/iu;
const amountOf = (price: string) => {
  const [written] = price.match(NUMBER) ?? [];
  return written ? landingAmount(written) : null;
};

/** The old price as the picture has it. A short number is a price only beside its currency. */
function oldPrice(state: LandingEditState, key: 'price' | 'oldPrice', words: string) {
  if (!replaced(state, key)) return null;
  const { price, oldPrice: before } = state.entities;
  const amount = amountOf(state.entities[key].found!);
  if (!amount || [price.value, before.value].some(value => amountOf(value) === amount)) return null;
  // Line by line: two numbers one under the other are not one.
  for (const line of words.split(/[\n\r]+/u).map(plain))
    for (const { 0: found, index } of line.matchAll(NUMBER)) {
      if (landingAmount(found) !== amount) continue;
      const end = index + found.length;
      const ahead = CURRENCY_BEFORE.exec(line.slice(0, index))?.[0] ?? '';
      const behind = CURRENCY_AFTER.exec(line.slice(end))?.[0] ?? '';
      if (ahead || behind) return `${ahead}${found}${behind}`;
      if (Number(amount) >= 100 && !MEASURE.test(line.slice(end))) return found;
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
