import {
  blockLanguage,
  blockTemplate,
  sourceLanguage,
  type LandingAnalysis,
  type LandingEntityForms,
  type LandingTranslation
} from './edits.js';
import { isLandingLanguage } from './project.js';
import {
  LANDING_CASES,
  LANDING_MAX_BLOCK_CHARS,
  LANDING_MAX_BLOCKS,
  LANDING_MAX_LANGUAGES,
  LANDING_MAX_VALUE_CHARS,
  LANDING_UNKNOWN_LANGUAGE,
  type LandingBlock,
  type LandingCase,
  type LandingEditState,
  type LandingForms,
  type LandingPictureWords
} from './types.js';
import { isLandingId } from './view.js';

/**
 * What the AI is asked about a landing (the Edge Function `landing-text`), what it costs, and how
 * its answer is read. The page builds the questions here and shows their price on the button; the
 * function prices the same question again and refuses a label that does not match.
 */

export interface LandingAskBlock {
  /** One block may come in several pieces for `analyze`; for `translate` an id stands once. */
  id: string;
  /** Plain words, no marks, for `analyze`; the template with its marks and tokens for `translate`. */
  text: string;
}

/** Language, person, product and prices with the forms they stand in. */
export interface LandingAnalyzeAsk {
  action: 'analyze';
  blocks: LandingAskBlock[];
}

/**
 * One part of a translation; the first part also brings the case forms. Blocks that say the same
 * are all here and are translated, and paid for, once.
 */
export interface LandingTranslateAsk {
  action: 'translate';
  from: string;
  to: string;
  blocks: LandingAskBlock[];
  names: { person: string | null; short: string | null; product: string | null };
  withForms: boolean;
}

/** Case forms of a new name or product, for the languages the landing already has. */
export interface LandingFormsAsk {
  action: 'forms';
  languages: string[];
  person: string | null;
  product: string | null;
}

/** The words drawn on pictures: Soty points out the ones a person has to replace. */
export interface LandingPicturesAsk {
  action: 'pictures';
  /** The words are wanted. A page from before asked only whether there are any: refused unpaid. */
  words: true;
  /** `id` is the media's; `jpeg` is base64 without a `data:` prefix, made small by the page. */
  images: { id: string; jpeg: string }[];
}

export type LandingAsk =
  LandingAnalyzeAsk | LandingTranslateAsk | LandingFormsAsk | LandingPicturesAsk;

/** What goes over the wire: the question, the space it is asked from, the paid job's key and
 *  the price the button showed. */
export type LandingTextRequest = LandingAsk & {
  teamId: string;
  jobKey: string;
  expectedPrice: number;
  priceVersion: string;
};

export interface LandingTextAnswers {
  analyze: { analysis: LandingAnalysis };
  translate: { translation: LandingTranslation };
  forms: { forms: Record<string, LandingEntityForms> };
  /** null: no words on it. A picture the model gave no answer for has no key. */
  pictures: { pictures: Record<string, LandingPictureWords | null> };
}

/** Most characters of the landing the search for names and prices reads. */
export const LANDING_ANALYZE_MAX_CHARS = 24_000;
const ANALYZE_PIECE_CHARS = 600;
/** A part of a translation is closed at this size: its answer fits the model's limit with room. */
export const LANDING_PART_CHARS = 4_000;
/** The first is small, so that something is translated on the screen in seconds. */
export const LANDING_FIRST_PART_CHARS = 2_000;
/** The most one part may hold: a single block at its own limit, tokens and marks included. */
export const LANDING_PART_MAX_CHARS = LANDING_MAX_BLOCK_CHARS * 2;
export const LANDING_PART_BLOCKS = 80;

/** Most pictures in one question; more are asked about in parts of this many. */
export const LANDING_PICTURES_PER_ASK = 24;
/** The longer side a picture is made small to; a smaller one is sent as it is. */
export const LANDING_PICTURE_MAX_EDGE = 640;
/** Most base64 characters of one picture: a full question stays under the function's 4 MiB. */
export const LANDING_PICTURE_MAX_CHARS = 160 * 1024;

const PIECE = /\\([\\<{])|<\/?\d{1,4}(\/?)>|\{(?:([PpD])(?:\.[ngdaiv])?|price|old)\^?\}/gu;

/** The words of a template: no marks, no tokens, escaped characters as they read. */
export function landingPlainText(template: string): string {
  return template
    .replace(PIECE, (_, literal?: string, atom?: string) => literal ?? (atom ? ' ' : ''))
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Whether the block has words to translate; one of numbers and tokens alone has none. */
export function hasLandingWords(template: string): boolean {
  return /\p{L}/u.test(landingPlainText(template));
}

/** A name standing alone still reads differently in another language, though nobody translates it. */
function hasNameToken(template: string): boolean {
  return [...template.matchAll(PIECE)].some(found => found[3]);
}

/** A language to write in; the placeholder for an unknown one is not. */
const isTarget = (value: unknown): value is string =>
  isLandingLanguage(value) && value !== LANDING_UNKNOWN_LANGUAGE;

const count = (text: string) => [...text].length;

function cutAtSpaces(text: string, max: number): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const space = rest.lastIndexOf(' ', max);
    const at = space > 0 ? space : max;
    pieces.push(rest.slice(0, at));
    rest = rest.slice(at).trim();
  }
  return rest ? [...pieces, rest] : pieces;
}

const CAPITALIZED = /\p{Lu}[\p{L}\p{M}'’-]+/gu;
/** Nothing but signs since the piece or a sentence began: there the capital says nothing. */
const OPENS_SENTENCE = /(?:^|[.!?…])[^\p{L}\p{N}]*$/u;
/** Room the even sample keeps, however many names and amounts there are. */
const ANALYZE_SAMPLE_CHARS = LANDING_ANALYZE_MAX_CHARS * 0.2;
const MONEY =
  /\p{Sc}\s?\d[\d\s.,]*|\d[\d\s.,]*(?:\p{Sc}|(?:грн|руб|лв|тг|сом|zł|zl|kč|kc|lei|ron|eur|euro|usd|huf|ft|tl)(?!\p{L}))/giu;

/**
 * What a long landing is searched by: its beginning and its end, then every new spelling of the
 * words that keep coming back with a capital (and not only as a sentence's first word) and every
 * new amount of money, then an even sample of all the rest.
 */
function pickPieces(pieces: readonly LandingAskBlock[]): LandingAskBlock[] {
  const total = pieces.reduce((sum, piece) => sum + count(piece.text), 0);
  if (total <= LANDING_ANALYZE_MAX_CHARS) return [...pieces];
  const chosen = new Set<number>();
  let left = LANDING_ANALYZE_MAX_CHARS;
  const take = (index: number, floor = 0): boolean => {
    const size = count(pieces[index]!.text);
    if (chosen.has(index) || left - size < floor) return false;
    chosen.add(index);
    left -= size;
    return true;
  };
  for (let index = 0; index < pieces.length; index += 1)
    if (!take(index, LANDING_ANALYZE_MAX_CHARS * 0.7)) break;
  for (let index = pieces.length - 1; index >= 0; index -= 1)
    if (!take(index, LANDING_ANALYZE_MAX_CHARS * 0.55)) break;

  const stem = (word: string) => word.toLocaleLowerCase().slice(0, 4);
  const often = new Map<string, number>();
  const inside = new Map<string, number>();
  const words = pieces.map(piece =>
    [...piece.text.matchAll(CAPITALIZED)].map(found => {
      const key = stem(found[0]);
      often.set(key, (often.get(key) ?? 0) + 1);
      if (!OPENS_SENTENCE.test(piece.text.slice(0, found.index)))
        inside.set(key, (inside.get(key) ?? 0) + 1);
      return found[0];
    })
  );
  const names = new Set(
    [...inside]
      .filter(([key]) => often.get(key)! > 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 40)
      .map(([key]) => key)
  );
  const seen = new Set<string>();
  pieces.forEach((piece, index) => {
    const telling = [
      ...words[index]!.filter(word => names.has(stem(word))),
      ...(piece.text.match(MONEY) ?? [])
    ];
    if (
      telling.some(word => !seen.has(word)) &&
      (chosen.has(index) || take(index, ANALYZE_SAMPLE_CHARS))
    )
      for (const word of telling) seen.add(word);
  });
  const rest = pieces.map((_, index) => index).filter(index => !chosen.has(index));
  const restSize = rest.reduce((sum, index) => sum + count(pieces[index]!.text), 0);
  const step = Math.max(1, Math.min(rest.length, Math.ceil(restSize / Math.max(1, left))));
  // Every step-th first, so the sample reaches the whole landing; then what still fits between.
  for (let from = 0; from < step; from += 1)
    for (let at = from; at < rest.length; at += step) take(rest[at]!);
  return pieces.filter((_, index) => chosen.has(index));
}

/** The question about the landing's own text; null when there is nothing to read. */
export function landingAnalyzeAsk(blocks: readonly LandingBlock[]): LandingAnalyzeAsk | null {
  const seen = new Set<string>();
  const pieces: LandingAskBlock[] = [];
  for (const block of blocks) {
    const text = landingPlainText(block.source);
    if (!/[\p{L}\p{N}]/u.test(text) || seen.has(text)) continue;
    seen.add(text);
    for (const piece of cutAtSpaces(text, ANALYZE_PIECE_CHARS))
      pieces.push({ id: block.id, text: piece });
  }
  if (!pieces.some(piece => /\p{L}/u.test(piece.text))) return null;
  return { action: 'analyze', blocks: pickPieces(pieces) };
}

/** The texts of a part that go to the model, each once, in the order they stand. */
export function landingUniqueTexts(blocks: readonly LandingAskBlock[]): string[] {
  return [...new Set(blocks.map(block => block.text))].filter(hasLandingWords);
}

/** No other language fits: the project would not be read back with one more. */
export function landingLanguagesFull(state: LandingEditState): boolean {
  // The landing's own language takes a place even while it is unknown.
  return state.languages.length + (state.language === null ? 1 : 0) >= LANDING_MAX_LANGUAGES;
}

/** Groups of the same text put into parts, in their order: a short first one, then full ones. */
function cutParts(groups: Iterable<LandingAskBlock[]>): LandingAskBlock[][] {
  const parts: LandingAskBlock[][] = [];
  let size = 0;
  let unique = 0;
  for (const group of groups) {
    const length = count(group[0]!.text);
    const most = parts.length > 1 ? LANDING_PART_CHARS : LANDING_FIRST_PART_CHARS;
    if (!parts.length || size + length > most || unique >= LANDING_PART_BLOCKS) {
      parts.push([]);
      size = 0;
      unique = 0;
    }
    parts[parts.length - 1]!.push(...group);
    size += length;
    unique += 1;
  }
  return parts;
}

/**
 * The parts of a translation still to be made: blocks already translated, or written in that
 * language by the person, are left out. A name that lacks its forms alone is `landingFormsAsk`'s.
 */
export function landingTranslateAsks(
  state: LandingEditState,
  blocks: readonly LandingBlock[],
  to: string
): LandingTranslateAsk[] {
  const from = sourceLanguage(state);
  if (to === from || !isTarget(to)) return [];
  const begun = state.languages.includes(to);
  if (!begun && landingLanguagesFull(state)) return [];
  const { person, product } = state.entities;
  const names = {
    person: person.value || null,
    short: person.short[from]?.n || null,
    product: product.value || null
  };
  const groups = new Map<string, LandingAskBlock[]>();
  const nameless: LandingAskBlock[] = [];
  for (const block of blocks) {
    // As the person left it: an edit made before translating is what gets translated.
    const text = blockTemplate(state, block, from);
    if (!hasLandingWords(text)) {
      if (hasNameToken(text)) nameless.push({ id: block.id, text });
      continue;
    }
    const same = groups.get(text);
    if (same) same.push({ id: block.id, text });
    else groups.set(text, [{ id: block.id, text }]);
  }
  const done = ({ id }: LandingAskBlock) => state.translations[to]?.[id] !== undefined;
  const own = ({ id }: LandingAskBlock) => state.edits[to]?.[id] !== undefined;
  // Cut as if nothing were translated yet, and what has all its answer still to come is asked by
  // the very same question: the server answers that one again without another payment.
  const whole = cutParts(groups.values());
  if (nameless.length) {
    if (whole[0]) whole[0].push(...nameless);
    else whole.push(nameless);
  }
  const untouched = whole.filter(part => !part.some(done));
  const rest = whole.filter(part => part.some(done)).flat();
  // The lines left of parts already answered go together: one by one they would cost more.
  const left = new Map<string, LandingAskBlock[]>();
  const leftNameless: LandingAskBlock[] = [];
  for (const block of rest) {
    if (done(block) || own(block)) continue;
    if (!hasLandingWords(block.text)) {
      leftNameless.push(block);
      continue;
    }
    const same = left.get(block.text);
    if (same) same.push(block);
    else left.set(block.text, [block]);
  }
  const again = untouched.map(part => part.filter(block => !own(block)));
  const others = cutParts(left.values());
  const parts = [...again, ...others].filter(part => part.length > 0);
  // A line of a name alone costs nothing beside words.
  if (leftNameless.length) {
    const last = parts.at(-1);
    if (last) last.push(...leftNameless);
    else parts.push(leftNameless);
  }
  const formless =
    (names.person !== null && !person.forms[to]?.n) ||
    (names.product !== null && !product.forms[to]?.n);
  const worded = parts.some(part => part.some(({ text }) => hasLandingWords(text)));
  // The forms are asked with the first part or with a new one; a later part keeps its question.
  const carrier = worded ? (untouched[0] === whole[0] ? again[0] : others[0]) : parts[0];
  const wantsForms = formless || !worded;
  return parts.map(part => ({
    action: 'translate',
    from,
    to,
    blocks: part,
    names,
    withForms: wantsForms && part === carrier
  }));
}

/** Names do not change their written form by case here: only the nominative is asked and kept. */
const CASELESS = new Set(
  'ar bn ca da en es fa fil fr gl he hi id it ja ko lo km ms my nb nl nn no pt sv sw th tl ur vi zh'.split(
    ' '
  )
);
/** Names keep one form here too, except when the person is called by it: "Иване, благодаря!". */
const VOCATIVE_ONLY = new Set(['bg', 'mk']);

/** The cases a name is written differently in. */
export function nameCases(language: string): readonly LandingCase[] {
  const plain = language.split('-')[0]!;
  if (CASELESS.has(plain)) return ['n'];
  return VOCATIVE_ONLY.has(plain) ? ['n', 'v'] : LANDING_CASES;
}

/** The scripts whose code for a language is not the name Unicode gives the letters. */
const LETTERS: Record<string, string> = {
  Hans: '\\p{Script=Han}',
  Hant: '\\p{Script=Han}',
  Jpan: '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}]',
  Kore: '[\\p{Script=Hangul}\\p{Script=Han}]'
};

/**
 * Whether the name is in letters this language is not written in; false where it cannot be told.
 * A Latin letter beside others says nothing: «Вітамін C» is a word in Cyrillic.
 */
function inOtherLetters(name: string, language: string): boolean {
  if (!/\p{L}/u.test(name)) return false;
  const letters = name.replace(/\p{Script=Latin}/gu, '');
  const own = /\p{L}/u.test(letters) ? letters : name;
  try {
    const { script } = new Intl.Locale(language).maximize();
    if (!script) return false;
    return !new RegExp(LETTERS[script] ?? `\\p{Script=${script}}`, 'u').test(own);
  } catch {
    return false;
  }
}

/** A name in the text in a case of its own; an escaped brace is no token. */
const NAME_IN_CASE = /\\[\\<{]|\{([PpD])\.([gdaiv])\^?\}/gu;

/** Whether the landing's text in this language has the name in a case other than the nominative. */
function standsInCase(
  state: LandingEditState,
  blocks: readonly LandingBlock[],
  language: string,
  key: 'person' | 'product'
): boolean {
  const cases: readonly string[] = nameCases(language);
  if (cases.length < 2) return false;
  return blocks.some(
    block =>
      blockLanguage(state, block, language) === language &&
      [...blockTemplate(state, block, language).matchAll(NAME_IN_CASE)].some(
        ([, name, form]) =>
          name !== undefined && (name === 'D') === (key === 'product') && cases.includes(form!)
      )
  );
}

/** Written in Latin letters alone: «Вітамін C» is a word with a letter, and has its cases. */
const isLatinBrand = (value: string) =>
  /\p{L}/u.test(value) && !/(?!\p{Script=Latin})\p{L}/u.test(value);

/**
 * The languages a name cannot be put into as it is typed: its text there has the name in a case,
 * or is written in other letters. Everywhere else the AI would only give the same word back, so
 * nothing is asked and nothing is paid. A brand in Latin letters stays as it is in every language.
 */
export function landingFormsLeft(
  state: LandingEditState,
  blocks: readonly LandingBlock[],
  key: 'person' | 'product'
): string[] {
  const { value, forms } = state.entities[key];
  if (!value || (key === 'product' && isLatinBrand(value))) return [];
  return [...new Set([sourceLanguage(state), ...state.languages])].filter(
    language =>
      isTarget(language) &&
      !forms[language] &&
      (inOtherLetters(value, language) || standsInCase(state, blocks, language, key))
  );
}

/**
 * Another name at once, before anything is asked. Letters of another script typed over a language
 * were meant so: there the name stands as it is typed.
 */
export function landingTypedForms(typedIn: string, value: string): Record<string, LandingForms> {
  return isTarget(typedIn) && inOtherLetters(value, typedIn) ? { [typedIn]: { n: value } } : {};
}

/** The one question about the forms a new name still lacks; null when it needs none. */
export function landingFormsAsk(
  state: LandingEditState,
  blocks: readonly LandingBlock[],
  key: 'person' | 'product'
): LandingFormsAsk | null {
  const languages = landingFormsLeft(state, blocks, key).slice(0, LANDING_MAX_LANGUAGES);
  if (!languages.length) return null;
  const { value } = state.entities[key];
  return {
    action: 'forms',
    languages,
    person: key === 'person' ? value : null,
    product: key === 'product' ? value : null
  };
}

const LANGUAGES_PER_CREDIT = 3;
const ANALYZE_CHARS_PER_CREDIT = 12_000;
/** Divides LANDING_PICTURES_PER_ASK, so the parts add up to the price of the whole. */
const PICTURES_PER_CREDIT = 6;

/** The price of looking at this many pictures, all parts together, before any is made small. */
export function landingPicturesPrice(count: number): number {
  return Math.ceil(Math.max(0, count) / PICTURES_PER_CREDIT);
}

/** Both sizes of a part are whole credits of it: cutting a landing into parts costs nothing. */
const TRANSLATE_CHARS_PER_CREDIT = 1_000;

/**
 * Whole credits for one question; null when it is outside what one question may be.
 *
 * A credit is $0.001 and the model is Haiku 5.5 ($0.10 / $0.50 per million tokens). A character is
 * at worst a token, and thinking about doubles the answer:
 * - translate: measured on a landing of 18 300 characters, 1.2 to 2.2 tokens out a character with
 *   the thinking and $0.0165 for all of it: one credit for 1 000 is $0.0009;
 * - analyze: the answer and its thinking, about 2 000 tokens, are one credit and every started
 *   12 000 characters read are one more;
 * - forms: about 350 tokens a language, fewer where names have no cases, and as many of thinking:
 *   one credit for three languages;
 * - pictures: at most 550 tokens each at 640 px, so 24 are 13 000 in, and with the words of each
 *   up to 5 000 out, $0.0038: one credit for six.
 */
export function landingAskPrice(ask: LandingAsk): number | null {
  if (ask.action === 'forms') {
    if (!ask.person && !ask.product) return null;
    const { length } = ask.languages;
    if (length < 1 || length > LANDING_MAX_LANGUAGES) return null;
    return Math.ceil(length / LANGUAGES_PER_CREDIT);
  }
  if (ask.action === 'pictures') {
    const { length } = ask.images;
    return length < 1 || length > LANDING_PICTURES_PER_ASK ? null : landingPicturesPrice(length);
  }
  if (ask.action === 'analyze') {
    const size = ask.blocks.reduce((sum, block) => sum + count(block.text), 0);
    if (size < 1 || size > LANDING_ANALYZE_MAX_CHARS) return null;
    return 1 + Math.ceil(size / ANALYZE_CHARS_PER_CREDIT);
  }
  const texts = landingUniqueTexts(ask.blocks);
  const size = texts.reduce((sum, text) => sum + count(text), 0);
  if (texts.length > LANDING_PART_BLOCKS || size > LANDING_PART_MAX_CHARS) return null;
  if (!size && !(ask.withForms && (ask.names.person || ask.names.product))) return null;
  return Math.max(1, Math.ceil(size / TRANSLATE_CHARS_PER_CREDIT));
}

/** Base64 of something that begins as a JPEG does. */
const JPEG = /^\/9j\/[A-Za-z0-9+/]+={0,2}$/u;

const isJpeg = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= LANDING_PICTURE_MAX_CHARS &&
  value.length % 4 === 0 &&
  JPEG.test(value);

/** The question as it came over the wire, every field bounded; null when any part does not fit. */
export function readLandingAsk(value: unknown): LandingAsk | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const isName = (name: unknown): name is string | null =>
    name === null ||
    (typeof name === 'string' && Boolean(name.trim()) && name.length <= LANDING_MAX_VALUE_CHARS);

  if (raw.action === 'forms') {
    const { languages, person, product } = raw;
    if (!Array.isArray(languages) || !languages.every(isTarget)) return null;
    if (new Set(languages).size !== languages.length) return null;
    if (!isName(person) || !isName(product)) return null;
    const ask: LandingFormsAsk = { action: 'forms', languages, person, product };
    return landingAskPrice(ask) === null ? null : ask;
  }

  if (raw.action === 'pictures') {
    if (raw.words !== true) return null;
    if (!Array.isArray(raw.images) || raw.images.length > LANDING_PICTURES_PER_ASK) return null;
    const images: LandingPicturesAsk['images'] = [];
    for (const item of raw.images) {
      const { id, jpeg } = (item ?? {}) as Record<string, unknown>;
      if (!isLandingId(id) || !isJpeg(jpeg) || images.some(image => image.id === id)) return null;
      images.push({ id, jpeg });
    }
    const ask: LandingPicturesAsk = { action: 'pictures', words: true, images };
    return landingAskPrice(ask) === null ? null : ask;
  }

  if (raw.action !== 'analyze' && raw.action !== 'translate') return null;
  if (!Array.isArray(raw.blocks) || raw.blocks.length > LANDING_MAX_BLOCKS) return null;
  const blocks: LandingAskBlock[] = [];
  const ids = new Set<string>();
  for (const item of raw.blocks) {
    const { id, text } = (item ?? {}) as Record<string, unknown>;
    if (!isLandingId(id) || typeof text !== 'string') return null;
    if (!text.trim() || text.length > LANDING_PART_MAX_CHARS) return null;
    ids.add(id);
    blocks.push({ id, text });
  }
  let ask: LandingAsk = { action: 'analyze', blocks };
  if (raw.action === 'translate') {
    const { from, to, withForms } = raw;
    const { person, short, product } = (raw.names ?? {}) as Record<string, unknown>;
    if (ids.size !== blocks.length || !isTarget(to) || from === to) return null;
    if (!isLandingLanguage(from)) return null;
    if (!isName(person) || !isName(short) || !isName(product)) return null;
    if (typeof withForms !== 'boolean') return null;
    const names = { person, short, product };
    ask = { action: 'translate', from, to, blocks, names, withForms };
  }
  return landingAskPrice(ask) === null ? null : ask;
}
