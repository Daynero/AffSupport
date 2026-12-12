import { createCatalogContentDraw } from '../../../packages/shared/dist/team/catalog-content.js';
import {
  isPublishedCatalogImage,
  isGlobalCatalogImage,
  type PublishedCatalogImage
} from '../../../packages/shared/dist/team/catalog-global-images.js';
import {
  catalogImageUrl,
  catalogImageName,
  automaticCatalogImageFacts,
  catalogImageFacts,
  catalogImageRequirements,
  rowImageFacts,
  catalogImagesInRows,
  pairCatalogImageRow,
  legacyImage,
  type CatalogDrawnImage,
  type CatalogImageDrawOptions
} from '../_shared/catalog-image-rows.ts';
import { catalogIdsOf, rebuildCatalogRows, retryDelaySeconds } from '../_shared/catalog-updater.ts';
import type { GoogleDriveClient } from '../_shared/drive.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { createCatalogImageSharer } from '../_shared/catalog-image-sharing.ts';
import {
  PRODUCT_CATALOG_TEMPLATE,
  PRODUCT_CATALOG_SHEET_NAME,
  SPREADSHEET_MIME_TYPE,
  DRIVE_PRODUCT_COUNT_MAX,
  PRODUCT_COUNT_MAX,
  randomPrice,
  automaticCatalogRow,
  catalogBlockOrder,
  catalogCreativeSnapshot,
  catalogGrownRowCreatives,
  parseCatalogCreativeLayout,
  parseCatalogRowRecipe,
  takeMatchingText,
  type CatalogCreativeLayout,
  type Cell,
  type ProductCatalogRowDetails,
  type ProductCatalogRowValues,
  type ProductCatalogSettingsValues
} from '../_shared/product-catalog.ts';
import { drawProductDetails, garmentOf, inventedBrand } from '../_shared/product-details.ts';
import { isRecord } from '../_shared/validation.ts';
import { buildXlsx } from '../_shared/xlsx.ts';
import type { CatalogFeedUpdater } from './feed-writer.ts';

/**
 * One tick of the catalog updater (feature 023).
 *
 * Opens the rounds that are due, then claims sheets and rewrites each in place with its IDs moved
 * one update on, a few at a time, until the time budget is spent. A sheet that fails is retried
 * on its own back-off and never holds the others; a sheet whose lease was lost is left to whoever
 * holds it now. Everything outside this file — the database, Drive, the clock — arrives as deps.
 *
 * With re-stitching (delivery 2) a sheet whose spare copy is ready is written with the spare's link,
 * and the completion swaps the copies; without a ready spare it keeps the copy it points at. Copies
 * the database has retired are then deleted for good — only those, by the ids it hands out.
 */

const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PARALLEL = 3;
// Refreshing and verifying a large picture pool can legitimately take longer than a minute.
// Five minutes is the database's cap and keeps another worker from rewriting the same sheet.
const LEASE_SECONDS = 300;
const RETIRED_LIMIT = 10;
const ORPHAN_LIMIT = 10;
// Sheets reads of one nonvideo update: tabs with the marker, the preserved column before the
// write; the marker and the column after it. An image catalog keeps a second column.
const SHEETS_READS = { video: 4, image: 6 } as const;
// Reading the ID column of a sheet the records name no IDs for: its tabs, then the column.
const SHEET_ID_READS = 2;
// A wait this short is reserved and slept through in place (the next caller waits behind it);
// a longer one hands the round back until then. Claims stop after the tick's budget, so one
// request still ends well inside the dispatcher's sixty seconds.
const INLINE_SHEETS_WAIT_MS = 25_000;
// Google's «slow down» without a Retry-After: the per-minute quota is the usual cause.
const RATE_LIMITED_PAUSE_MS = 30_000;

/** The Drive owner's Sheets minute is spent: the round waits, it has not failed. */
class SheetsBudgetSpent extends Error {
  constructor(readonly waitMs: number) {
    super('SHEETS_BUDGET_SPENT');
  }
}

/** Take the reads of one update, sleeping through a reserved short wait and no more. */
async function takeSheetsReads(
  deps: CatalogUpdaterDeps,
  item: ClaimedCatalog,
  reads: number = SHEETS_READS[item.creatives?.kind === 'image' ? 'image' : 'video']
): Promise<void> {
  if (!deps.takeSheetsReads) return;
  const maxWaitMs = deps.sleep ? INLINE_SHEETS_WAIT_MS : 0;
  const waitMs = await deps.takeSheetsReads(item.credentialId, reads, maxWaitMs);
  if (waitMs <= 0) return;
  if (waitMs > maxWaitMs || !deps.sleep) throw new SheetsBudgetSpent(waitMs);
  await deps.sleep(waitMs);
}

/**
 * The IDs the catalog's products carry now, for a round that keeps them; null when nothing can
 * say. The records come first. A catalog last written before IDs were recorded is read back:
 * a feed from itself, a sheet from its ID column. What comes back is used only when it names
 * every product once, so a column someone edited by hand never stops the update: the round
 * then writes fresh IDs, says so in its changes, and records them for the next round to keep.
 * A read that fails is another matter: it fails the round, which is retried.
 */
async function currentProductIds(
  deps: CatalogUpdaterDeps,
  item: ClaimedCatalog,
  recorded: readonly string[] | null,
  nonVideo: CatalogNonVideoUpdate | undefined,
  feeds: CatalogFeedUpdater | undefined
): Promise<string[] | null> {
  const count = item.productCount;
  const known = catalogIdsOf(recorded, count) ?? catalogIdsOf(nonVideo?.productIds, count);
  if (known) return known;
  if (feeds) return catalogIdsOf(await feeds.productIds?.(item), count);
  if (nonVideo || !deps.readSheetIds) return null;
  await takeSheetsReads(deps, item, SHEET_ID_READS);
  return catalogIdsOf(await deps.readSheetIds(item), count);
}

export type UpdaterDrive = Pick<
  GoogleDriveClient,
  | 'getFile'
  | 'updateConvertedFile'
  | 'deleteFile'
  | 'updateFileMetadata'
  | 'listAnyonePermissions'
  | 'createAnyoneReaderPermission'
>;

export interface ClaimedCatalog {
  randomLinkVariation?: boolean;
  catalogId: string;
  attempts: number;
  imageAttemptId?: string;
  updateCount: number;
  productCount: number;
  sourceLink: string;
  videoLink: string;
  settings: ProductCatalogSettingsValues;
  /** Each row's own values, when the catalog was made from pools (024). */
  rows?: ProductCatalogRowValues[];
  /** The space whose picture pool a refresh draws from. */
  teamId?: string | null;
  /** Draw the rows' pictures afresh at this update (024, on unless turned off). */
  refreshImages?: boolean;
  globalImages?: boolean;
  /** Draw fresh names, texts and prices at this update (024 US21, on unless turned off). */
  refreshTexts?: boolean;
  /** The space's price range, for a row whose price is drawn again. */
  priceRange?: { min: number; max: number } | null;
  /** Add one to five products at this update (024 US22, off unless turned on). */
  growProducts?: boolean;
  driveFileId: string;
  resourceKey: string | null;
  credentialId: string;
  /** The in-use re-stitched copy's link, when the sheet points at one. */
  currentVideoLink: string | null;
  /** The spare to swap to at this update, when one is ready. */
  spare: { materialId: string; link: string } | null;
  /** 062: the catalog's creatives from its snapshot; absent for a catalog from before. */
  creatives?: CatalogCreativeLayout;
  /**
   * 057: the catalog of an R2 space keeps a feed, not a sheet. Its Drive fields are empty and
   * nothing about it goes through Drive or Sheets: the round writes the whole feed.
   */
  feed?: { feedId: string; revision: number };
}

export interface RetiredCopy {
  materialId: string;
  driveFileId: string;
  credentialId: string;
}

/** Prepared only from scoped hosted authority and actual stored cells. It never
 * substitutes an accepted-but-unpublished URL or treats missing history as blank. */
export interface CatalogNonVideoUpdate {
  contextToken: string;
  productCount: number;
  videoCells: readonly string[];
  /** 062: H cells of an image catalog, as stored; only the publication lane writes them. */
  imageCells?: readonly string[];
  recipeRowIds?: readonly string[];
  /** The ID cells as stored, for a catalog that keeps its IDs and has none on record. */
  productIds?: readonly string[];
  write(rows: Cell[][], marker: string): Promise<void>;
  verify(marker: string): Promise<void>;
}

export interface CatalogUpdateContentRecipe {
  contentPolicyVersion: 1;
  productCount: number;
  automaticRowCount: number;
  retainedRowCount: number;
  rows: ProductCatalogRowValues[];
}
export interface CatalogUpdateContentContext {
  attemptId: string;
  baseSignature: string;
  recipe: CatalogUpdateContentRecipe | null;
}
export function parseCatalogUpdateContentContext(value: unknown): CatalogUpdateContentContext {
  if (
    !isRecord(value) ||
    typeof value.attemptId !== 'string' ||
    !value.attemptId ||
    typeof value.baseSignature !== 'string' ||
    !value.baseSignature
  )
    throw new TeamFunctionError('INVALID_RESPONSE');
  if (value.recipe === null)
    return { attemptId: value.attemptId, baseSignature: value.baseSignature, recipe: null };
  const r = value.recipe;
  const rows = isRecord(r) ? parseCatalogRowRecipe(r.rows) : null;
  if (
    !isRecord(r) ||
    !rows ||
    r.contentPolicyVersion !== 1 ||
    r.productCount !== rows.length ||
    typeof r.automaticRowCount !== 'number' ||
    !Number.isSafeInteger(r.automaticRowCount) ||
    r.automaticRowCount < 0 ||
    typeof r.retainedRowCount !== 'number' ||
    !Number.isSafeInteger(r.retainedRowCount) ||
    r.retainedRowCount < 0 ||
    r.automaticRowCount + r.retainedRowCount !== rows.length
  )
    throw new TeamFunctionError('INVALID_RESPONSE');
  return {
    attemptId: value.attemptId,
    baseSignature: value.baseSignature,
    recipe: {
      contentPolicyVersion: 1,
      productCount: rows.length,
      automaticRowCount: r.automaticRowCount,
      retainedRowCount: r.retainedRowCount,
      rows
    }
  };
}

export interface CatalogUpdaterDeps {
  readContentRecipe?(catalogId: string): Promise<CatalogUpdateContentContext>;
  freezeContentRecipe?(
    catalogId: string,
    baseSignature: string,
    recipe: CatalogUpdateContentRecipe
  ): Promise<CatalogUpdateContentContext>;

  workerId: string;
  /** 057: where a catalog with a feed is written; such a round fails retryably without it. */
  feeds?: CatalogFeedUpdater;
  /** New publication policies cannot be interpreted by a legacy video writer.
   * False is a known hold, never permission to substitute a metadata URL. */
  authorizeLegacyVideoWrite?(catalogId: string): Promise<boolean>;
  prepareNonVideoUpdate?(item: ClaimedCatalog): Promise<CatalogNonVideoUpdate>;
  /** Current single-image fallback, distinct from a catalog's historical row snapshot. */
  readImageLink?(teamId: string): Promise<string | null>;
  /**
   * The exact number of products the held round adds, frozen when the round opened; null when
   * the catalog says none and the worker draws 1–5. Absent on a stack without the setting.
   */
  readGrowCount?(catalogId: string): Promise<number | null>;
  /**
   * Null when the held round changes its IDs — the default, and every stack without the
   * setting. Otherwise the round keeps them: `ids` are the ones on record for the products
   * the catalog has, in row order, or null when the records name none.
   */
  readKeptIds?(catalogId: string): Promise<{ ids: readonly string[] | null } | null>;
  /**
   * The ID cells a Drive sheet holds now, product rows only; null when the sheet has no
   * catalog tab to read. Asked only for a catalog that keeps its IDs and has none on record.
   */
  readSheetIds?(item: ClaimedCatalog): Promise<readonly string[] | null>;
  /** Pictures from the space's pool, none repeated until the pool is spent (024). */
  drawImages?(
    teamId: string,
    count: number,
    options?: CatalogImageDrawOptions
  ): Promise<CatalogDrawnImage[]>;
  /** Names and texts from the space's pool, the same way (024, US21). */
  drawTexts?(teamId: string, count: number): Promise<Array<{ title: string; description: string }>>;
  /** 050: the catalog's R2 link for its in-use video, when the option is on and a copy is ready. */
  resolveVideoLink?(
    catalogId: string,
    sourceMaterialId: string | null
  ): Promise<
    | { kind: 'r2'; url: string; sourceMaterialId: string; sourceVersion: string }
    | { kind: 'drive' }
    | null
  >;
  /** 050: after a confirmed write, which copies this catalog now points at (set-replace). */
  confirmVideoLink?(
    catalogId: string,
    linkKind: 'drive' | 'r2',
    uses: ReadonlyArray<{ sourceMaterialId: string; sourceVersion: string }>
  ): Promise<void>;
  openRounds(): Promise<number>;
  claim(limit: number, leaseSeconds: number): Promise<unknown[]>;
  driveFor(credentialId: string): Promise<UpdaterDrive>;
  finalizeImageUses?(teamId: string, attemptId: string, delivered: boolean): Promise<void>;
  validateImageRows?(teamId: string, images: PublishedCatalogImage[]): Promise<void>;
  validateImageUses?(teamId: string, attemptId: string): Promise<void>;
  progress(catalogId: string, stage: CatalogUpdateStage): Promise<boolean>;
  beginWrite(
    catalogId: string,
    input: {
      marker: string;
      baselineVersion: string | null;
      nonVideoContextToken?: string;
      expectedCount: number;
      swappedCopy: string | null;
      became: { productCount: number; snapshot: Record<string, unknown> };
    }
  ): Promise<boolean>;
  finishWrite(catalogId: string): Promise<boolean>;
  recordChanges(
    catalogId: string,
    changes: {
      productIds: boolean;
      linksVaried: boolean;
      imagesRefreshed: boolean;
      textsRefreshed: boolean;
      productsAdded: boolean;
    }
  ): Promise<boolean>;
  complete(
    catalogId: string,
    updateCount: number,
    swappedCopy: string | null,
    /** What the sheet became (024 US22): its product count and the rows behind it. */
    became?: { productCount: number; snapshot: Record<string, unknown> }
  ): Promise<boolean>;
  retry(catalogId: string, errorCode: string, nextAttemptAt: Date): Promise<boolean>;
  unknown(catalogId: string, errorCode: string): Promise<boolean>;
  markNeedsReauth(credentialId: string): Promise<void>;
  claimRetired(limit: number): Promise<unknown[]>;
  /** Recheck authority immediately before a destructive provider request. */
  authorizeCleanup(materialId: string, kind: 'retired' | 'orphan'): Promise<boolean>;
  /** `deleted` false records one more failed try; the database gives up after five. */
  forgetCopy(materialId: string, deleted: boolean): Promise<boolean>;
  /** What a gone video left behind: its sheet and its text, a day after it went (024, US24). */
  claimOrphans?(limit: number, leaseSeconds: number): Promise<unknown[]>;
  clearOrphan?(materialId: string, trashed: boolean): Promise<boolean>;
  /** Ask for the next tick now; true when one was sent. Only called with a backlog. */
  dispatchNext?(): Promise<boolean>;
  /**
   * Take Sheets reads from the Drive owner's minute (Google allows sixty a user): 0 when
   * granted, otherwise the milliseconds until they would be — reserved when no more than
   * maxWaitMs.
   */
  takeSheetsReads?(credentialId: string, reads: number, maxWaitMs: number): Promise<number>;
  /** Hand the round back for later without counting a try or recording an error. */
  defer?(catalogId: string, nextAttemptAt: Date): Promise<boolean>;
  sleep?(ms: number): Promise<void>;
  now(): number;
  log(message: string, detail: string): void;
}

export type CatalogUpdateStage =
  'preparing' | 'refreshing' | 'building' | 'uploading' | 'verifying' | 'finalizing';

export function classifyCatalogReadback(
  file: {
    id: string;
    trashed: boolean;
    mimeType: string;
    version: string | null;
    appProperties: Record<string, string>;
  },
  expected: { fileId: string; marker: string; baselineVersion: string | null }
): 'delivered' | 'unchanged' | 'inconclusive' {
  if (file.id !== expected.fileId || file.trashed || file.mimeType !== SPREADSHEET_MIME_TYPE)
    return 'inconclusive';
  if (file.appProperties.sotyCatalogAttempt === expected.marker) return 'delivered';
  if (expected.baselineVersion !== null && file.version === expected.baselineVersion)
    return 'unchanged';
  return 'inconclusive';
}

export interface TickSummary {
  rounds: number;
  claimed: number;
  updated: number;
  failed: number;
  skipped: number;
  deletedCopies: number;
  /** Sheets and texts of deleted videos, put in Drive's bin (024, US24). */
  clearedOrphans: number;
  /**
   * The time budget ran out while rounds were still being handed out: the last claim came
   * back full and this tick updated at least one sheet. The caller dispatches the next tick
   * at once instead of leaving the rest to the minute's schedule.
   */
  backlog?: boolean;
  /** The next tick was dispatched for that backlog. */
  continued?: boolean;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function wholeNumber(value: unknown): number | null {
  const number = typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : value;
  return typeof number === 'number' && Number.isSafeInteger(number) && number >= 0 ? number : null;
}

type ShareImages = ReturnType<typeof createCatalogImageSharer>;

/** A claimed row from `service_claim_catalog_updater_items`, or null when it is not one. */
export function parseClaimedCatalog(row: unknown): ClaimedCatalog | null {
  if (!isRecord(row)) return null;
  const settings = isRecord(row.settings_snapshot) ? row.settings_snapshot : null;
  const catalogId = text(row.catalog_material_id);
  const attempts = wholeNumber(row.attempts);
  const updateCount = wholeNumber(row.update_count);
  const productCount = wholeNumber(row.product_count);
  const sourceLink = text(row.source_link);
  const videoLink = text(row.video_link);
  const driveFileId = text(row.drive_file_id);
  const credentialId = text(row.credential_id);
  const price = settings ? wholeNumber(settings.price) : null;
  const spareMaterialId = text(row.spare_material_id);
  const spareLink = text(row.spare_link);
  // 057: a feed catalog (R2 space) has no Drive file and no credential.
  const feedId = text(row.feed_id);
  const feedRevision = wholeNumber(row.feed_revision);
  const feed =
    feedId && /^[0-9a-f]{32}$/u.test(feedId) && feedRevision !== null
      ? { feedId, revision: feedRevision }
      : null;
  // 062: a damaged layout throws, and the claim is parked like any unreadable row.
  const creatives =
    settings && productCount !== null ? parseCatalogCreativeLayout(settings, productCount) : null;
  if (
    !catalogId ||
    attempts === null ||
    updateCount === null ||
    productCount === null ||
    productCount < 1 ||
    !sourceLink ||
    // An image catalog has no video (R19).
    (!videoLink && creatives?.kind !== 'image') ||
    (!feed && (!driveFileId || !credentialId)) ||
    (row.feed_id !== undefined && row.feed_id !== null && !feed) ||
    !settings ||
    typeof settings.title !== 'string' ||
    typeof settings.description !== 'string' ||
    typeof settings.imageLink !== 'string' ||
    price === null
  ) {
    return null;
  }
  const rows = parseSnapshotRows(settings.rows, productCount);
  // 062 (R34): several creatives or images hide these actions; a stored flag is ignored.
  const restricted =
    creatives !== null && (creatives.creatives.length > 1 || creatives.kind === 'image');
  // 20261231991000: several videos of a feed add products with their re-stitches.
  const grows = !restricted || (Boolean(feed) && creatives?.kind === 'video');
  return {
    catalogId,
    imageAttemptId: text(row.image_attempt_id) ?? undefined,
    globalImages: row.global_images === true,
    attempts,
    updateCount,
    productCount,
    sourceLink,
    videoLink: videoLink ?? '',
    ...(creatives ? { creatives } : {}),
    settings: {
      title: settings.title,
      description: settings.description,
      price,
      imageLink: settings.imageLink
    },
    ...(rows ? { rows } : {}),
    teamId: text(row.team_id),
    refreshImages: !restricted && row.refresh_images !== false,
    refreshTexts: row.refresh_texts !== false,
    randomLinkVariation:
      Boolean(feed) ||
      (row.random_link_variation === undefined
        ? settings.randomLinkVariation !== false
        : row.random_link_variation !== false),
    priceRange: priceRangeOf(row),
    growProducts: grows && row.grow_products === true,
    driveFileId: driveFileId ?? '',
    resourceKey: text(row.resource_key),
    credentialId: credentialId ?? '',
    currentVideoLink: text(row.current_video_link),
    spare: spareMaterialId && spareLink ? { materialId: spareMaterialId, link: spareLink } : null,
    ...(feed ? { feed } : {})
  };
}

/** The space's price range as the claim carries it; none when the space keeps no settings row. */
function priceRangeOf(row: Record<string, unknown>): { min: number; max: number } | null {
  const min = wholeNumber(row.price_min);
  const max = wholeNumber(row.price_max);
  return min === null || max === null ? null : { min, max };
}

/** A snapshot's per-row values, when they are all there and whole; otherwise none. */
function parseSnapshotRows(value: unknown, count: number): ProductCatalogRowValues[] | null {
  if (!Array.isArray(value) || value.length !== count) return null;
  const rows: ProductCatalogRowValues[] = [];
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      typeof entry.title !== 'string' ||
      typeof entry.description !== 'string' ||
      typeof entry.imageLink !== 'string' ||
      typeof entry.price !== 'number' ||
      !Number.isSafeInteger(entry.price)
    ) {
      return null;
    }
    rows.push({
      title: entry.title,
      description: entry.description,
      imageLink: entry.imageLink,
      price: entry.price,
      ...snapshotDetails(entry),
      ...(entry.contentPolicyVersion !== undefined || entry.contentVariantId !== undefined
        ? (() => {
            const parsed = parseCatalogRowRecipe([entry]);
            if (!parsed) throw new TeamFunctionError('INVALID_RESPONSE');
            return {
              contentPolicyVersion: parsed[0]!.contentPolicyVersion,
              contentVariantId: parsed[0]!.contentVariantId
            };
          })()
        : {})
    });
  }
  return rows;
}

/** The US21 details a catalog was planned with, as far as the snapshot carries them. */
function snapshotDetails(entry: Record<string, unknown>): Partial<ProductCatalogRowDetails> {
  const details: Partial<ProductCatalogRowDetails> = {};
  for (const key of DETAIL_TEXT_KEYS) {
    if (typeof entry[key] === 'string') details[key] = entry[key];
  }
  for (const key of DETAIL_NUMBER_KEYS) {
    if (typeof entry[key] === 'number' && Number.isSafeInteger(entry[key])) {
      details[key] = entry[key];
    }
  }
  if (entry.pictureImage !== undefined) {
    if (!isPublishedCatalogImage(entry.pictureImage))
      throw new TeamFunctionError('INVALID_RESPONSE');
    details.pictureImage = entry.pictureImage;
  }
  const tags = entry.tags;
  if (
    Array.isArray(tags) &&
    tags.length === 2 &&
    typeof tags[0] === 'string' &&
    typeof tags[1] === 'string'
  ) {
    details.tags = [tags[0], tags[1]];
  }
  return details;
}

const DETAIL_TEXT_KEYS = [
  'pictureName',
  'saleWindow',
  'color',
  'size',
  'material',
  'pattern',
  'gender',
  'style',
  'googleCategory',
  'fbCategory',
  'brand',
  'shippingWeight',
  'shipping',
  'videoTag',
  'videoParam'
] as const;
const DETAIL_NUMBER_KEYS = ['salePrice', 'quantity'] as const;

/**
 * Fresh pictures for the rows (024): drawn from the space's pool and shared by link. None when
 * the refresh is off. An empty pool uses the current space fallback when configured;
 * a failed pool read is not evidence of an empty pool or a successful refresh.
 */
async function refreshedRows(
  deps: CatalogUpdaterDeps,
  item: ClaimedCatalog,
  shareImages: ShareImages,
  rows: ProductCatalogRowValues[] | undefined,
  count: number,
  fallbackImageLink?: string | null
): Promise<ProductCatalogRowValues[] | undefined> {
  if ((!item.globalImages && !item.refreshImages) || !item.teamId || !deps.drawImages) return rows;
  const drawn = await deps.drawImages(item.teamId, count, {
    contractVersion: item.globalImages ? 3 : 2,
    catalogId: item.catalogId,
    attemptId: item.imageAttemptId,
    scope: 'refresh',
    ...(item.globalImages && item.refreshTexts === false
      ? { pairs: (rows ?? rowsOf(item, count)).map(catalogImageRequirements) }
      : {})
  });
  if (item.globalImages && (drawn.length !== count || !drawn.every(isGlobalCatalogImage)))
    throw new TeamFunctionError('INVALID_RESPONSE');
  if (drawn.length === 0)
    return fallbackImageLink
      ? (rows ?? rowsOf(item, count)).map(row => ({
          ...row,
          imageLink: fallbackImageLink,
          pictureName: null
        }))
      : rows;
  await shareImages(drawn.filter(legacyImage));
  /* A picture for the words this row already has (024, US27): a row named for a hoodie keeps
     being a hoodie when its picture is drawn afresh. */
  const base = rows ?? rowsOf(item, count);
  if (item.globalImages)
    return base.map((row, index) =>
      pairCatalogImageRow(row, drawn[index]!, { allowTextGeneration: item.refreshTexts !== false })
    );
  const spare = drawn.map((image, index) => ({ image, index }));
  return base.map((row, index) => {
    const wanted = garmentOf(row.title)?.name.toLowerCase() ?? null;
    const at = wanted
      ? spare.findIndex(
          candidate => catalogImageFacts(candidate.image).garment?.name.toLowerCase() === wanted
        )
      : -1;
    const chosen =
      (at >= 0 ? spare.splice(at, 1)[0] : spare.shift())?.image ?? drawn[index % drawn.length]!;
    return pairCatalogImageRow(row, chosen, { allowTextGeneration: item.refreshTexts !== false });
  });
}

const rowsOf = (item: ClaimedCatalog, count: number): ProductCatalogRowValues[] =>
  Array.from({ length: count }, (_, index) => item.rows?.[index] ?? { ...item.settings });

/**
 * The most products a catalog may be told to add at one update: all it holds (20261229200000).
 * What is added never takes the catalog past `PRODUCT_COUNT_MAX` (below).
 */
export const GROW_COUNT_MAX = PRODUCT_COUNT_MAX;

/**
 * The number `service_catalog_update_grow_count` answers: null (no number set) or 1–2 500, what
 * the database allows (20261229200000) and the page offers (`CATALOG_GROW_COUNT_MAX`). The edge
 * function refused anything past 50 and so failed every round of a catalog told to add more
 * (catalog-flow plan 2.7в). Anything else is a broken answer: the round fails and is retried,
 * rather than drawing a number the person did not ask for.
 */
export function parseGrowCount(value: unknown): number | null {
  if (value === null) return null;
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > GROW_COUNT_MAX
  )
    throw new TeamFunctionError('INVALID_RESPONSE');
  return value;
}

/**
 * The most products a catalog may grow to in its space (20261229600000): a feed catalog lives in
 * an R2 space, any other in a Google Drive space, which holds 400.
 */
export const productCountCap = (item: { feed?: unknown }): number =>
  item.feed ? PRODUCT_COUNT_MAX : DRIVE_PRODUCT_COUNT_MAX;

/**
 * One to five more products than the sheet holds — or exactly `exact` more when the catalog says
 * a number (owner, 2026-12-04) — and never past `cap`, what a catalog of its space may hold. A
 * catalog already past it (a Drive catalog made before 400 came back) keeps what it has.
 */
export function grownCount(
  productCount: number,
  grow: boolean,
  random: () => number = Math.random,
  exact: number | null = null,
  cap: number = PRODUCT_COUNT_MAX
): number {
  if (!grow) return productCount;
  const added =
    exact !== null && Number.isSafeInteger(exact) && exact >= 1 && exact <= GROW_COUNT_MAX
      ? exact
      : 1 + Math.floor(random() * 5);
  return Math.max(productCount, Math.min(cap, productCount + added));
}

/**
 * The products an update adds (024 US22).
 *
 * They are new products, so they get a name, a text and a picture of their own whatever the two
 * refresh ticks say — a row that repeated the space's fallback title would be the one thing in the
 * catalog that looks machine-made. When a pool has nothing left to give, the new rows fall back to
 * the space's single values, so the count still grows.
 */
async function addedRows(
  deps: CatalogUpdaterDeps,
  item: ClaimedCatalog,
  shareImages: ShareImages,
  count: number,
  fallbackImageLink?: string | null
): Promise<ProductCatalogRowValues[] | undefined> {
  const added = count - item.productCount;
  if (added <= 0) return item.rows;
  const base = rowsOf(item, item.productCount);
  const teamId = item.teamId;
  const [texts, images] = await Promise.all([
    teamId && deps.drawTexts ? deps.drawTexts(teamId, added) : [],
    teamId && deps.drawImages && !item.globalImages
      ? deps.drawImages(teamId, added, {
          contractVersion: 2,
          attemptId: item.imageAttemptId,
          scope: 'growth'
        })
      : []
  ]);
  const drawnImages: CatalogDrawnImage[] = images;
  await shareImages(drawnImages.filter(legacyImage));
  const brand = base[0]?.brand ?? inventedBrand();
  for (let index = 0; index < added; index += 1) {
    const text = texts[index % texts.length] ?? null;
    const image = images[index % images.length] ?? null;
    const title = text?.title ?? item.settings.title;
    const price = item.priceRange
      ? randomPrice(item.priceRange.min, item.priceRange.max)
      : item.settings.price;
    const addedRow: ProductCatalogRowValues = {
      title,
      description: text?.description ?? item.settings.description,
      imageLink: image ? catalogImageUrl(image) : (fallbackImageLink ?? item.settings.imageLink),
      price,
      ...drawProductDetails({ title, price, brand })
    };
    base.push(
      image ? pairCatalogImageRow(addedRow, image, { allowTextGeneration: true }) : addedRow
    );
  }
  return base;
}

/**
 * Fresh names, texts and prices for the rows (024, US21).
 *
 * A catalog whose every row keeps its name and its price for weeks is the same catalog however
 * often it is written. With the tick on, each row draws a new pair from the space's text pool and
 * a new price from its range, and the details that follow a name — its colour, its fabric, its
 * category — are worked out again from the new name. Off, or with nothing to draw, the rows keep
 * what they had.
 */
async function drawRefreshedTexts(
  deps: CatalogUpdaterDeps,
  item: ClaimedCatalog,
  count: number
): Promise<Array<{ title: string; description: string }>> {
  if (!item.refreshTexts || !item.teamId || !deps.drawTexts) return [];
  try {
    return await deps.drawTexts(item.teamId, count);
  } catch {
    return [];
  }
}

function refreshedTexts(
  item: ClaimedCatalog,
  rows: ProductCatalogRowValues[] | undefined,
  count: number,
  drawn: Array<{ title: string; description: string }>
): ProductCatalogRowValues[] | undefined {
  if (drawn.length === 0) return rows;
  const base = rows ?? rowsOf(item, count);
  const brand = base[0]?.brand ?? inventedBrand();
  const spare = [...drawn];
  return base.map((row, index) => {
    /* Words for the picture this row shows (024, US27): the picture is not drawn again here,
       so the name has to be chosen for it rather than taken in turn. */
    const facts = rowImageFacts(row);
    const text = takeMatchingText(spare, facts) ?? drawn[index % drawn.length]!;
    const price = item.priceRange
      ? randomPrice(item.priceRange.min, item.priceRange.max)
      : row.price;
    const refreshed: ProductCatalogRowValues = {
      ...row,
      title: text.title,
      description: text.description,
      price,
      ...drawProductDetails({ title: text.title, price, brand, pictureColor: facts.color }),
      pictureName: row.pictureName ?? null
    };
    return row.pictureImage
      ? pairCatalogImageRow(refreshed, row.pictureImage, { allowTextGeneration: true })
      : refreshed;
  });
}

export function parseRetiredCopy(row: unknown): RetiredCopy | null {
  if (!isRecord(row)) return null;
  const materialId = text(row.material_id);
  const driveFileId = text(row.drive_file_id);
  const credentialId = text(row.credential_id);
  return materialId && driveFileId && credentialId
    ? { materialId, driveFileId, credentialId }
    : null;
}

interface OrphanFile {
  materialId: string;
  driveFileId: string;
  credentialId: string;
  name: string;
}

function parseOrphan(row: unknown): OrphanFile | null {
  if (!isRecord(row)) return null;
  const materialId = text(row.material_id);
  const driveFileId = text(row.drive_file_id);
  const credentialId = text(row.credential_id);
  if (!materialId || !driveFileId || !credentialId) return null;
  return { materialId, driveFileId, credentialId, name: text(row.name) ?? '' };
}

/**
 * The leftovers of a deleted video, put in Drive's bin (024, US24).
 *
 * Drive's own bin rather than a hard delete: a video restored from it after the day's grace can
 * have its sheet and its text restored the same way, by the person who deleted them.
 */
async function clearOrphans(deps: CatalogUpdaterDeps, summary: TickSummary): Promise<void> {
  if (!deps.claimOrphans || !deps.clearOrphan) return;
  const rows = await deps.claimOrphans(ORPHAN_LIMIT, LEASE_SECONDS).catch(() => []);
  for (const row of rows) {
    const orphan = parseOrphan(row);
    if (!orphan) continue;
    try {
      const drive = await deps.driveFor(orphan.credentialId);
      if (!(await deps.authorizeCleanup(orphan.materialId, 'orphan'))) continue;
      await drive.updateFileMetadata({ fileId: orphan.driveFileId, trashed: true });
      await deps.clearOrphan(orphan.materialId, true);
      summary.clearedOrphans += 1;
    } catch (error) {
      deps.log('[catalog-updater] orphan not cleared', `${orphan.materialId} ${codeOf(error)}`);
      await deps.clearOrphan(orphan.materialId, false).catch(() => false);
    }
  }
}

function codeOf(error: unknown): string {
  return error instanceof TeamFunctionError ? error.code : 'DRIVE_UNAVAILABLE';
}

/** Select the final images first; only new/refreshed rows consume automatic variants. */
export async function planAutomaticUpdateRows(
  deps: CatalogUpdaterDeps,
  item: ClaimedCatalog,
  shareImages: ShareImages,
  count: number,
  fallbackImageLink?: string | null
): Promise<CatalogUpdateContentRecipe> {
  const base = rowsOf(item, count);
  const retained = item.refreshTexts === false ? item.productCount : 0;
  const refreshImages = item.globalImages || item.refreshImages;
  const imageCount = refreshImages ? count : count - item.productCount;
  const images =
    imageCount > 0 && item.teamId && deps.drawImages
      ? await deps.drawImages(item.teamId, imageCount, {
          contractVersion: item.globalImages ? 3 : 2,
          catalogId: item.catalogId,
          attemptId: item.imageAttemptId,
          scope: refreshImages ? 'refresh' : 'growth',
          ...(item.globalImages
            ? { pairs: base.map((row, i) => (i < retained ? catalogImageRequirements(row) : null)) }
            : {})
        })
      : [];
  if (item.globalImages && (images.length !== count || !images.every(isGlobalCatalogImage)))
    throw new TeamFunctionError('INVALID_RESPONSE');
  await shareImages(images.filter(legacyImage));
  const draw = createCatalogContentDraw();
  const brand = base[0]?.brand ?? inventedBrand();
  const spare = [...images];
  const rows = base.map((row, index) => {
    const keep = index < retained;
    let image: CatalogDrawnImage | undefined;
    if (refreshImages || index >= item.productCount) {
      if (keep && !item.globalImages) {
        const wanted = catalogImageRequirements(row);
        const at = spare.findIndex(candidate => {
          const facts = automaticCatalogImageFacts({
            pictureImage: isPublishedCatalogImage(candidate) ? candidate : undefined,
            pictureName: catalogImageName(candidate)
          });
          return facts.garment === wanted.garment && facts.color === wanted.color;
        });
        if (at >= 0) image = spare.splice(at, 1)[0];
      } else image = spare.shift();
    }
    const selected: ProductCatalogRowValues = image
      ? {
          ...row,
          imageLink: catalogImageUrl(image),
          pictureName: catalogImageName(image),
          pictureImage: isPublishedCatalogImage(image) ? image : undefined
        }
      : !keep && (refreshImages || index >= item.productCount) && fallbackImageLink
        ? { ...row, imageLink: fallbackImageLink, pictureName: null, pictureImage: undefined }
        : row;
    // Retained rows preserve every textual/detail/price field. A new global image must
    // satisfy the allocator's exact factual constraint, never rewrite custom text.
    if (keep) {
      if (image && isPublishedCatalogImage(image) && image.classification.mode === 'matched') {
        const wanted = catalogImageRequirements(row),
          facts = image.classification;
        if (wanted.garment !== facts.garment || wanted.color !== facts.color)
          throw new TeamFunctionError('IMAGE_TEXT_PAIRING_CONFLICT');
      }
      return selected;
    }
    if (!selected.imageLink) throw new TeamFunctionError('INVALID_RESPONSE');
    return automaticCatalogRow({
      imageLink: selected.imageLink,
      pictureImage: selected.pictureImage,
      pictureName: selected.pictureName,
      brand,
      draw
    });
  });
  return {
    contentPolicyVersion: 1,
    productCount: count,
    automaticRowCount: count - retained,
    retainedRowCount: retained,
    rows
  };
}

async function updateOne(
  deps: CatalogUpdaterDeps,
  item: ClaimedCatalog,
  summary: TickSummary
): Promise<void> {
  const nextCount = item.updateCount + 1;
  let writeStarted = false;
  try {
    // 057: a feed is Soty's own file; no Drive client, no Sheets budget, no Drive version.
    const feeds = item.feed ? deps.feeds : undefined;
    if (item.feed && !feeds)
      throw new TeamFunctionError('STORAGE_UNAVAILABLE', { retryable: true });
    // Restore before native growth preparation, image allocation, sharing or random draws.
    const content = await deps.readContentRecipe?.(item.catalogId);
    if (content) item.imageAttemptId = content.attemptId;
    let nonVideo: CatalogNonVideoUpdate | undefined;
    if (deps.authorizeLegacyVideoWrite && !(await deps.authorizeLegacyVideoWrite(item.catalogId))) {
      if (feeds) nonVideo = await feeds.prepareNonVideoUpdate(item);
      else {
        if (!deps.prepareNonVideoUpdate)
          throw new TeamFunctionError('CATALOG_PUBLICATION_PENDING', { retryable: false });
        await takeSheetsReads(deps, item);
        nonVideo = await deps.prepareNonVideoUpdate(item);
      }
      if (
        !nonVideo.contextToken ||
        !Number.isSafeInteger(nonVideo.productCount) ||
        nonVideo.productCount < item.productCount ||
        nonVideo.productCount > PRODUCT_COUNT_MAX ||
        nonVideo.videoCells.length !== nonVideo.productCount ||
        (!item.growProducts && nonVideo.productCount !== item.productCount)
      )
        throw new TeamFunctionError('PROCESS_RESULT_UNCERTAIN');
      if (
        item.growProducts &&
        nonVideo.productCount === item.productCount &&
        item.productCount < productCountCap(item)
      )
        throw new TeamFunctionError('CATALOG_PUBLICATION_PENDING', { retryable: false });
    }
    // 062: one link written over every row would mix several videos or cover images:
    // such a catalog is only ever written by the targeted writer, under its policy.
    const layout = item.creatives;
    // 057 T104: a feed keeps each creative's own link instead (feeds.creativeCells, below).
    if (!nonVideo && !feeds && layout && (layout.creatives.length > 1 || layout.kind === 'image'))
      throw new TeamFunctionError('MULTI_CREATIVE_UNSUPPORTED', { retryable: false });
    if (
      layout?.kind === 'image' &&
      nonVideo &&
      nonVideo.imageCells?.length !== nonVideo.productCount
    )
      throw new TeamFunctionError('PROCESS_RESULT_UNCERTAIN');
    let spare = item.spare;
    await deps.progress(item.catalogId, 'preparing').catch(() => false);
    const drive = feeds ? null : await deps.driveFor(item.credentialId);
    // A feed links only published pictures; a legacy Drive picture has nothing to share it with.
    const shareImages: ShareImages = drive
      ? createCatalogImageSharer(drive)
      : async images => {
          if (images.length) throw new TeamFunctionError('SOURCE_CHANGED', { retryable: false });
        };
    let count =
      content?.recipe?.productCount ??
      nonVideo?.productCount ??
      grownCount(
        item.productCount,
        item.growProducts === true,
        Math.random,
        // Read only when this worker decides the number itself. A failed read fails the round
        // (it is retried): drawing 1–5 instead would add a number the person did not ask for.
        item.growProducts === true && item.productCount < productCountCap(item)
          ? ((await deps.readGrowCount?.(item.catalogId)) ?? null)
          : null,
        productCountCap(item)
      );
    if (nonVideo && nonVideo.productCount !== count) throw new TeamFunctionError('SOURCE_CHANGED');
    // Owner, 2026-12-05: a catalog may keep its IDs. A failed read fails the round (it is
    // retried): writing fresh IDs instead would change what the person asked to keep.
    const keeping = (await deps.readKeptIds?.(item.catalogId)) ?? null;
    const keptIds = keeping
      ? await currentProductIds(deps, item, keeping.ids, nonVideo, feeds)
      : null;
    if (keeping && !keptIds) deps.log('[catalog-updater] ids to keep unknown', item.catalogId);
    await deps.progress(item.catalogId, 'refreshing').catch(() => false);
    let rows: ProductCatalogRowValues[] | undefined;
    let textsChanged = false;
    if (content) {
      let recipe = content.recipe;
      if (!recipe) {
        if (!deps.freezeContentRecipe) throw new TeamFunctionError('INVALID_RESPONSE');
        const fallback =
          item.teamId && !item.globalImages && (item.refreshImages || item.growProducts)
            ? await deps.readImageLink?.(item.teamId)
            : undefined;
        const planned = await planAutomaticUpdateRows(deps, item, shareImages, count, fallback);
        const frozen = await deps.freezeContentRecipe(
          item.catalogId,
          content.baseSignature,
          planned
        );
        if (
          frozen.attemptId !== content.attemptId ||
          frozen.baseSignature !== content.baseSignature ||
          !frozen.recipe
        )
          throw new TeamFunctionError('INVALID_RESPONSE');
        recipe = frozen.recipe;
      }
      rows = recipe.rows;
      count = recipe.productCount;
      if (nonVideo && nonVideo.productCount !== count)
        throw new TeamFunctionError('SOURCE_CHANGED');
      textsChanged = recipe.automaticRowCount > 0;
    } else {
      const fallbackImageLink =
        item.teamId && !item.globalImages && (item.refreshImages || item.growProducts)
          ? await deps.readImageLink?.(item.teamId)
          : undefined;
      const grown = await addedRows(deps, item, shareImages, count, fallbackImageLink);
      const [pictures, texts] = await Promise.allSettled([
        refreshedRows(deps, item, shareImages, grown, count, fallbackImageLink),
        drawRefreshedTexts(deps, item, count)
      ]);
      if (pictures.status === 'rejected') throw pictures.reason;
      if (texts.status === 'rejected') throw texts.reason;
      rows = refreshedTexts(item, pictures.value, count, texts.value);
      textsChanged = texts.value.length > 0;
    }
    // 050: an R2 copy of the in-use video replaces the stored Drive link in the cells only;
    // current_video_link and the spare's shared_link stay Drive identities.
    // 057 T098: a feed of re-stitched variations keeps its rows' variations (null otherwise).
    // Valerii, 2026-12-08: a feed whose every segment has its fresh re-stitches ready swaps them
    // all in this round: the rows take the new copies and the swap is the swapped copy.
    const slot = feeds && !nonVideo ? ((await feeds.slotCells?.(item, count)) ?? null) : null;
    const feedVideoCells = slot
      ? slot.cells
      : feeds && !nonVideo
        ? ((await feeds.variantCells?.(item, count)) ??
          (await feeds.creativeCells?.(item, count)) ??
          null)
        : null;
    if (
      feeds &&
      !nonVideo &&
      !feedVideoCells &&
      layout &&
      (layout.creatives.length > 1 || layout.kind === 'image')
    )
      throw new TeamFunctionError('MULTI_CREATIVE_UNSUPPORTED', { retryable: false });
    let videoR2 =
      nonVideo || feedVideoCells
        ? null
        : await deps
            .resolveVideoLink?.(item.catalogId, spare?.materialId ?? null)
            .catch(() => null);
    // 20261227200000: a feed links its spare only by a ready public copy, and only when this
    // round writes the video column from one link. Otherwise the round keeps the video it has
    // and the spare waits for the next one — it is never swapped in without its link written.
    if (feeds && spare && (feedVideoCells || videoR2?.kind !== 'r2')) {
      spare = null;
      if (!feedVideoCells)
        videoR2 = await deps.resolveVideoLink?.(item.catalogId, null).catch(() => null);
    }
    // 20261231500000: a feed has no Drive link to fall back to. While the copy of its video's
    // new content is being made, the round keeps the video cells the feed has and confirms
    // nothing, so the copy those cells link stays in use; the copy waits for the next round.
    const keptVideoCells =
      feeds && !nonVideo && !feedVideoCells && videoR2?.kind === 'drive'
        ? ((await feeds.keptVideoCells?.(item, count)) ?? null)
        : null;
    if (keptVideoCells) videoR2 = null;
    const swappedCopy = nonVideo ? null : slot ? slot.swapId : (spare?.materialId ?? null);
    await deps.progress(item.catalogId, 'building').catch(() => false);
    // 20261231991000: several creatives add products only in the round that swaps in their
    // re-stitches, where each new row takes a new video of its own creative. Any other round
    // has no video of the right creative to give it.
    if (layout && layout.creatives.length > 1 && count !== layout.rowCreatives.length && !slot)
      throw new TeamFunctionError('MULTI_CREATIVE_UNSUPPORTED', { retryable: false });
    // The layout in the order the round makes its rows: the rows it has, then the added ones.
    const grownLayout: CatalogCreativeLayout | undefined = layout && {
      ...layout,
      // Valerii: a slot swap moves each creative's own record to its first new copy.
      ...(slot
        ? {
            creatives: layout.creatives.map((creative, k) => ({
              ...creative,
              link: slot.creativeLinks[k]!,
              linkKind: 'r2' as const
            }))
          }
        : {}),
      rowCreatives: catalogGrownRowCreatives(layout.rowCreatives, layout.creatives.length, count)
    };
    const madeRows = rebuildCatalogRows({
      record: {
        settings: item.settings,
        sourceLink: item.sourceLink,
        videoLink: item.videoLink,
        productCount: count,
        randomLinkVariation: item.randomLinkVariation,
        // AA of an image row is written empty by the builder, whatever the row's tag says.
        rows,
        ...(grownLayout ? { creatives: grownLayout } : {})
      },
      videoLinkOverride:
        videoR2?.kind === 'r2' ? videoR2.url : (spare?.link ?? item.currentVideoLink),
      ...(nonVideo
        ? { preservedVideoCells: nonVideo.videoCells }
        : feedVideoCells
          ? { preservedVideoCells: feedVideoCells }
          : keptVideoCells
            ? { preservedVideoCells: keptVideoCells }
            : {}),
      ...(nonVideo && grownLayout?.kind === 'image'
        ? { preservedImageCells: nonVideo.imageCells }
        : {}),
      ...(keptIds ? { keptIds } : {})
    });
    // 20261231991000: the rows several creatives gained stand after the last block; the table
    // is written in blocks, each creative's rows together (the layout is read back that way).
    // The cells, the row values and the layout move as one.
    const order =
      grownLayout && grownLayout.creatives.length > 1 && count > item.productCount
        ? catalogBlockOrder(grownLayout.rowCreatives)
        : null;
    const builtRows = order
      ? [madeRows[0]!, madeRows[1]!, ...order.map(row => madeRows[row + 2]!)]
      : madeRows;
    const madeValues = rows;
    const writtenRows =
      order && madeValues?.length === count ? order.map(row => madeValues[row]!) : madeValues;
    const writtenLayout =
      order && grownLayout
        ? { ...grownLayout, rowCreatives: order.map(row => grownLayout.rowCreatives[row]!) }
        : grownLayout;
    // 081 (owner, 2026-12-05): a person's edit in the sheet editor is one-off. The round rebuilds
    // every cell, theirs included, as it did before the editor existed.
    const bytes =
      nonVideo || feeds
        ? null
        : await buildXlsx({ sheetName: PRODUCT_CATALOG_SHEET_NAME, rows: builtRows });
    await deps.progress(item.catalogId, 'uploading').catch(() => false);
    const first = writtenRows?.[0];
    const became: { productCount: number; snapshot: Record<string, unknown> } = first
      ? {
          productCount: count,
          snapshot: {
            title: first.title,
            description: first.description,
            price: first.price,
            imageLink: first.imageLink,
            randomLinkVariation: item.randomLinkVariation !== false,
            rows: writtenRows,
            ...(content ? { contentPolicyVersion: 1 } : {})
          }
        }
      : {
          productCount: count,
          snapshot: { ...item.settings, randomLinkVariation: item.randomLinkVariation !== false }
        };
    // 062: the snapshot is replaced as a whole on completion; the creatives travel with it.
    if (writtenLayout)
      became.snapshot = { ...became.snapshot, ...catalogCreativeSnapshot(writtenLayout) };
    // The IDs this write carries are recorded with every update, whoever writes the sheet: a
    // catalog that is later told to keep its IDs then has them on record.
    const idColumn = PRODUCT_CATALOG_TEMPLATE.findIndex(
      column => column.source.kind === 'contentId'
    );
    became.snapshot = {
      ...became.snapshot,
      _catalogPublicIds: builtRows.slice(2).map(row => String(row[idColumn]!.v)),
      ...(nonVideo?.recipeRowIds ? { _catalogRecipeRowIds: nonVideo.recipeRowIds } : {})
    };
    // The sheet's version and the two picture checks do not depend on each other: one is a
    // Google read, the others are database reads that take up to a second each with a large
    // pool. They go out together and are judged in their old order, so the first failure
    // named is the one it always was.
    const outgoingImages = catalogImagesInRows(rows);
    const teamId = item.teamId;
    const [beforeRead, rowsChecked, usesChecked] = await Promise.allSettled([
      drive
        ? drive.getFile(item.driveFileId, item.resourceKey)
        : Promise.resolve({ version: String(item.feed!.revision), appProperties: {} }),
      outgoingImages.length && teamId
        ? deps.validateImageRows?.(teamId, outgoingImages)
        : undefined,
      teamId && item.imageAttemptId
        ? deps.validateImageUses?.(teamId, item.imageAttemptId)
        : undefined
    ]);
    if (beforeRead.status === 'rejected') throw beforeRead.reason;
    const before = beforeRead.value;
    if (outgoingImages.length && !teamId) throw new TeamFunctionError('INVALID_RESPONSE');
    if (rowsChecked.status === 'rejected') throw rowsChecked.reason;
    if (usesChecked.status === 'rejected') throw usesChecked.reason;
    const marker = crypto.randomUUID();
    if (
      !(await deps.beginWrite(item.catalogId, {
        marker,
        baselineVersion: before.version,
        expectedCount: nextCount,
        swappedCopy,
        ...(nonVideo ? { nonVideoContextToken: nonVideo.contextToken } : {}),
        became
      }))
    )
      throw new TeamFunctionError('DELIVERY_UNAVAILABLE', { retryable: true });
    writeStarted = true;
    if (nonVideo) {
      await nonVideo.write(builtRows, marker);
      await deps.progress(item.catalogId, 'verifying').catch(() => false);
      await nonVideo.verify(marker);
    } else if (feeds) {
      await feeds.write(item, builtRows, marker);
      await deps.progress(item.catalogId, 'verifying').catch(() => false);
      await feeds.verify(item, marker);
    } else if (drive) {
      await drive.updateConvertedFile({
        fileId: item.driveFileId,
        resourceKey: item.resourceKey,
        sourceMimeType: XLSX_MIME_TYPE,
        targetMimeType: SPREADSHEET_MIME_TYPE,
        bytes: bytes!,
        appProperties: { ...(before.appProperties ?? {}), sotyCatalogAttempt: marker }
      });
      await deps.progress(item.catalogId, 'verifying').catch(() => false);
      const delivered = await drive.getFile(item.driveFileId, item.resourceKey);
      if (
        delivered.id !== item.driveFileId ||
        delivered.trashed ||
        delivered.mimeType !== SPREADSHEET_MIME_TYPE ||
        delivered.appProperties?.sotyCatalogAttempt !== marker
      ) {
        throw new TeamFunctionError('DELIVERY_UNAVAILABLE', { retryable: true });
      }
    }
    await deps
      .recordChanges(item.catalogId, {
        productIds: !keptIds,
        linksVaried: !nonVideo && item.randomLinkVariation !== false,
        imagesRefreshed: Boolean(
          rows?.some(
            (row, index) =>
              row.imageLink !== (item.rows?.[index]?.imageLink ?? item.settings.imageLink)
          )
        ),
        textsRefreshed: textsChanged,
        productsAdded: count > item.productCount
      })
      .catch(() => false);
    await deps.progress(item.catalogId, 'finalizing').catch(() => false);
    if (item.teamId && item.imageAttemptId)
      await deps.finalizeImageUses?.(item.teamId, item.imageAttemptId, true);
    if (await deps.complete(item.catalogId, nextCount, swappedCopy, became)) {
      if (!nonVideo && videoR2)
        await deps
          .confirmVideoLink?.(
            item.catalogId,
            videoR2.kind,
            videoR2.kind === 'r2'
              ? [
                  {
                    sourceMaterialId: videoR2.sourceMaterialId,
                    sourceVersion: videoR2.sourceVersion
                  }
                ]
              : []
          )
          .catch(() => undefined);
      await deps.finishWrite(item.catalogId);
      summary.updated += 1;
    } else {
      // The sheet was written, but someone else holds the lease now; their write wins.
      deps.log('[catalog-updater] lease lost after update', item.catalogId);
      summary.skipped += 1;
    }
  } catch (error) {
    if (item.teamId && item.imageAttemptId)
      await deps
        .finalizeImageUses?.(item.teamId, item.imageAttemptId, false)
        .catch(() => undefined);
    // Google's per-minute quota, before anything was written: the round waits and comes back,
    // without a try counted or an error shown — it has not failed.
    const pauseMs =
      error instanceof SheetsBudgetSpent
        ? error.waitMs
        : !writeStarted && error instanceof TeamFunctionError && error.code === 'RATE_LIMITED'
          ? Math.max(
              RATE_LIMITED_PAUSE_MS,
              typeof error.details?.retryAfterMs === 'number' ? error.details.retryAfterMs : 0
            )
          : null;
    if (
      pauseMs !== null &&
      deps.defer &&
      (await deps.defer(item.catalogId, new Date(deps.now() + pauseMs)).catch(() => false))
    ) {
      deps.log(
        '[catalog-updater] update paused for the Sheets quota',
        `${item.catalogId} ${pauseMs}`
      );
      summary.skipped += 1;
      return;
    }
    const code = error instanceof SheetsBudgetSpent ? 'RATE_LIMITED' : codeOf(error);
    // The code of a failed try is kept nowhere once a later try succeeds; the log keeps it.
    deps.log(
      '[catalog-updater] update failed',
      `${item.catalogId} ${code}${writeStarted ? ' after write' : ''}`
    );
    if (code === 'NEEDS_REAUTH') {
      await deps.markNeedsReauth(item.credentialId).catch(() => undefined);
    }
    const recorded = writeStarted
      ? await deps.unknown(item.catalogId, code).catch(() => false)
      : await deps
          .retry(
            item.catalogId,
            code,
            new Date(deps.now() + retryDelaySeconds(item.attempts) * 1000)
          )
          .catch(() => false);
    if (!recorded)
      deps.log(
        writeStarted
          ? '[catalog-updater] unknown result not recorded'
          : '[catalog-updater] retry not recorded',
        `${item.catalogId} ${code}`
      );
    summary.failed += 1;
  }
}

export async function runCatalogUpdaterTick(
  deps: CatalogUpdaterDeps,
  options: { budgetMs: number }
): Promise<TickSummary> {
  const startedAt = deps.now();
  const summary: TickSummary = {
    rounds: 0,
    claimed: 0,
    updated: 0,
    failed: 0,
    skipped: 0,
    deletedCopies: 0,
    clearedOrphans: 0
  };
  summary.rounds = await deps.openRounds();

  // A sheet is claimed when a place frees up, not when the slowest of three is done: one
  // catalog of 400 rows no longer holds two finished places idle. Claims stay one at a
  // time (the database lets one through at once) and only for places free right now, so no
  // lease counts down on a sheet nobody is working on.
  let lastClaimFull = false;
  let drained = false;
  // perf/catalog-many (2026-12-07): rounds due together (a space's scheduled updates) went in
  // waves of three. A tick handed on only after its slowest place, so twelve rounds of 15 s
  // took four waves, about a minute, with places idle between them. Now a claim that fills
  // every place starts a neighbour tick at once; each neighbour does the same while rounds are
  // left, so they run side by side up to the claim's own cap of 12 leased rounds
  // (private.claim_catalog_updater_items). The invoker sends nothing when no round is due.
  let continued = false;
  let fullSinceContinued = false;
  const working = new Set<Promise<void>>();
  for (;;) {
    const want = PARALLEL - working.size;
    if (want > 0 && !drained && deps.now() - startedAt < options.budgetMs) {
      const rows = await deps.claim(want, LEASE_SECONDS);
      lastClaimFull = rows.length >= want;
      if (lastClaimFull && continued) fullSinceContinued = true;
      // Nothing at all: the queue is empty for now; the next tick looks again. Fewer than
      // asked for is not that (the lease cap, a parked row), so the free places ask again.
      if (rows.length === 0) drained = true;
      for (const row of rows) {
        let parsed: ClaimedCatalog | null;
        try {
          parsed = parseClaimedCatalog(row);
        } catch {
          parsed = null;
        }
        if (parsed) {
          summary.claimed += 1;
          const run: Promise<void> = updateOne(deps, parsed, summary).finally(() =>
            working.delete(run)
          );
          working.add(run);
          continue;
        }
        // Unreadable, but still leased: park it for a while rather than let it come back every tick.
        const id = isRecord(row) ? text(row.catalog_material_id) : null;
        deps.log('[catalog-updater] unreadable claimed row', id ?? 'unknown');
        if (id) {
          await deps
            .retry(id, 'INVALID_RESPONSE', new Date(deps.now() + retryDelaySeconds(3) * 1000))
            .catch(() => false);
          summary.failed += 1;
        }
      }
      if (
        lastClaimFull &&
        !continued &&
        deps.dispatchNext &&
        summary.failed === 0 &&
        summary.skipped === 0
      ) {
        continued = true;
        summary.continued = await deps.dispatchNext().catch(() => false);
      }
      if (rows.length > 0 && working.size < PARALLEL) continue;
    }
    if (working.size === 0) break;
    await Promise.race(working);
  }
  // Production 2026-11: a manual run of six catalogs updated three, then the other three
  // waited for the next minute's schedule (30–60 s) with nothing else to do. A full last
  // claim at the end of the budget is the sign that more are waiting; progress this tick
  // keeps the chain of follow-up ticks bounded by the work itself.
  summary.backlog = lastClaimFull && summary.updated > 0;
  // Sent before this tick's own housekeeping below, so the next rounds start meanwhile. A
  // neighbour already started covers this, unless a later claim was full again.
  if (summary.backlog && deps.dispatchNext && (!continued || fullSinceContinued))
    summary.continued =
      (await deps.dispatchNext().catch(() => false)) || summary.continued === true;

  if (deps.now() - startedAt < options.budgetMs) await clearOrphans(deps, summary);

  if (deps.now() - startedAt < options.budgetMs) {
    for (const row of await deps.claimRetired(RETIRED_LIMIT)) {
      const copy = parseRetiredCopy(row);
      if (!copy) continue;
      try {
        const drive = await deps.driveFor(copy.credentialId);
        if (!(await deps.authorizeCleanup(copy.materialId, 'retired'))) continue;
        await drive.deleteFile(copy.driveFileId);
        await deps.forgetCopy(copy.materialId, true);
        summary.deletedCopies += 1;
      } catch (error) {
        deps.log('[catalog-updater] copy not deleted', `${copy.materialId} ${codeOf(error)}`);
        await deps.forgetCopy(copy.materialId, false).catch(() => false);
      }
    }
  }
  return summary;
}
