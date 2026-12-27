// @deno-types="../../../packages/shared/dist/team/catalog-video-r2.d.ts"
import { isCatalogVideoR2PublicUrl } from '../../../packages/shared/dist/team/catalog-video-r2.js';
import type { ServiceRpcClient } from '../_shared/credentials.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import {
  catalogFeedKey,
  parseCatalogFeedCsv,
  writeCatalogFeed,
  type CatalogFeedStore
} from '../_shared/catalog-feed.ts';
import { CATALOG_IMAGE_COLUMN, catalogVideoColumnIndices } from '../_shared/catalog-updater.ts';
import {
  PRODUCT_CATALOG_TEMPLATE,
  PRODUCT_COUNT_MAX,
  catalogGrownRowCreatives,
  type Cell
} from '../_shared/product-catalog.ts';
import { isRecord } from '../_shared/validation.ts';
import type { CatalogNonVideoUpdate, ClaimedCatalog } from './worker.ts';

/**
 * 057 T039: how the updater writes a catalog of an R2 space. The round has already rebuilt the
 * rows (`rebuildCatalogRows`) exactly as for a sheet; here they become the whole feed again,
 * under the catalog's stable key, and the write is recorded (`service_record_catalog_feed`:
 * revision, bytes in the space ledger under `catalogs`).
 *
 * A non-video round (the publication owns the video links) keeps the links the feed holds now:
 * they are read back from the feed itself — Soty's own output, the record of what was published
 * — and handed to the rebuild as the preserved cells, as the sheet's column was. Sheets quota,
 * Drive versions and Drive files play no part.
 */
export interface CatalogFeedUpdater {
  prepareNonVideoUpdate(item: ClaimedCatalog): Promise<CatalogNonVideoUpdate>;
  /**
   * 057 T098: the video cells of a catalog of re-stitched variations (null for any other feed).
   * Its rows keep the variation each one links now — read back from the feed — and rows this
   * round adds take the variations in turn; one link over every row would undo the variations.
   */
  variantCells?(item: ClaimedCatalog, count: number): Promise<string[] | null>;
  /**
   * Valerii, 2026-12-08: the video cells of a round that swaps every segment (video creative) of
   * an R2 catalog to its fresh re-stitches (null: no swap, the round keeps the current path).
   * Each segment's rows take its new links in turn, the rows the round adds too
   * (20261231991000: they go to the creatives in turn, `catalogGrownRowCreatives`). The cells
   * come in the order the round makes its rows: the rows the catalog has, then the added ones.
   * `creativeLinks[k]` is segment k's own record in the layout; `swapId` is what begin_write and
   * complete take as the swapped copy. All segments or none: anything off refuses the swap whole.
   */
  slotCells?(
    item: ClaimedCatalog,
    count: number
  ): Promise<{ cells: string[]; swapId: string; creativeLinks: string[] } | null>;
  /**
   * 057 T104: the video cells of a Launch's catalog of several videos or of pictures (null for
   * any other feed). Each row keeps the video its creative's block links now — read back from
   * the feed; one link over every row would mix the creatives up. A picture catalog's video
   * cells stay empty, its pictures are its creatives' own (H is rebuilt from the layout).
   */
  creativeCells?(item: ClaimedCatalog, count: number): Promise<string[] | null>;
  /**
   * 20261231500000: the video cells of a one-video feed as they are, for a round whose copy of
   * the video's new content is not ready yet. Rows this round adds take the kept links in turn.
   */
  keptVideoCells?(item: ClaimedCatalog, count: number): Promise<string[]>;
  /**
   * The IDs the feed's products carry now, for a catalog that keeps its IDs and has none on
   * record: read back from the feed, which is Soty's own output.
   */
  productIds?(item: ClaimedCatalog): Promise<string[]>;
  write(item: ClaimedCatalog, rows: Cell[][], marker: string): Promise<void>;
  verify(item: ClaimedCatalog, marker: string): Promise<void>;
}

const uncertain = () => new TeamFunctionError('PROCESS_RESULT_UNCERTAIN', { retryable: false });

function feedOf(item: ClaimedCatalog) {
  if (!item.feed) throw new TeamFunctionError('INVALID_INPUT');
  return item.feed;
}

/** The one read beside the RPCs: the catalog material's name, for the feed's file name. */
type NameReader = {
  from(table: 'team_materials'): {
    select(columns: 'name'): {
      eq(column: 'id', value: string): { maybeSingle(): PromiseLike<{ data: unknown }> };
    };
  };
};

async function catalogName(service: ServiceRpcClient, catalogId: string): Promise<string | null> {
  try {
    const { data } = await (service as unknown as NameReader)
      .from('team_materials')
      .select('name')
      .eq('id', catalogId)
      .maybeSingle();
    return isRecord(data) && typeof data.name === 'string' && data.name ? data.name : null;
  } catch {
    return null;
  }
}

/** The feed's cells, checked to be the template's and the claimed catalog's. */
export async function readCatalogFeedCells(
  store: CatalogFeedStore,
  feedId: string,
  signal: AbortSignal
): Promise<string[][]> {
  const held = await store.readFeed(catalogFeedKey(feedId), signal);
  if (!held) throw uncertain();
  const rows = parseCatalogFeedCsv(new TextDecoder('utf-8', { fatal: true }).decode(held.bytes));
  if (
    rows.length < 3 ||
    rows.some(row => row.length !== PRODUCT_CATALOG_TEMPLATE.length) ||
    PRODUCT_CATALOG_TEMPLATE.some(
      (column, index) => rows[0]![index] !== column.description || rows[1]![index] !== column.key
    )
  )
    throw uncertain();
  return rows;
}

/**
 * The rows with the published columns the feed holds now, row for row; added rows keep theirs.
 * T117: a picture catalog's publication writes H, so H is held as the video column is.
 */
async function withCurrentVideoCells(
  store: CatalogFeedStore,
  feedId: string,
  rows: Cell[][],
  signal: AbortSignal,
  columns: readonly number[]
): Promise<Cell[][]> {
  const current = await readCatalogFeedCells(store, feedId, signal);
  return rows.map((row, index) =>
    index >= 2 && index < current.length
      ? row.map((cell, c) =>
          columns.includes(c) ? { t: 'string' as const, v: current[index]![c]! } : cell
        )
      : row
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** service_catalog_r2_slot_swap's offer, checked; null for anything that is not one. */
function parseSlotSwap(data: unknown): { swapId: string; segments: SlotSegment[] } | null {
  if (!isRecord(data) || typeof data.swapId !== 'string' || !UUID.test(data.swapId)) return null;
  const list = data.segments;
  if (!Array.isArray(list) || list.length < 1) return null;
  const segments: SlotSegment[] = [];
  for (const [index, entry] of list.entries()) {
    if (
      !isRecord(entry) ||
      entry.segment !== index ||
      typeof entry.materialId !== 'string' ||
      !UUID.test(entry.materialId) ||
      !Array.isArray(entry.urls) ||
      entry.urls.length < 1 ||
      !entry.urls.every(url => isCatalogVideoR2PublicUrl(url))
    )
      return null;
    segments.push({ materialId: entry.materialId, urls: entry.urls as string[] });
  }
  return { swapId: data.swapId, segments };
}

interface SlotSegment {
  materialId: string;
  urls: string[];
}

export function createCatalogFeedUpdater(deps: {
  store: CatalogFeedStore;
  service: ServiceRpcClient;
  workerId: string;
  signal: AbortSignal;
  log(message: string, detail: string): void;
}): CatalogFeedUpdater {
  const updater: CatalogFeedUpdater = {
    async prepareNonVideoUpdate(item) {
      const feed = feedOf(item);
      const result = await deps.service.rpc('service_prepare_catalog_nonvideo_update_context', {
        p_item: item.catalogId,
        p_worker: deps.workerId
      });
      if (result.error || !isRecord(result.data))
        throw new TeamFunctionError('CATALOG_PUBLICATION_PENDING', { retryable: false });
      const c = result.data;
      if (
        typeof c.contextToken !== 'string' ||
        !/^[a-f0-9]{64}$/u.test(c.contextToken) ||
        c.currentProductCount !== item.productCount ||
        typeof c.productCount !== 'number' ||
        !Number.isSafeInteger(c.productCount) ||
        c.productCount < item.productCount ||
        c.productCount > PRODUCT_COUNT_MAX
      )
        throw uncertain();
      const productCount = c.productCount;
      const rows = await readCatalogFeedCells(deps.store, feed.feedId, deps.signal);
      if (rows.length !== item.productCount + 2) throw uncertain();
      const kind = item.creatives?.kind === 'image' ? 'image' : 'video';
      // Rows this round adds have no published link yet.
      const column = (index: number) => [
        ...rows.slice(2).map(row => row[index]!),
        ...Array.from({ length: productCount - item.productCount }, () => '')
      ];
      return {
        contextToken: c.contextToken,
        productCount,
        videoCells: column(catalogVideoColumnIndices()[0]!),
        ...(kind === 'image' ? { imageCells: column(CATALOG_IMAGE_COLUMN) } : {}),
        ...(Array.isArray(c.recipeRowIds) ? { recipeRowIds: c.recipeRowIds as string[] } : {}),
        // T102: the publication lane may have written the video column since it was read; the
        // round's rows take the column the feed holds when they are written, never the copy
        // read above (a whole-feed write would otherwise erase a link published meanwhile).
        // T117: a picture catalog's publication writes H: it is held the same way.
        write: async (built, marker) =>
          updater.write(
            item,
            await withCurrentVideoCells(
              deps.store,
              feed.feedId,
              built,
              deps.signal,
              kind === 'image'
                ? [catalogVideoColumnIndices()[0]!, CATALOG_IMAGE_COLUMN]
                : [catalogVideoColumnIndices()[0]!]
            ),
            marker
          ),
        verify: marker => updater.verify(item, marker)
      };
    },

    async variantCells(item, count) {
      const feed = feedOf(item);
      const result = await deps.service.rpc('service_space_catalog_variant_links', {
        p_catalog: item.catalogId
      });
      if (result.error) throw new TeamFunctionError('DELIVERY_UNAVAILABLE', { retryable: true });
      if (result.data === null) return null;
      const links = result.data;
      if (
        !Array.isArray(links) ||
        links.length < 1 ||
        links.some(link => !isCatalogVideoR2PublicUrl(link))
      )
        throw uncertain();
      const rows = await readCatalogFeedCells(deps.store, feed.feedId, deps.signal);
      if (rows.length !== item.productCount + 2 || count < item.productCount) throw uncertain();
      const column = catalogVideoColumnIndices()[0]!;
      const kept = rows.slice(2).map(row => row[column]!);
      return Array.from({ length: count }, (_, index) =>
        index < kept.length ? kept[index]! : (links[index % links.length] as string)
      );
    },

    async slotCells(item, count) {
      feedOf(item);
      const result = await deps.service.rpc('service_catalog_r2_slot_swap', {
        p_catalog: item.catalogId,
        p_worker: deps.workerId
      });
      if (result.error) {
        // The edge function may be deployed before the database function: no swap yet.
        if (result.error.code === 'PGRST202' || result.error.code === '42883') return null;
        throw new TeamFunctionError('DELIVERY_UNAVAILABLE', { retryable: true });
      }
      if (result.data === null || result.data === undefined) return null;
      const refuse = (reason: string) => {
        deps.log('[catalog-updater] slot swap refused', `${item.catalogId} ${reason}`);
        return null;
      };
      const offer = parseSlotSwap(result.data);
      if (!offer) return refuse('offer');
      const layout = item.creatives;
      // 20261231840000, 20261231991000: a catalog may grow in the same round; the rows it adds
      // take their creative's new variations in turn.
      const creatives = layout?.creatives.length ?? 1;
      if (count < item.productCount) return refuse('growth');
      if (layout?.kind === 'image') return refuse('image');
      if (offer.segments.length !== creatives) return refuse('segments');
      if (layout && layout.rowCreatives.length !== item.productCount) return refuse('rows');
      // Segment k is the layout's creative k: a swap for another creative would mix them up.
      if (layout?.creatives.some((c, k) => c.materialId !== offer.segments[k]!.materialId))
        return refuse('creative');
      const seen = offer.segments.map(() => 0);
      const cells: string[] = [];
      // An added row belongs to the creative the round's grown layout gives it.
      const rowCreatives = layout
        ? catalogGrownRowCreatives(layout.rowCreatives, creatives, count)
        : null;
      for (let index = 0; index < count; index++) {
        const k = rowCreatives ? rowCreatives[index]! : 0;
        const segment = offer.segments[k];
        if (!segment) return refuse('row');
        cells.push(segment.urls[seen[k]!++ % segment.urls.length]!);
      }
      return {
        cells,
        swapId: offer.swapId,
        creativeLinks: offer.segments.map(segment => segment.urls[0]!)
      };
    },

    async creativeCells(item, count) {
      const layout = item.creatives;
      if (!layout || (layout.kind === 'video' && layout.creatives.length < 2)) return null;
      // Several videos grow only in the round that swaps in their re-stitches (slotCells): here
      // an added row would have no video of its creative (MULTI_CREATIVE_UNSUPPORTED).
      if (layout.kind === 'video' && count !== item.productCount) return null;
      const feed = feedOf(item);
      const rows = await readCatalogFeedCells(deps.store, feed.feedId, deps.signal);
      if (rows.length !== item.productCount + 2 || count < item.productCount) throw uncertain();
      const column = catalogVideoColumnIndices()[0]!;
      const kept = rows.slice(2).map(row => (layout.kind === 'image' ? '' : row[column]!));
      return Array.from({ length: count }, (_, index) => kept[index] ?? '');
    },

    async keptVideoCells(item, count) {
      const rows = await readCatalogFeedCells(deps.store, feedOf(item).feedId, deps.signal);
      if (rows.length !== item.productCount + 2 || count < item.productCount) throw uncertain();
      const column = catalogVideoColumnIndices()[0]!;
      // Each cell exactly as written (its `?v=` variation included).
      const kept = rows.slice(2).map(row => row[column]!);
      if (kept.length === 0) throw uncertain();
      return Array.from({ length: count }, (_, index) => kept[index % kept.length]!);
    },

    async productIds(item) {
      const rows = await readCatalogFeedCells(deps.store, feedOf(item).feedId, deps.signal);
      const column = PRODUCT_CATALOG_TEMPLATE.findIndex(v => v.source.kind === 'contentId');
      return rows.slice(2).map(row => row[column]!);
    },

    async write(item, rows, marker) {
      const feed = feedOf(item);
      // The name as it is now, so a renamed catalog downloads under its new one from this round
      // on. Unknown is not a reason to fail the round: the feed keeps the name it has.
      const name = await catalogName(deps.service, item.catalogId);
      const written = await writeCatalogFeed(
        deps.store,
        { feedId: feed.feedId, rows, marker, ...(name ? { name } : {}) },
        deps.signal,
        deps.log
      );
      const { error } = await deps.service.rpc('service_record_catalog_feed', {
        p_catalog: item.catalogId,
        p_feed_id: feed.feedId,
        p_bytes: written.bytes,
        p_expected_revision: feed.revision
      });
      // The feed is written; a lost record is the round's unknown result, not a retry of it.
      if (error) throw new TeamFunctionError('DELIVERY_UNAVAILABLE', { retryable: true });
    },

    async verify(item, marker) {
      const held = await deps.store.readFeed(catalogFeedKey(feedOf(item).feedId), deps.signal);
      if (!held || held.marker !== marker)
        throw new TeamFunctionError('DELIVERY_UNAVAILABLE', { retryable: true });
    }
  };
  return updater;
}

/**
 * 057 (publication-cells.ts for a feed): a video publication writes its links into the feed's
 * video column (H for an image catalog), product by product through the frozen ID→URL recipe,
 * and rewrites the feed whole under its own marker. The receipt rules are the sheet's: a marker
 * other than this fence's predecessor is reconciliation territory, never another write.
 *
 * The ledger keeps the bytes of the last full write: a publication changes a feed by the length
 * of its links only, and the next round records it again.
 */
export interface FeedPublicationCells {
  readonly feedId: string;
  readonly idColumn: number;
  readonly videoColumn: number;
  readonly idHeaders: readonly [string, string];
  readonly videoHeaders: readonly [string, string];
  readonly products: readonly { readonly id: string; readonly url: string }[];
  readonly markerValue: string;
  readonly previousMarker?: string;
}

const changed = () => new TeamFunctionError('SOURCE_CHANGED');

async function observeFeed(
  store: CatalogFeedStore,
  frozen: FeedPublicationCells,
  signal: AbortSignal
) {
  const held = await store.readFeed(catalogFeedKey(frozen.feedId), signal);
  if (!held) throw changed();
  const rows = parseCatalogFeedCsv(new TextDecoder('utf-8', { fatal: true }).decode(held.bytes));
  const width = Math.max(frozen.idColumn, frozen.videoColumn);
  if (
    rows.length !== frozen.products.length + 2 ||
    rows.some(row => row.length <= width) ||
    rows[0]![frozen.idColumn] !== frozen.idHeaders[0] ||
    rows[1]![frozen.idColumn] !== frozen.idHeaders[1] ||
    rows[0]![frozen.videoColumn] !== frozen.videoHeaders[0] ||
    rows[1]![frozen.videoColumn] !== frozen.videoHeaders[1]
  )
    throw changed();
  const recipe = new Map(frozen.products.map(product => [product.id, product.url]));
  const ids = rows.slice(2).map(row => row[frozen.idColumn]!);
  if (new Set(ids).size !== frozen.products.length || ids.some(id => !recipe.has(id)))
    throw changed();
  return { rows, held, links: ids.map(id => recipe.get(id)!) };
}

export async function applyFeedPublicationCells(
  store: CatalogFeedStore,
  frozen: FeedPublicationCells,
  signal: AbortSignal,
  log: (message: string, detail: string) => void = () => undefined
): Promise<void> {
  const current = await observeFeed(store, frozen, signal);
  if ((current.held.marker ?? undefined) !== frozen.previousMarker)
    throw new TeamFunctionError('PROCESS_RESULT_UNCERTAIN');
  const rows: Cell[][] = current.rows.map((row, index) =>
    row.map((value, column) => ({
      t: 'string' as const,
      v: index >= 2 && column === frozen.videoColumn ? current.links[index - 2]! : value
    }))
  );
  await writeCatalogFeed(
    store,
    {
      feedId: frozen.feedId,
      rows,
      marker: frozen.markerValue,
      // An edit of the content keeps the marker, so the marker alone does not see one saved since
      // the read above: over another object the write is refused, and the next try reads the edit.
      ...(current.held.etag ? { ifMatch: current.held.etag } : {})
    },
    signal,
    log
  );
}

export async function verifyFeedPublicationCells(
  store: CatalogFeedStore,
  frozen: FeedPublicationCells,
  signal: AbortSignal
): Promise<
  | { outcome: 'verified'; providerRevision: string; verifiedAt: string }
  | { outcome: 'unknown'; reason?: 'SOURCE_CHANGED' }
  | { outcome: 'absent' }
> {
  try {
    const current = await observeFeed(store, frozen, signal);
    const marker = current.held.marker ?? undefined;
    if (marker === frozen.previousMarker) return { outcome: 'absent' };
    if (marker !== frozen.markerValue) return { outcome: 'unknown' };
    if (
      current.rows.slice(2).some((row, index) => row[frozen.videoColumn] !== current.links[index])
    )
      return { outcome: 'unknown' };
    return {
      outcome: 'verified',
      providerRevision: current.held.etag || frozen.markerValue,
      verifiedAt: new Date().toISOString()
    };
  } catch (cause) {
    return cause instanceof TeamFunctionError && cause.code === 'SOURCE_CHANGED'
      ? { outcome: 'unknown', reason: 'SOURCE_CHANGED' }
      : { outcome: 'unknown' };
  }
}
