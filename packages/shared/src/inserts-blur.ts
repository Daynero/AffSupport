/**
 * Blur on an insert: how strong a percent is, and what the words of a wish ask for.
 *
 * The preview (a CSS filter) and the export (FFmpeg) both take the strength from
 * `insertBlurShare`, and both blur the clip after its zoom and crop, inside its own box, giving
 * back at the edges what the empty space outside took away. So the same percent hides the same
 * thing in a 360 px preview, on the whole screen and in the finished file.
 *
 * The words are read here, by rules, and not by the model: the answer costs nothing, is the same
 * every time, and the wish that goes on to the model has no word of blur left in it.
 */

import { folderCovers } from './inserts.js';

/** The strongest blur, percent: nothing can be made out. */
export const INSERT_BLUR_MAX = 100;
/** What the switch turns on, and what a wish without a number means. */
export const INSERT_BLUR_DEFAULT = 50;

/** The deviation at 100 %, as a share of the short side of the clip's box. */
const REACH = 0.25;
/** The eye reads blur by ratios: every step of the slider makes it stronger by about as much. */
const CURVE = 3.6;

/** A blur as a document holds it: a whole percent from 1 to 100; undefined is none. */
export function insertBlur(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const percent = Math.min(INSERT_BLUR_MAX, Math.max(0, Math.round(value)));
  return percent > 0 ? percent : undefined;
}

/**
 * The Gaussian's standard deviation as a share of the short side of the clip's box:
 * 25 % about a hundredth, 50 % about 1/28, 75 % about a tenth, 100 % a quarter.
 */
export function insertBlurShare(percent: number | undefined): number {
  const part = (insertBlur(percent) ?? 0) / INSERT_BLUR_MAX;
  return (REACH * Math.expm1(CURVE * part)) / Math.expm1(CURVE);
}

/** The same thing with another blur; without one the field is not there at all. */
export function withBlurOf<T extends { blur?: number }>(item: T, blur: number | undefined): T {
  const next = insertBlur(blur);
  if (item.blur === next) return item;
  const changed = { ...item, blur: next };
  if (next === undefined) delete changed.blur;
  return changed;
}

// ---------------------------------------------------------------- the words of a wish

/** Which inserts, counted in the order they are seen. */
type Part =
  /** One of them: from 1, or from the end when negative. */
  | { kind: 'nth'; n: number }
  | { kind: 'first' | 'last'; count: number }
  | { kind: 'every'; step: number }
  | { kind: 'time'; fromMs: number; toMs: number }
  /** So much of the end of the video. */
  | { kind: 'tail'; ms: number };

export interface BlurRule {
  /** 0 takes the blur off: «першу без блюру». */
  percent: number;
  /** Nothing here is every insert. */
  parts: Part[];
  except: Part[];
  /** The hook is named, or everything is. */
  hook: boolean;
  /** Only the hook is meant. */
  hookOnly: boolean;
  /** What else was said beside it: a folder may be named there. */
  about: string;
  exceptAbout: string;
}

export interface BlurWish {
  /** The wish without its words of blur; the very same text when there were none. */
  rest: string;
  /** In the order they were said: where two speak of one insert, the later is right. */
  rules: BlurRule[];
}

const START = '(?<![\\p{L}\\p{N}])';
const END = '(?![\\p{L}\\p{N}])';
const word = (source: string, flags = 'iu') => new RegExp(`${START}(?:${source})${END}`, flags);

const VERB =
  'розмий(?:те)?|розмити|розмива[йєюм]\\p{L}*|размой(?:те)?|размыть|размыва[йею]\\p{L}*|(?:за|по|роз|раз)?блюр(?:и|ь|ни|ити|ить|нути|нуть|ь?те)|зам[иы]л(?:и|ь|ити|ить|ь?те|юй|юйте)|blur(?=\\s+(?:the|all|every|each|them|it|only|just|first|last|out|everything|inserts?|clips?|videos?|hook)(?!\\p{L}))';
// «Розмитнення» is the customs' word, not this one.
const LOOK =
  '(?:не)?(?:розмит(?!н[еию]|тя)|размыт(?!и[еяю])|(?:за|роз|раз)блюрен|зам[иы]лен)\\p{L}*|(?:un)?blurr(?:ed|y)';
const NOUN = 'блюр(?:а|у|ом|і|е)?|розмитт\\p{L}*|размыти[еяю]м?|blur(?:ring|s)?';
const BLUR = word(`(?:(?<verb>${VERB})|(?<look>${LOOK})|(?<noun>${NOUN}))`);

const NUMBER = '\\d{1,4}(?:[.,]\\d{1,3})?';
const PERCENT = '\\s*(?:%|відсот\\p{L}*|процент\\p{L}*|percent|pct)';
const SECONDS = '\\s*(?:секунд\\p{L}*|сек|с|seconds?|secs?|s)(?![\\p{L}\\p{N}])\\.?';
const ITEM =
  'вставк\\p{L}*|вставок|кліп\\p{L}*|клип\\p{L}*|відео|видео|ролик\\p{L}*|кадр\\p{L}*|фрагмент\\p{L}*|inserts?|clips?|videos?|shots?|b-?rolls?';
const TO =
  'на|до|рівн\\p{L}*|уровн\\p{L}*|сил\\p{L}*|десь|приблизно|примерно|около|at|to|by|of|about|level';
const WITH = 'з|із|зі|с|со|в|у|під|под|with|in';

/** «Сильний блюр»: a strength in words, percent. */
const STRENGTHS: readonly [RegExp, number][] = [
  [word('повн\\p{L}*|полн\\p{L}*|максим\\p{L}*|full(?:y)?|max(?:imum)?|complete(?:ly)?'), 100],
  [word('сильн\\p{L}*|дуже|очень|strong(?:ly)?|heav(?:y|ily)'), 75],
  [word('середн\\p{L}*|средн\\p{L}*|наполовину|medium|half'), 50],
  [
    word(
      'легк\\p{L}*|легеньк\\p{L}*|слаб\\p{L}*|трохи|трошки|ледь|немного|чуть|чуть-чуть|light(?:ly)?|slight(?:ly)?|soft(?:ly)?|a\\s+(?:bit|little)'
    ),
    25
  ]
];
const STRENGTH = STRENGTHS.map(([{ source }]) => source).join('|');

const NTH: readonly [string, number][] = [
  ['перш\\p{L}*|перв\\p{L}*|first|1st', 1],
  ['друг(?:а|у|ій|ої|ий|ого|е|их)|втор\\p{L}*|second|2nd', 2],
  ['трет\\p{L}*|third|3rd', 3],
  ['четверт\\p{L}*|fourth|4th', 4],
  ["п['’ʼ`]?ят(?:а|у|ій|ої|ий)|пят(?:ая|ую|ой|ый)|fifth|5th", 5],
  ['шост\\p{L}*|шест(?:ая|ую|ой)|sixth|6th', 6],
  ['сьом\\p{L}*|седьм(?:ая|ую|ой)|seventh|7th', 7],
  ['восьм(?:а|у|ій|ої|ая|ую|ой)|eighth|8th', 8],
  ["дев['’ʼ`]?ят(?:а|у|ій|ої|ая|ую|ой)|ninth|9th", 9],
  ['десят(?:а|у|ій|ої|ая|ую|ой)|tenth|10th', 10],
  ['передостан\\p{L}*|предпослед\\p{L}*', -2],
  ['останн\\p{L}*|последн\\p{L}*|last|final', -1]
];
const ORDINAL = NTH.map(([source]) => source).join('|');
const COUNTS: readonly [RegExp, number][] = [
  [/^(?:дв[аі]|две|two)$/iu, 2],
  [/^(?:три|three)$/iu, 3],
  [/^(?:чотири|четыре|four)$/iu, 4],
  [/^(?:п['’ʼ`]?ять|five)$/iu, 5],
  [/^(?:шість|шесть|six)$/iu, 6],
  [/^(?:десять|ten)$/iu, 10]
];
const COUNT =
  "\\d{1,3}|дв[аі]|две|two|три|three|чотири|четыре|four|п['’ʼ`]?ять|five|шість|шесть|six|десять|ten";
const countOf = (said: string) =>
  COUNTS.find(([name]) => name.test(said))?.[1] ?? (Number.parseInt(said, 10) || 1);
const nthOf = (said: string) => NTH.find(([source]) => word(source).test(said))?.[1] ?? 1;

const HOOK = 'хук\\p{L}*|гачк?\\p{L}*|hook';
const EVERYTHING = 'усе|всё|все(?!\\s+[\\p{L}\\p{N}])|everything|весь|whole';
const EVERY = 'кожн\\p{L}*|кажд\\p{L}*|every|each';
const ALL = 'всі|усі|всіх|усіх|всім|усім|все|всех|всем|all';
const EXCEPT =
  'крім|окрім|кроме|except(?:\\s+for)?|but(?:\\s+not)?|за\\s+винятком|за\\s+исключением';
/** Words that name no picture: a wish made of them alone asks for nothing. */
const EMPTY = [
  ITEM,
  TO,
  WITH,
  ORDINAL,
  COUNT,
  STRENGTH,
  HOOK,
  EVERYTHING,
  EVERY,
  ALL,
  EXCEPT,
  'секунд\\p{L}*|сек|seconds?|secs?|лише|тільки|только|only|just|the|a|an|to|from|from|по|від|от|після|после|after|until|till',
  'і|й|та|и|and|для|for|on|їх|их|them|it|be|are|is|був|буде|будуть|були|бути|будет|будут|have|has|хай|нехай|пусть|щоб|чтобы|so|that|мають|треба|надо|нужно',
  'папк\\p{L}*|folders?|ефект\\p{L}*|эффект\\p{L}*|effect|filter|фільтр\\p{L}*|фильтр\\p{L}*'
].join('|');
const FILLER =
  'будь\\s+ласка|пожалуйста|please|зроб\\p{L}*|сдела\\p{L}*|додай\\p{L}*|добав\\p{L}*|постав\\p{L}*|увімкн\\p{L}*|включи\\p{L}*|накинь|наклад\\p{L}*|налож\\p{L}*|хай|нехай|буде|make|add|put|apply|set|use|turn\\s+on|also|також|ще|еще|один|одну|a|an|the|ефект\\p{L}*|эффект\\p{L}*|effect';
const NOT =
  "без|не|нема|прибери|убери|зніми|вимкни|выключи|no|not|without|don['’]?t|do\\s+not|never|remove";

const numberOf = (said: string) =>
  Math.min(INSERT_BLUR_MAX, Math.max(0, Math.round(Number(said.replace(',', '.')))));

interface Segment {
  /** Where it starts with the separator before it, and where its own words do. */
  from: number;
  start: number;
  end: number;
}

/**
 * Where one thing that was said ends and the next begins. A decimal comma is no end, nor is what
 * goes before «крім»: that is still about the same thing.
 */
const JOIN = "(?:і|й|та|и|а|але|но|and|but)(?![\\p{L}'’])";
const SEPARATOR = new RegExp(
  `(?:(?:(?<!\\d)[.,]|[.,](?!\\d)|[;!?\\n…]|\\s+[-–—]\\s+)+\\s*(?:${JOIN}(?!\\s+not${END})\\s+)?|(?<!${START}(?:all|every|everything))\\s+${JOIN}(?!\\s+not${END})\\s+)(?!\\s*(?:${EXCEPT.replace('but(?:\\s+not)?', 'but\\s+not')})${END})`,
  'giu'
);

function segmentsOf(text: string): Segment[] {
  const segments: Segment[] = [];
  let from = 0;
  let start = 0;
  for (const match of text.matchAll(SEPARATOR)) {
    segments.push({ from, start, end: match.index });
    from = match.index;
    start = match.index + match[0].length;
  }
  segments.push({ from, start, end: text.length });
  return segments;
}

/** «…, другу і третю на 40%»: goes on counting, or gives the number, of what stands beside it. */
const GOES_ON = new RegExp(
  `^\\s*(?:(?:${ORDINAL}|№?\\s*\\d{1,3}(?!\\s*%))(?:\\s+(?:${ITEM}))?(?:\\s+(?:${TO})\\s+${NUMBER}(?:${PERCENT})?)?|(?:(?:${TO})\\s+)*${NUMBER}${PERCENT}|(?:(?:${TO})\\s+)+${NUMBER})\\s*$`,
  'iu'
);
const COUNTS_ONLY = new RegExp(
  `^\\s*(?:(?:${ORDINAL}|№?\\s*\\d{1,3}(?!\\s*%))(?:\\s+(?:${ITEM}))?|(?:${ITEM})\\s+№?\\s*\\d{1,3})\\s*$`,
  'iu'
);

/** The blur's own number and where it stands in the words; null when none was said. */
function numberIn(said: string, at: { start: number; end: number }) {
  // Right before the word: «50% блюр», «на 50% розмиті». «Адалт 30% з блюром» is a share.
  const before = new RegExp(
    `(?:${START}(?:${TO})\\s+)?${START}(${NUMBER})(?:${PERCENT})?\\s*(?:(?:${STRENGTH})\\s+)?$`,
    'iu'
  ).exec(said.slice(0, at.start));
  const tail = said.slice(at.end);
  const found = (match: RegExpExecArray, group: string, shift: number) => ({
    percent: numberOf(group),
    start: shift + match.index,
    end: shift + match.index + match[0].length
  });
  const exact = new RegExp(
    `(?:${START}(?:${TO})\\s+)*(?<![\\d.,])(${NUMBER})${PERCENT}`,
    'iu'
  ).exec(tail);
  if (exact) return found(exact, exact[1]!, at.end);
  if (before) return found(before, before[1]!, 0);
  const said1 = new RegExp(
    `(?:${START}(?:${TO})\\s+)+(${NUMBER})(?![\\p{L}\\p{N}]|${SECONDS})|^\\s*[:=~-]?\\s*(${NUMBER})(?![\\p{L}\\p{N}]|${SECONDS}|\\s+(?:${ITEM}))`,
    'iu'
  ).exec(tail);
  if (said1) return found(said1, (said1[1] ?? said1[2])!, at.end);
  // «Розмий всі вставки 30»: with all of them named, a number at the end counts none.
  const last = new RegExp(`${START}(?:${ALL})${END}.*?${START}(${NUMBER})\\s*$`, 'iu').exec(tail);
  if (!last) return null;
  const start = at.end + last.index + last[0].lastIndexOf(last[1]!);
  return { percent: numberOf(last[1]!), start, end: start + last[1]!.length };
}

/** Which inserts are named, and the words left once those are taken out. */
function partsOf(said: string): { parts: Part[]; about: string } {
  const parts: Part[] = [];
  let left = said;
  const take = (source: string, read: (match: RegExpExecArray) => Part | null) => {
    const pattern = word(source, 'iu');
    for (let match = pattern.exec(left); match; match = pattern.exec(left)) {
      const part = read(match);
      if (part) parts.push(part);
      left = `${left.slice(0, match.index)} ${left.slice(match.index + match[0].length)}`;
    }
  };
  const ms = (seconds: string | undefined) =>
    Math.round(Number((seconds ?? '0').replace(',', '.')) * 1000);
  const unit = SECONDS.replace(/\\\.\?$/u, '');
  take(`(?:перш\\p{L}*|перв\\p{L}*|first)\\s+(${NUMBER}|${COUNT})${unit}`, match => ({
    kind: 'time',
    fromMs: 0,
    toMs: /\d/u.test(match[1]!) ? ms(match[1]) : countOf(match[1]!) * 1000
  }));
  take(`(?:останн\\p{L}*|последн\\p{L}*|last)\\s+(${NUMBER}|${COUNT})${unit}`, match => ({
    kind: 'tail',
    ms: /\d/u.test(match[1]!) ? ms(match[1]) : countOf(match[1]!) * 1000
  }));
  take(
    `(?:(?:з|із|с|від|от|from)\\s+)?(${NUMBER})(?:${unit})?\\s*(?:-|–|—|до|по|to|till|until)\\s*(${NUMBER})${unit}`,
    match => ({ kind: 'time', fromMs: ms(match[1]), toMs: ms(match[2]) })
  );
  take(`(?:до|until|till|before)\\s+(${NUMBER})${unit}`, match => ({
    kind: 'time',
    fromMs: 0,
    toMs: ms(match[1])
  }));
  take(`(?:після|после|after|з|із|с|від|от|from)\\s+(${NUMBER})${unit}`, match => ({
    kind: 'time',
    fromMs: ms(match[1]),
    toMs: Infinity
  }));
  take(`(?:${EVERY})\\s+(?:(${ORDINAL})|(${COUNT}))`, match => ({
    kind: 'every',
    step: match[1] ? Math.max(1, nthOf(match[1])) : countOf(match[2]!)
  }));
  take(`(?:перш\\p{L}*|перв\\p{L}*|first)\\s+(${COUNT})`, match => ({
    kind: 'first',
    count: countOf(match[1]!)
  }));
  take(`(?:останн\\p{L}*|последн\\p{L}*|last)\\s+(${COUNT})`, match => ({
    kind: 'last',
    count: countOf(match[1]!)
  }));
  take(ORDINAL, match => ({ kind: 'nth', n: nthOf(match[0]) }));
  // What is still a number counts inserts: «вставки 1, 3 і 5», «3-ю».
  take('№?\\s*(\\d{1,3})(?:-\\p{L}{1,3})?', match => {
    const n = Number(match[1]);
    return n > 0 ? { kind: 'nth', n } : null;
  });
  return { parts, about: left };
}

const contentOf = (said: string) =>
  said
    .replace(word(EMPTY, 'giu'), ' ')
    .replace(/[^\p{L}\p{N}+]+/gu, ' ')
    .trim();

/** What a wish says of blur, and the wish without it. */
export function readBlurWish(text: string): BlurWish {
  if (!BLUR.test(text)) return { rest: text, rules: [] };
  const segments = segmentsOf(text);
  const has = (segment: Segment | undefined) =>
    segment !== undefined && BLUR.test(text.slice(segment.start, segment.end));
  const says = (segment: Segment | undefined, what: RegExp) =>
    segment !== undefined && what.test(text.slice(segment.start, segment.end));
  const rules: BlurRule[] = [];
  const cuts: { from: number; to: number }[] = [];

  for (let index = 0; index < segments.length; index += 1) {
    if (!has(segments[index])) continue;
    let first = index;
    while (first > 0 && !has(segments[first - 1]) && says(segments[first - 1], COUNTS_ONLY))
      first -= 1;
    let last = index;
    while (
      last + 1 < segments.length &&
      !has(segments[last + 1]) &&
      says(segments[last + 1], GOES_ON)
    )
      last += 1;
    const { from } = segments[first]!;
    const { start } = segments[first]!;
    const { end } = segments[last]!;
    index = last;
    const said = text.slice(start, end);
    const match = BLUR.exec(said)!;
    const at = { start: match.index, end: match.index + match[0].length };
    const head = said.slice(0, at.start);
    const denied =
      new RegExp(`${START}(?:${NOT})\\s+(?:(?:${FILLER})\\s+)*$`, 'iu').exec(head) ??
      (/^(?:не|un)/iu.test(match[0]) ? /$/u.exec(head) : null);
    const number = denied ? null : numberIn(said, at);
    const strength = STRENGTHS.find(([pattern]) => pattern.test(said))?.[1];
    const percent = denied ? 0 : (number?.percent ?? strength ?? INSERT_BLUR_DEFAULT);

    // Which inserts: everything that was said, without the blur and its number.
    const blank = (from: number, to: number, of: string) =>
      of.slice(0, from) + ' '.repeat(to - from) + of.slice(to);
    let scope = blank(denied ? denied.index : at.start, at.end, said);
    if (number) scope = blank(number.start, number.end, scope);
    // «Адалт 30% з блюром»: how much of the folder is no count of inserts.
    scope = scope.replace(new RegExp(`${NUMBER}${PERCENT}`, 'giu'), ' ');
    const split = new RegExp(`${START}(?:${EXCEPT})${END}`, 'iu').exec(scope);
    const kept = split ? scope.slice(0, split.index) : scope;
    const without = split ? scope.slice(split.index + split[0].length) : '';
    const { parts, about } = partsOf(kept);
    const { parts: except, about: exceptAbout } = partsOf(without);
    const named = word(HOOK).test(kept);
    const content = contentOf(about.replace(word(FILLER, 'giu'), ' '));
    rules.push({
      percent,
      parts,
      except,
      hook: (named || word(EVERYTHING).test(kept)) && !word(HOOK).test(without),
      hookOnly:
        named && !parts.length && !content && !word(`${ITEM}|${ALL}|${EVERYTHING}`).test(kept),
      about: content,
      exceptAbout: contentOf(exceptAbout)
    });

    // What is cut: an order to blur whole, a look of the clips only with its own words.
    const opening = head
      .replace(word(`${FILLER}|${NOT}|${STRENGTH}`, 'giu'), ' ')
      .replace(new RegExp(`${NUMBER}(?:${PERCENT})?`, 'giu'), ' ')
      .trim();
    const order = Boolean(match.groups?.verb) || (Boolean(match.groups?.noun) && !opening);
    let cutFrom = denied ? denied.index : at.start;
    let cutTo = at.end;
    if (number) {
      cutFrom = Math.min(cutFrom, number.start);
      cutTo = Math.max(cutTo, number.end);
    }
    const before = new RegExp(
      `(?:${START}(?:${WITH})\\s+)?(?:${START}(?:${STRENGTH}|${FILLER})\\s+)*$`,
      'iu'
    ).exec(said.slice(0, cutFrom));
    if (before) cutFrom = before.index;
    if (!contentOf(said.slice(cutTo))) cutTo = said.length;
    const left = `${said.slice(0, cutFrom)} ${said.slice(cutTo)}`;
    if (order || !contentOf(left.replace(word(FILLER, 'giu'), ' '))) cuts.push({ from, to: end });
    else cuts.push({ from: start + cutFrom, to: start + cutTo });
  }

  let rest = '';
  let at = 0;
  for (const { from, to } of cuts) {
    rest += text.slice(at, from);
    // Words that stood on both sides of what is gone do not grow together.
    if (/[\p{L}\p{N}]$/u.test(rest) && /^[\p{L}\p{N}]/u.test(text.slice(to))) rest += ' ';
    at = to;
  }
  rest += text.slice(at);
  return {
    rest: rest
      .replace(/[^\S\n]{2,}/gu, ' ')
      .replace(/[^\S\n]+([.,;!?])/gu, '$1')
      .replace(/^(?:[\s.,;:!?…–—-]+|(?:і|й|та|и|а|але|но|and|but)\s+)+/iu, '')
      .replace(/[\s,;:–—-]+$/u, ''),
    rules
  };
}

/** The one thing these words all name; a folder and a wish may say it differently. */
const SAME: readonly RegExp[] = [
  /^(?:адалт\p{L}*|едалт\p{L}*|adult\p{L}*|18\+?|nsfw|xxx|ню|nude\p{L}*|[еэ]роти\p{L}*|erotic\p{L}*|порно\p{L}*|porn\p{L}*)$/iu
];

const wordsOf = (text: string) => text.toLocaleLowerCase('uk').match(/[\p{L}\p{N}+]+/gu) ?? [];

/** «Міста» is «Місто»: the same word but for its ending. */
function sameWord(a: string, b: string): boolean {
  if (a === b || SAME.some(group => group.test(a) && group.test(b))) return true;
  const short = Math.min(a.length, b.length);
  if (short < 4 || Math.abs(a.length - b.length) > 3) return false;
  let same = 0;
  while (same < short && a[same] === b[same]) same += 1;
  return same >= Math.max(3, short - (short > 5 ? 2 : 1));
}

/** A folder the wish may name: by its own name, or by what the person wrote about it. */
export interface BlurFolder {
  name: string;
  description?: string;
}

function foldersIn(said: string, folders: readonly BlurFolder[]): BlurFolder[] {
  const words = wordsOf(said);
  const named = (text: string | undefined) =>
    text !== undefined && wordsOf(text).some(own => words.some(one => sameWord(one, own)));
  const byName = folders.filter(folder => named(folder.name));
  return byName.length ? byName : folders.filter(folder => named(folder.description));
}

interface Seen {
  startMs: number;
  endMs: number;
  folder: string;
}

function inParts(parts: readonly Part[], ordered: readonly Seen[], item: Seen, totalMs: number) {
  const place = ordered.indexOf(item);
  return parts.some(part => {
    switch (part.kind) {
      case 'nth':
        return part.n > 0 ? place === part.n - 1 : place === ordered.length + part.n;
      case 'first':
        return place < part.count;
      case 'last':
        return place >= ordered.length - part.count;
      case 'every':
        return (place + 1) % part.step === 0;
      case 'time':
        return item.startMs < part.toMs && item.endMs > part.fromMs;
      case 'tail':
        return item.endMs > totalMs - part.ms;
    }
  });
}

/**
 * The blur each insert was asked to have. A part that names a folder nobody has is not known to
 * be a part, so the blur goes on all of them: rather one too many hidden than one shown.
 */
export function wishedBlurs(
  placements: readonly Seen[],
  rules: readonly BlurRule[],
  { folders, totalMs }: { folders: readonly BlurFolder[]; totalMs: number }
): (number | undefined)[] {
  const ordered = [...placements].sort((a, b) => a.startMs - b.startMs);
  const blurs = new Map<Seen, number>();
  const within = (named: readonly BlurFolder[]) => (item: Seen) =>
    named.some(folder => folderCovers(folder.name, item.folder));
  for (const rule of rules) {
    if (rule.hookOnly) continue;
    const named = foldersIn(rule.about, folders);
    const inside = named.length ? ordered.filter(within(named)) : ordered;
    const spared = foldersIn(rule.exceptAbout, folders);
    for (const item of inside) {
      if (rule.parts.length && !inParts(rule.parts, inside, item, totalMs)) continue;
      if (rule.except.length && inParts(rule.except, inside, item, totalMs)) continue;
      if (spared.length && within(spared)(item)) continue;
      blurs.set(item, rule.percent);
    }
  }
  return placements.map(item => insertBlur(blurs.get(item)));
}

/** The blur the hook was asked to have; it is not an insert, and is blurred only when meant. */
export function wishedHookBlur(rules: readonly BlurRule[], hookMs: number): number | undefined {
  let blur: number | undefined;
  for (const rule of rules) {
    const timed = rule.parts.some(
      part => part.kind === 'time' && part.fromMs < hookMs && part.toMs > 0
    );
    if (rule.hook || timed) blur = insertBlur(rule.percent);
  }
  return blur;
}
