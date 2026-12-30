/**
 * What the words of a wish ask for: which inserts to blur, and how much.
 *
 * Read by rules and not by the model: the answer costs nothing, is the same every time, and the
 * wish that goes on to the model has no word of blur left in it.
 *
 * One rule stands over the rest: in doubt the clip is hidden. A blur is taken off only by plain
 * words about an insert or a folder that was recognised; whatever is named beside a blur and is
 * not known hides everything. So the reading stays small on purpose: a phrase it does not follow
 * blurs too much, which is seen at once, and never too little.
 *
 * Every word becomes one letter (`WORDS`), numbers become the inserts or the strength they stand
 * for, and the phrases are then looked for in the string of letters.
 */

import {
  folderCovers,
  INSERT_BLUR_DEFAULT,
  INSERT_BLUR_MAX,
  insertBlur
} from '@video-compressor/shared';

interface Seen {
  startMs: number;
  endMs: number;
  folder: string;
}
/**
 * Which of the inserts, in the order they are seen: from the `a`-th to the `b`-th, every `a`-th,
 * or those on the screen from `a` to `b` milliseconds. What is negative is counted from the end.
 */
interface Part {
  by: 'place' | 'step' | 'time';
  a: number;
  b: number;
}

export interface BlurRule {
  /** 0 takes the blur off. */
  percent: number;
  /** Words that may name folders. */
  words: string[];
  parts: Part[];
  /** The hook is named, or everything is. */
  hook: boolean;
  /** Only the hook is meant. */
  hookOnly: boolean;
  /** «Решту»: only what no rule before this one spoke of. */
  others: boolean;
  /** Said in passing, after a comma: names nobody knows are then not about blur. */
  loose: boolean;
}

export interface BlurWish {
  /** The wish without its words of blur; the very same text when there were none. */
  rest: string;
  /** In the order they were said. */
  rules: BlurRule[];
}

/** A letter (with the number it stands for) and its words; `*` is any ending. */
const WORDS = (
  [
    [
      'B',
      'розмий*|розмити|розмива[йєюмт]*|размо[йюе]*|размыть|размыва[йеюмт]*|блюр(?:и|ь|ю|им|имо|ять|ят|ни|ити|ить|нути|нуть)(?:те)?|(?:за|по|роз|раз)блюр(?!ен)*|зам[иы]л(?:и|ь|ити|ить|юй)(?:те)?'
    ],
    ['L', 'розмит(?![нт])*|размыт(?!и[еяю])*|(?:за|роз|раз)?блюрен*|зам[иы]лен*|blurr?(?:ed|y)'],
    ['N', 'блюр(?:а|у|ом|і|е)?|розмитт*|розмиван*|размыти*|размыван*|blur(?:s|r?ing)?'],
    [
      'X',
      'не|not|cannot|(?:do|ca|wo|is|does|must|should)n?.?t|заборон*|запре[тщ]*|н[еі]припустим*|недопустим*|forbidden|prohibited'
    ],
    [
      'U',
      'н[іи]\\s.+|без|немає?|жоден|жодн*|none|ніколи|никогда|нельзя|прибер(?:и|іть)|прибрати|прибира(?:й|йте|ти)|прибрать|убер(?:и|ите)|убрать|убирай(?:те)?|зн(?:ими|іми|іміть|яти|імай|імайте|імати)|сним(?:и|ите|ай|айте|ать)|снять|вимкн(?:и|іть|ути)|вимикай(?:те)?|выключ(?:и|ите|ить|ай|айте|ать)|no|without|never|remove|off'
    ],
    ['E', 'о?крім|кроме|except|but|винятком|исключением'],
    ['J', 'і|й|та|и|and'],
    ['K', 'а|але|но'],
    ['M', 'теж|також|тоже|также|too|also'],
    ['F', 'з|із|зі|с|со|від|от|після|после|with|from|after|між|между|between'],
    ['T', 'до|по|to|till|until'],
    ['P', 'на|at|by|of|рівн*'],
    // How much of a folder there is (`mix-wish.ts`): nothing of its blur.
    ['G', 'половин*|третин*|треть|трети|чверт*|четверть|четверти|half|quarters?'],
    ['S', 'секунд*|сек|seconds|secs?'],
    ['%', 'відсот*|процент*|percent'],
    ['O1', 'перш*|перв*|first'],
    ['O2', 'друг(?!и[ех])*|втор*|second'],
    ['O3', 'трет*|third'],
    ['O4', 'четверт*|fourth'],
    ['O5', 'п.?ят(?:а|у|ій|ої|ая|ую|ой)|fifth'],
    ['O-1', 'останн*|последн*|last'],
    ['#2', 'дв[аі]|две|two'],
    ['#3', 'три|three'],
    ['#4', 'чотири|четыре|four'],
    ['#5', 'п.?ять|five'],
    ['V', 'кожн*|кажд*|every|each'],
    ['Y', '[ув]се|всё|everything'],
    ['A', '[ув]сі*|всех|всем|all'],
    ['R', 'други[ех]|інш*|решт*|остальн*|others?|rest'],
    ['H', 'хук*|гачок|гачк*|hook'],
    ['I', 'встав[коц]*|кліп*|клип*|відео|видео|кадр*|фрагмент*|inserts?|clips?|videos?|shots?|one'],
    ['Q100', 'повн*|полн*|максим(?:ум|альн)*|full(?:y)?|max(?:imum|imal)?|сто|hundred'],
    ['Q75', 'сильн*|strong(?:ly|er)?|heav(?:y|ily)'],
    ['Q25', 'легк*|легеньк*|слаб*|трохи|чуть|light|lightly|slight(?:ly)?|soft(?:ly)?'],
    [
      'D',
      'пока(?:жи|жіть|жите|зать|зати|зуй*|зува*|зыва*)|част[оі]|част[іе]ш*|чаще|більш*|больше|менш*|меньше|рідш*|реже|далі|дальше|потім|потом|show|shown|more|less|often|then'
    ],
    ['C', 'фон(?:|і|у|а|ом|е)|тло|тлі|тлом|світл(?:о|ом|а)|background|backdrop|bokeh|lights'],
    [
      '_',
      '(?:не|not|don.?t)\\s.+|the|an?|в|у|in|on|for|для|за|їх|их|them|it|is|are|be|будь|ласка|пожалуйста|please|дуже|очень|хай|нехай|буде|треба|потрібн*|потрібен|надо|нужен|нужн*|needed|папк*|folders?|ефект(?:ом|у)?|эффект(?:ом|а)?|effect'
    ],
    ['_1', 'тільки|лише|лиш|только|лишь|only|just'],
    [
      '_2',
      'зроб(?:и|іть|ити)|залиш(?:и|іть|ити)?|лиш(?:и|іть)|остав(?:ь|ьте|ить)|leave|keep|пере(?:неси|кинь)|накинь|move|сдела(?:й|йте|ть|ем)|роб(?:и|іть|ити|имо)|дела(?:й|йте|ть|ем)|дода(?:й|йте|ти|вай|вайте|вати)|добав(?:ь|ьте|ити|ить|ляй|ляйте|лять)|(?:по)?став(?:|те|имо|ити|ь|ьте|ить)|накла(?:ди|діть|сти|дай|дайте|дати|даємо)|на(?:лож(?:и|ите|ить)|кладыва(?:й|йте|ть))|увімкн(?:и|іть|ути)|вмикай(?:те)?|включ(?:и|ите|ить|ай|айте|ать)|make|add|put|apply|use|використ(?:ай|айте|ати|овуй|овуйте|овувати)|использ(?:уй|уйте|овать)'
    ]
  ] as const
).map(
  ([kind, words]) => [kind, new RegExp(`^(?:${words.replaceAll('*', '\\p{L}*')})$`, 'iu')] as const
);

interface Token {
  /** One letter: a kind of `WORDS`, `W` for a name, `#` a number, `Z` a part, `Q` a strength. */
  kind: string;
  n: number;
  word: string;
  from: number;
  to: number;
  part?: Part;
  /** After «тільки» (1) or «постав», «додай» (2): beside a refusal it goes the other way. */
  turn?: number;
}

const TOKEN =
  /(?:не|not|don.?t)\s+(?:тільки|лише|только|лишь|only|just)(?!\p{L})|н[іи]\s+(?:оди?н\p{L}*|в\s+(?:якому|коем)\s+\p{L}+)|18\+|\d+(?:-\p{L}{1,3}|st|nd|rd|th)(?!\p{L})|\d+(?:[.,]\d+)?|(?:не|un)(?=розм|размы|блюр|blur)|[\p{L}'’ʼ]+|\s[-–—]\s|[-–—%.,;!?…\n]/giu;

function tokenOf({ 0: word, index: from }: RegExpExecArray): Token {
  let kind = 'W';
  if (/^\d+(?![\d+])/u.test(word)) kind = /\d\D+$/u.test(word) ? 'O' : '#';
  else if (/^[,%]$/u.test(word)) kind = word;
  else if (/^\s?[-–—]/u.test(word)) kind = word[1] ? '~' : 'T';
  else if (/^\P{L}+$/u.test(word) && word !== '18+') kind = '.';
  else if (word === 'un') kind = 'X';
  else kind = WORDS.find(([, words]) => words.test(word))?.[0] ?? kind;
  const said = kind.slice(1) || word.replace(',', '.');
  return { kind: kind[0]!, n: Number.parseFloat(said), word, from, to: from + word.length };
}

const lettersOf = (tokens: readonly Token[]) => tokens.map(token => token.kind).join('');

/** Puts one token in the place of every run of them that reads as `pattern`. */
function joined(
  tokens: Token[],
  pattern: RegExp,
  make: (run: Token[]) => Pick<Token, 'kind'> & Partial<Token>
): Token[] {
  const next: Token[] = [];
  let at = 0;
  for (const match of lettersOf(tokens).matchAll(pattern)) {
    const run = tokens.slice(match.index, match.index + match[0].length);
    next.push(...tokens.slice(at, match.index), {
      ...run[0]!,
      ...make(run),
      turn: run.find(token => token.turn)?.turn,
      to: run.at(-1)!.to
    });
    at = match.index + run.length;
  }
  return [...next, ...tokens.slice(at)];
}

const numbersOf = (run: readonly Token[]) =>
  run.filter(token => /[#O]/u.test(token.kind)).map(token => token.n);
const part = (by: Part['by'], a: number, b: number) => ({ kind: 'Z', part: { by, a, b } });
/** A strength; of «50–60 %» the stronger. A share of one, «0.5», is a percent too. */
const strength = (run: readonly Token[]) => ({
  kind: 'Q',
  n: Math.min(INSERT_BLUR_MAX, Math.ceil(Math.max(...numbersOf(run))))
});
const END_MS = 1e9;

/** The text as letters: words that say nothing left out, numbers read. */
function read(text: string): Token[] {
  let turn = 0;
  let both = false;
  let last: Token | undefined;
  let tokens = [...text.matchAll(TOKEN)].map(tokenOf).flatMap(token => {
    if (token.kind === '_') {
      turn = token.n || turn;
      both ||= /\s/u.test(token.word);
      return [];
    }
    // «Not only adult but city» leaves nothing out.
    if (both && token.kind === 'E') token.kind = 'J';
    if (/[JKE.]/u.test(token.kind)) both = false;
    // «І на адалті залиш»: the word may stand after the name too.
    const ends = /[JKE.,]/u.test(token.kind);
    if (ends && turn === 2 && last) last.turn = turn;
    const next = turn && !ends ? { ...token, turn } : token;
    turn = 0;
    last = ends ? undefined : next;
    return [next];
  });
  if (turn === 2 && last) last.turn = turn;
  const join = (pattern: RegExp, make: Parameters<typeof joined>[2]) => {
    tokens = joined(tokens, pattern, make);
  };
  // «Адалт — блюр 90 %» is one thing said; a dash before anything else begins another.
  tokens = tokens.flatMap((token, at) =>
    token.kind !== '~'
      ? [token]
      : /^[#O]$/u.test(tokens[at - 1]?.kind ?? '') && /^[#O]/u.test(tokens[at + 1]?.kind ?? '')
        ? [{ ...token, kind: 'T' }]
        : /^[XUFPQ#%]*[BLN]/u.test(lettersOf(tokens.slice(at + 1)))
          ? []
          : [{ ...token, kind: ',' }]
  );
  join(/F?[#O]S?T[#O]S/gu, run => {
    const [a, b] = numbersOf(run);
    return part('time', a! * 1000, b! * 1000);
  });
  join(/[OFTP]*[#O]S/gu, run => {
    const [side = 1, count] = numbersOf(run);
    const n = (count ?? side) * 1000;
    const letters = lettersOf(run);
    if (side < 0) return part('time', -Math.abs(n), END_MS);
    if (letters.startsWith('F')) return part('time', count ? 0 : n, END_MS);
    // «На 5 секунді» lasts for the whole of it.
    return part('time', 0, /^(?:O#|T)/u.test(letters) ? n : n + 1000);
  });
  join(/F?#%?T#%|#%/gu, strength);
  join(/V[O#]/gu, ([, step]) => part('step', Math.max(1, step!.n), 0));
  join(/O#I?/gu, ([side, count]) =>
    side!.n < 0 ? part('place', -count!.n, -1) : part('place', 1, count!.n)
  );
  join(/(?<=I)#T#/gu, run => part('place', run[0]!.n, run[2]!.n));
  join(/F?[#O]T[#O]/gu, run => {
    const [a, b] = numbersOf(run);
    return lettersOf(run).includes('O') || a! < 10 ? part('place', a!, b!) : strength(run);
  });
  join(/P?#I/gu, run => {
    const [n] = numbersOf(run);
    return run.length > 2 && n! >= 10 ? strength(run) : part('place', 1, n!);
  });
  // A number alone: a big one is a strength, a small one counts, and a doubtful one is not read.
  const letters = lettersOf(tokens);
  tokens = tokens.flatMap((token, at) => {
    if (token.kind === 'O') return [{ ...token, ...part('place', token.n, token.n) }];
    if (token.kind !== '#') return [token];
    const { n } = token;
    if (!/(?<!A)I(?:#[,JT])*$/u.test(letters.slice(0, at))) {
      if (n >= 10 || n === 0) return [{ ...token, ...strength([token]) }];
      if (n < 1) return [{ ...token, kind: 'Q', n: Math.ceil(n * 100) }];
    }
    return /[PT]/u.test(letters[at - 1] ?? '') ||
      letters[at + 1] === 'W' ||
      (letters[at - 1] === 'N' && !/[,JT]/u.test(letters[at + 1] ?? ''))
      ? []
      : [{ ...token, ...part('place', n, n) }];
  });
  // «А також» goes on with a list.
  join(/KM/gu, () => ({ kind: 'J' }));
  // What is seen in a clip is no order: «з розмитим фоном», «не бери розмиті відео».
  join(/LC|[XU]LI/gu, () => ({ kind: 'W' }));
  return tokens;
}

/** The word of blur with what belongs to it alone: «не», «з», «на 50 %», «сильний». */
const PHRASE = /[FPT]*[XU]*[FPT]*(?:P?Q)*[BLN](?:[FPTQ]*[BLN])*[FPT]*Q*(?:[XU]$)?/gu;
const EMPHATIC = /^(?:н[іи]\s|жод|ніколи|никогда|never|none)/iu;
const SCOPE = /[WZAYVRH]/u;

interface Said {
  tokens: Token[];
  /** What stands before it: `.`, `,`, `J` «і», `K` «але». */
  mark: string;
  from: number;
  to: number;
  /** The word of blur in it. */
  phrase: { at: number; end: number } | null;
}

/** Cut where one thing ends and the next begins; no piece has two orders to blur. */
function pieces(tokens: readonly Token[], length: number): Said[] {
  const said: Said[] = [];
  const add = (some: Token[], mark: string, from: number) => {
    const [phrase, second] = [...lettersOf(some).matchAll(PHRASE)].map(match => ({
      at: match.index,
      end: match.index + match[0].length
    }));
    if (phrase && second) {
      // «Місто без блюру адалт з блюром», but «розмий адалт місто блюр 30 %».
      const cut = SCOPE.test(lettersOf(some.slice(0, phrase.at))) ? phrase.end : second.at;
      add(some.slice(0, cut), mark, from);
      add(some.slice(cut), 'K', some[cut]!.from);
    } else said.push({ tokens: some, mark, from, to: length, phrase: phrase ?? null });
  };
  let some: Token[] = [];
  let mark = '.';
  let from = 0;
  for (const token of tokens) {
    if (/[.,JK]/u.test(token.kind)) {
      if (some.length) {
        add(some, mark, from);
        mark = '';
        from = token.from;
      }
      some = [];
      if (mark !== '.') mark = token.kind;
    } else some.push(token);
  }
  if (some.length) add(some, mark, from);
  said.forEach((piece, at) => {
    piece.to = said[at + 1]?.from ?? length;
  });
  return said;
}

/** Which inserts these words name. */
function scopeOf(tokens: readonly Token[], percent: number, loose = false): BlurRule {
  const letters = lettersOf(tokens);
  const words = tokens.filter(token => /[WC]/u.test(token.kind)).map(token => token.word);
  const parts = tokens.flatMap(token => token.part ?? []);
  const others = letters.includes('R');
  const named = letters.includes('H');
  return {
    percent,
    words,
    parts,
    hook: named || (!others && /Y(?!I)/u.test(letters)),
    hookOnly: named && !/[WZAYVRI]/u.test(letters),
    others,
    loose: loose && words.length > 0
  };
}

/** The strongest of these; undefined when none is said. */
const strongest = (tokens: readonly Token[]) => {
  const said = tokens.filter(token => token.kind === 'Q').map(token => token.n);
  return said.length ? Math.max(...said) : undefined;
};

/** What a wish says of blur, and the wish without it. */
export function readBlurWish(text: string): BlurWish {
  const all = pieces(read(text), text.length);
  if (!all.some(piece => piece.phrase)) return { rest: text, rules: [] };
  const rules: BlurRule[] = [];
  const cuts: { from: number; to: number }[] = [];
  let free = 0;

  for (let index = 0; index < all.length; index += 1) {
    const { tokens, phrase, from, to } = all[index]!;
    if (!phrase) continue;
    const order = tokens.slice(phrase.at, phrase.end);
    // «…, but keep adult blurred» spares nothing.
    const before = tokens.slice(/^but$/iu.test(tokens[0]!.word) ? 1 : 0, phrase.at);
    const after = tokens.slice(phrase.end);
    const orders = lettersOf(order);
    const plain = after.slice(0, lettersOf(after).search(/E|$/u));
    const own = strongest([...order, ...plain]) ?? strongest(after);
    const alone = strongest([...order, ...plain]) === undefined;
    // «Не показуй адалт без блюру» asks for one: only a single «не», right at the word, refuses.
    const denied =
      own === 0 ||
      (/[XU]/u.test(orders) &&
        !/[XU][FPT]*Q/u.test(orders) &&
        tokens.filter(
          ({ kind, word }) =>
            /[XU]/u.test(kind) && !(/X[FPT]*[BN]/u.test(orders) && EMPHATIC.test(word))
        ).length === 1);
    /** «Адалт з блюром», and not «блюр на адалт»: names are listed before it. */
    const backward = SCOPE.test(lettersOf(before));
    const share = before.some(token => token.kind === 'Q');
    const whole = orders.includes('B') || (!backward && !/L|Q[BLN]/u.test(orders));

    // «Крім першої», «не адалт»: what is said after it goes the other way.
    const spared: BlurRule[] = [];
    const spare = (some: Token[], strong: number | undefined) =>
      spared.push(scopeOf(some, strong ?? (denied ? INSERT_BLUR_DEFAULT : 0)));
    const kept = (some: Token[], pattern: RegExp) => {
      const match = pattern.exec(lettersOf(some));
      if (!match) return some;
      const end = match.index + match[0].length;
      const said = some.slice(match.index, end);
      // «All but the last at 20 %»: with no other number it is that of all the others.
      spare(said, alone && !denied ? undefined : strongest(said));
      return [...some.slice(0, match.index), ...some.slice(end)];
    };
    const main = [
      ...kept(before, /E[^AYRDQ]*/u),
      ...kept(after, /E[^AYRD]*|X[FPT]*[WZHI]+/u)
    ].filter(token => token.kind !== 'Q');
    const bare = !SCOPE.test(lettersOf(main));

    /** Each thing named, and the strength said with it. */
    const named: { rule: BlurRule; strong?: number }[] = [
      { rule: scopeOf(main, 0), ...(own === undefined ? {} : { strong: own }) }
    ];
    const cut = (piece: Said, letters: string, list: boolean) => {
      if (!letters.includes('W') || (whole && (list || /[PT]Q/u.test(letters)))) cuts.push(piece);
    };

    // Names listed before it: «першу, другу розмий», «адалт і природа з блюром».
    let first = index;
    while (backward && first > free) {
      const piece = all[first - 1]!;
      const letters = lettersOf(piece.tokens);
      const { mark } = all[first]!;
      if (/[DQXUE]/u.test(letters) || !SCOPE.test(letters)) break;
      if (!(mark === 'J' || (mark === ',' && !denied))) break;
      const words = letters.split('W').length - 1;
      named.unshift({ rule: scopeOf(piece.tokens, 0, mark !== 'J' || words > 1) });
      cut(piece, letters, false);
      first -= 1;
    }

    // And after it.
    let sparing = false;
    let turning = false;
    while (index + 1 < all.length) {
      const piece = all[index + 1]!;
      const { mark } = piece;
      const letters = lettersOf(piece.tokens);
      if (piece.phrase || letters.includes('D')) break;
      // «Блюр 15 %, 50 % міста»: the first number is of the blur, and the second of the city.
      if (bare && own !== undefined && !denied && /^(?:Q|G)[IA]*[WC]/u.test(letters)) break;
      const list = mark === 'J';
      const strong = strongest(piece.tokens);
      // «Зніми блюр з міста і постав на адалт», «не розмивай місто, тільки адалт».
      const turned = piece.tokens.find(token => token.turn)?.turn;
      const onto = /^[PT]/u.test(letters);
      // «Зніми з міста, тільки з міста» only says it again.
      const again =
        (letters.startsWith('F') && orders.endsWith('F') && !/[XU]/u.test(letters)) ||
        piece.tokens.some(
          ({ kind, word }) =>
            kind === 'W' &&
            main.some(
              one => one.kind === 'W' && sameWord(one.word.toLowerCase(), word.toLowerCase())
            )
        );
      turning ||= Boolean(
        denied &&
        turned &&
        !again &&
        SCOPE.test(letters) &&
        (turned === 1 || onto || (mark !== '.' && !bare))
      );
      if (turning && (list || turned || mark === ',')) {
        const loose = turned === 2 && !onto;
        spared.push(scopeOf(piece.tokens, strong ?? INSERT_BLUR_DEFAULT, loose));
        cuts.push(piece);
        index += 1;
        continue;
      }
      const more = letters.includes('M');
      if (mark !== '.' && (/E|^X/u.test(letters) || (sparing && list && strong === undefined))) {
        spare(piece.tokens, strong);
        sparing = true;
      } else if (/[XU]/u.test(letters) || (mark === '.' && !more)) break;
      else if (/^[QPTF]+$/u.test(letters)) {
        const last = named.at(-1)!;
        last.strong = Math.max(last.strong ?? 0, strong ?? 0);
      } else if (
        /[WZAYVRHI]/u.test(letters) &&
        (more ||
          (strong !== undefined && !(share && !/[PT]Q/u.test(letters))) ||
          (mark !== 'K' &&
            strong === undefined &&
            (backward ? !denied && (list || !/[WAY]/u.test(letters)) : !bare && (list || !denied))))
      ) {
        const words = letters.split('W').length - 1;
        named.push({
          rule: scopeOf(piece.tokens, 0, !list || words > 1),
          ...(strong === undefined ? {} : { strong })
        });
      } else break;
      cut(piece, letters, list);
      index += 1;
    }
    free = index + 1;

    // «Не розмивай тільки місто» hides everything else.
    if (denied && main.some(token => token.turn === 1))
      rules.push(scopeOf([], INSERT_BLUR_DEFAULT));

    // «Першу на 20, другу і третю на 60»: what has no number takes the stronger of those beside it.
    named.forEach(({ rule, strong }, at) => {
      const said = (some: typeof named) => some.find(one => one.strong !== undefined)?.strong;
      const near = Math.max(said(named.slice(0, at).reverse()) ?? 0, said(named.slice(at)) ?? 0);
      rules.push({ ...rule, percent: strong ?? (denied ? 0 : near || INSERT_BLUR_DEFAULT) });
    });
    if (denied && own === undefined) rules.at(-named.length)!.percent = 0;
    rules.push(...spared);

    // An order goes whole; of «адалт вставки з блюром 50 %» the inserts stay.
    if (whole || !/[WD]/u.test(lettersOf([...before, ...after]))) cuts.push({ from, to });
    else
      cuts.push({
        from: before.at(-1)?.to ?? order[0]!.from,
        to: after[0]?.from ?? to
      });
  }

  return { rest: textWithout(text, cuts), rules };
}

/** A wish without the pieces that were carried out, and without the commas they leave behind. */
export function textWithout(
  text: string,
  cuts: readonly { readonly from: number; readonly to: number }[]
): string {
  let rest = '';
  let at = 0;
  for (const { from, to } of [...cuts].sort((a, b) => a.from - b.from)) {
    rest += `${text.slice(at, from)} `;
    at = to;
  }
  return (rest + text.slice(at))
    .replace(/[^\S\n]+(?=[^\S\n]|[.,;!?])/gu, '')
    .replace(/^(?:[\s.,;:!?…–—-]+|(?:і|й|та|и|а|але|но|and|but)\s+)+|[\s,;:–—-]+$/giu, '');
}

/** The one thing these words all name; a folder and a wish may say it differently. */
export const ADULT = /^(?:[ае]далт|adult|18\+?$|nsfw|xxx|ню$|nude|[еэ]роти|erotic|порн|porn)/u;

export const wordsOf = (text: string) =>
  text.toLocaleLowerCase('uk').match(/[\p{L}\p{N}+]+/gu) ?? [];

/** «Міста» is «Місто»: the same word but for its ending. */
export function sameWord(a: string, b: string, loosely = false): boolean {
  if (a === b || (ADULT.test(a) && ADULT.test(b))) return true;
  const short = Math.min(a.length, b.length);
  if (short < (loosely ? 3 : 4) || Math.abs(a.length - b.length) > 3) return false;
  let same = 0;
  while (same < short && a[same] === b[same]) same += 1;
  return same >= (loosely ? Math.min(3, short - 1) : Math.max(3, short - (short > 5 ? 2 : 1)));
}

/** A folder the wish may name: by its own name, or by what the person wrote about it. */
export interface BlurFolder {
  name: string;
  description?: string;
}

/**
 * The blur each insert was asked to have. What names a folder nobody has is not known to be a
 * part, so the blur goes on all of them; and nothing is taken off by it.
 */
export function wishedBlurs(
  placements: readonly Seen[],
  rules: readonly BlurRule[],
  { folders, totalMs }: { folders: readonly BlurFolder[]; totalMs: number }
): (number | undefined)[] {
  const ordered = [...placements].sort((a, b) => a.startMs - b.startMs);
  const blurs = new Map<Seen, number>();
  for (const { percent, words, parts, hookOnly, others, loose } of rules) {
    if (hookOnly) continue;
    const found = words.flatMap(wordsOf).map(word => {
      const by = (text: (folder: BlurFolder) => string | undefined, loosely?: boolean) =>
        folders.filter(folder =>
          wordsOf(text(folder) ?? '').some(own => sameWord(word, own, loosely))
        );
      const named = by(folder => folder.name);
      if (named.length) return named;
      const told = by(folder => folder.description);
      // A name in passing that is nearly a folder's, «їжу», is hidden and not passed over.
      return told.length || !loose || !percent ? told : by(folder => folder.name, true);
    });
    const named = found.flat();
    const known = named.length > 0;
    if (percent ? loose && !known : found.some(one => !one.length) || !(known || parts.length))
      continue;
    const inside = known
      ? ordered.filter(item => named.some(folder => folderCovers(folder.name, item.folder)))
      : ordered;
    const all = words.length > 0 && !known;
    const { length } = inside;
    const place = (n: number) => (n < 0 ? length + n : n - 1);
    const time = (ms: number) => (ms < 0 ? totalMs + ms : ms);
    const meant = inside.filter(
      (item, at) =>
        all ||
        !parts.length ||
        parts.some(({ by, a, b }) =>
          by === 'step'
            ? (at + 1) % a === 0
            : by === 'time'
              ? item.startMs < time(b) && item.endMs > time(a)
              : (at >= place(a) && at <= place(b)) || (at >= place(b) && at <= place(a))
        )
    );
    // «Розмий адалт 5»: a count the folder does not have leaves none of it open.
    for (const item of meant.length || !percent || !known ? meant : inside) {
      const had = blurs.get(item);
      if (others && had !== undefined) continue;
      blurs.set(item, !all && (known || parts.length) ? percent : Math.max(percent, had ?? 0));
    }
  }
  return placements.map(item => insertBlur(blurs.get(item)));
}

/** The blur the hook was asked to have; it is not an insert, and is blurred only when meant. */
export function wishedHookBlur(rules: readonly BlurRule[], hookMs: number): number | undefined {
  let blur: number | undefined;
  for (const { hook, parts, percent } of rules)
    if (hook || parts.some(({ by, a }) => by === 'time' && a >= 0 && a < hookMs))
      blur = insertBlur(percent);
  return blur;
}
