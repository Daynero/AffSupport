import {
  parseCatalogSheetSaveRequest,
  type CatalogSheetReceipt
} from '../../../packages/shared/dist/team/catalog-sheet.js';
import { isLaunchUuid } from '../../../packages/shared/dist/team/launches.js';
import {
  TEAM_ERROR_CODES,
  type TeamErrorCode
} from '../../../packages/shared/dist/team/transport.js';
import {
  catalogFeedKey,
  parseCatalogFeedCsv,
  writeCatalogFeed,
  type CatalogFeedStore
} from '../_shared/catalog-feed.ts';
import {
  parseSheetCells,
  patchSheetRows,
  sheetCellUpdates,
  sheetCellsHold,
  sheetRowsOf,
  sheetWritesRefusal,
  SHEET_COLUMN_INDEX,
  SHEET_READ_COLUMNS,
  type SheetCell
} from '../_shared/catalog-sheet.ts';
import type { ServiceRpcClient } from '../_shared/credentials.ts';
import type { GoogleDriveClient } from '../_shared/drive.ts';
import { TeamFunctionError, mapUnknownError } from '../_shared/errors.ts';
import {
  PRODUCT_CATALOG_SHEET_NAME,
  PRODUCT_CATALOG_TEMPLATE,
  SPREADSHEET_MIME_TYPE
} from '../_shared/product-catalog.ts';
import { isRecord } from '../_shared/validation.ts';

/**
 * 081: the catalog sheet editor's server side.
 *
 * - read: the products as the catalog's sheet holds them now (the feed of an R2 space, the Google
 *   sheet of a Drive space). An edit is one-off (owner, 2026-12-05): the next update rebuilds
 *   every cell.
 * - save: accepted in the database under the catalog's updater lease (rounds skip a leased
 *   catalog), then only the named cells are written — the feed keeps its marker, the sheet its
 *   developer metadata, so the video publication's chain of markers is never broken — read back,
 *   and settled. A save whose writer goes away is finished by the updater's background pass.
 */

type SheetDrive = Pick<
  GoogleDriveClient,
  | 'getFile'
  | 'getNativeSpreadsheetSheetsAndMarkers'
  | 'readNativeCatalogColumns'
  | 'writeNativeSpreadsheetCells'
>;

export interface CatalogSheetIoDeps {
  service: ServiceRpcClient;
  /** The public catalog bucket; null where the stack has no R2. */
  feeds: CatalogFeedStore | null;
  driveFor(credentialId: string): Promise<SheetDrive>;
}

export type Location =
  | { backend: 'r2'; feedId: string; productCount: number; kind: 'video' | 'image' }
  | {
      backend: 'drive';
      fileId: string;
      resourceKey: string | null;
      credentialId: string;
      productCount: number;
      kind: 'video' | 'image';
    };

type DriveLocation = Extract<Location, { backend: 'drive' }>;

const uncertain = () => new TeamFunctionError('PROCESS_RESULT_UNCERTAIN');
const TEMPLATE_WIDTH = PRODUCT_CATALOG_TEMPLATE.length;

async function rpc(service: ServiceRpcClient, name: string, args: Record<string, unknown>) {
  const { data, error } = await service.rpc(name, args);
  if (error)
    throw new TeamFunctionError(
      TEAM_ERROR_CODES.find(code => code === error.message) ?? 'DELIVERY_UNAVAILABLE',
      { retryable: true }
    );
  return data;
}

export function locationOf(value: unknown): Location {
  if (!isRecord(value)) throw new TeamFunctionError('INVALID_RESPONSE');
  const productCount = value.productCount;
  const kind = value.kind === 'image' ? 'image' : 'video';
  if (!Number.isSafeInteger(productCount) || (productCount as number) < 1)
    throw new TeamFunctionError('INVALID_RESPONSE');
  if (value.backend === 'r2' && typeof value.feedId === 'string')
    return { backend: 'r2', feedId: value.feedId, productCount: productCount as number, kind };
  if (
    value.backend === 'drive' &&
    typeof value.fileId === 'string' &&
    typeof value.credentialId === 'string' &&
    (value.resourceKey === null || typeof value.resourceKey === 'string')
  )
    return {
      backend: 'drive',
      fileId: value.fileId,
      resourceKey: (value.resourceKey as string | null) ?? null,
      credentialId: value.credentialId,
      productCount: productCount as number,
      kind
    };
  throw new TeamFunctionError('INVALID_RESPONSE');
}

/** One Sheets read of the owner's sixty a minute; waits briefly when the budget asks to. */
async function takeSheetsRead(service: ServiceRpcClient, credentialId: string) {
  const { data } = await service.rpc('service_take_google_sheets_reads', {
    p_credential: credentialId,
    p_reads: 1,
    p_max_wait_ms: 3000
  });
  const waitMs = Number(data);
  if (Number.isFinite(waitMs) && waitMs > 0) {
    if (waitMs > 3000) throw new TeamFunctionError('RATE_LIMITED', { retryable: true });
    await new Promise(resolve => setTimeout(resolve, waitMs));
  }
}

// ---------------------------------------------------------------------------------------------
// R2 feed

export async function readFeed(
  store: CatalogFeedStore,
  feedId: string,
  count: number,
  signal: AbortSignal
) {
  const held = await store.readFeed(catalogFeedKey(feedId), signal);
  if (!held) throw new TeamFunctionError('NOT_FOUND');
  const rows = parseCatalogFeedCsv(new TextDecoder('utf-8', { fatal: true }).decode(held.bytes));
  if (
    rows.length !== count + 2 ||
    rows.some(row => row.length !== TEMPLATE_WIDTH) ||
    PRODUCT_CATALOG_TEMPLATE.some((column, index) => rows[1]![index] !== column.key)
  )
    throw uncertain();
  return { rows, marker: held.marker, etag: held.etag };
}

// ---------------------------------------------------------------------------------------------
// Google sheet

async function catalogTab(deps: CatalogSheetIoDeps, drive: SheetDrive, location: DriveLocation) {
  await takeSheetsRead(deps.service, location.credentialId);
  const { sheets } = await drive.getNativeSpreadsheetSheetsAndMarkers(
    location.fileId,
    'soty_catalog_editor'
  );
  // A renamed tab is still the catalog when it is the only one (the round renames it back).
  const tab =
    sheets.find(sheet => sheet.title === PRODUCT_CATALOG_SHEET_NAME) ??
    (sheets.length === 1 ? sheets[0] : undefined);
  if (!tab) throw new TeamFunctionError('SOURCE_CHANGED');
  return tab;
}

async function readSheet(
  deps: CatalogSheetIoDeps,
  drive: SheetDrive,
  location: DriveLocation,
  columns: readonly number[]
) {
  const tab = await catalogTab(deps, drive, location);
  await takeSheetsRead(deps.service, location.credentialId);
  const read = await drive.readNativeCatalogColumns({
    fileId: location.fileId,
    sheetName: tab.title,
    columns,
    rowCount: tab.rowCount,
    expectedRows: location.productCount + 2,
    tolerant: true
  });
  if (
    read.length !== columns.length ||
    read.some(cells => cells.length !== location.productCount + 2)
  )
    throw uncertain();
  const rows = Array.from({ length: location.productCount + 2 }, () =>
    Array.from({ length: TEMPLATE_WIDTH }, () => '')
  );
  columns.forEach((column, index) =>
    read[index]!.forEach((value, row) => (rows[row]![column] = value))
  );
  return { tab, rows };
}

async function liveSheet(drive: SheetDrive, location: DriveLocation) {
  const file = await drive.getFile(location.fileId, location.resourceKey);
  if (file.trashed) throw new TeamFunctionError('NOT_FOUND');
  if (file.mimeType !== SPREADSHEET_MIME_TYPE) throw new TeamFunctionError('SOURCE_CHANGED');
  return file;
}

// ---------------------------------------------------------------------------------------------
// Read and write

export async function readCatalogSheetRows(
  deps: CatalogSheetIoDeps,
  location: Location,
  signal: AbortSignal
): Promise<string[][]> {
  if (location.backend === 'r2') {
    if (!deps.feeds) throw new TeamFunctionError('STORAGE_UNAVAILABLE', { retryable: true });
    return (await readFeed(deps.feeds, location.feedId, location.productCount, signal)).rows;
  }
  const drive = await deps.driveFor(location.credentialId);
  await liveSheet(drive, location);
  const { rows } = await readSheet(
    deps,
    drive,
    location,
    SHEET_READ_COLUMNS.map(key => SHEET_COLUMN_INDEX[key])
  );
  return rows;
}

/**
 * Writes the save's cells and reads them back. `onIssued` is called right before the first write
 * reaches the provider: a failure after it has an unknown outcome, never a definite refusal.
 */
export async function writeCatalogSheetCells(
  deps: CatalogSheetIoDeps,
  location: Location,
  writes: readonly SheetCell[],
  signal: AbortSignal,
  onIssued: () => void
): Promise<void> {
  if (location.backend === 'r2') {
    const store = deps.feeds;
    if (!store) throw new TeamFunctionError('STORAGE_UNAVAILABLE', { retryable: true });
    const current = await readFeed(store, location.feedId, location.productCount, signal);
    // A feed without a marker is not one Soty wrote; a new marker would break the chain the
    // video publication checks.
    if (!current.marker) throw uncertain();
    const refusal = sheetWritesRefusal(current.rows, writes, location.productCount);
    if (refusal) throw new TeamFunctionError(refusal);
    const patched = patchSheetRows(current.rows, writes);
    onIssued();
    await writeCatalogFeed(
      store,
      {
        feedId: location.feedId,
        rows: patched.map(row => row.map(value => ({ t: 'string' as const, v: value }))),
        marker: current.marker,
        // A publication written since the read above keeps its links: the retry reads them.
        ...(current.etag ? { ifMatch: current.etag } : {})
      },
      signal
    );
    const after = await readFeed(store, location.feedId, location.productCount, signal);
    if (after.marker !== current.marker || !sheetCellsHold(after.rows, writes))
      throw new TeamFunctionError('DELIVERY_UNAVAILABLE', { retryable: true });
    return;
  }
  const drive = await deps.driveFor(location.credentialId);
  const file = await liveSheet(drive, location);
  if (file.capabilities.canModifyContent !== true) throw new TeamFunctionError('PERMISSION_DENIED');
  const tab = await catalogTab(deps, drive, location);
  if (writes.some(write => write.row + 2 >= tab.rowCount))
    throw new TeamFunctionError('SOURCE_CHANGED');
  // An ID or a removal is checked against the whole catalog: IDs stay apart, one product stays
  // shown. Other cells need no read before they are written.
  if (writes.some(write => write.column === 'id' || write.column === 'availability')) {
    const { rows: before } = await readSheet(deps, drive, location, [
      SHEET_COLUMN_INDEX.id,
      SHEET_COLUMN_INDEX.availability
    ]);
    const refusal = sheetWritesRefusal(before, writes, location.productCount);
    if (refusal) throw new TeamFunctionError(refusal);
  }
  onIssued();
  for (const updates of sheetCellUpdates(writes, tab.sheetId))
    await drive.writeNativeSpreadsheetCells({ fileId: location.fileId, updates });
  const touched = [
    ...new Set([SHEET_COLUMN_INDEX.id, ...writes.map(w => SHEET_COLUMN_INDEX[w.column])])
  ];
  // The tolerant reader takes two to eight columns in one request.
  const columns = touched.length >= 2 ? touched : [...touched, SHEET_COLUMN_INDEX.title];
  const { rows } = await readSheet(deps, drive, location, [...new Set(columns)]);
  if (!sheetCellsHold(rows, writes))
    throw new TeamFunctionError('DELIVERY_UNAVAILABLE', { retryable: true });
}

/** One cell of the feed, named by its template column key (`PRODUCT_CATALOG_TEMPLATE[].key`). */
export interface FeedCell {
  /** The product's position, from 0. */
  row: number;
  key: string;
  value: string;
}

/**
 * 091 wave 5: writes cells of an R2 feed addressed by template column key — any column, where
 * `SheetCell` names only the editor's seven — the way the editor writes its own: read, the marker
 * kept (the video publication's chain of markers), written, read back. A feed already holding
 * every value is left alone. `onIssued` as in `writeCatalogSheetCells`.
 */
export async function writeCatalogFeedCells(
  store: CatalogFeedStore,
  location: { feedId: string; productCount: number },
  cells: readonly FeedCell[],
  signal: AbortSignal,
  onIssued: () => void
): Promise<{ written: boolean }> {
  const columns = new Map(PRODUCT_CATALOG_TEMPLATE.map((column, index) => [column.key, index]));
  if (
    cells.some(
      cell =>
        !columns.has(cell.key) ||
        !Number.isSafeInteger(cell.row) ||
        cell.row < 0 ||
        cell.row >= location.productCount
    )
  )
    throw new TeamFunctionError('INVALID_INPUT');
  const current = await readFeed(store, location.feedId, location.productCount, signal);
  if (!current.marker) throw uncertain();
  const hold = (rows: readonly (readonly string[])[]) =>
    cells.every(cell => rows[cell.row + 2]![columns.get(cell.key)!] === cell.value);
  if (hold(current.rows)) return { written: false };
  const patched = current.rows.map(row => [...row]);
  for (const cell of cells) patched[cell.row + 2]![columns.get(cell.key)!] = cell.value;
  onIssued();
  await writeCatalogFeed(
    store,
    {
      feedId: location.feedId,
      rows: patched.map(row => row.map(value => ({ t: 'string' as const, v: value }))),
      marker: current.marker,
      // Only over the feed just read: a round (or anyone) writing in between is 412 →
      // DELIVERY_UNAVAILABLE, a retry that reads the new feed. No etag: as before, unconditional.
      ...(current.etag ? { ifMatch: current.etag } : {})
    },
    signal
  );
  const after = await readFeed(store, location.feedId, location.productCount, signal);
  if (after.marker !== current.marker || !hold(after.rows))
    throw new TeamFunctionError('DELIVERY_UNAVAILABLE', { retryable: true });
  return { written: true };
}

interface EditPlan {
  editId: string;
  state: string;
  leaseOwner: string | null;
  writes: SheetCell[];
  location: Location;
  receipt?: CatalogSheetReceipt;
}

function planOf(value: unknown): EditPlan {
  if (!isRecord(value) || !isLaunchUuid(value.editId) || typeof value.state !== 'string')
    throw new TeamFunctionError('INVALID_RESPONSE');
  const writes = parseSheetCells(value.writes);
  if (!writes) throw new TeamFunctionError('INVALID_RESPONSE');
  return {
    editId: value.editId,
    state: value.state,
    leaseOwner: typeof value.leaseOwner === 'string' ? value.leaseOwner : null,
    writes,
    location: locationOf(value),
    ...(isRecord(value.receipt) ? { receipt: receiptOf(value.receipt) } : {})
  };
}

function receiptOf(value: unknown): CatalogSheetReceipt {
  if (
    !isRecord(value) ||
    !isLaunchUuid(value.editId) ||
    !['accepted', 'saved', 'failed'].includes(value.state as string) ||
    typeof value.revision !== 'string'
  )
    throw new TeamFunctionError('INVALID_RESPONSE');
  const code = TEAM_ERROR_CODES.find(known => known === value.errorCode) ?? null;
  return {
    editId: value.editId,
    state: value.state as CatalogSheetReceipt['state'],
    errorCode:
      value.errorCode === null ? null : ((code ?? 'PROCESS_RESULT_UNCERTAIN') as TeamErrorCode),
    revision: value.revision
  };
}

const REFUSALS = ['PERMISSION_DENIED', 'NOT_FOUND', 'SOURCE_CHANGED', 'INVALID_INPUT'];

/** Writes one accepted save and settles it. Returns the receipt. */
export async function runCatalogSheetEdit(
  deps: CatalogSheetIoDeps,
  plan: EditPlan,
  owner: string,
  budgetMs = 20_000
): Promise<CatalogSheetReceipt> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  let issued = false;
  let outcome: 'saved' | 'failed' | 'retry' = 'saved';
  let code: string | null = null;
  try {
    await writeCatalogSheetCells(deps, plan.location, plan.writes, controller.signal, () => {
      issued = true;
    });
  } catch (error) {
    code = controller.signal.aborted ? 'DELIVERY_UNAVAILABLE' : mapUnknownError(error).code;
    outcome = !issued && REFUSALS.includes(code) ? 'failed' : 'retry';
  } finally {
    clearTimeout(timer);
  }
  const settled = await rpc(deps.service, 'service_settle_catalog_sheet_edit', {
    p_edit: plan.editId,
    p_owner: owner,
    p_outcome: outcome,
    p_code: code
  });
  return receiptOf(settled);
}

function scope(raw: unknown, actorId: string) {
  if (
    !isRecord(raw) ||
    !isLaunchUuid(raw.teamId) ||
    !isLaunchUuid(raw.catalogId) ||
    raw.expectedActorId !== actorId ||
    !isLaunchUuid(actorId)
  )
    throw new TeamFunctionError('PERMISSION_DENIED');
  return { teamId: raw.teamId, catalogId: raw.catalogId };
}

export async function handleCatalogSheet(
  action: 'read' | 'save' | 'status',
  raw: unknown,
  actorId: string,
  deps: CatalogSheetIoDeps
) {
  const { teamId, catalogId } = scope(raw, actorId);
  if (action === 'read') {
    const context = await rpc(deps.service, 'service_catalog_sheet_context', {
      p_team: teamId,
      p_catalog: catalogId,
      p_actor: actorId
    });
    const location = locationOf(context);
    const c = context as Record<string, unknown>;
    if (typeof c.revision !== 'string' || typeof c.busy !== 'boolean')
      throw new TeamFunctionError('INVALID_RESPONSE');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const rows = await readCatalogSheetRows(deps, location, controller.signal);
      return {
        catalogId,
        backend: location.backend,
        kind: location.kind,
        revision: c.revision,
        busy: c.busy,
        rows: sheetRowsOf(rows, location.productCount),
        // Always empty since edits stopped being pinned; kept so a page still open on the
        // previous web build reads the answer.
        pins: []
      };
    } finally {
      clearTimeout(timer);
    }
  }
  if (action === 'status') {
    if (!isRecord(raw) || !isLaunchUuid(raw.editId)) throw new TeamFunctionError('INVALID_INPUT');
    return receiptOf(
      await rpc(deps.service, 'service_catalog_sheet_edit_status', {
        p_team: teamId,
        p_catalog: catalogId,
        p_actor: actorId,
        p_edit: raw.editId
      })
    );
  }
  const request = parseCatalogSheetSaveRequest(raw);
  if (!request) throw new TeamFunctionError('INVALID_INPUT');
  const owner = `sheet-save:${crypto.randomUUID()}`;
  const plan = planOf(
    await rpc(deps.service, 'service_begin_catalog_sheet_edit', {
      p_team: teamId,
      p_catalog: catalogId,
      p_actor: actorId,
      p_edit: request.editId,
      p_owner: owner,
      p_request: {
        revision: request.revision,
        productCount: request.productCount,
        changes: request.changes
      }
    })
  );
  // Settled already, nothing to write, or another attempt holds it: the receipt says so.
  if (plan.state !== 'accepted' || plan.leaseOwner !== owner)
    return (
      plan.receipt ??
      receiptOf({ editId: plan.editId, state: 'accepted', errorCode: null, revision: '' })
    );
  return runCatalogSheetEdit(deps, plan, owner);
}

/** The updater's background pass: saves whose writer went away. */
export async function recoverCatalogSheetEdits(input: {
  service: ServiceRpcClient;
  feeds: CatalogFeedStore | null;
  driveFor(credentialId: string): Promise<SheetDrive>;
  owner: string;
}): Promise<{ attempted: number; saved: number }> {
  const { data, error } = await input.service.rpc('service_due_catalog_sheet_edits', {
    p_owner: input.owner,
    p_limit: 3
  });
  // A stack without the editor's migration has nothing to recover.
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') return { attempted: 0, saved: 0 };
    throw new TeamFunctionError('DELIVERY_UNAVAILABLE', { retryable: true });
  }
  if (!Array.isArray(data)) throw new TeamFunctionError('INVALID_RESPONSE');
  let saved = 0;
  for (const entry of data) {
    try {
      const receipt = await runCatalogSheetEdit(input, planOf(entry), input.owner, 15_000);
      if (receipt.state === 'saved') saved++;
    } catch (cause) {
      console.error('[catalog-sheet] recovery attempt', mapUnknownError(cause).code);
    }
  }
  return { attempted: data.length, saved };
}
