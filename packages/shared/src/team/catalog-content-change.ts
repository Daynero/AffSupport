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
 * «replace» with the problem `several_links` — only «find → replace» works there, on every link. Price and text answer
 * INVALID_INPUT until 5b; their contract is already in place.
 */
export function planCatalogContentChange(
  input: {
    catalogId: string;
    productCount: number;
    record: CatalogContentRecord;
    refreshTexts: boolean;
  },
  action: CatalogContentAction,
  // The deterministic draw of 5b's random prices takes it; links need none.
  _seed: string
): CatalogContentPlanResult {
  if (action.kind !== 'link') return { ok: false, code: 'INVALID_INPUT' };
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
const range = (value: unknown, min: number, max: number): value is { from: number; to: number } =>
  isRecord(value) &&
  whole(value.from, min, max) &&
  whole(value.to, min, max) &&
  value.from <= value.to;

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
    if (!range(value.price, 1, 999_999)) return null;
    const discount =
      value.discount === 'none' || value.discount === 'keep'
        ? value.discount
        : range(value.discount, 1, 99)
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
