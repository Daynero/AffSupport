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
const CURVE = 2.8;

/** A blur as a document holds it: a whole percent from 1 to 100; undefined is none. */
export function insertBlur(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const percent = Math.min(INSERT_BLUR_MAX, Math.max(0, Math.round(value)));
  return percent > 0 ? percent : undefined;
}

/**
 * The Gaussian's standard deviation as a share of the short side of the clip's box:
 * 25 % about 1/60, 50 % about 1/20, 75 % about 1/9, 100 % a quarter.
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
  /** From one to another, both of them too; counted as in `nth`. */
  | { kind: 'range'; from: number; to: number }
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
  /** «Решту на 90»: only what no rule before this one spoke of. */
  others: boolean;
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
const NOUN =
  'блюр(?:а|у|ом|і|е)?|розмитт\\p{L}*|розмиванн\\p{L}*|размыти[еяю]м?|размывани\\p{L}*|blur(?:ring|s)?';
// A number may stand right against it: «блюр50%».
const BLUR = new RegExp(
  `(?<!\\p{L})(?:(?<verb>${VERB})|(?<look>${LOOK})|(?<noun>${NOUN}))(?!\\p{L})`,
  'giu'
);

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

/** «Решту», «всі інші»: what was not named yet. */
const OTHERS =
  '(?:(?:усі|всі|усе|все|всё|всех|всім|all|everything|the)\\s+){0,2}(?:інш(?:і|их|им|ими|е)|решт(?:а|у|і|ою)|остальн\\p{L}*|others?|rest|else)';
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
  OTHERS,
  EXCEPT,
  'відсот\\p{L}*|процент\\p{L}*|percent|pct',
  'секунд\\p{L}*|сек|seconds?|secs?|лише|тільки|только|only|just|the|a|an|to|from|from|по|від|от|після|после|after|until|till',
  'і|й|та|и|and|для|for|on|їх|их|them|it|be|are|is|був|буде|будуть|були|бути|будет|будут|have|has|хай|нехай|пусть|щоб|чтобы|so|that|мають|треба|надо|нужно',
  'папк\\p{L}*|folders?|ефект\\p{L}*|эффект\\p{L}*|effect|filter|фільтр\\p{L}*|фильтр\\p{L}*'
].join('|');
const FILLER =
  'будь\\s+ласка|пожалуйста|please|зроб\\p{L}*|сдела\\p{L}*|додай\\p{L}*|добав\\p{L}*|постав\\p{L}*|увімкн\\p{L}*|включи\\p{L}*|накинь|наклад\\p{L}*|налож\\p{L}*|хай|нехай|буде|make|add|put|apply|set|use|turn\\s+on|also|також|ще|еще|один|одну|a|an|the|ефект\\p{L}*|эффект\\p{L}*|effect';
const NOT =
  "без|не|нема|прибери|убери|зніми|сними|вимкни|выключи|уникай|избегай|no|not|without|don['’]?t|do\\s+not|never|remove|avoid";
/** What may stand between «не» and the blur: «не треба робити блюр». */
const STEP = `${FILLER}|треба|потрібн\\p{L}*|надо|нужн\\p{L}*|роби(?:ти|ть|те)?|дела(?:й|йте|ть)|додава\\p{L}*|добавля\\p{L}*|наклада\\p{L}*|став(?:ити|те|ь|ьте|ить)|використ\\p{L}*|использ\\p{L}*|хочу|need|want|any|of`;
/** «Блюр не потрібен», «blur off». */
const NOT_AFTER = new RegExp(
  `^\\s*(?:(?:is|are|тут|там|взагалі|вообще)\\s+)*(?:не\\s+(?:потріб\\p{L}*|треба|нуж\\p{L}*|надо|хочу)|not\\s+(?:needed|required|wanted)|вимкн\\p{L}*|выключ\\p{L}*|прибери|убери|зніми|сними|off)${END}`,
  'iu'
);
/** «Без розмитих кадрів», «не використовуй розмиті»: which clips to take, not what to do to them. */
const TAKES_NONE = new RegExp(
  `${START}(?:(?:без|without|no|avoid|уникай|избегай)|(?:${NOT})\\s+(?:${STEP}))\\s+(?:(?:${STEP})\\s+)*$`,
  'iu'
);
/** «З розмитим фоном»: what is seen in the clip, and no order to blur it. */
const SCENERY =
  'фон|фону|фоном|фоні|фоне|тло|тла|тлом|тлі|задн\\p{L}*\\s+(?:план|фон)\\p{L}*|світло|світлом|вогні|вогнями|вогники|огни|огнями|краї|краями|края|background|backdrop|bokeh|lights|edges';
const OF_SCENERY = new RegExp(
  `^\\s+(?:(?!(?:${ITEM})${END})\\p{L}+\\s+)?(?:${SCENERY})${END}`,
  'iu'
);
const SCENERY_BEFORE = new RegExp(`${START}(?:background|backdrop)\\s+$`, 'iu');

/** «1-3», «з 1 по 3», «від другої до п'ятої». */
const FROM = 'з|із|зі|с|від|от|from|між|между|between';
const RANGE = `(?:(?:${FROM})\\s+(?:the\\s+)?)?(?:№?\\s*(\\d{1,3})\\s*(?:[-–—]|(?<!\\d)(?:до|по|to|through|till|until)(?!\\p{L}))\\s*№?\\s*(\\d{1,3})(?![.,]?\\d|${PERCENT}|${SECONDS})|(${ORDINAL})\\s+(?:до|по|to|through|till|until)\\s+(?:the\\s+)?(${ORDINAL}))`;

const TENS: readonly [string, number][] = [
  ['двадцят[ьи]|двадцат[ьи]|twenty', 20],
  ['тридцят[ьи]|тридцат[ьи]|thirty', 30],
  ['сорока?|forty', 40],
  ["п['’ʼ`]?ятдесят|пятьдесят|fifty", 50],
  ['шістдесят|шестьдесят|sixty', 60],
  ['сімдесят|семьдесят|seventy', 70],
  ['вісімдесят|восемьдесят|eighty', 80],
  ["дев['’ʼ`]?яносто|девяносто|ninety", 90],
  ['сто|hundred', 100]
];

/**
 * The same text for the rules to read, every word in its own place: «18+» is a name and no
 * number, a percent in words is a number, and of «50-60%» the stronger is meant.
 */
function readable(text: string): string {
  const stronger = (whole: string, a: string, b: string, rest = '') =>
    Number(a) < Number(b) ? `${b}${rest}`.padEnd(whole.length) : whole;
  let read = text
    .replace(/(?<![\d.,])18\+/gu, 'xxx')
    .replace(
      /(?<![\d.,])(\d{1,3})(%?)(\s+)([-–—])(\s+)(?=(\d{1,3})(?![\d]))/gu,
      (whole, a: string, sign: string, before: string, dash: string, after: string, b: string) =>
        Number(a) < Number(b) ? `${a}${sign}${dash}${before}${after}` : whole
    )
    .replace(
      /((?:between|між|между)\s+\d{1,3}%?)(\s+(?:and|і|й|та|и)\s+)(?=\d)/giu,
      (_, a: string, and: string) => `${a}${'-'.padEnd(and.length)}`
    );
  for (const [name, value] of TENS)
    read = read.replace(
      new RegExp(
        `${START}(?:${name})(?=${PERCENT})|(?<=${START}(?:${TO})\\s+)(?:${name})${END}(?!${SECONDS}|\\s+\\p{L})`,
        'giu'
      ),
      said => String(value).padEnd(said.length)
    );
  const span = `(?:${START}(?:${FROM})\\s+)?(?<![\\p{L}\\d.,])(\\d{1,3})(?:\\s*%)?\\s*(?:[-–—]|(?:до|по|to)(?!\\p{L}))\\s*(\\d{1,3})`;
  return read
    .replace(new RegExp(`${span}(${PERCENT})`, 'giu'), stronger)
    .replace(
      new RegExp(
        `(?<!${START}(?:${ITEM})\\s+)${span}(?![.,]?\\d|${SECONDS}|\\s+(?:${ITEM})${END})`,
        'giu'
      ),
      (whole, a: string, b: string) => (Number(a) < 10 ? whole : stronger(whole, a, b))
    );
}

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
  `^\\s*(?:(?:${ORDINAL}|${OTHERS}|${RANGE}|№?\\s*\\d{1,3}(?!\\s*%))(?:\\s+(?:${ITEM}))?(?:\\s+(?:${TO})\\s+${NUMBER}(?:${PERCENT})?)?|(?:(?:${TO})\\s+)*${NUMBER}${PERCENT}|(?:(?:${TO})\\s+)+${NUMBER})\\s*$`,
  'iu'
);
const COUNTS_ONLY = new RegExp(
  `^\\s*(?:(?:${ORDINAL}|${RANGE}|№?\\s*\\d{1,3}(?!\\s*%))(?:\\s+(?:${ITEM}))?|(?:${ITEM})\\s+№?\\s*\\d{1,3})\\s*$`,
  'iu'
);

/** «… на 60» at the end of what goes on: a number of its own. */
const OWN_NUMBER = new RegExp(
  `(?:(?:${START}(?:${TO})\\s+)+(${NUMBER})(?:${PERCENT})?|(?<![\\d.,])(${NUMBER})${PERCENT})\\s*$`,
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
    end:
      shift +
      match.index +
      match[0].length +
      /^\s*/u.exec(said.slice(shift + match.index + match[0].length))![0].length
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
  // «Blur 1, 2 and 3»: a small number alone counts inserts.
  if (said1 && (said1[1] || /[:=~]/u.test(said1[0]) || Number.parseInt(said1[2]!, 10) >= 10))
    return found(said1, (said1[1] ?? said1[2])!, at.end);
  // «Розмий всі вставки 30»: with all of them named, a number at the end counts none.
  const last = new RegExp(`${START}(?:${ALL})${END}.*?${START}(${NUMBER})\\s*$`, 'iu').exec(tail);
  if (!last) {
    // «Розмий адалт 80»: nobody counts so many inserts of one folder.
    const named = new RegExp(
      `(?<=${START}(?!(?:${ITEM}|${ORDINAL}|${COUNT}|${WITH}|${FROM}|${EXCEPT})${END})\\p{L}[\\p{L}'’]*\\s+)(\\d{2,3})\\s*$`,
      'iu'
    ).exec(tail);
    return named && Number(named[1]) >= 10 ? found(named, named[1]!, at.end) : null;
  }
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
  take(RANGE, match => {
    const [from, to] = match[1]
      ? [Number(match[1]), Number(match[2])]
      : [nthOf(match[3]!), nthOf(match[4]!)];
    return { kind: 'range', from, to };
  });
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
  // «2 вставки з блюром» are two of them; «5 адалт вставок» are all the folder has.
  let counted: Part | null = null;
  left = left.replace(
    word(
      `(?<!(?:${ITEM}|№)\\s*)(${COUNT})\\s+((?:(?!(?:${WITH}|${TO}|${FROM}|${ITEM})${END})\\p{L}+\\s+){0,2})(${ITEM})`,
      'giu'
    ),
    (whole, count: string, between: string, item: string) => {
      if (/^(?:вставк[ау]|вставці|вставке|кліп|клип|insert|clip)$/iu.test(item)) return whole;
      counted = { kind: 'first', count: countOf(count) };
      return ` ${between} ${item}`;
    }
  );
  if (counted && !contentOf(left.replace(word(FILLER, 'giu'), ' '))) parts.push(counted);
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

/** The first word of blur that is an order, and not of what the clip itself shows. */
function blurIn(said: string): RegExpExecArray | null {
  for (const match of said.matchAll(BLUR)) {
    const head = said.slice(0, match.index);
    const tail = said.slice(match.index + match[0].length);
    if (match.groups?.look && (OF_SCENERY.test(tail) || TAKES_NONE.test(head))) continue;
    if (match.groups?.noun && (OF_SCENERY.test(tail) || SCENERY_BEFORE.test(head))) continue;
    return match;
  }
  return null;
}

/** What `scope`, the words without the blur and its number, says of where it goes. */
function ruleOf(scope: string, percent: number): BlurRule {
  // «Адалт 30% з блюром»: how much of the folder is no count of inserts.
  const plain = scope.replace(new RegExp(`${NUMBER}${PERCENT}`, 'giu'), ' ');
  const split = word(EXCEPT).exec(plain);
  const kept = split ? plain.slice(0, split.index) : plain;
  const without = split ? plain.slice(split.index + split[0].length) : '';
  const others = word(OTHERS).test(kept);
  const { parts, about } = partsOf(kept);
  const { parts: except, about: exceptAbout } = partsOf(without);
  const named = word(HOOK).test(kept);
  const everything = !others && word(EVERYTHING).test(kept);
  const content = contentOf(about.replace(word(FILLER, 'giu'), ' '));
  return {
    percent,
    parts,
    except,
    others,
    hook: (named || everything) && !word(HOOK).test(without),
    hookOnly:
      named &&
      !parts.length &&
      !content &&
      !others &&
      !word(`${ITEM}|${ALL}|${EVERYTHING}`).test(kept),
    about: content,
    exceptAbout: contentOf(exceptAbout)
  };
}

const blank = (of: string, from: number, to: number) =>
  of.slice(0, from) + ' '.repeat(to - from) + of.slice(to);

/** What a wish says of blur, and the wish without it. */
export function readBlurWish(text: string): BlurWish {
  if (text.search(BLUR) < 0) return { rest: text, rules: [] };
  const read = readable(text);
  const segments = segmentsOf(read).map(segment => {
    const said = read.slice(segment.start, segment.end);
    return { ...segment, said, blurs: blurIn(said) !== null };
  });
  if (!segments.some(segment => segment.blurs)) return { rest: text, rules: [] };
  const rules: BlurRule[] = [];
  const cuts: { from: number; to: number }[] = [];

  for (let index = 0; index < segments.length; index += 1) {
    if (!segments[index]!.blurs) continue;
    const goesOn = (at: number, how: RegExp) =>
      segments[at] !== undefined && !segments[at].blurs && how.test(segments[at].said);
    let first = index;
    while (goesOn(first - 1, COUNTS_ONLY)) first -= 1;
    let last = index;
    while (goesOn(last + 1, GOES_ON)) last += 1;
    const { from, start } = segments[first]!;
    const { end } = segments[last]!;

    const wordsAt = (to: number) => {
      const said = read.slice(start, segments[to]!.end);
      const match = blurIn(said)!;
      return { said, match, at: { start: match.index, end: match.index + match[0].length } };
    };
    // A range counts inserts: neither of its numbers is how strong the blur is.
    const strengthIn = ({ said, at }: ReturnType<typeof wordsAt>) =>
      numberIn(
        said.replace(word(RANGE, 'giu'), range => ' '.repeat(range.length)),
        at
      );
    const strongIn = (said: string) => STRENGTHS.find(([pattern]) => pattern.test(said))?.[1];

    // «Першу на 20, другу і третю на 60»: once the blur has its number, the next one closes a
    // rule of its own; counts with no number after them go with what was said before.
    const own: { first: number; last: number }[] = [];
    let upTo = index;
    let known =
      strengthIn(wordsAt(index)) !== null || strongIn(segments[index]!.said) !== undefined;
    let open = index + 1;
    for (let next = index + 1; next <= last; next += 1) {
      const numbered = OWN_NUMBER.test(segments[next]!.said);
      if (!known) {
        upTo = next;
        known = numbered;
      } else if (numbered) own.push({ first: open, last: next });
      else continue;
      open = next + 1;
    }
    if (open <= last) {
      if (own.length) own.at(-1)!.last = last;
      else upTo = last;
    }
    index = last;

    const words = wordsAt(upTo);
    const { match, at } = words;
    const head = words.said.slice(0, at.start);
    const after = match.groups?.verb ? null : NOT_AFTER.exec(words.said.slice(at.end));
    if (after) at.end += after[0].length;
    const denied =
      new RegExp(`${START}(?:${NOT})\\s+(?:(?:${STEP})\\s+)*$`, 'iu').exec(head) ??
      (after || /^(?:не|un)/iu.test(match[0]) ? /$/u.exec(head) : null);
    const number = denied ? null : strengthIn(words);
    const percent = denied ? 0 : (number?.percent ?? strongIn(words.said) ?? INSERT_BLUR_DEFAULT);

    // Which inserts: everything that was said, without the blur and its number.
    let scope = blank(words.said, denied ? denied.index : at.start, at.end);
    if (number) scope = blank(scope, number.start, number.end);
    rules.push(ruleOf(scope, percent));
    for (const clause of own) {
      const said = read.slice(segments[clause.first]!.start, segments[clause.last]!.end);
      const parted = segments
        .slice(clause.first, clause.last + 1)
        .map(segment => ({ said: segment.said, number: OWN_NUMBER.exec(segment.said) }));
      const strong = parted.find(part => part.number)?.number;
      const where = parted.map(part => part.said.replace(OWN_NUMBER, ' ')).join(', ');
      rules.push(ruleOf(strong ? where : said, numberOf((strong?.[1] ?? strong?.[2] ?? '50')!)));
    }

    // What is cut: an order to blur whole, a look of the clips only with its own words.
    const said = read.slice(start, end);
    const opening = head
      .replace(word(`${STEP}|${NOT}|${STRENGTH}`, 'giu'), ' ')
      .replace(new RegExp(`${NUMBER}(?:${PERCENT})?`, 'giu'), ' ')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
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
      .replace(/\(\s*\)?(?=\s*(?:$|[.,;!?\n]))/gu, '')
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
      case 'range': {
        const [from, to] = [part.from, part.to]
          .map(n => (n > 0 ? n - 1 : ordered.length + n))
          .sort((a, b) => a - b);
        return place >= from! && place <= to!;
      }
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
      if (rule.others && blurs.has(item)) continue;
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
