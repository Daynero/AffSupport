import { isRecord } from './contract.js';
import { isLaunchUuid } from './launches.js';

/**
 * 091 wave 5: «Change a catalog's content» — one action over whole catalogs of an R2 space.
 *
 * The action changes the catalog's RECORDS (its link, its rows) and, at once, the same columns of
 * its feed; the next update rebuilds the feed from the records, so the change stays. A preview
 * says what would change («3 catalogs · 4 200 rows», up to three examples, every value that would
 * not pass) and the apply writes exactly that: both run `planCatalogContentChange` (FR-010), the
 * web for the preview it shows and drive-ops for the patch it writes.
 *
 * Server: supabase/functions/drive-ops/catalog-content.ts; SQL: 20270126100000. (Not `catalog-content.ts`
 * here: that is the automatic wording of rows, 024.)
 */

export type CatalogContentKind = 'link' | 'price' | 'text';
export const CATALOG_CONTENT_KINDS: readonly CatalogContentKind[] = ['link', 'price', 'text'];

export type CatalogContentLinkAction =
  | { kind: 'link'; mode: 'replace'; value: string }
  | { kind: 'link'; mode: 'find'; find: string; replace: string };
/** Whole dollars; a discount in whole per cent. 5b. */
export type CatalogContentPriceAction = {
  kind: 'price';
  price: { from: number; to: number };
  discount: { from: number; to: number } | 'none' | 'keep';
};
/** 5b. */
export type CatalogContentTextAction = { kind: 'text'; field: 'title' | 'description' | 'both' } & (
  { op: 'find'; find: string; replace: string } | { op: 'prefix' | 'suffix'; text: string }
);
export type CatalogContentAction =
  CatalogContentLinkAction | CatalogContentPriceAction | CatalogContentTextAction;

export type CatalogContentField =
  'link' | 'title' | 'description' | 'price' | 'salePrice' | 'saleWindow';

/** Why a catalog does not take a change now; the web words them (spec 091, US8 §6). */
export const CATALOG_CONTENT_BUSY_REASONS = [
  'updating',
  'queued',
  'restitch',
  'publication',
  'creating',
  'renaming',
  'editing'
] as const;
export type CatalogContentBusyReason = (typeof CATALOG_CONTENT_BUSY_REASONS)[number];

export const CATALOG_CONTENT_PROBLEM_CODES = [
  'not_https',
  'too_long',
  'line_break',
  'whitespace',
  'empty',
  'no_match',
  'price_range',
  'sale_impossible',
  'several_links',
  'too_large'
] as const;
export type CatalogContentProblemCode = (typeof CATALOG_CONTENT_PROBLEM_CODES)[number];

/** The longest link a change writes (the editor's limit; the record takes 8 192). */
export const CATALOG_CONTENT_LINK_MAX = 2000;
/** The longest piece a «find» or «replace» names. */
export const CATALOG_CONTENT_TEXT_MAX = 2000;
/** Catalogs one preview call reads: the context projects only what the kind needs. */
export const CATALOG_CONTENT_PREVIEW_LIMITS: Readonly<Record<CatalogContentKind, number>> = {
  link: 50,
  price: 20,
  text: 5
};
/** Catalogs one group action takes (the web applies them one by one). */
export const CATALOG_CONTENT_GROUP_MAX = 50;
export const CATALOG_CONTENT_EXAMPLES_MAX = 3;
export const CATALOG_CONTENT_PROBLEMS_MAX = 50;
const PROBLEM_VALUE_MAX = 200;

// eslint-disable-next-line no-control-regex -- control characters are refused, not stored.
const CONTROL = /[\u0000-\u001f\u007f]/u;
const WHITESPACE = /\s/u;
const LINE_BREAK = /[\n\r\u0085\u2028\u2029]/u;

/**
 * Why a link cannot be written, or null. As strict as the database (`private.catalog_content_link_ok`:
 * the editor's `link` rule, https, ≤ 2 000) or stricter — the parity test holds that.
 */
export function catalogContentLinkProblem(value: string): CatalogContentProblemCode | null {
  if (value.length === 0) return 'empty';
  // A line break (or another invisible control character) and a space are told apart: the
  // person fixes them differently.
  if (LINE_BREAK.test(value)) return 'line_break';
  if (WHITESPACE.test(value)) return 'whitespace';
  if (CONTROL.test(value)) return 'line_break';
  if (value.length > CATALOG_CONTENT_LINK_MAX) return 'too_long';
  if (!/^https:\/\/\S+$/iu.test(value)) return 'not_https';
  return null;
}

/** One catalog as the server's context projects it (`private.catalog_content_projection`). */
export interface CatalogContentRecord {
  sourceLink: string;
  /** Each creative's own link (SUB «Креатив» per block); null: the block takes `sourceLink`. */
  creatives: { k: number; sourceLink: string | null }[] | null;
  /** The creative of every row, in row order; null for a catalog of one video from before 062. */
  rowCreatives: number[] | null;
  /** Whether the round reads per-row values (otherwise every row repeats the flat fields). */
  rowsUsable: boolean;
  /** 5b: the flat fields (price / text projections). */
  flat?: { title?: string; description?: string; price?: number };
  /** 5b: per-row fields (price or text projection), when `rowsUsable`. */
  rows?: Record<string, unknown>[] | null;
}

export interface CatalogContentPatch {
  sourceLink?: string;
  creatives?: { k: number; sourceLink: string | null }[];
  flat?: Record<string, string | number | null>;
  rows?: [number, Record<string, string | number | null>][];
}

export interface CatalogContentExample {
  catalogId: string;
  /** The product's position, from 0. */
  row: number;
  field: CatalogContentField;
  before: string;
  after: string;
}

export interface CatalogContentProblem {
  catalogId: string;
  row: number | null;
  field: CatalogContentField;
  code: CatalogContentProblemCode;
  value: string;
}

export interface CatalogContentPlan {
  patch: CatalogContentPatch;
  rows: number;
  changedRows: number;
  examples: CatalogContentExample[];
  problems: CatalogContentProblem[];
  /** Price and text switch «Назви, описи й ціни» off for the catalog (the round would redraw them). */
  disablesRefreshTexts: boolean;
}

export type CatalogContentPlanResult =
  { ok: true; plan: CatalogContentPlan } | { ok: false; code: 'INVALID_INPUT' };

const clip = (value: string) =>
  value.length > PROBLEM_VALUE_MAX ? value.slice(0, PROBLEM_VALUE_MAX) : value;

/**
 * What an action does to one catalog. Pure: the same record, action and seed give the same patch,
 * examples and problems in the web's preview and in drive-ops' apply.
 *
 * Wave 5a computes links: «replace» sets the catalog's link (and the one creative's own link, if
 * it keeps one); a catalog whose blocks keep two or more different links of their own answers
 * «replace» with the problem `several_links` — only «find → replace» works there, on every link.
 * Price and text are `planPrice` and `planText` below.
 */
export function planCatalogContentChange(
  input: {
    catalogId: string;
    productCount: number;
    record: CatalogContentRecord;
    refreshTexts: boolean;
  },
  action: CatalogContentAction,
  // The deterministic draw of a random price takes it; links need none.
  seed: string,
  /** The moment a new sale window counts from (a test pins it). */
  now: number = Date.now()
): CatalogContentPlanResult {
  if (action.kind === 'price') return planPrice(input, action, seed, now);
  if (action.kind === 'text') return planText(input, action);
  const { catalogId, productCount, record } = input;
  const problems: CatalogContentProblem[] = [];
  const creatives = record.creatives ?? [];
  const patch: CatalogContentPatch = {};
  let catalogLink = record.sourceLink;
  const creativeLinks = new Map<number, string | null>(creatives.map(c => [c.k, c.sourceLink]));

  if (action.mode === 'replace') {
    const problem = catalogContentLinkProblem(action.value);
    if (problem)
      problems.push({
        catalogId,
        row: null,
        field: 'link',
        code: problem,
        value: clip(action.value)
      });
    // Several blocks with their own, different links: one value for all would erase that.
    // All without a link of their own, or all the same one: replacing whole is what is meant.
    const own = new Set(creatives.map(c => c.sourceLink).filter((link): link is string => !!link));
    if (own.size > 1)
      problems.push({ catalogId, row: null, field: 'link', code: 'several_links', value: '' });
    catalogLink = action.value;
    for (const creative of creatives)
      if (creative.sourceLink !== null) creativeLinks.set(creative.k, action.value);
  } else {
    if (action.find.length === 0) {
      problems.push({ catalogId, row: null, field: 'link', code: 'empty', value: '' });
    } else {
      const swap = (link: string) =>
        link.includes(action.find) ? link.split(action.find).join(action.replace) : link;
      const check = (link: string, before: string) => {
        if (link === before) return;
        const problem = catalogContentLinkProblem(link);
        if (problem)
          problems.push({ catalogId, row: null, field: 'link', code: problem, value: clip(link) });
      };
      catalogLink = swap(record.sourceLink);
      check(catalogLink, record.sourceLink);
      for (const creative of creatives)
        if (creative.sourceLink !== null) {
          const next = swap(creative.sourceLink);
          check(next, creative.sourceLink);
          creativeLinks.set(creative.k, next);
        }
    }
  }

  if (catalogLink !== record.sourceLink) patch.sourceLink = catalogLink;
  const changedCreatives = creatives
    .filter(c => creativeLinks.get(c.k) !== c.sourceLink)
    .map(c => ({ k: c.k, sourceLink: creativeLinks.get(c.k) ?? null }));
  if (changedCreatives.length > 0) patch.creatives = changedCreatives;

  // Each row's link is its block's own link, else the catalog's (the round's `creativeOf(i)?.sourceLink`).
  const rowLink = (row: number, own: (k: number) => string | null, base: string) => {
    const k = record.rowCreatives?.[row];
    return (k === undefined ? null : own(k)) ?? base;
  };
  const before = (row: number) =>
    rowLink(row, k => creatives.find(c => c.k === k)?.sourceLink ?? null, record.sourceLink);
  const after = (row: number) => rowLink(row, k => creativeLinks.get(k) ?? null, catalogLink);
  let changedRows = 0;
  const examples: CatalogContentExample[] = [];
  const seen = new Set<string>();
  for (let row = 0; row < productCount; row += 1) {
    const was = before(row);
    const now = after(row);
    if (was === now) continue;
    changedRows += 1;
    const pair = `${was}\n${now}`;
    if (examples.length < CATALOG_CONTENT_EXAMPLES_MAX && !seen.has(pair)) {
      seen.add(pair);
      examples.push({ catalogId, row, field: 'link', before: was, after: now });
    }
  }
  return {
    ok: true,
    plan: {
      patch,
      rows: productCount,
      changedRows,
      examples,
      problems,
      disablesRefreshTexts: false
    }
  };
}

// -------------------------------------------------------------------------------------------------
// Price and text (5b)

/** What the sheet takes: the generator's own limits (`PRICE_MAX`, `TITLE_MAX`, `DESCRIPTION_MAX`). */
export const CATALOG_CONTENT_PRICE_MAX = 999_999;
export const CATALOG_CONTENT_TITLE_MAX = 200;
export const CATALOG_CONTENT_DESCRIPTION_MAX = 9999;
/** The journal keeps `before` and `after` of one change under 8 MB: stay well below it. */
export const CATALOG_CONTENT_CHANGE_CHARS_MAX = 3_000_000;
/** A catalog's problems kept in a plan (the count past it does not matter: any problem blocks it). */
const PLAN_PROBLEMS_MAX = CATALOG_CONTENT_PROBLEMS_MAX;

/** A price as the sheet writes it (`formatPrice` of the generator: whole dollars, comma, USD). */
export const catalogContentPriceText = (price: number): string => `${price},00 USD`;

/** Meta's sale window, from yesterday to a month out (the generator's `saleWindowFrom`). */
function saleWindowFrom(now: number): string {
  const day = 86_400_000;
  // Whole UTC days, as the generator's dates are: a preview and an apply on the same day agree.
  now = Math.floor(now / day) * day;
  const start = new Date(now - day).toISOString().slice(0, 10);
  const end = new Date(now + 30 * day).toISOString().slice(0, 10);
  return `${start}T00:00+00:00/${end}T23:59+00:00`;
}

const numberOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const stringOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

type RowPatch = Record<string, string | number | null>;

function finishPlan(
  input: { productCount: number; refreshTexts: boolean },
  patch: CatalogContentPatch,
  changedRows: number,
  examples: CatalogContentExample[],
  problems: CatalogContentProblem[]
): CatalogContentPlanResult {
  return {
    ok: true,
    plan: {
      patch,
      rows: input.productCount,
      changedRows,
      examples,
      problems,
      // The round would redraw names, texts and prices from its own draw: the change is kept by
      // switching that off, as the database does (`target_refresh`); it only says so when it is on.
      disablesRefreshTexts: input.refreshTexts && changedRows > 0
    }
  };
}

function planPrice(
  input: {
    catalogId: string;
    productCount: number;
    record: CatalogContentRecord;
    refreshTexts: boolean;
  },
  action: CatalogContentPriceAction,
  seed: string,
  now: number
): CatalogContentPlanResult {
  const { catalogId, productCount, record } = input;
  const problems: CatalogContentProblem[] = [];
  const problem = (
    row: number | null,
    field: CatalogContentField,
    code: CatalogContentProblemCode,
    value: string
  ) => {
    if (problems.length < PLAN_PROBLEMS_MAX) problems.push({ catalogId, row, field, code, value });
  };
  const { from, to } = action.price;
  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from < 1 ||
    to < from ||
    to > CATALOG_CONTENT_PRICE_MAX
  )
    problem(null, 'price', 'price_range', `${from}–${to}`);
  const sale = action.discount;
  if (
    typeof sale === 'object' &&
    (!Number.isSafeInteger(sale.from) ||
      !Number.isSafeInteger(sale.to) ||
      sale.from < 1 ||
      sale.to < sale.from ||
      sale.to > 99)
  )
    problem(null, 'salePrice', 'price_range', `${sale.from}–${sale.to}`);
  if (problems.length > 0) return finishPlan(input, {}, 0, [], problems);

  const draw = (row: number) =>
    from + Math.floor(catalogContentRandom(seed, catalogId, row, 'price') * (to - from + 1));
  const drawPercent = (row: number) => {
    const range = sale as { from: number; to: number };
    return (
      range.from +
      Math.floor(catalogContentRandom(seed, catalogId, row, 'sale') * (range.to - range.from + 1))
    );
  };
  const window = saleWindowFrom(now);
  const usable =
    record.rowsUsable && Array.isArray(record.rows) && record.rows.length === productCount;
  const patch: CatalogContentPatch = {};
  const examples: CatalogContentExample[] = [];
  const shown = new Set<string>();
  const show = (
    row: number,
    field: CatalogContentField,
    before: string,
    after: string,
    key: string
  ) => {
    if (examples.length >= CATALOG_CONTENT_EXAMPLES_MAX || shown.has(key)) return;
    shown.add(key);
    examples.push({ catalogId, row, field, before, after });
  };
  const extraPrice: CatalogContentExample[] = [];
  let changedRows = 0;

  if (!usable) {
    // Without usable rows the round repeats the flat price on every row, and has no sale at all.
    if (typeof sale === 'object') problem(null, 'salePrice', 'sale_impossible', '');
    const was = numberOrNull(record.flat?.price);
    const next = draw(0);
    if (was !== next && problems.length === 0) {
      patch.flat = { price: next };
      changedRows = productCount;
      show(
        0,
        'price',
        was === null ? '' : catalogContentPriceText(was),
        catalogContentPriceText(next),
        'price'
      );
    }
    return finishPlan(
      input,
      problems.length ? {} : patch,
      problems.length ? 0 : changedRows,
      examples,
      problems
    );
  }

  const rows: [number, RowPatch][] = [];
  (record.rows as Record<string, unknown>[]).forEach((row, index) => {
    const oldPrice = numberOrNull(row.price) ?? 0;
    const oldSale = numberOrNull(row.salePrice);
    const oldWindow = stringOrNull(row.saleWindow);
    const price = draw(index);
    const fields: RowPatch = {};
    if (price !== oldPrice) fields.price = price;
    let nextSale = oldSale;
    let nextWindow = oldWindow;
    if (sale === 'none') {
      nextSale = null;
      nextWindow = null;
    } else if (sale === 'keep') {
      if (oldSale !== null && oldPrice > 0) nextSale = Math.floor((price * oldSale) / oldPrice);
    } else {
      const percent = drawPercent(index);
      nextSale = Math.floor((price * (100 - percent)) / 100);
      nextWindow = oldWindow ?? window;
    }
    // A sale is a whole dollar, at least one and under the price.
    if (nextSale !== null && (nextSale < 1 || nextSale >= price)) {
      problem(index, 'salePrice', 'sale_impossible', `${price}`);
      return;
    }
    if (nextSale !== oldSale) fields.salePrice = nextSale;
    if (nextWindow !== oldWindow) fields.saleWindow = nextWindow;
    if (Object.keys(fields).length === 0) return;
    changedRows += 1;
    rows.push([index, fields]);
    if ('price' in fields) {
      const example = {
        catalogId,
        row: index,
        field: 'price' as const,
        before: catalogContentPriceText(oldPrice),
        after: catalogContentPriceText(price)
      };
      if (!shown.has('price')) show(index, 'price', example.before, example.after, 'price');
      else extraPrice.push(example);
    }
    if ('salePrice' in fields && nextSale !== null)
      show(
        index,
        'salePrice',
        oldSale === null ? '' : catalogContentPriceText(oldSale),
        catalogContentPriceText(nextSale),
        'salePrice'
      );
  });
  for (const example of extraPrice)
    show(example.row, 'price', example.before, example.after, `p${example.row}`);
  if (problems.length > 0) return finishPlan(input, {}, 0, [], problems);
  if (rows.length > 0) {
    patch.rows = rows;
    // The flat price is the first row's while the round reads rows: keep it so.
    const first = (record.rows as Record<string, unknown>[])[0];
    const firstPatch = rows.find(([index]) => index === 0)?.[1];
    if (
      first &&
      firstPatch &&
      typeof firstPatch.price === 'number' &&
      numberOrNull(record.flat?.price) === numberOrNull(first.price)
    )
      patch.flat = { price: firstPatch.price };
  }
  return finishPlan(
    input,
    problems.length ? {} : patch,
    problems.length ? 0 : changedRows,
    examples,
    problems
  );
}

// eslint-disable-next-line no-control-regex -- the database's own list (`catalog_sheet_value_ok`).
const DESCRIPTION_CONTROL = /[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

/** Why a title or a description cannot be written, or null: the sheet editor's rules. */
export function catalogContentTextProblem(
  field: 'title' | 'description',
  value: string
): CatalogContentProblemCode | null {
  if (field === 'title') {
    if (value.trim() === '') return 'empty';
    if (CONTROL.test(value) || LINE_BREAK.test(value)) return 'line_break';
    return value.length > CATALOG_CONTENT_TITLE_MAX ? 'too_long' : null;
  }
  if (value.trim() === '') return 'empty';
  if (DESCRIPTION_CONTROL.test(value)) return 'line_break';
  return value.length > CATALOG_CONTENT_DESCRIPTION_MAX ? 'too_long' : null;
}

function planText(
  input: {
    catalogId: string;
    productCount: number;
    record: CatalogContentRecord;
    refreshTexts: boolean;
  },
  action: CatalogContentTextAction
): CatalogContentPlanResult {
  const { catalogId, productCount, record } = input;
  const problems: CatalogContentProblem[] = [];
  const problem = (
    row: number | null,
    field: CatalogContentField,
    code: CatalogContentProblemCode,
    value: string
  ) => {
    if (problems.length < PLAN_PROBLEMS_MAX) problems.push({ catalogId, row, field, code, value });
  };
  const fields: ('title' | 'description')[] =
    action.field === 'both' ? ['title', 'description'] : [action.field];
  // A literal search with nothing to look for, or text to add that is nothing, is a mistake.
  if (action.op === 'find' ? action.find.length === 0 : action.text.length === 0) {
    problem(null, fields[0]!, 'empty', '');
    return finishPlan(input, {}, 0, [], problems);
  }
  const change = (value: string) =>
    action.op === 'find'
      ? value.includes(action.find)
        ? value.split(action.find).join(action.replace)
        : value
      : action.op === 'prefix'
        ? action.text + value
        : value + action.text;

  const usable =
    record.rowsUsable && Array.isArray(record.rows) && record.rows.length === productCount;
  const examples: CatalogContentExample[] = [];
  const shown = new Set<string>();
  const show = (row: number, field: CatalogContentField, before: string, after: string) => {
    const key = `${field}\n${before}\n${after}`;
    if (examples.length >= CATALOG_CONTENT_EXAMPLES_MAX || shown.has(key)) return;
    shown.add(key);
    examples.push({ catalogId, row, field, before, after });
  };
  const patch: CatalogContentPatch = {};
  let changedRows = 0;
  let chars = 0;

  if (!usable) {
    // The round repeats the flat fields on every row.
    const flat: Record<string, string | number | null> = {};
    for (const field of fields) {
      const was = stringOrNull(record.flat?.[field]);
      if (was === null) continue;
      const now = change(was);
      if (now === was) continue;
      const code = catalogContentTextProblem(field, now);
      if (code) problem(null, field, code, clip(now));
      flat[field] = now;
      chars += was.length + now.length;
      show(0, field, was, now);
    }
    const touched = Object.keys(flat).length > 0;
    if (touched) patch.flat = flat;
    changedRows = touched ? productCount : 0;
  } else {
    const rows: [number, RowPatch][] = [];
    (record.rows as Record<string, unknown>[]).forEach((row, index) => {
      const next: RowPatch = {};
      for (const field of fields) {
        const was = stringOrNull(row[field]);
        if (was === null) continue;
        const now = change(was);
        if (now === was) continue;
        const code = catalogContentTextProblem(field, now);
        if (code) problem(index, field, code, clip(now));
        next[field] = now;
        chars += was.length + now.length;
        show(index, field, was, now);
      }
      if (Object.keys(next).length === 0) return;
      changedRows += 1;
      rows.push([index, next]);
    });
    if (chars > CATALOG_CONTENT_CHANGE_CHARS_MAX) problem(null, fields[0]!, 'too_large', '');
    if (rows.length > 0) {
      patch.rows = rows;
      // The flat texts are the first row's while the round reads rows: keep them so.
      const first = (record.rows as Record<string, unknown>[])[0];
      const firstPatch = rows.find(([index]) => index === 0)?.[1];
      const flat: Record<string, string | number | null> = {};
      if (first && firstPatch)
        for (const field of fields)
          if (
            typeof firstPatch[field] === 'string' &&
            stringOrNull(record.flat?.[field]) === stringOrNull(first[field])
          )
            flat[field] = firstPatch[field] as string;
      if (Object.keys(flat).length > 0) patch.flat = flat;
    }
  }
  if (problems.length > 0) return finishPlan(input, {}, 0, [], problems);
  return finishPlan(input, patch, changedRows, examples, problems);
}

/**
 * A number in [0, 1) that depends only on its inputs (5b: a random price is drawn the same way by
 * the preview and by the apply, FR-010). FNV-1a over the key, then a mulberry32 step.
 */
export function catalogContentRandom(
  seed: string,
  catalogId: string,
  row: number,
  salt = ''
): number {
  let hash = 0x811c9dc5;
  const key = `${seed}\u0000${catalogId}\u0000${row}\u0000${salt}`;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  let t = (hash + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// -------------------------------------------------------------------------------------------------
// Wire

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;
const whole = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

export function parseCatalogContentAction(value: unknown): CatalogContentAction | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'link') {
    if (value.mode === 'replace' && text(value.value, CATALOG_CONTENT_LINK_MAX))
      return { kind: 'link', mode: 'replace', value: value.value };
    if (
      value.mode === 'find' &&
      text(value.find, CATALOG_CONTENT_TEXT_MAX) &&
      text(value.replace, CATALOG_CONTENT_TEXT_MAX)
    )
      return { kind: 'link', mode: 'find', find: value.find, replace: value.replace };
    return null;
  }
  if (value.kind === 'price') {
    // Any whole numbers: a range the database would refuse is a problem the preview names
    // (`price_range`), not a request that cannot be read.
    const open = (v: unknown): v is { from: number; to: number } =>
      isRecord(v) &&
      whole(v.from, -1_000_000_000, 1_000_000_000) &&
      whole(v.to, -1_000_000_000, 1_000_000_000);
    if (!open(value.price)) return null;
    const discount =
      value.discount === 'none' || value.discount === 'keep'
        ? value.discount
        : open(value.discount)
          ? { from: value.discount.from, to: value.discount.to }
          : null;
    if (discount === null) return null;
    return { kind: 'price', price: { from: value.price.from, to: value.price.to }, discount };
  }
  if (value.kind === 'text') {
    if (value.field !== 'title' && value.field !== 'description' && value.field !== 'both')
      return null;
    if (
      value.op === 'find' &&
      text(value.find, CATALOG_CONTENT_TEXT_MAX) &&
      text(value.replace, CATALOG_CONTENT_TEXT_MAX)
    )
      return {
        kind: 'text',
        field: value.field,
        op: 'find',
        find: value.find,
        replace: value.replace
      };
    if (
      (value.op === 'prefix' || value.op === 'suffix') &&
      text(value.text, CATALOG_CONTENT_TEXT_MAX)
    )
      return { kind: 'text', field: value.field, op: value.op, text: value.text };
    return null;
  }
  return null;
}

/** The context's record of one catalog, or null when it is not what the server writes. */
export function parseCatalogContentRecord(value: unknown): CatalogContentRecord | null {
  if (!isRecord(value) || typeof value.sourceLink !== 'string') return null;
  let creatives: CatalogContentRecord['creatives'] = null;
  if (value.creatives !== null && value.creatives !== undefined) {
    if (!Array.isArray(value.creatives)) return null;
    creatives = [];
    for (const [index, entry] of value.creatives.entries()) {
      if (
        !isRecord(entry) ||
        entry.k !== index ||
        (entry.sourceLink !== null && typeof entry.sourceLink !== 'string')
      )
        return null;
      creatives.push({ k: index, sourceLink: entry.sourceLink as string | null });
    }
  }
  let rowCreatives: number[] | null = null;
  if (value.rowCreatives !== null && value.rowCreatives !== undefined) {
    if (
      !Array.isArray(value.rowCreatives) ||
      value.rowCreatives.some(k => !whole(k, 0, (creatives?.length ?? 1) - 1))
    )
      return null;
    rowCreatives = value.rowCreatives as number[];
  }
  return {
    sourceLink: value.sourceLink,
    creatives,
    rowCreatives,
    rowsUsable: value.rowsUsable === true,
    ...(isRecord(value.flat) ? { flat: value.flat as CatalogContentRecord['flat'] } : {}),
    ...(Array.isArray(value.rows) ? { rows: value.rows as Record<string, unknown>[] } : {})
  };
}

export interface CatalogContentScope {
  teamId: string;
  expectedActorId: string;
}
export interface CatalogContentPreviewRequest extends CatalogContentScope {
  catalogIds: string[];
  action: CatalogContentAction;
  /** The batch id: a random price drawn in the preview is the one the apply writes. */
  seed: string;
}
export interface CatalogContentApplyRequest extends CatalogContentScope {
  catalogId: string;
  /** The idempotency key: the same change again answers with its receipt. */
  changeId: string;
  batchId: string;
  /** The catalog's revision the preview read; another one is SOURCE_CHANGED. */
  revision: string;
  action: CatalogContentAction;
}
export interface CatalogContentUndoRequest extends CatalogContentScope {
  /** The change given back. */
  changeId: string;
  /** The idempotency key of the undo. */
  undoId: string;
}
export interface CatalogContentStatusRequest extends CatalogContentScope {
  changeIds?: string[];
  catalogId?: string;
}

export type CatalogContentPreviewState = 'ready' | 'nothing' | 'skipped';
export interface CatalogContentPreviewCatalog {
  catalogId: string;
  revision: string;
  state: CatalogContentPreviewState;
  /** `no_link`: the catalog has no link of its own (nothing to replace or search in). */
  reason?: CatalogContentBusyReason | 'drive' | 'gone' | 'no_link';
  rows: number;
  changedRows: number;
  /** How many of `problems` are this catalog's (a catalog with any is not applied). */
  problems: number;
  disablesRefreshTexts: boolean;
}
export interface CatalogContentPreview {
  catalogs: CatalogContentPreviewCatalog[];
  /** Catalogs ready without problems, and their rows that change. */
  totals: { catalogs: number; rows: number };
  examples: CatalogContentExample[];
  problems: CatalogContentProblem[];
  problemCount: number;
}

export type CatalogContentReceiptState =
  'applied' | 'output_pending' | 'output_by_round' | 'skipped' | 'undone' | 'refused';
export interface CatalogContentReceipt {
  changeId: string;
  catalogId: string;
  batchId: string;
  kind: CatalogContentKind | 'undo';
  state: CatalogContentReceiptState;
  reason?: CatalogContentBusyReason;
  code?: string;
  rows: number;
  undoUntil: string | null;
  undoable: boolean;
  /** From the journal (not on a skipped receipt): when it was made, and the change it gave back. */
  createdAt?: string;
  undoOf?: string | null;
  /**
   * Why an otherwise open change cannot be given back now (then `undoable` is false): the catalog
   * is gone (deleted or in the trash), or a later change replaced what this one wrote.
   */
  undoBlocked?: CatalogContentUndoBlocked;
}
export const CATALOG_CONTENT_UNDO_BLOCKED = ['gone', 'changed_later'] as const;
export type CatalogContentUndoBlocked = (typeof CATALOG_CONTENT_UNDO_BLOCKED)[number];

const uuid = (value: unknown): value is string => isLaunchUuid(value);
const scope = (value: Record<string, unknown>) => uuid(value.teamId) && uuid(value.expectedActorId);

export function parseCatalogContentPreviewRequest(
  value: unknown
): CatalogContentPreviewRequest | null {
  if (!isRecord(value) || !scope(value) || !uuid(value.seed)) return null;
  const action = parseCatalogContentAction(value.action);
  if (
    !action ||
    !Array.isArray(value.catalogIds) ||
    value.catalogIds.length < 1 ||
    value.catalogIds.length > CATALOG_CONTENT_PREVIEW_LIMITS[action.kind] ||
    !value.catalogIds.every(uuid) ||
    new Set(value.catalogIds).size !== value.catalogIds.length
  )
    return null;
  return {
    teamId: value.teamId as string,
    expectedActorId: value.expectedActorId as string,
    catalogIds: [...(value.catalogIds as string[])],
    action,
    seed: value.seed
  };
}

export function parseCatalogContentApplyRequest(value: unknown): CatalogContentApplyRequest | null {
  if (
    !isRecord(value) ||
    !scope(value) ||
    !uuid(value.catalogId) ||
    !uuid(value.changeId) ||
    !uuid(value.batchId) ||
    typeof value.revision !== 'string' ||
    !/^[0-9a-f]{64}$/u.test(value.revision)
  )
    return null;
  const action = parseCatalogContentAction(value.action);
  if (!action) return null;
  return {
    teamId: value.teamId as string,
    expectedActorId: value.expectedActorId as string,
    catalogId: value.catalogId,
    changeId: value.changeId,
    batchId: value.batchId,
    revision: value.revision,
    action
  };
}

export function parseCatalogContentUndoRequest(value: unknown): CatalogContentUndoRequest | null {
  if (
    !isRecord(value) ||
    !scope(value) ||
    !uuid(value.changeId) ||
    !uuid(value.undoId) ||
    value.changeId === value.undoId
  )
    return null;
  return {
    teamId: value.teamId as string,
    expectedActorId: value.expectedActorId as string,
    changeId: value.changeId,
    undoId: value.undoId
  };
}

export function parseCatalogContentStatusRequest(
  value: unknown
): CatalogContentStatusRequest | null {
  if (!isRecord(value) || !scope(value)) return null;
  const hasChanges = value.changeIds !== undefined;
  const hasCatalog = value.catalogId !== undefined;
  if (hasChanges === hasCatalog) return null;
  if (hasChanges) {
    if (
      !Array.isArray(value.changeIds) ||
      value.changeIds.length < 1 ||
      value.changeIds.length > 50 ||
      !value.changeIds.every(uuid)
    )
      return null;
    return {
      teamId: value.teamId as string,
      expectedActorId: value.expectedActorId as string,
      changeIds: [...(value.changeIds as string[])]
    };
  }
  if (!uuid(value.catalogId)) return null;
  return {
    teamId: value.teamId as string,
    expectedActorId: value.expectedActorId as string,
    catalogId: value.catalogId
  };
}

const RECEIPT_STATES: readonly CatalogContentReceiptState[] = [
  'applied',
  'output_pending',
  'output_by_round',
  'skipped',
  'undone',
  'refused'
];

export function parseCatalogContentReceipt(value: unknown): CatalogContentReceipt | null {
  if (
    !isRecord(value) ||
    !uuid(value.changeId) ||
    !uuid(value.catalogId) ||
    !uuid(value.batchId) ||
    !['link', 'price', 'text', 'undo'].includes(value.kind as string) ||
    !RECEIPT_STATES.includes(value.state as CatalogContentReceiptState) ||
    !whole(value.rows, 0, 1_000_000) ||
    typeof value.undoable !== 'boolean' ||
    (value.undoUntil !== null && typeof value.undoUntil !== 'string') ||
    (value.reason !== undefined &&
      !CATALOG_CONTENT_BUSY_REASONS.includes(value.reason as CatalogContentBusyReason)) ||
    (value.code !== undefined && value.code !== null && typeof value.code !== 'string') ||
    (value.undoBlocked !== undefined &&
      value.undoBlocked !== null &&
      !CATALOG_CONTENT_UNDO_BLOCKED.includes(value.undoBlocked as CatalogContentUndoBlocked))
  )
    return null;
  return {
    changeId: value.changeId,
    catalogId: value.catalogId,
    batchId: value.batchId,
    kind: value.kind as CatalogContentReceipt['kind'],
    state: value.state as CatalogContentReceiptState,
    ...(value.reason !== undefined ? { reason: value.reason as CatalogContentBusyReason } : {}),
    ...(typeof value.code === 'string' ? { code: value.code } : {}),
    rows: value.rows,
    undoUntil: (value.undoUntil as string | null) ?? null,
    undoable: value.undoable,
    ...(typeof value.createdAt === 'string' ? { createdAt: value.createdAt } : {}),
    ...(value.undoOf === null || uuid(value.undoOf)
      ? { undoOf: value.undoOf as string | null }
      : {}),
    ...(typeof value.undoBlocked === 'string'
      ? { undoBlocked: value.undoBlocked as CatalogContentUndoBlocked }
      : {})
  };
}

const FIELDS: readonly CatalogContentField[] = [
  'link',
  'title',
  'description',
  'price',
  'salePrice',
  'saleWindow'
];

export function parseCatalogContentPreview(value: unknown): CatalogContentPreview | null {
  if (
    !isRecord(value) ||
    !Array.isArray(value.catalogs) ||
    !isRecord(value.totals) ||
    !whole(value.totals.catalogs, 0, 1_000) ||
    !whole(value.totals.rows, 0, 10_000_000) ||
    !Array.isArray(value.examples) ||
    !Array.isArray(value.problems) ||
    !whole(value.problemCount, 0, 10_000_000)
  )
    return null;
  const catalogs: CatalogContentPreviewCatalog[] = [];
  for (const entry of value.catalogs) {
    if (
      !isRecord(entry) ||
      !uuid(entry.catalogId) ||
      typeof entry.revision !== 'string' ||
      !['ready', 'nothing', 'skipped'].includes(entry.state as string) ||
      (entry.reason !== undefined &&
        ![...CATALOG_CONTENT_BUSY_REASONS, 'drive', 'gone', 'no_link'].includes(
          entry.reason as string
        )) ||
      !whole(entry.rows, 0, 1_000_000) ||
      !whole(entry.changedRows, 0, 1_000_000) ||
      !whole(entry.problems, 0, 1_000_000) ||
      typeof entry.disablesRefreshTexts !== 'boolean'
    )
      return null;
    catalogs.push({
      catalogId: entry.catalogId,
      revision: entry.revision,
      state: entry.state as CatalogContentPreviewState,
      ...(entry.reason !== undefined
        ? { reason: entry.reason as CatalogContentPreviewCatalog['reason'] }
        : {}),
      rows: entry.rows,
      changedRows: entry.changedRows,
      problems: entry.problems,
      disablesRefreshTexts: entry.disablesRefreshTexts
    });
  }
  const examples: CatalogContentExample[] = [];
  for (const entry of value.examples) {
    if (
      !isRecord(entry) ||
      !uuid(entry.catalogId) ||
      !whole(entry.row, 0, 1_000_000) ||
      !FIELDS.includes(entry.field as CatalogContentField) ||
      typeof entry.before !== 'string' ||
      typeof entry.after !== 'string'
    )
      return null;
    examples.push({
      catalogId: entry.catalogId,
      row: entry.row,
      field: entry.field as CatalogContentField,
      before: entry.before,
      after: entry.after
    });
  }
  const problems: CatalogContentProblem[] = [];
  for (const entry of value.problems) {
    if (
      !isRecord(entry) ||
      !uuid(entry.catalogId) ||
      (entry.row !== null && !whole(entry.row, 0, 1_000_000)) ||
      !FIELDS.includes(entry.field as CatalogContentField) ||
      !CATALOG_CONTENT_PROBLEM_CODES.includes(entry.code as CatalogContentProblemCode) ||
      typeof entry.value !== 'string'
    )
      return null;
    problems.push({
      catalogId: entry.catalogId,
      row: entry.row as number | null,
      field: entry.field as CatalogContentField,
      code: entry.code as CatalogContentProblemCode,
      value: entry.value
    });
  }
  return {
    catalogs,
    totals: { catalogs: value.totals.catalogs, rows: value.totals.rows },
    examples,
    problems,
    problemCount: value.problemCount
  };
}
