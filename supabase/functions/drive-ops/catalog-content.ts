import {
  CATALOG_CONTENT_EXAMPLES_MAX,
  CATALOG_CONTENT_PROBLEMS_MAX,
  CATALOG_CONTENT_BUSY_REASONS,
  CATALOG_CONTENT_KINDS,
  CATALOG_CONTENT_PLACES,
  parseCatalogContentApplyRequest,
  parseCatalogContentPreviewRequest,
  parseCatalogContentReceipt,
  parseCatalogContentRecord,
  parseCatalogContentStatusRequest,
  parseCatalogContentUndoRequest,
  planCatalogContentChange,
  type CatalogContentAction,
  type CatalogContentBusyReason,
  type CatalogContentExample,
  type CatalogContentFound,
  type CatalogContentKind,
  type CatalogContentPatch,
  type CatalogContentPreview,
  type CatalogContentPreviewCatalog,
  type CatalogContentProblem,
  type CatalogContentReceipt,
  type CatalogContentRecord
} from '../../../packages/shared/dist/team/catalog-content-change.js';
import { isLaunchUuid } from '../../../packages/shared/dist/team/launches.js';
import { TEAM_ERROR_CODES } from '../../../packages/shared/dist/team/transport.js';
import { catalogCellText, type CatalogFeedStore } from '../_shared/catalog-feed.ts';
import type { ServiceRpcClient } from '../_shared/credentials.ts';
import { TeamFunctionError, mapUnknownError } from '../_shared/errors.ts';
import {
  PRODUCT_CATALOG_TEMPLATE,
  buildProductCatalogRows,
  type CatalogCreativeCells,
  type ProductCatalogRowValues
} from '../_shared/product-catalog.ts';
import { isRecord } from '../_shared/validation.ts';
import { locationOf, writeCatalogFeedCells, type FeedCell } from './catalog-sheet.ts';

/**
 * 091 wave 5: «Change a catalog's content», the server side (R2 spaces only).
 *
 * - preview: the records of up to 50 catalogs (SQL context), the change each would take
 *   (`planCatalogContentChange`, the function the web runs too), totals, three examples, problems.
 *   Nothing is written; the feed is not read.
 * - apply: ONE catalog. The context again (fresh), the same plan, then `begin` writes the records,
 *   the profile and the catalog's lease in one transaction (20270126100000). Then the feed's own
 *   columns are rebuilt from the records with the round's cell builder and patched in place — the
 *   marker kept — read back, settled. A writer that goes away is finished by the updater's pass;
 *   after ten tries, or a feed this cannot patch, a round rebuilds it from the records.
 * - undo: the change's `before` written back by the same path.
 * - status: receipts, for «History» and after a dropped reply.
 */

export interface CatalogContentDeps {
  service: ServiceRpcClient;
  /** The public catalog bucket; null where the stack has no R2. */
  feeds: CatalogFeedStore | null;
}

/** The feed columns each kind's records reach (template keys). */
export const CATALOG_CONTENT_COLUMNS: Readonly<Record<CatalogContentKind, readonly string[]>> = {
  link: ['link', 'offer_disclaimer_url'],
  price: ['price', 'sale_price', 'sale_price_effective_date'],
  text: ['title', 'description'],
  find: [
    'link',
    'offer_disclaimer_url',
    'title',
    'description',
    'price',
    'sale_price',
    'sale_price_effective_date'
  ]
};
const LINK_COLUMNS = CATALOG_CONTENT_COLUMNS.link;
/** The columns a changed field of the record reaches; a price and its sale are written together. */
const FIELD_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  link: LINK_COLUMNS,
  title: ['title'],
  description: ['description'],
  price: CATALOG_CONTENT_COLUMNS.price,
  salePrice: CATALOG_CONTENT_COLUMNS.price,
  saleWindow: CATALOG_CONTENT_COLUMNS.price
};

/**
 * What a change writes to the feed: the columns of the fields it changed, no others. A cell typed
 * by hand (081) lives in the feed alone, so a column the person did not ask about stays as it is.
 * A database from before `changedFields` names the kind only: then all of the kind's columns.
 */
function columnsOf(plan: ChangePlan): readonly string[] {
  const kind = CATALOG_CONTENT_COLUMNS[plan.outputKind];
  if (!plan.changedFields) return kind;
  const reached = new Set(plan.changedFields.flatMap(field => FIELD_COLUMNS[field] ?? []));
  return kind.filter(key => reached.has(key));
}
/** Tries of a feed patch before a round is asked to rebuild it. */
export const CATALOG_CONTENT_OUTPUT_TRIES = 10;

const RETRYABLE = new Set(['DELIVERY_UNAVAILABLE', 'PROCESS_RESULT_UNCERTAIN']);

async function rpc(service: ServiceRpcClient, name: string, args: Record<string, unknown>) {
  const { data, error } = await service.rpc(name, args);
  if (error) {
    const code = TEAM_ERROR_CODES.find(known => known === error.message) ?? 'DELIVERY_UNAVAILABLE';
    throw new TeamFunctionError(code, { retryable: RETRYABLE.has(code) });
  }
  return data;
}

// -------------------------------------------------------------------------------------------------
// Cells

/**
 * The feed cells of `columns` as a round would write them from this record: the round's own
 * builder (`buildProductCatalogRows`) over the record's link, creatives and rows, then only the
 * columns asked for, spelled as the CSV spells them. IDs and video cells are never taken.
 */
export function catalogContentCells(
  record: CatalogContentRecord,
  productCount: number,
  columns: readonly string[]
): FeedCell[] {
  const indices = columns.map(key => {
    const index = PRODUCT_CATALOG_TEMPLATE.findIndex(column => column.key === key);
    if (index < 0) throw new TeamFunctionError('INVALID_INPUT');
    return { key, index };
  });
  const flat = record.flat ?? {};
  const settings = {
    title: typeof flat.title === 'string' ? flat.title : '',
    description: typeof flat.description === 'string' ? flat.description : '',
    price: typeof flat.price === 'number' ? flat.price : 1,
    imageLink: ''
  };
  // Per-row values exactly when the round reads them (`parseSnapshotRows`); the fields this
  // projection does not carry are never in the columns taken.
  const rows: ProductCatalogRowValues[] | undefined =
    record.rowsUsable && Array.isArray(record.rows) && record.rows.length === productCount
      ? record.rows.map(row => ({
          title: typeof row.title === 'string' ? row.title : '',
          description: typeof row.description === 'string' ? row.description : '',
          price: typeof row.price === 'number' ? row.price : settings.price,
          imageLink: '',
          ...(typeof row.salePrice === 'number' ? { salePrice: row.salePrice } : {}),
          ...(typeof row.saleWindow === 'string' ? { saleWindow: row.saleWindow } : {})
        }))
      : undefined;
  const layout =
    record.creatives && record.rowCreatives && record.rowCreatives.length === productCount
      ? {
          creatives: record.creatives.map((creative): CatalogCreativeCells => ({
            idPrefix: null,
            kind: 'video',
            ...(creative.sourceLink ? { sourceLink: creative.sourceLink } : {})
          })),
          rowCreatives: record.rowCreatives
        }
      : undefined;
  const built = buildProductCatalogRows({
    settings,
    sourceLink: record.sourceLink,
    videoLink: '',
    count: productCount,
    ...(rows ? { rows } : {}),
    newId: () => 'id',
    videoDelivery: { kind: 'deferred' },
    ...(layout ?? {})
  });
  const cells: FeedCell[] = [];
  for (let row = 0; row < productCount; row += 1)
    for (const { key, index } of indices)
      cells.push({ row, key, value: catalogCellText(built[row + 2]![index]!) });
  return cells;
}

// -------------------------------------------------------------------------------------------------
// Plans and receipts

interface ChangePlan {
  changeId: string;
  catalogId: string;
  state: string;
  attempts: number;
  leaseOwner: string | null;
  outputKind: CatalogContentKind;
  /** The record's fields this change wrote (`link` for any link); null from an older database. */
  changedFields: string[] | null;
  feedId: string;
  productCount: number;
  record: CatalogContentRecord;
  receipt: CatalogContentReceipt;
}

function receiptOf(value: unknown): CatalogContentReceipt {
  if (!isRecord(value)) throw new TeamFunctionError('INVALID_RESPONSE');
  const receipt = parseCatalogContentReceipt({
    ...value,
    code: value.code ?? undefined,
    undoUntil: value.undoUntil ?? null
  });
  if (!receipt) throw new TeamFunctionError('INVALID_RESPONSE');
  return receipt;
}

function planOf(value: unknown): ChangePlan {
  if (
    !isRecord(value) ||
    !isLaunchUuid(value.changeId) ||
    !isLaunchUuid(value.catalogId) ||
    typeof value.state !== 'string' ||
    !Number.isSafeInteger(value.attempts) ||
    !CATALOG_CONTENT_KINDS.includes(value.outputKind as CatalogContentKind)
  )
    throw new TeamFunctionError('INVALID_RESPONSE');
  const location = locationOf(value);
  const record = parseCatalogContentRecord(value.record);
  if (location.backend !== 'r2' || !record) throw new TeamFunctionError('INVALID_RESPONSE');
  return {
    changeId: value.changeId,
    catalogId: value.catalogId,
    state: value.state,
    attempts: value.attempts as number,
    leaseOwner: typeof value.leaseOwner === 'string' ? value.leaseOwner : null,
    outputKind: value.outputKind as CatalogContentKind,
    changedFields: Array.isArray(value.changedFields)
      ? value.changedFields.filter((field): field is string => typeof field === 'string')
      : null,
    feedId: location.feedId,
    productCount: location.productCount,
    record,
    receipt: receiptOf(value.receipt)
  };
}

type ReceiptInput = {
  changeId: string;
  catalogId: string;
  batchId: string;
  kind: CatalogContentKind | 'undo';
};

function skipped(
  input: ReceiptInput,
  extra: { reason?: CatalogContentBusyReason; code?: string }
): CatalogContentReceipt {
  return {
    changeId: input.changeId,
    catalogId: input.catalogId,
    batchId: input.batchId,
    kind: input.kind,
    state: 'skipped',
    ...extra,
    rows: 0,
    undoUntil: null,
    undoable: false
  };
}

const busyReason = (value: unknown): CatalogContentBusyReason | null =>
  CATALOG_CONTENT_BUSY_REASONS.find(reason => reason === value) ?? null;

/** The feed cannot be patched as it stands (no marker, another row count, gone): a round rebuilds it. */
const FOR_A_ROUND = new Set(['PROCESS_RESULT_UNCERTAIN', 'NOT_FOUND', 'INVALID_INPUT']);

/**
 * Writes one accepted change's columns and settles it. After `CATALOG_CONTENT_OUTPUT_TRIES`
 * tries, or a feed this cannot patch, the change is left to a round.
 */
export async function runCatalogContentOutput(
  deps: CatalogContentDeps,
  plan: ChangePlan,
  owner: string,
  budgetMs = 20_000
): Promise<CatalogContentReceipt> {
  let outcome: 'applied' | 'retry' | 'round' = 'applied';
  let code: string | null = null;
  if (plan.attempts > CATALOG_CONTENT_OUTPUT_TRIES) {
    outcome = 'round';
    code = 'DELIVERY_UNAVAILABLE';
  } else if (!deps.feeds) {
    outcome = 'retry';
    code = 'STORAGE_UNAVAILABLE';
  } else {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), budgetMs);
    try {
      const cells = catalogContentCells(plan.record, plan.productCount, columnsOf(plan));
      await writeCatalogFeedCells(
        deps.feeds,
        { feedId: plan.feedId, productCount: plan.productCount },
        cells,
        controller.signal,
        () => undefined
      );
    } catch (error) {
      code = controller.signal.aborted ? 'DELIVERY_UNAVAILABLE' : mapUnknownError(error).code;
      outcome = FOR_A_ROUND.has(code) ? 'round' : 'retry';
    } finally {
      clearTimeout(timer);
    }
  }
  return receiptOf(
    await rpc(deps.service, 'service_settle_catalog_content_change', {
      p_change: plan.changeId,
      p_owner: owner,
      p_outcome: outcome,
      p_code: code
    })
  );
}

// -------------------------------------------------------------------------------------------------
// Routes

function actorScope(raw: unknown, actorId: string) {
  if (
    !isRecord(raw) ||
    !isLaunchUuid(raw.teamId) ||
    raw.expectedActorId !== actorId ||
    !isLaunchUuid(actorId)
  )
    throw new TeamFunctionError('PERMISSION_DENIED');
  return raw.teamId;
}

interface ContextEntry {
  catalogId: string;
  state: 'ok' | 'gone' | 'drive' | 'no_link';
  revision: string;
  busy: CatalogContentBusyReason | null;
  productCount: number;
  refreshTexts: boolean;
  record: CatalogContentRecord | null;
}

async function context(
  deps: CatalogContentDeps,
  teamId: string,
  actorId: string,
  catalogIds: readonly string[],
  kind: CatalogContentKind
): Promise<ContextEntry[]> {
  const value = await rpc(deps.service, 'service_catalog_content_context', {
    p_team: teamId,
    p_actor: actorId,
    p_catalogs: catalogIds,
    p_fields: kind
  });
  if (!isRecord(value) || !Array.isArray(value.catalogs))
    throw new TeamFunctionError('INVALID_RESPONSE');
  return value.catalogs.map((entry): ContextEntry => {
    if (!isRecord(entry) || !isLaunchUuid(entry.catalogId))
      throw new TeamFunctionError('INVALID_RESPONSE');
    // A catalog without a link of its own is skipped by a link action, not a broken answer for
    // all fifty (price and text do not need the link).
    const noLink =
      kind === 'link' &&
      entry.state === 'ok' &&
      isRecord(entry.record) &&
      entry.record.sourceLink === null;
    if (entry.state === 'gone' || entry.state === 'drive' || noLink)
      return {
        catalogId: entry.catalogId,
        state: noLink ? 'no_link' : (entry.state as 'gone' | 'drive'),
        revision: '',
        busy: null,
        productCount: 0,
        refreshTexts: true,
        record: null
      };
    const record = parseCatalogContentRecord(entry.record);
    if (
      entry.state !== 'ok' ||
      typeof entry.revision !== 'string' ||
      !Number.isSafeInteger(entry.productCount) ||
      (entry.busy !== null && busyReason(entry.busy) === null) ||
      !record
    )
      throw new TeamFunctionError('INVALID_RESPONSE');
    return {
      catalogId: entry.catalogId,
      state: 'ok',
      revision: entry.revision,
      busy: busyReason(entry.busy),
      productCount: entry.productCount as number,
      refreshTexts: entry.refreshTexts !== false,
      record
    };
  });
}

function planFor(entry: ContextEntry, action: CatalogContentAction, seed: string) {
  const result = planCatalogContentChange(
    {
      catalogId: entry.catalogId,
      productCount: entry.productCount,
      record: entry.record!,
      refreshTexts: entry.refreshTexts
    },
    action,
    seed
  );
  if (!result.ok) throw new TeamFunctionError(result.code);
  return result.plan;
}

async function preview(raw: unknown, actorId: string, deps: CatalogContentDeps) {
  actorScope(raw, actorId);
  const request = parseCatalogContentPreviewRequest(raw);
  if (!request) throw new TeamFunctionError('INVALID_INPUT');
  const entries = await context(
    deps,
    request.teamId,
    actorId,
    request.catalogIds,
    request.action.kind
  );
  const byId = new Map(entries.map(entry => [entry.catalogId, entry]));
  const catalogs: CatalogContentPreviewCatalog[] = [];
  const examples: CatalogContentExample[] = [];
  const problems: CatalogContentProblem[] = [];
  let problemCount = 0;
  const found: CatalogContentFound = { link: 0, title: 0, description: 0, price: 0 };
  const totals = { catalogs: 0, rows: 0 };
  for (const catalogId of request.catalogIds) {
    const entry = byId.get(catalogId);
    const base = { catalogId, revision: entry?.revision ?? '', rows: entry?.productCount ?? 0 };
    if (!entry || entry.state !== 'ok' || entry.busy) {
      catalogs.push({
        ...base,
        state: 'skipped',
        reason: !entry ? 'gone' : entry.state === 'ok' ? entry.busy! : entry.state,
        changedRows: 0,
        problems: 0,
        disablesRefreshTexts: false
      });
      continue;
    }
    const plan = planFor(entry, request.action, request.seed);
    problemCount += plan.problems.length;
    for (const place of CATALOG_CONTENT_PLACES) found[place] += plan.found?.[place] ?? 0;
    for (const problem of plan.problems)
      if (problems.length < CATALOG_CONTENT_PROBLEMS_MAX) problems.push(problem);
    const ready = plan.changedRows > 0 || plan.disablesRefreshTexts;
    if (ready && plan.problems.length === 0) {
      totals.catalogs += 1;
      totals.rows += plan.changedRows;
      for (const example of plan.examples)
        if (examples.length < CATALOG_CONTENT_EXAMPLES_MAX) examples.push(example);
    }
    // One rule: a catalog with a problem changes nothing — every count of it is 0.
    const clean = plan.problems.length === 0;
    catalogs.push({
      ...base,
      state: ready && clean ? 'ready' : 'nothing',
      changedRows: clean ? plan.changedRows : 0,
      problems: plan.problems.length,
      disablesRefreshTexts: clean && plan.disablesRefreshTexts
    });
  }
  return {
    catalogs,
    totals,
    examples,
    problems,
    problemCount,
    ...(request.action.kind === 'find' ? { found } : {})
  } satisfies CatalogContentPreview;
}

/** What `begin` / `undo-begin` answered: a change to write, or a word for the receipt. */
async function settleAnswer(
  deps: CatalogContentDeps,
  answer: unknown,
  owner: string,
  input: ReceiptInput
): Promise<CatalogContentReceipt> {
  if (!isRecord(answer)) throw new TeamFunctionError('INVALID_RESPONSE');
  if (answer.state === 'busy') {
    const reason = busyReason(answer.reason);
    if (!reason) throw new TeamFunctionError('INVALID_RESPONSE');
    return skipped(input, { reason });
  }
  if (answer.state === 'nothing') return skipped(input, { code: 'NO_CHANGE' });
  // A settled change or undo, answered from the journal without a lock (20270127100000).
  if (answer.state === 'done') return receiptOf(answer.receipt);
  if (answer.state === 'undone' && answer.changeId === undefined) return receiptOf(answer.receipt);
  const plan = planOf(answer);
  // Settled already, or another attempt holds it: the receipt says so.
  if (plan.state !== 'accepted' || plan.leaseOwner !== owner) return plan.receipt;
  return runCatalogContentOutput(deps, plan, owner);
}

async function apply(raw: unknown, actorId: string, deps: CatalogContentDeps) {
  actorScope(raw, actorId);
  const request = parseCatalogContentApplyRequest(raw);
  if (!request) throw new TeamFunctionError('INVALID_INPUT');
  const input = {
    changeId: request.changeId,
    catalogId: request.catalogId,
    batchId: request.batchId,
    kind: request.action.kind
  };
  const owner = `content:${crypto.randomUUID()}`;
  const begin = (patch: CatalogContentPatch) =>
    rpc(deps.service, 'service_begin_catalog_content_change', {
      p_team: request.teamId,
      p_actor: actorId,
      p_catalog: request.catalogId,
      p_change: request.changeId,
      p_batch: request.batchId,
      p_owner: owner,
      p_request: {
        kind: request.action.kind,
        params: request.action,
        revision: request.revision,
        patch
      }
    });
  // A repeat (the answer was lost): the change is already in the records, so it is never planned
  // again — a plan of the changed records may hold nothing, or a problem. The database answers it
  // by its id (the patch is not part of the request it compares).
  const known = async () => {
    const value = await rpc(deps.service, 'service_catalog_content_status', {
      p_team: request.teamId,
      p_actor: actorId,
      p_changes: [request.changeId],
      p_catalog: null
    });
    if (!isRecord(value) || !Array.isArray(value.receipts))
      throw new TeamFunctionError('INVALID_RESPONSE');
    return value.receipts.length > 0 ? receiptOf(value.receipts[0]) : null;
  };
  const replay = async (receipt: CatalogContentReceipt) => {
    try {
      return await settleAnswer(deps, await begin({}), owner, input);
    } catch (error) {
      // A paused space or a trashed catalog refuses the hold before the change is looked up: the
      // change itself is what it was, and its receipt says so.
      const code = mapUnknownError(error).code;
      if (code === 'SPACE_BLOCKED' || code === 'NOT_FOUND') return receipt;
      throw error;
    }
  };
  const seen = await known();
  // Settled: its receipt is the answer — no lock, no write, one request.
  if (
    seen &&
    seen.state !== 'output_pending' &&
    seen.catalogId === request.catalogId &&
    seen.batchId === request.batchId &&
    seen.kind === request.action.kind
  )
    return seen;
  if (seen) return replay(seen);

  const [entry] = await context(
    deps,
    request.teamId,
    actorId,
    [request.catalogId],
    request.action.kind
  );
  if (!entry || entry.state === 'gone') throw new TeamFunctionError('NOT_FOUND');
  if (entry.state === 'drive' || entry.state === 'no_link')
    throw new TeamFunctionError('WRONG_STATE');
  // The context reads the records as they are now: a plan of the revision asked is the preview's.
  // Another revision is SOURCE_CHANGED in the database, so the plan of the current one is what goes.
  const plan = planFor(entry, request.action, request.batchId);
  if (plan.problems.length > 0) {
    // A first attempt may have landed between the two reads: its records now plan a problem.
    const landed = await known();
    if (landed) return replay(landed);
    throw new TeamFunctionError('INVALID_INPUT');
  }
  return settleAnswer(deps, await begin(plan.patch), owner, input);
}

async function undo(raw: unknown, actorId: string, deps: CatalogContentDeps) {
  actorScope(raw, actorId);
  const request = parseCatalogContentUndoRequest(raw);
  if (!request) throw new TeamFunctionError('INVALID_INPUT');
  // One read for both: the change given back (its catalog and batch name the undo's receipt) and
  // the undo itself, if it was asked before.
  const known = await rpc(deps.service, 'service_catalog_content_status', {
    p_team: request.teamId,
    p_actor: actorId,
    p_changes: [request.changeId, request.undoId],
    p_catalog: null
  });
  if (!isRecord(known) || !Array.isArray(known.receipts))
    throw new TeamFunctionError('INVALID_RESPONSE');
  const receipts = known.receipts.map(receiptOf);
  const original = receipts.find(receipt => receipt.changeId === request.changeId);
  const earlier = receipts.find(receipt => receipt.changeId === request.undoId);
  if (!original) throw new TeamFunctionError('NOT_FOUND');
  // A repeat of a settled undo, or a change already given back: the receipt, nothing else.
  if (earlier && earlier.undoOf === request.changeId && earlier.state !== 'output_pending')
    return earlier;
  if (!earlier && original.state === 'undone') return original;
  const owner = `content:${crypto.randomUUID()}`;
  const answer = await rpc(deps.service, 'service_begin_catalog_content_undo', {
    p_team: request.teamId,
    p_actor: actorId,
    p_change: request.changeId,
    p_undo: request.undoId,
    p_owner: owner
  });
  return settleAnswer(deps, answer, owner, {
    changeId: request.undoId,
    catalogId: original.catalogId,
    batchId: original.batchId,
    kind: 'undo'
  });
}

async function status(raw: unknown, actorId: string, deps: CatalogContentDeps) {
  actorScope(raw, actorId);
  const request = parseCatalogContentStatusRequest(raw);
  if (!request) throw new TeamFunctionError('INVALID_INPUT');
  const value = await rpc(deps.service, 'service_catalog_content_status', {
    p_team: request.teamId,
    p_actor: actorId,
    p_changes: request.changeIds ?? null,
    p_catalog: request.catalogId ?? null
  });
  if (!isRecord(value) || !Array.isArray(value.receipts))
    throw new TeamFunctionError('INVALID_RESPONSE');
  return { receipts: value.receipts.map(receiptOf) };
}

export async function handleCatalogContent(
  action: 'preview' | 'apply' | 'undo' | 'status',
  raw: unknown,
  actorId: string,
  deps: CatalogContentDeps
) {
  if (action === 'preview') return preview(raw, actorId, deps);
  if (action === 'apply') return apply(raw, actorId, deps);
  if (action === 'undo') return undo(raw, actorId, deps);
  return status(raw, actorId, deps);
}

/** The updater's background pass: changes whose writer went away. */
export async function recoverCatalogContentChanges(input: {
  service: ServiceRpcClient;
  feeds: CatalogFeedStore | null;
  owner: string;
}): Promise<{ attempted: number; applied: number }> {
  const { data, error } = await input.service.rpc('service_due_catalog_content_changes', {
    p_owner: input.owner,
    p_limit: 3
  });
  // A stack without the migration has nothing to recover.
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') return { attempted: 0, applied: 0 };
    throw new TeamFunctionError('DELIVERY_UNAVAILABLE', { retryable: true });
  }
  if (!Array.isArray(data)) throw new TeamFunctionError('INVALID_RESPONSE');
  let applied = 0;
  for (const entry of data) {
    try {
      const receipt = await runCatalogContentOutput(input, planOf(entry), input.owner, 15_000);
      if (receipt.state === 'applied') applied++;
    } catch (cause) {
      console.error('[catalog-content] recovery attempt', mapUnknownError(cause).code);
    }
  }
  return { attempted: data.length, applied };
}
