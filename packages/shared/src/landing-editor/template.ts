import {
  LANDING_CASES,
  type LandingCase,
  type LandingEntities,
  type LandingForms,
  type LandingMark,
  type LandingTokenName
} from './types.js';

/**
 * A block's text as a template: plain text, numbered marks for the markup that stays in the HTML,
 * and tokens for the names and prices that change everywhere at once.
 *
 *   Лише <1>сьогодні</1> {P} радить {D.a} за {price}
 *
 * `\` before `<`, `{` or `\` makes it an ordinary character. Reading never fails: a mark that is
 * unknown, repeated or left open is dropped and its text stays, so no text typed by a person or
 * written by a model can add markup of its own.
 */
export type LandingNode =
  | { type: 'text'; text: string }
  | { type: 'token'; name: LandingTokenName; form: LandingCase; upper: boolean }
  | { type: 'mark'; n: number; children: LandingNode[] }
  | { type: 'atom'; n: number };

export type LandingToken = Extract<LandingNode, { type: 'token' }>;

const TOKEN_LETTERS: Record<string, LandingTokenName> = {
  P: 'person',
  p: 'short',
  D: 'product',
  price: 'price',
  old: 'oldPrice'
};
const LETTER_OF: Record<LandingTokenName, string> = {
  person: 'P',
  short: 'p',
  product: 'D',
  price: 'price',
  oldPrice: 'old'
};

const PIECE =
  /\\([\\<{])|<(\/?)(\d{1,4})(\/?)>|\{(P|p|D)(?:\.([ngdaiv]))?(\^)?\}|\{(price|old)(\^)?\}/gu;

export function escapeLandingText(text: string): string {
  return text.replace(/[\\<{]/gu, '\\$&');
}

function pushText(into: LandingNode[], text: string): void {
  if (!text) return;
  const last = into[into.length - 1];
  if (last?.type === 'text') last.text += text;
  else into.push({ type: 'text', text });
}

export function parseTemplate(template: string, marks: readonly LandingMark[]): LandingNode[] {
  const known = new Map(marks.map(mark => [mark.n, mark.atom]));
  const used = new Set<number>();
  const root: LandingNode[] = [];
  const open: { n: number; children: LandingNode[] }[] = [];
  const here = () => open[open.length - 1]?.children ?? root;
  let at = 0;
  for (const found of template.matchAll(PIECE)) {
    pushText(here(), template.slice(at, found.index));
    at = found.index + found[0].length;
    const [, literal, closing, number, selfClosing, letter, form, upper, money, moneyUpper] = found;
    if (literal) {
      pushText(here(), literal);
    } else if (letter ?? money) {
      here().push({
        type: 'token',
        name: TOKEN_LETTERS[(letter ?? money)!]!,
        form: (form as LandingCase | undefined) ?? 'n',
        upper: Boolean(upper ?? moneyUpper)
      });
    } else if (number) {
      const n = Number(number);
      const atom = known.get(n);
      if (closing) {
        const depth = open.map(mark => mark.n).lastIndexOf(n);
        // Closing an outer mark closes the ones left open inside it.
        if (depth >= 0) open.length = depth;
      } else if (atom === undefined || used.has(n) || atom !== Boolean(selfClosing)) {
        continue;
      } else {
        used.add(n);
        if (atom) here().push({ type: 'atom', n });
        else {
          const mark = { type: 'mark' as const, n, children: [] };
          here().push(mark);
          open.push(mark);
        }
      }
    }
  }
  pushText(here(), template.slice(at));
  return root;
}

export function printToken(token: Omit<LandingToken, 'type'>): string {
  const form = token.form === 'n' ? '' : `.${token.form}`;
  return `{${LETTER_OF[token.name]}${form}${token.upper ? '^' : ''}}`;
}

export function printTemplate(nodes: readonly LandingNode[]): string {
  return nodes
    .map(node => {
      if (node.type === 'text') return escapeLandingText(node.text);
      if (node.type === 'token') return printToken(node);
      if (node.type === 'atom') return `<${node.n}/>`;
      return `<${node.n}>${printTemplate(node.children)}</${node.n}>`;
    })
    .join('');
}

function eachNode(nodes: readonly LandingNode[], visit: (node: LandingNode) => void): void {
  for (const node of nodes) {
    visit(node);
    if (node.type === 'mark') eachNode(node.children, visit);
  }
}

/** The tokens and marks of a template, for checking that a translation kept every one. */
export function templateShape(template: string, marks: readonly LandingMark[]): string[] {
  const shape: string[] = [];
  eachNode(parseTemplate(template, marks), node => {
    // A translation may need another case or no capitals; which name it is may not change.
    if (node.type === 'token') shape.push(`{${node.name}}`);
    else if (node.type !== 'text') shape.push(`<${node.n}>`);
  });
  return shape.sort();
}

/**
 * Whether a translation can stand in for the original: the same marks and the same tokens, each as
 * many times, and no mark that reading had to repair. Otherwise the block stays untranslated.
 */
export function sameTemplateShape(
  original: string,
  translated: string,
  marks: readonly LandingMark[]
): boolean {
  if (!translated.trim() !== !original.trim()) return false;
  const nodes = parseTemplate(translated, marks);
  const written = translated
    .replace(/\\[\\<{]/gu, '')
    .match(/<\/?\d+\/?>|\{(?:[PpD](?:\.[ngdaiv])?|price|old)\^?\}/gu);
  const kept = printTemplate(nodes)
    .replace(/\\[\\<{]/gu, '')
    .match(/<\/?\d+\/?>|\{(?:[PpD](?:\.[ngdaiv])?|price|old)\^?\}/gu);
  if ((written ?? []).length !== (kept ?? []).length) return false;
  const want = templateShape(original, marks);
  const have = templateShape(translated, marks);
  return want.length === have.length && want.every((piece, index) => piece === have[index]);
}

function formOf(forms: LandingForms | undefined, form: LandingCase): string | undefined {
  return forms?.[form] || forms?.n || undefined;
}

/** What a token reads as in this language. */
export function tokenValue(
  token: Omit<LandingToken, 'type'>,
  entities: LandingEntities,
  language: string
): string {
  let value: string;
  if (token.name === 'short') {
    const { person } = entities;
    value =
      formOf(person.short[language], token.form) ??
      (formOf(person.forms[language], token.form) ?? person.value).split(/\s+/u)[0] ??
      '';
  } else {
    const entity = entities[token.name];
    value = formOf(entity.forms[language], token.form) ?? entity.value;
  }
  return token.upper ? value.toLocaleUpperCase(language) : value;
}

/** The template as a person reads it, marks left out. */
export function templateText(
  nodes: readonly LandingNode[],
  entities: LandingEntities,
  language: string
): string {
  return nodes
    .map(node => {
      if (node.type === 'text') return node.text;
      if (node.type === 'token') return tokenValue(node, entities, language);
      if (node.type === 'atom') return ' ';
      return templateText(node.children, entities, language);
    })
    .join('');
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

export function escapeLandingHtml(text: string): string {
  return text.replace(/[&<>"']/gu, char => HTML_ESCAPES[char]!);
}

/** The landing's own markup for a mark: the tags around its text, or the whole of an atom. */
export type LandingMarkup = ReadonlyMap<number, { open: string; close: string }>;

/** The template as HTML. Only `markup`, taken from the landing itself, is written unescaped. */
export function templateHtml(
  nodes: readonly LandingNode[],
  entities: LandingEntities,
  language: string,
  markup: LandingMarkup
): string {
  return nodes
    .map(node => {
      if (node.type === 'text') return escapeLandingHtml(node.text);
      if (node.type === 'token') return escapeLandingHtml(tokenValue(node, entities, language));
      const tags = markup.get(node.n);
      if (node.type === 'atom') return tags ? tags.open + tags.close : '';
      const inside = templateHtml(node.children, entities, language, markup);
      return tags ? tags.open + inside + tags.close : inside;
    })
    .join('');
}

/** One written form and the token it stands for. */
export interface LandingSurface {
  text: string;
  token: Omit<LandingToken, 'type'>;
}

/** Every form the current values can take in this language. */
export function entitySurfaces(entities: LandingEntities, language: string): LandingSurface[] {
  const surfaces: LandingSurface[] = [];
  const add = (name: LandingTokenName, forms: LandingForms | undefined, value: string) => {
    for (const form of LANDING_CASES) {
      const text = forms?.[form] ?? (form === 'n' ? value : '');
      if (text.trim()) surfaces.push({ text, token: { name, form, upper: false } });
    }
  };
  add('person', entities.person.forms[language], entities.person.value);
  add('short', entities.person.short[language], '');
  add('product', entities.product.forms[language], entities.product.value);
  add('price', entities.price.forms[language], entities.price.value);
  add('oldPrice', entities.oldPrice.forms[language], entities.oldPrice.value);
  return surfaces;
}

const WORD = /[\p{L}\p{N}\p{M}]/u;

function standsAlone(text: string, start: number, end: number): boolean {
  const before = [...text.slice(Math.max(0, start - 2), start)].pop() ?? '';
  const after = [...text.slice(end, end + 2)][0] ?? '';
  const first = [...text.slice(start, end)][0]!;
  const last = [...text.slice(start, end)].pop()!;
  if (WORD.test(before) && WORD.test(first)) return false;
  if (WORD.test(after) && WORD.test(last)) return false;
  // "1 499" is not the price "499", and "499.50" is not it either.
  if (/\d/u.test(first) && /\d[\s.,\u00a0\u202f]$/u.test(text.slice(0, start))) return false;
  return !(/\d/u.test(last) && /^[.,]\d/u.test(text.slice(end)));
}

/** Set off by punctuation, as a person is called: «Андрію, дякую!», «Дякую, Андрію.» */
function called(text: string, start: number, end: number): boolean {
  const before = text.slice(0, start).trimEnd().slice(-1);
  const after = text.slice(end).trimStart().slice(0, 1);
  if (before === ',') return /^[,.!?…»"”]?$/u.test(after);
  return /^[.!?…:;—–«"„“(]?$/u.test(before) && /^[,!]$/u.test(after);
}

function tokenizeText(
  text: string,
  surfaces: readonly LandingSurface[],
  preferred: ReadonlySet<string>
): LandingNode[] {
  const nodes: LandingNode[] = [];
  let at = 0;
  let plain = 0;
  while (at < text.length) {
    let best: { surface: LandingSurface; upper: boolean } | null = null;
    for (const surface of surfaces) {
      const { length } = surface.text;
      if (best && length < best.surface.text.length) break;
      const here = text.slice(at, at + length);
      const capitals = surface.text.toLocaleUpperCase();
      const upper = here !== surface.text && here === capitals && capitals.length === length;
      if (here !== surface.text && !upper) continue;
      if (!standsAlone(text, at, at + length)) continue;
      if (!best) best = { surface, upper };
      // The same letters in two cases: keep the case the text had here before; a name that is
      // being called is in the vocative, though «Андрію» reads as the dative as well.
      else if (
        !preferred.has(printToken({ ...best.surface.token, upper: false })) &&
        (preferred.has(printToken({ ...surface.token, upper: false })) ||
          (surface.token.form === 'v' &&
            surface.token.name === best.surface.token.name &&
            best.surface.token.form !== 'n' &&
            called(text, at, at + length)))
      )
        best = { surface, upper };
    }
    if (!best) {
      at += 1;
      continue;
    }
    pushText(nodes, text.slice(plain, at));
    nodes.push({ type: 'token', ...best.surface.token, upper: best.upper });
    at += best.surface.text.length;
    plain = at;
  }
  pushText(nodes, text.slice(plain));
  return nodes;
}

/**
 * Turns written names and prices back into tokens, longest first, so the next change of a name or a
 * price reaches this block too. `previous` is what the block said before: it settles which case a
 * form shared by two cases is.
 */
export function tokenize(
  template: string,
  marks: readonly LandingMark[],
  surfaces: readonly LandingSurface[],
  previous = ''
): string {
  const ordered = surfaces
    .filter(surface => surface.text.trim())
    .map((surface, index) => ({ surface, index }))
    .sort((a, b) => b.surface.text.length - a.surface.text.length || a.index - b.index)
    .map(({ surface }) => surface);
  const preferred = new Set<string>();
  eachNode(parseTemplate(previous, marks), node => {
    if (node.type === 'token') preferred.add(printToken({ ...node, upper: false }));
  });
  const walk = (nodes: readonly LandingNode[]): LandingNode[] =>
    nodes.flatMap((node): LandingNode[] => {
      if (node.type === 'text') return tokenizeText(node.text, ordered, preferred);
      if (node.type === 'mark') return [{ ...node, children: walk(node.children) }];
      return [node];
    });
  return printTemplate(walk(parseTemplate(template, marks)));
}
