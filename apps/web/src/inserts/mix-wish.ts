/**
 * How much of which folder a wish asks for: «50 % міста», «половина — природа», «more of the city».
 *
 * Read by rules, as the words of blur are (`blur-wish.ts`): it costs nothing, works also where no
 * AI is asked, and follows the words as they are typed. Unlike a blur, a share is only taken when
 * the whole phrase is understood. One word that is not («на початку», «коли каже про гроші») may
 * change what the number means, so the phrase then goes to the AI as it was written.
 */

import type { InsertShare } from '@video-compressor/shared';
import {
  ADULT,
  readBlurWish,
  sameWord,
  textWithout,
  wordsOf,
  type BlurFolder,
  type BlurRule
} from './blur-wish';
import { activeGroups, distinctFolderNames, groupName, type InsertsSetup } from './job';

export interface MixWish {
  /** The wish without the shares that were read; the very same text when there were none. */
  rest: string;
  shares: InsertShare[];
}

const words = (list: string) => new RegExp(`^(?:${list.replaceAll('*', "[\\p{L}'’ʼ]*")})$`, 'iu');

const PERCENT = words('відсот*|процент*|percent');
/** Parts said in a word, before «дві» or «три» of them. */
const PARTS: readonly (readonly [RegExp, number])[] = [
  [words('половин*|half|halves'), 1 / 2],
  [words('третин*|трет[ьи]|третью|thirds?'), 1 / 3],
  [words('чверт*|четвер[тщ][ьиі]ю?|quarters?'), 1 / 4]
];
const TWO = words('дві|две|two');
const THREE = words('три|three');
const MORE = words(
  '(?:по)?більше|(?:по)?частіше|(?:по)?больше|(?:по)?чаще|багато|много|часто|збільш*|увелич*|more|many|lots?|often|increase'
);
const OTHERS = words('решт*|інш[іаеу]*|остальн*|други[ех]|rest|others?|remaining');
/** «Лише місто», with nothing else said of it. */
const ONLY = words('тільки|лише|только|лишь|only|just');
const EACH = words('по|кожн*|кажд*|each');
/** «Решта за контекстом»: what the others are without being asked. */
const BY_WORDS = words(
  'контекст*|зміст*|смысл*|тем(?:ою|і|е|ам|ами)|слов(?:а|ам|ами|ах)|context|words'
);
/** Words that change nothing in how much of a folder there is. */
const PLAIN = words(
  [
    'з|із|зі|с|со|від|от|на|в|у|під|под|до|за|для|це|має|мають|бути|быть|було|будет|буде|будуть|хай|нехай|пусть',
    'приблизно|десь|близько|около|примерно|разів|раз|дуже|очень|будь|ласка|пожалуйста|треба|потрібн*|нужн*|надо|хочу|щоб|чтобы|чтоб',
    'всього|усього|всіх|усіх|всех|вся|вс[іеё]|усі|відео|видео|ролик*|встав[коц]*|кліп*|клип*|кадр*|футаж*|теки|тека|теку|папк*|кільк*ість|кількості|количеств*',
    '(?:з|по)?роб*|сдела*|дела*|став*|постав*|дода*|добав*|використ*|использ*|да[йю]*|показ*|покаж*|візьм*|возьм*|бер[иі]*',
    'the|an?|of|in|on|for|to|with|by|be|is|are|should|please|about|around|roughly|all|total|make|put|add|use|show|want|i|me|want',
    'inserts?|clips?|videos?|shots?|footage|b-?roll|folders?|from|time|amount'
  ].join('|')
);
/** What says of what words, or but for what: it belongs to the number beside it. */
const IF = words(
  'коли|когда|when|while|якщо|если|if|де|где|where|доки|пока|поки|крім|кроме|except|but'
);
/** What says where in the video: a number there is not of the whole of it. */
const WHEN = words(
  'після|после|after|перед|before|until|till|поч[ао]т*|начал*|спочатк*|сначал*|кінц*|кінець|конц*|конец|наприкінц*|start|beginning|end|ending|перш*|перв*|first|останн*|последн*|last|потім|потом|then|секунд*|сек|seconds?|хвилин*|минут*|minutes?|середин*|middle'
);

type Kind =
  | 'number'
  | 'percent'
  | 'part'
  | 'more'
  | 'others'
  | 'only'
  | 'each'
  | 'said'
  | 'if'
  | 'when'
  | 'folder'
  | 'unknown';

interface Token {
  kind: Kind;
  word: string;
  from: number;
  to: number;
  n: number;
  folders: readonly string[];
}

/** One thing said, up to a comma, an «і» or the end of the sentence. */
interface Piece {
  /** What stands before it. */
  mark: '.' | ',' | 'and';
  from: number;
  to: number;
  tokens: Token[];
}

const TOKEN =
  /18\+|\d+(?:[.,]\d+)?(?!\p{L})|[\p{L}\d'’ʼ]+(?:-\p{L}+)*\+?|%|[-–—:]|[.,;!?…\n+/&]|\S/giu;
const AND = words('і|й|та|и|and|плюс|plus');
const BUT = words('а|але|но|зате|while');

/** «Їжі» is «Їжа»: words too short for `sameWord`, but for a vowel at the end. */
const stem = (word: string) => word.replace(/(?:[оеє][юймі]|[аеєиіїоуюяьйы])$/u, '');
const alike = (a: string, b: string) =>
  sameWord(a, b) || (Math.min(a.length, b.length) > 2 && stem(a).length > 1 && stem(a) === stem(b));

/** The folders this word names: by their names, else by what the person wrote about them. */
function foldersNamed(word: string, folders: readonly BlurFolder[]): string[] {
  const said = wordsOf(word);
  if (!said.length) return [];
  const all = (text: (folder: BlurFolder) => string | undefined, same: typeof alike) =>
    folders
      .filter(folder => {
        const own = wordsOf(text(folder) ?? '');
        return said.every(one => own.some(other => same(one, other)));
      })
      .map(folder => folder.name);
  const named = all(folder => folder.name, alike);
  if (named.length) return named;
  // A note is a whole sentence: a word of it that is only a little alike names nothing.
  return all(
    folder => folder.description,
    (a, b) =>
      stem(a) === stem(b) ||
      (ADULT.test(a) && ADULT.test(b)) ||
      (Math.min(a.length, b.length) > 4 && sameWord(a, b))
  );
}

function kindOf(word: string): Kind | null {
  if (word === '%' || PERCENT.test(word)) return 'percent';
  if (IF.test(word)) return 'if';
  if (WHEN.test(word)) return 'when';
  if (MORE.test(word)) return 'more';
  if (OTHERS.test(word)) return 'others';
  if (ONLY.test(word)) return 'only';
  if (EACH.test(word)) return 'each';
  if (BY_WORDS.test(word)) return 'said';
  return null;
}

function piecesOf(text: string, folders: readonly BlurFolder[]): Piece[] {
  const pieces: Piece[] = [];
  let mark: Piece['mark'] = '.';
  let from = 0;
  let tokens: Token[] = [];
  const close = (next: Piece['mark'], at: number) => {
    if (tokens.length) {
      pieces.push({ mark, from, to: at, tokens });
      from = at;
      mark = next;
    } else {
      // «…, будь ласка» goes with what it was said of.
      const last = pieces.at(-1);
      if (last) {
        last.to = at;
        from = at;
      }
      if (next === '.' || (next === ',' && mark === 'and')) mark = next;
    }
    tokens = [];
  };
  for (const { 0: word, index: at } of text.matchAll(TOKEN)) {
    const to = at + word.length;
    const token = (kind: Kind, n = 0, named: readonly string[] = []) =>
      tokens.push({ kind, word, from: at, to, n, folders: named });
    if (/^[.!?…\n;]$/u.test(word)) close('.', at);
    else if (word === ',' || BUT.test(word)) close(',', at);
    else if (/^[+&/]$/u.test(word) || AND.test(word)) close('and', at);
    else if (/^[-–—:]$/u.test(word)) continue;
    else if (/^\d+(?:[.,]\d+)?$/u.test(word))
      token('number', Number.parseFloat(word.replace(',', '.')));
    else {
      const part = PARTS.find(([said]) => said.test(word));
      const kind = kindOf(word);
      if (part) token('part', part[1]);
      else if (TWO.test(word) || THREE.test(word)) token('number', TWO.test(word) ? 2 : 3);
      else if (kind) token(kind);
      else if (!PLAIN.test(word)) {
        const named = foldersNamed(word, folders);
        token(named.length ? 'folder' : 'unknown', 0, named);
      }
    }
  }
  close('.', text.length);
  return pieces;
}

/** What one piece says of how much; `undefined` when it says something else as well. */
interface Amount {
  /** A share, `null` for «more», absent when the piece says none. */
  share?: number | null;
  /** The number stands before the folder: «50 % міста», and not «місто 50 %». */
  first: boolean;
  folders: string[];
  others: boolean;
  each: boolean;
}

function amountOf({ tokens }: Piece, all: number): Amount | undefined {
  const kinds = new Set(tokens.map(token => token.kind));
  if (kinds.has('if') || kinds.has('when') || kinds.has('unknown')) return undefined;
  const others = kinds.has('others');
  // «Решта за контекстом» is how it is anyway; the words are nothing a share is of.
  if (kinds.has('said') && !(others && !kinds.has('folder') && !kinds.has('number')))
    return undefined;

  const shares: { n: number; at: number }[] = [];
  for (let at = 0; at < tokens.length; at += 1) {
    const { kind, n } = tokens[at]!;
    const next = tokens[at + 1];
    if (kind === 'part') shares.push({ n, at });
    else if (kind === 'percent') return undefined;
    else if (kind === 'number') {
      if (next?.kind === 'percent') shares.push({ n: n / 100, at });
      // «40–50 %»: about that much.
      else if (next?.kind === 'number' && tokens[at + 2]?.kind === 'percent' && n < next.n) {
        shares.push({ n: (n + next.n) / 200, at });
        at += 1;
      } else if (next?.kind === 'part' && n * next.n < 1) {
        shares.push({ n: n * next.n, at });
      } else if (n > 0 && n < 1) {
        shares.push({ n, at });
        continue;
      } else return undefined;
      at += 1;
    }
  }
  const more = kinds.has('more');
  if (shares.length > 1 || (shares.length && more) || (others && (shares.length || more)))
    return undefined;

  // Two words name one folder, «нічне місто»; two folders are two pieces.
  const named = tokens.filter(token => token.kind === 'folder');
  const folders = named.length
    ? named[0]!.folders.filter(name => named.every(token => token.folders.includes(name)))
    : [];
  if (named.length && (!folders.length || (all > 1 && folders.length === all))) return undefined;

  const only = kinds.has('only') && folders.length > 0 && !shares.length && !more && !others;
  const share = shares.length ? Math.min(1, shares[0]!.n) : more ? null : only ? 1 : undefined;
  const at = shares[0]?.at ?? tokens.findIndex(({ kind }) => kind === 'more' || kind === 'only');
  return {
    ...(share === undefined ? {} : { share }),
    first: at >= 0 && at < tokens.findIndex(({ kind }) => kind === 'folder'),
    folders,
    others,
    each: kinds.has('each')
  };
}

/** The shares a wish without its words of blur asks for, by the folders the montage reads. */
export function readMixWish(text: string, folders: readonly BlurFolder[]): MixWish {
  if (!text.trim() || !folders.length) return { rest: text, shares: [] };
  const pieces = piecesOf(text, folders);
  const amounts = pieces.map(piece => amountOf(piece, folders.length));

  /** The pieces that are one thing said: joined by «і», or a folder that has no number yet. */
  const groups: number[][] = [];
  pieces.forEach(({ mark }, at) => {
    const amount = amounts[at];
    const before = amounts[at - 1];
    const bare = (one: Amount | undefined) =>
      one !== undefined && one.share === undefined && !one.others;
    const alone = pieces[at]!.tokens.every(({ kind }) => kind === 'number' || kind === 'percent');
    const joins =
      at > 0 &&
      (mark === 'and' ||
        // «Місто, природа і гори — 50 %», «більше міста, природи», «місто, 50 %».
        (mark === ',' &&
          ((bare(amount) && amount!.folders.length > 0 && before?.share === null) || alone)));
    if (joins) groups.at(-1)!.push(at);
    else groups.push([at]);
  });

  interface Read {
    group: number;
    shares: (InsertShare & { words: number })[];
    others: string[] | null;
  }
  const read: Read[] = [];
  const lost = new Set<number>();
  groups.forEach((group, index) => {
    const inside = group.map(at => ({ amount: amounts[at], piece: pieces[at]! }));
    const wordsIn = (at: number) =>
      inside[at]!.piece.tokens.filter(({ kind }) => kind === 'folder').length;
    const found: Read = { group: index, shares: [], others: null };
    let good = inside.every(({ amount }) => amount !== undefined);
    /** Folders that wait for a number, and the last share that may take one more. */
    let waiting: { folders: string[]; words: number }[] = [];
    let open: { share: number | null; each: boolean } | null = null;
    if (good)
      inside.forEach(({ amount }, at) => {
        const { share, folders: named, others, each, first } = amount!;
        const count = wordsIn(at);
        if (others) {
          if (inside.length > 1 && !named.length) good = false;
          found.others = [...(found.others ?? []), ...named];
          open = null;
          return;
        }
        if (share === undefined) {
          if (!named.length) good = false;
          else if (found.others?.length) found.others.push(...named);
          else if (open) {
            if (open.each) found.shares.push({ folders: named, share: open.share, words: count });
            else {
              const last = found.shares.at(-1)!;
              last.folders = [...new Set([...last.folders, ...named])];
            }
          } else waiting.push({ folders: named, words: count });
          return;
        }
        // «Місто і природа по 50 %», «місто і природа — 50 %».
        const all = [
          ...(first ? [] : waiting),
          ...(named.length ? [{ folders: named, words: count }] : [])
        ];
        if (first && waiting.length) good = false;
        const bareNumber = !named.length && !waiting.length ? found.shares.at(-1) : undefined;
        waiting = [];
        if (bareNumber && bareNumber.share === null) bareNumber.share = share;
        else if (!all.length) good = false;
        else if (each) found.shares.push(...all.map(one => ({ ...one, share })));
        else
          found.shares.push({
            folders: [...new Set(all.flatMap(one => one.folders))],
            share,
            words: Math.min(...all.map(one => one.words))
          });
        open = first || share === null ? { share, each } : null;
      });
    if (waiting.length || (!found.shares.length && !found.others)) good = false;
    if (good) read.push(found);
    else lost.add(index);
  });

  // «50 % міста, коли каже про гроші»: a number by a comma from its «when» is not of the whole.
  const holds = (index: number) => {
    const group = groups[index];
    if (!group || !lost.has(index)) return false;
    const tokens = group.flatMap(at => pieces[at]!.tokens);
    const early = (some: Kind) => tokens.slice(0, 2).some(({ kind }) => kind === some);
    if (early('if')) return true;
    return (early('when') || early('only')) && !tokens.some(({ kind }) => kind === 'folder');
  };
  const comma = (index: number) => pieces[groups[index]?.[0] ?? -1]?.mark === ',';
  let taken = read.filter(
    ({ group }) => !(comma(group + 1) && holds(group + 1)) && !(comma(group) && holds(group - 1))
  );

  // «Решта природа» is what the numbers leave, when all of them are known.
  const numbers = pieces.some(
    ({ tokens }, at) =>
      tokens.some(({ kind }) => kind === 'percent' || kind === 'part') &&
      !taken.some(({ group }) => groups[group]!.includes(at))
  );
  const said = taken.flatMap(({ shares }) => shares);
  const sum = said.reduce((all, { share }) => all + (share ?? 0), 0);
  taken = taken.filter(({ others }) => !others || (!numbers && (sum > 0 || !others.length)));
  const left = Math.max(0, 1 - sum);
  const shares = taken.flatMap(({ shares: own, others }) => [
    ...own,
    ...(others?.length ? [{ folders: [...new Set(others)], share: left, words: 1 }] : [])
  ]);
  if (!taken.length) return { rest: text, shares: [] };

  const cuts = taken.flatMap(({ group }) =>
    groups[group]!.map(at => ({ from: pieces[at]!.from, to: pieces[at]!.to }))
  );
  return { rest: textWithout(text, cuts), shares: apart(shares) };
}

/**
 * Every folder in one share: in the one that names it more closely («нічне місто» beside
 * «місто»), else in the one said last.
 */
function apart(shares: readonly (InsertShare & { words: number })[]): InsertShare[] {
  const owner = new Map<string, number>();
  shares.forEach(({ folders, words: count }, at) => {
    for (const name of folders) {
      const held = owner.get(name);
      if (held === undefined || count >= shares[held]!.words) owner.set(name, at);
    }
  });
  return shares.flatMap(({ folders, share }, at) => {
    const own = folders.filter(name => owner.get(name) === at);
    return own.length ? [{ folders: own, share }] : [];
  });
}

// ---------------------------------------------------------------- the whole wish

/** The folders a wish may name: those that are read, with what the person wrote of them. */
export function wishFolders({ folders }: Pick<InsertsSetup, 'folders'>): BlurFolder[] {
  const groups = activeGroups(folders);
  const names = distinctFolderNames(groups.map(group => groupName(group.path)));
  return groups.map(({ description }, at) => ({
    name: names[at]!,
    description: description.trim()
  }));
}

export interface Wish extends MixWish {
  /** The words of blur. */
  rules: BlurRule[];
  /** What nothing here has carried out: `rest` without a folder only its blur was said of. */
  undone: string;
}

/**
 * All a wish says: the blur and the shares, carried out here for nothing, and in `rest` what only
 * the AI can follow.
 */
export function readWish(wish: string, folders: readonly BlurFolder[]): Wish {
  const { rules, rest } = readBlurWish(wish.trim());
  const mix = readMixWish(rest, folders);
  const left = mix.rest.trim();
  const blurred = rules.flatMap(rule => rule.words.flatMap(wordsOf));
  const settled = piecesOf(left, folders).every(({ tokens }) =>
    tokens.every(
      ({ kind, word }) => kind === 'folder' && wordsOf(word).every(one => blurred.includes(one))
    )
  );
  return { rules, rest: left, shares: mix.shares, undone: settled ? '' : left };
}
