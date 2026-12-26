/**
 * A stand-in for Claude on the beta stack (097), so the landing editor can be checked without an
 * API key. Deterministic: names and prices are found by simple rules, a translated line is
 * "[pl] line" with its marks and tokens kept, a name gets plausible endings, and about half of the
 * pictures have words, the same ones every time.
 *
 *   fake         — answers
 *   fake-refuse  — every call is declined (stop_reason "refusal")
 *   fake-down    — every call fails before reaching a model
 */
import { ClaudeTransportError, type ClaudeClient, type ClaudeRequest } from '../_shared/claude.ts';

export type FakeMode = 'fake' | 'fake-refuse' | 'fake-down';

export function isFakeMode(value: string | undefined): value is FakeMode {
  return value === 'fake' || value === 'fake-refuse' || value === 'fake-down';
}

type Forms = Record<'n' | 'g' | 'd' | 'a' | 'i' | 'v', string>;
const NONE: Forms = { n: '', g: '', d: '', a: '', i: '', v: '' };

function lines(user: string): string[] {
  const text = /<page_text>\n([\s\S]*)\n<\/page_text>/u.exec(user)?.[1] ?? '';
  return [...text.matchAll(/^\d+\. (.*)$/gmu)].map(found => found[1]!);
}

/** The most frequent, the first of them when several are; '' for none. */
function mostOften(all: readonly string[]): string {
  const times = new Map<string, number>();
  for (const one of all) times.set(one, (times.get(one) ?? 0) + 1);
  return [...times].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

/** A first name somebody is called by: "Олено", "Іване", "Маріє". */
const CALLED = /^\p{Script=Cyrillic}+[оеє](?!\p{L})/u;

/** The word's other spellings on the page: the vocative by its ending, the rest as they stand. */
function formsIn(text: string, name: string): Forms {
  if (!name) return NONE;
  const pattern = name
    .split(' ')
    .map(word => `${word.slice(0, Math.max(3, word.length - 2))}\\p{L}{0,4}`)
    .join(' ');
  const others = new Set(
    [...text.matchAll(new RegExp(`(?<!\\p{L})${pattern}(?!\\p{L})`, 'gu'))]
      .map(found => found[0])
      .filter(found => found !== name)
  );
  const v = [...others].find(found => CALLED.test(found)) ?? '';
  others.delete(v);
  const [g = '', d = '', a = '', i = ''] = others;
  return { n: name, g, d, a, i, v };
}

const LANGUAGE_LETTERS: readonly [RegExp, string][] = [
  [/[іїєґ]/iu, 'uk'],
  [/[ыэъё]/iu, 'ru'],
  [/\p{Script=Cyrillic}/u, 'bg'],
  [/[ąęłśźż]/iu, 'pl'],
  [/[ěřů]/iu, 'cs'],
  [/[ășțâ]/iu, 'ro'],
  [/[ğış]/iu, 'tr'],
  [/[ñ¿¡]/iu, 'es'],
  [/[äöüß]/iu, 'de']
];

function analyze(user: string): unknown {
  const text = lines(user).join('\n');
  // Every pair of capitalized words, overlapping ones too: a title before a name is there once.
  const person = mostOften(
    [...text.matchAll(/(?<!\p{L})(?=(\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+)(?!\p{L}))/gu)].map(m => m[1]!)
  );
  const [first = ''] = person.split(' ');
  const alone = text.replaceAll(new RegExp(`${first}\\p{L}* \\p{Lu}\\p{Ll}+`, 'gu'), '');
  const product =
    mostOften([...text.matchAll(/[«"“„]([\p{L}\d][\p{L}\d -]{1,30})[»"”“]/gu)].map(m => m[1]!)) ||
    mostOften(
      [...text.matchAll(/(?<=[\p{Ll},] )\p{Lu}\p{Ll}{3,}(?!\p{L})/gu)]
        .map(found => found[0])
        .filter(word => !person.includes(word))
    );
  const money = [
    ...text.matchAll(/(?<![\d.,])\d+(?: \d{3})*(?:[.,]\d{1,2})? ?(?:\p{Sc}|\p{L}{2,4}(?!\p{L}))/gu)
  ].map(found => found[0]);
  const isPrice = /\p{Sc}|(?:грн|руб|лв|тг|zł|kč|lei|ron|eur|euro|usd|ft|tl)$/iu;
  const amount = (price: string) => Number(price.replace(/[^\d.,]/gu, '').replace(',', '.'));
  const prices = [...new Set(money.filter(price => isPrice.test(price)))].sort(
    (a, b) => amount(a) - amount(b)
  );
  return {
    language: LANGUAGE_LETTERS.find(([letters]) => letters.test(text))?.[1] ?? 'en',
    person: formsIn(text, person),
    short: person && alone.includes(first) ? formsIn(alone, first) : NONE,
    product: formsIn(text, product),
    price: prices[0] ?? '',
    oldPrice: prices[1] ?? ''
  };
}

const LATIN = Object.fromEntries(
  'а:a б:b в:v г:h ґ:g д:d е:e є:ie ж:zh з:z и:y і:i ї:i й:i к:k л:l м:m н:n о:o п:p р:r с:s т:t у:u ф:f х:kh ц:ts ч:ch ш:sh щ:shch ы:y э:e ю:iu я:ia ё:e ь: ъ:'
    .split(' ')
    .map(pair => pair.split(':') as [string, string])
);
const CYRILLIC = new Set(['uk', 'ru', 'bg', 'be', 'sr', 'mk', 'kk', 'ky']);

function inScriptOf(language: string, name: string): string {
  if (CYRILLIC.has(language)) return name;
  return name
    .split(' ')
    .map(word => {
      const latin = [...word].map(char => LATIN[char.toLowerCase()] ?? char).join('');
      return latin.charAt(0).toUpperCase() + latin.slice(1);
    })
    .join(' ');
}

function declined(name: string, language: string): Forms {
  if (!name) return NONE;
  const n = inScriptOf(language, name);
  const cyrillic = /\p{Script=Cyrillic}/u.test(n);
  const [soft, hard] = cyrillic
    ? [
        ['и', 'і', 'у', 'ою', 'о'],
        ['а', 'у', 'а', 'ом', 'е']
      ]
    : [
        ['y', 'ie', 'ę', 'ą', 'o'],
        ['a', 'owi', 'a', 'em', 'ie']
      ];
  const form = (at: number) =>
    n
      .split(' ')
      .map(word =>
        /[аa]$/u.test(word)
          ? word.slice(0, -1) + soft![at]!
          : /[бвгджзклмнпрстфхцчшщbcdfghjklmnprstvwxz]$/u.test(word)
            ? word + hard![at]!
            : word
      )
      .join(' ');
  return { n, g: form(0), d: form(1), a: form(2), i: form(3), v: form(4) };
}

function namesOf(user: string, language: string) {
  const line = (label: string) => {
    const name = new RegExp(`^${label}[^:]*: (.*)$`, 'mu').exec(user)?.[1] ?? '—';
    return name === '—' ? '' : name;
  };
  const person = line('Person');
  return {
    person: declined(person, language),
    short: declined(line('Short') || person.split(' ')[0]!, language),
    product: declined(line('Product'), language)
  };
}

const CODE = /\(([a-z]{2,3}(?:-[A-Za-z]{2,4})?)\)/u;

/** Not a look at the picture: a coin tossed with its bytes. */
function pictures(images: NonNullable<ClaudeRequest['images']>): unknown {
  return {
    pictures: images.map(({ data }, index) => ({
      n: index + 1,
      ...([...data].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 2 === 1
        ? { words: 'Знижка 50 % лише сьогодні', language: 'uk' }
        : { words: '', language: '' })
    }))
  };
}

function answer(request: ClaudeRequest): unknown {
  const asked = (request.schema.properties ?? {}) as Record<string, unknown>;
  if (asked.pictures) return pictures(request.images ?? []);
  if (asked.price) return analyze(request.user);
  if (asked.lines) {
    const line = /^To: (.*)$/mu.exec(request.user)?.[1] ?? '';
    const to = CODE.exec(line)?.[1] ?? line;
    return {
      lines: lines(request.user).map((text, index) => ({ n: index + 1, text: `[${to}] ${text}` })),
      ...(asked.person ? namesOf(request.user, to) : {})
    };
  }
  const list = request.user.slice(request.user.indexOf('Languages:\n') + 11).split('\n');
  return {
    languages: list.map(line => {
      const code = CODE.exec(line)?.[1] ?? line.split(' ')[0]!;
      return { code, ...namesOf(request.user, code) };
    })
  };
}

export function createFakeClient(mode: FakeMode, delayMs = 1_500): ClaudeClient {
  return {
    async create(request: ClaudeRequest, signal: AbortSignal) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, delayMs);
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new ClaudeTransportError(null, 'aborted'));
          },
          { once: true }
        );
      });
      if (mode === 'fake-down') throw new ClaudeTransportError(503);
      const usage = { input: request.user.length, output: 40, cacheRead: 0, cacheWrite: 0 };
      if (mode === 'fake-refuse') return { stopReason: 'refusal', text: null, usage };
      return { stopReason: 'end_turn', text: JSON.stringify(answer(request)), usage };
    }
  };
}
