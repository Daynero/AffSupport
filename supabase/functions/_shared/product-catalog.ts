export { productCatalogName } from '../../../packages/shared/dist/team/launches/name-template.js';
import {
  isPublishedCatalogImage,
  type PublishedCatalogImage
} from '../../../packages/shared/dist/team/catalog-global-images.js';
import {
  pairCatalogImageRow,
  catalogImageFacts,
  automaticCatalogImageFacts
} from './catalog-image-rows.ts';
import {
  createCatalogContentDraw,
  AUTOMATIC_CATALOG_CONTENT_VERSION,
  CATALOG_CONTENT_VARIANT_COUNT
} from '../../../packages/shared/dist/team/catalog-content.js';
import { isRecord } from './validation.ts';
/**
 * A video's product catalog sheet (feature 022) — everything about it that is not I/O.
 *
 * The owner's Meta catalog template, the four limits a person can hit, and the rows a sheet is
 * made of. Its only import is the per-row details beside it: this file is read by the Edge
 * Function and by vitest, and the web keeps its own copy of the limits (`apps/web/src/team/product-catalog/limits.ts`) because
 * the one shared package cannot change without a desktop release. A parity test holds the two
 * together.
 *
 * The template itself is the contract in `specs/022-video-catalog-sheet/contracts/`; a test
 * keeps `PRODUCT_CATALOG_TEMPLATE` equal to its JSON form, header strings byte for byte.
 */

import {
  catalogIdPrefix,
  catalogProductId,
  colorOf,
  contentId,
  drawProductDetails,
  inventedBrand,
  pictureFacts,
  recolour
} from './product-details.ts';

export const PRODUCT_COUNT_MIN = 1;
/**
 * How many products one catalog may hold (owner, 2026-12-05: «прибери обмеження в 400»).
 *
 * Not a product rule but what the system carries, as measured on production (2026-12-05).
 * While a catalog is made, its rows are kept in the creation's checkpoint (`sheetRows`,
 * `rowRecipe`, `images`): up to 5.1 KB a product. One checkpoint step may carry 16 MiB, and the
 * whole checkpoint is handed to this function (256 MB) at every step and written about sixteen
 * times a catalog. 2 500 products are 12.7 MB; 10 000 would be 51 MB and is refused at the
 * first step. Afterwards each product's row lives in the catalog's record (up to 1.5 KB) and is
 * rewritten whole by every update. More than this needs the rows moved out of the checkpoint
 * and the record — a change of design, not of this number.
 */
export const PRODUCT_COUNT_MAX = 2_500;
/**
 * The most products a catalog of a Google Drive space holds (owner, 2026-12-05): its sheet is
 * written through Google, and 400 is what it has run on. `PRODUCT_COUNT_MAX` is an R2 space's.
 * The database holds the same number (`private.catalog_product_cap`, 20261229600000).
 */
export const DRIVE_PRODUCT_COUNT_MAX = 400;
/**
 * How many different videos or pictures one catalog shows (re-stitch variations, creatives).
 * Unchanged by the product limit: each is a file somebody has to make.
 */
export const CATALOG_VARIANT_COUNT_MAX = 400;
export const PRODUCT_COUNT_DEFAULT = 100;
export const PRICE_MIN = 1;
export const PRICE_MAX = 999_999;
export const TITLE_MAX = 200;
export const DESCRIPTION_MAX = 9999;
export const IMAGE_LINK_MAX = 2048;
export const SOURCE_LINK_MAX = 8192;

export const PRODUCT_CATALOG_SHEET_NAME = 'catalog_products';
export const SPREADSHEET_MIME_TYPE = 'application/vnd.google-apps.spreadsheet';
/** The description row and the key row come before the first product. */
export const PRODUCT_CATALOG_HEADER_ROWS = 2;
/** The tallest table a catalog writes: both header rows and every product. */
export const PRODUCT_CATALOG_ROWS_MAX = PRODUCT_COUNT_MAX + PRODUCT_CATALOG_HEADER_ROWS;

export type Cell = { t: 'string'; v: string } | { t: 'number'; v: number };

export interface ProductCatalogSettingsValues {
  title: string;
  description: string;
  price: number;
  imageLink: string;
}

/**
 * The rest of what one product says (024, US21).
 *
 * Every row used to carry Meta's own example — royal blue, size M, cotton, "stripes", one barcode,
 * a sale that ended in 2020 — under a hundred different names, which reads as one product typed a
 * hundred times. These follow the name where the name decides them (a Navy Twill Jeans row is navy
 * and twill) and are drawn where nothing decides them.
 */
export interface ProductCatalogRowDetails {
  /** The discounted price, under the row's own price. */
  salePrice: number;
  /** When the sale runs, as Meta's `start/end`. */
  saleWindow: string;
  color: string;
  size: string;
  material: string;
  pattern: string;
  gender: string;
  style: string;
  googleCategory: string;
  fbCategory: string;
  /** The made-up label the whole catalog sells under. */
  brand: string;
  quantity: number;
  shippingWeight: string;
  shipping: string;
  videoTag: string;
  /** What distinguishes this row's video link, in place of 022's row number. */
  videoParam: string;
  tags: readonly [string, string];
  /**
   * The file name of the picture this row shows (024, US27). Never written to the sheet: it is
   * kept so a later update can pair the row's words with the picture it already has.
   */
  pictureName: string | null;
  pictureImage?: PublishedCatalogImage;
}

/**
 * What one product row says (024): its own name, text, price and picture. A catalog made from the
 * space's pools gives every row different ones; a catalog from before pools repeats the settings.
 * The US21 details come with a catalog planned from pools; a sheet from before them keeps Meta's
 * example values, which is what `PRODUCT_CATALOG_TEMPLATE` falls back to.
 */
export interface ProductCatalogRowValues extends Partial<ProductCatalogRowDetails> {
  contentPolicyVersion?: 1;
  contentVariantId?: number;
  title: string;
  description: string;
  price: number;
  imageLink: string;
}

/** A space's settings as stored now: single values are fallbacks, price is a range. */
export interface ProductCatalogSpaceSettings {
  contentPolicyVersion?: 1;
  title: string | null;
  description: string | null;
  imageLink: string | null;
  priceMin: number;
  priceMax: number;
}

/**
 * A picture file as Meta can fetch it. The viewer page (`/file/d/…/view`) is HTML, not an image;
 * `uc?export=view` answers with the file itself once it is shared by link.
 */
export function driveImageLink(fileId: string, resourceKey: string | null): string {
  const base = `https://drive.google.com/uc?export=view&id=${encodeURIComponent(fileId)}`;
  return resourceKey ? `${base}&resourcekey=${encodeURIComponent(resourceKey)}` : base;
}

/** A whole number of dollars in the range, both ends included. */
export function randomPrice(min: number, max: number, random: () => number = Math.random): number {
  const low = Math.min(min, max);
  const high = Math.max(min, max);
  return low + Math.floor(random() * (high - low + 1));
}

/** A single automatic row, after the final image has been selected. */
export function automaticCatalogRow(input: {
  imageLink: string;
  pictureImage?: PublishedCatalogImage;
  pictureName?: string | null;
  draw: ReturnType<typeof createCatalogContentDraw>;
  brand: string;
  random?: () => number;
  now?: number;
}): ProductCatalogRowValues {
  const facts = automaticCatalogImageFacts(input);
  const selected = input.draw(facts);
  const details = drawProductDetails({
    title: selected.title,
    price: selected.price,
    brand: input.brand,
    random: input.random,
    now: input.now,
    pictureColor: facts.color
  });
  return {
    ...details,
    title: selected.title,
    description: selected.description,
    price: selected.price,
    imageLink: input.imageLink,
    pictureName: input.pictureName ?? null,
    ...(input.pictureImage ? { pictureImage: input.pictureImage } : {}),
    contentPolicyVersion: selected.policyVersion,
    contentVariantId: selected.variantId,
    /* Owner decision 2026-11-16: every column of a new catalog is filled, as it was before 055.
       The picture still decides the colour; size, fabric, pattern, style, shipping and weight
       are drawn per row like any other catalog's. */
    color: facts.color ?? details.color
  };
}

/**
 * Every row's values, from the draws and the settings (024, US21).
 *
 * A drawn text and a drawn picture go to a row each, in order; a pool that was empty leaves the
 * settings' single value in its place. Null when some row would have no name, text or picture at
 * all — the space is not ready to make a catalog.
 *
 * The rest of the row is made up around its name (024, US21): the colour and the fabric the name
 * already says, a category and a style that suit the garment, and a size, a pattern, a weight and
 * a stock count drawn per row. One invented brand covers the whole catalog, the way a shop has
 * one name.
 */
export function planCatalogRows(input: {
  count: number;
  settings: ProductCatalogSpaceSettings;
  texts: ReadonlyArray<{ title: string; description: string }>;
  /** The pictures drawn for this catalog, with the file names that say what they show. */
  images: ReadonlyArray<{ link: string; name?: string | null; image?: PublishedCatalogImage }>;
  random?: () => number;
  now?: number;
  /** The catalog's own label; invented when none is given. */
  brand?: string;
}): ProductCatalogRowValues[] | null {
  const random = input.random ?? Math.random;
  const brand = input.brand ?? inventedBrand(random);
  const rows: ProductCatalogRowValues[] = [];
  if (input.settings.contentPolicyVersion === AUTOMATIC_CATALOG_CONTENT_VERSION) {
    const draw = createCatalogContentDraw(random);
    for (let index = 0; index < input.count; index += 1) {
      const image = input.images[index % input.images.length];
      const imageLink = image?.link || input.settings.imageLink;
      if (!imageLink) return null;
      rows.push(
        automaticCatalogRow({
          imageLink,
          pictureImage: image?.image,
          pictureName: image?.name,
          draw,
          brand,
          random,
          now: input.now
        })
      );
    }
    return rows;
  }
  const spare = [...input.texts];
  const factsCache = new Map<string, ReturnType<typeof pictureFacts>>();
  const readTextFacts = (title: string) => {
    let facts = factsCache.get(title);
    if (!facts) {
      facts = pictureFacts(title);
      factsCache.set(title, facts);
    }
    return facts;
  };
  for (let index = 0; index < input.count; index += 1) {
    const image: { link: string; name?: string | null; image?: PublishedCatalogImage } =
      input.images.length > 0
        ? input.images[index % input.images.length]
        : { link: input.settings.imageLink ?? '', name: null };
    const facts = image?.image
      ? catalogImageFacts(image.image)
      : image?.name
        ? pictureFacts(image.name)
        : { garment: null, color: null };
    const text = takeMatchingText(spare, facts, readTextFacts);
    const imageLink = image?.link || input.settings.imageLink;
    /* The picture decides the colour: a name in navy over a photo of a black hoodie is the one
       contradiction a reader sees without opening anything (024, US27). */
    const said = text ? colorOf(text.title) : null;
    const recoloured =
      text && facts.color && said && said !== facts.color
        ? {
            title: recolour(text.title, said, facts.color),
            description: recolour(text.description, said, facts.color)
          }
        : text;
    const title = recoloured?.title ?? input.settings.title;
    const description = recoloured?.description ?? input.settings.description;
    const canGenerateFactualText = image?.image?.classification.mode === 'matched';
    if (!imageLink || ((!title || !description) && !canGenerateFactualText)) return null;
    const price = randomPrice(input.settings.priceMin, input.settings.priceMax, random);
    rows.push({
      title: title ?? '',
      description: description ?? '',
      imageLink,
      price,
      ...drawProductDetails({
        title: title ?? '',
        price,
        brand,
        random,
        now: input.now,
        pictureColor: facts.color
      }),
      pictureName: image?.name ?? null
    });
  }
  return rows.map((row, index) => {
    const source = input.images[index % input.images.length]?.image;
    return source ? pairCatalogImageRow(row, source, { allowTextGeneration: true }) : row;
  });
}

/**
 * The name that suits this picture, taken out of what was drawn (024, US27).
 *
 * The pools are drawn without repeats and paired here rather than by position: a photo named
 * `hoodie_black_01.jpg` takes a hoodie name, and a black one where the pool has it. When nothing
 * matches — the picture's name says nothing, or the pool holds no such garment — the next name
 * is used, which is exactly what happened to every row before.
 */
export function takeMatchingText(
  spare: Array<{ title: string; description: string }>,
  facts: { garment: { name: string } | null; color: string | null },
  readFacts: typeof pictureFacts = pictureFacts
): { title: string; description: string } | null {
  if (spare.length === 0) return null;
  const wanted = facts.garment?.name ?? null;
  if (!wanted) return spare.shift() ?? null;
  /* The name is read with the same vocabulary as the file name, so "Nova Cotton Oversized Tee"
     and `tshirt_white_01.jpg` are known to be the same garment. */
  const reads = spare.map(text => readFacts(text.title));
  const exact = reads.findIndex(
    read => read.garment?.name === wanted && facts.color !== null && read.color === facts.color
  );
  const sameGarment = reads.findIndex(read => read.garment?.name === wanted);
  const index = exact >= 0 ? exact : sameGarment >= 0 ? sameGarment : 0;
  return spare.splice(index, 1)[0] ?? null;
}

type ColumnSource =
  | { kind: 'contentId' }
  | { kind: 'setting'; setting: 'title' | 'description' | 'price' | 'imageLink' }
  | { kind: 'sourceLink' }
  | { kind: 'copyOf'; column: string }
  | { kind: 'videoLink' }
  | { kind: 'rowDetail'; detail: RowDetailSource; fallback: Cell }
  | { kind: 'blank' }
  | { kind: 'fixed'; cell: Cell };

/** A column filled from the row's own details, with `tag0`/`tag1` for the two product tags. */
type RowDetailSource = keyof ProductCatalogRowDetails | 'tag0' | 'tag1';

export interface ProductCatalogColumn {
  column: string;
  key: string;
  description: string;
  source: ColumnSource;
}

export type ParseResult<T, E extends string> = { ok: true; value: T } | { ok: false; error: E };

/**
 * A product count as a person types it: digits only, surrounding spaces and leading zeros
 * forgiven (`007` is seven), and never more than six digits — nothing longer is a count here.
 */
export function parseProductCount(value: unknown): ParseResult<number, 'count'> {
  let digits: string;
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) return { ok: false, error: 'count' };
    digits = String(value);
  } else if (typeof value === 'string') {
    digits = value.trim();
  } else {
    return { ok: false, error: 'count' };
  }
  if (!/^\d{1,6}$/u.test(digits)) return { ok: false, error: 'count' };
  const count = Number(digits);
  return count >= PRODUCT_COUNT_MIN && count <= PRODUCT_COUNT_MAX
    ? { ok: true, value: count }
    : { ok: false, error: 'count' };
}

/** An `http`/`https` link with nothing around or inside it that a browser would not keep. */
/**
 * A link as pasted (024: the owner wants no validation): whitespace dropped, `https://` put in
 * front of a link typed without its scheme. Only empty or overlong is refused. The web copy in
 * `apps/web/src/team/product-catalog/limits.ts` must agree (parity test).
 */
export function parseWebLink(value: unknown, max: number): ParseResult<string, 'link'> {
  if (typeof value !== 'string') return { ok: false, error: 'link' };
  const compact = value.replace(/\s+/gu, '');
  if (compact.length === 0) return { ok: false, error: 'link' };
  const link = /^https?:\/\//iu.test(compact) ? compact : `https://${compact}`;
  return link.length > max ? { ok: false, error: 'link' } : { ok: true, value: link };
}

/** A whole-dollar price as the sheet writes it — the owner's form, comma and all. */
export function formatPrice(price: number): string {
  return `${price},00 USD`;
}

/**
 * The link a signed-out viewer can open a Drive video with. Drive hands back `usp=drivesdk`;
 * the owner's template uses `usp=sharing`, and a file with a resource key needs it in the link.
 */
export function videoShareLink(fileId: string, resourceKey: string | null): string {
  const base = `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view?usp=sharing`;
  return resourceKey ? `${base}&resourcekey=${encodeURIComponent(resourceKey)}` : base;
}
function catalogVideoVariation(link: string, mark: string): string {
  const hash = link.indexOf('#');
  const base = hash < 0 ? link : link.slice(0, hash);
  const fragment = hash < 0 ? '' : link.slice(hash);
  const separator = base.includes('?') ? (/[?&]$/u.test(base) ? '' : '&') : '?';
  return `${base}${separator}v=${encodeURIComponent(mark)}${fragment}`;
}

export type CatalogCreativeKind = 'video' | 'image';

/** 062: one creative as the catalog's settings snapshot keeps it (`_catalogCreatives`). */
export interface CatalogSnapshotCreative {
  ordinal: number;
  materialId: string;
  alias: string;
  kind: CatalogCreativeKind;
  imageId?: string;
  /** The creative's current link in H (image) or the base of Z (video without restitch). */
  link?: string;
  linkKind?: 'r2' | 'drive';
  linkRevision?: number;
  /**
   * The product link (C) of this creative's block, when SUB «Креатив» tells blocks apart.
   * Absent: the block takes the catalog's single source link.
   */
  sourceLink?: string;
}

/** 062: what a catalog's snapshot says about its creatives; null for a catalog from before. */
export interface CatalogCreativeLayout {
  kind: CatalogCreativeKind;
  creatives: CatalogSnapshotCreative[];
  /** The creative's ordinal for every row, in row order. */
  rowCreatives: number[];
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Reads `_catalogCreativeKind` / `_catalogCreatives` / `_catalogRowCreatives`. Absent → null; damaged → throws. */
export function parseCatalogCreativeLayout(
  snapshot: Record<string, unknown> | null | undefined,
  productCount?: number
): CatalogCreativeLayout | null {
  if (
    !snapshot ||
    (snapshot._catalogCreativeKind === undefined &&
      snapshot._catalogCreatives === undefined &&
      snapshot._catalogRowCreatives === undefined)
  )
    return null;
  const kind = snapshot._catalogCreativeKind;
  const list = snapshot._catalogCreatives;
  const rows = snapshot._catalogRowCreatives;
  if (
    (kind !== 'video' && kind !== 'image') ||
    !Array.isArray(list) ||
    list.length < 1 ||
    list.length > CATALOG_VARIANT_COUNT_MAX ||
    !Array.isArray(rows) ||
    rows.length < 1 ||
    rows.length > PRODUCT_COUNT_MAX ||
    (productCount !== undefined && rows.length !== productCount)
  )
    throw new Error('INVALID_CATALOG_CREATIVES');
  const creatives: CatalogSnapshotCreative[] = list.map((entry, index) => {
    if (
      !isRecord(entry) ||
      entry.ordinal !== index ||
      typeof entry.materialId !== 'string' ||
      !UUID_PATTERN.test(entry.materialId) ||
      typeof entry.alias !== 'string' ||
      entry.alias.length > 160 ||
      entry.kind !== kind ||
      (entry.imageId !== undefined &&
        (typeof entry.imageId !== 'string' || !UUID_PATTERN.test(entry.imageId))) ||
      (entry.link !== undefined &&
        (typeof entry.link !== 'string' || !/^https:\/\/\S+$/u.test(entry.link))) ||
      (entry.linkKind !== undefined && entry.linkKind !== 'r2' && entry.linkKind !== 'drive') ||
      (entry.linkRevision !== undefined &&
        (typeof entry.linkRevision !== 'number' || !Number.isSafeInteger(entry.linkRevision))) ||
      (entry.sourceLink !== undefined &&
        (typeof entry.sourceLink !== 'string' ||
          entry.sourceLink.length > SOURCE_LINK_MAX ||
          !/^https?:\/\/\S+$/u.test(entry.sourceLink)))
    )
      throw new Error('INVALID_CATALOG_CREATIVES');
    return {
      ordinal: index,
      materialId: entry.materialId,
      alias: entry.alias,
      kind,
      ...(typeof entry.imageId === 'string' ? { imageId: entry.imageId } : {}),
      ...(typeof entry.link === 'string' ? { link: entry.link } : {}),
      ...(entry.linkKind === 'r2' || entry.linkKind === 'drive'
        ? { linkKind: entry.linkKind }
        : {}),
      ...(typeof entry.linkRevision === 'number' ? { linkRevision: entry.linkRevision } : {}),
      ...(typeof entry.sourceLink === 'string' ? { sourceLink: entry.sourceLink } : {})
    };
  });
  const rowCreatives = rows.map(value => {
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < 0 ||
      value >= creatives.length
    )
      throw new Error('INVALID_CATALOG_CREATIVES');
    return value;
  });
  // Blocks are contiguous and in creative order; every creative keeps at least one row.
  for (let index = 1; index < rowCreatives.length; index += 1)
    if (
      rowCreatives[index]! < rowCreatives[index - 1]! ||
      rowCreatives[index]! > rowCreatives[index - 1]! + 1
    )
      throw new Error('INVALID_CATALOG_CREATIVES');
  if (rowCreatives[0] !== 0 || rowCreatives[rowCreatives.length - 1] !== creatives.length - 1)
    throw new Error('INVALID_CATALOG_CREATIVES');
  return { kind, creatives, rowCreatives };
}

/** The snapshot keys for a layout, ready to spread into `settings_snapshot`. */
export function catalogCreativeSnapshot(layout: CatalogCreativeLayout): Record<string, unknown> {
  return {
    _catalogCreativeKind: layout.kind,
    _catalogCreatives: layout.creatives.map(creative => ({ ...creative })),
    _catalogRowCreatives: [...layout.rowCreatives]
  };
}

/** Row ordinals from copies: contiguous blocks in creative order. */
export function catalogRowCreatives(copies: readonly number[]): number[] {
  return copies.flatMap((count, ordinal) => Array.from({ length: count }, () => ordinal));
}

/**
 * 20261231974000: the creative of every row once a catalog has grown to `count` rows, in the order
 * a round makes them: the rows it has, then the rows it adds. New rows go to the creatives in
 * turn, and the turn starts where the catalog's count left it: row number `n` (from 0) belongs to
 * creative `n mod creatives`. So over the rounds every creative takes as many new products as the
 * others, whatever each round adds — one a round included. The same catalog and the same count
 * give the same answer: a round tried again spreads its rows as its first try did.
 */
export function catalogGrownRowCreatives(
  rowCreatives: readonly number[],
  creatives: number,
  count: number
): number[] {
  const grown = [...rowCreatives];
  for (let row = rowCreatives.length; row < count; row += 1) grown.push(row % creatives);
  return grown;
}

/**
 * The order that puts such rows back into blocks (each creative's rows together, in creative
 * order, the rows it had before the ones it gained): `order[position]` is where the row stood.
 */
export function catalogBlockOrder(rowCreatives: readonly number[]): number[] {
  return rowCreatives
    .map((_, row) => row)
    .sort((a, b) => rowCreatives[a]! - rowCreatives[b]! || a - b);
}

/**
 * 062: what a row's cells take from its creative. The ID is prefixed; Z is the creative's own
 * video (with the row's `?v=`), or empty for an image; H is the creative's image link when it is
 * already published, otherwise the row's own (white) picture; AA is empty for an image.
 */
export interface CatalogCreativeCells {
  idPrefix: string | null;
  kind: CatalogCreativeKind;
  videoLink?: string | null;
  imageLink?: string | null;
  /** C of the block's rows when it has its own (SUB «Креатив» per creative). */
  sourceLink?: string | null;
}

/** The cell inputs of a layout: prefixes from aliases, links from the creatives' current links. */
export function catalogCreativeCells(
  layout: CatalogCreativeLayout,
  options: { imageLinks?: boolean } = {}
): CatalogCreativeCells[] {
  return layout.creatives.map(creative => ({
    idPrefix: catalogIdPrefix(creative.alias),
    kind: creative.kind,
    ...(creative.kind === 'video' && creative.link ? { videoLink: creative.link } : {}),
    ...(creative.kind === 'image' && options.imageLinks !== false && creative.link
      ? { imageLink: creative.link }
      : {}),
    ...(creative.sourceLink ? { sourceLink: creative.sourceLink } : {})
  }));
}

export const PRODUCT_CATALOG_TEMPLATE: readonly ProductCatalogColumn[] = [
  {
    column: 'A',
    key: 'id',
    description:
      "# Обязательно | A unique content ID for the item. Use the item's SKU if you can. Each content ID must appear only once in your catalog. To run dynamic ads this ID must exactly match the content ID for the same item in your Meta Pixel code. Character limit: 100",
    source: { kind: 'contentId' }
  },
  {
    column: 'B',
    key: 'title',
    description:
      '# Обязательно | A specific and relevant title for the item. See title specifications: https://www.facebook.com/business/help/2104231189874655 Character limit: 200',
    source: { kind: 'setting', setting: 'title' }
  },
  {
    column: 'C',
    key: 'description',
    description:
      "# Обязательно | A short and relevant description of the item. Include specific or unique product features like material or color. Use plain text and don't enter text in all capital letters. See description specifications: https://www.facebook.com/business/help/2302017289821154 Character limit: 9999",
    source: { kind: 'setting', setting: 'description' }
  },
  {
    column: 'D',
    key: 'availability',
    description:
      '# Обязательно | The current availability of the item. | Поддерживаемые значения: in stock; out of stock',
    source: { kind: 'fixed', cell: { t: 'string', v: 'in stock' } }
  },
  {
    column: 'E',
    key: 'condition',
    description:
      '# Обязательно | The current condition of the item. | Поддерживаемые значения: new; used',
    source: { kind: 'fixed', cell: { t: 'string', v: 'new' } }
  },
  {
    column: 'F',
    key: 'price',
    description:
      "# Обязательно | The price of the item. Format the price as a number followed by the 3-letter currency code (ISO 4217 standards). Use a period (.) as the decimal point; don't use a comma.",
    source: { kind: 'setting', setting: 'price' }
  },
  {
    column: 'G',
    key: 'link',
    description:
      '# Обязательно | The URL of the specific product page where people can buy the item.',
    source: { kind: 'sourceLink' }
  },
  {
    column: 'H',
    key: 'image_link',
    description:
      '# Обязательно | The URL for the main image of your item. Images must be in a supported format (JPG/GIF/PNG) and at least 500 x 500 pixels.',
    source: { kind: 'setting', setting: 'imageLink' }
  },
  {
    column: 'I',
    key: 'brand',
    description: '# Обязательно | Фирменное название товара. Не более 100 символов.',
    source: { kind: 'rowDetail', detail: 'brand', fallback: { t: 'string', v: 'Facebook' } }
  },
  {
    column: 'J',
    key: 'google_product_category',
    description:
      '# Необязательно | The Google product category for the item. Learn more about product categories: https://www.facebook.com/business/help/526764014610932.',
    source: {
      kind: 'rowDetail',
      detail: 'googleCategory',
      fallback: { t: 'string', v: 'Apparel & Accessories > Clothing' }
    }
  },
  {
    column: 'K',
    key: 'fb_product_category',
    description:
      '# Необязательно | The Facebook product category for the item. Learn more about product categories: https://www.facebook.com/business/help/526764014610932.',
    source: {
      kind: 'rowDetail',
      detail: 'fbCategory',
      fallback: { t: 'string', v: 'Clothing & Accessories > Clothing' }
    }
  },
  {
    column: 'L',
    key: 'quantity_to_sell_on_facebook',
    description:
      "# Необязательно | The quantity of this item you have to sell on Facebook and Instagram with checkout. Must be 1 or higher or the item won't be buyable",
    source: { kind: 'rowDetail', detail: 'quantity', fallback: { t: 'number', v: 75 } }
  },
  {
    column: 'M',
    key: 'sale_price',
    description:
      "# Необязательно | The discounted price of the item if it's on sale. Format the price as a number followed by the 3-letter currency code (ISO 4217 standards). Use a period (.) as the decimal point; don't use a comma. A sale price is required if you want to use an overlay for discounted prices.",
    source: { kind: 'rowDetail', detail: 'salePrice', fallback: { t: 'string', v: '' } }
  },
  {
    column: 'N',
    key: 'sale_price_effective_date',
    description:
      "# Необязательно | The time range for your sale period. Includes the date and time/time zone when your sale starts and ends. If this field is blank any items with a sale_price remain on sale until you remove the sale price. Use this format: YYYY-MM-DDT23:59+00:00/YYYY-MM-DDT23:59+00:00. Enter the start date as YYYY-MM-DD. Enter a 'T'. Enter the start time in 24-hour format (00:00 to 23:59) followed by the UTC time zone (-12:00 to +14:00). Enter '/' and then repeat the same format for your end date and time. The example row below uses PST time zone (-08:00).",
    source: { kind: 'rowDetail', detail: 'saleWindow', fallback: { t: 'string', v: '' } }
  },
  {
    column: 'O',
    key: 'item_group_id',
    description:
      '# Необязательно | Use this field to create variants of the same item. Enter the same group ID for all variants within a group. Learn more about variants: https://www.facebook.com/business/help/2256580051262113 Character limit: 100.',
    source: { kind: 'fixed', cell: { t: 'string', v: '' } }
  },
  {
    column: 'P',
    key: 'gender',
    description:
      '# Необязательно | Пол человека; на которого рассчитан этот товар. | Поддерживаемые значения: female; male; unisex',
    source: { kind: 'rowDetail', detail: 'gender', fallback: { t: 'string', v: 'unisex' } }
  },
  {
    column: 'Q',
    key: 'color',
    description:
      "# Необязательно | The color of the item. Use one or more words to describe the color. Don't use a hex code. Character limit: 200.",
    source: { kind: 'rowDetail', detail: 'color', fallback: { t: 'string', v: 'royal blue' } }
  },
  {
    column: 'R',
    key: 'size',
    description:
      '# Необязательно | The size of the item written as a word or abbreviation or number. For example: small; XL; 12. Character limit: 200.',
    source: { kind: 'rowDetail', detail: 'size', fallback: { t: 'string', v: 'M' } }
  },
  {
    column: 'S',
    key: 'age_group',
    description:
      '# Необязательно | Возрастная группа; на которую рассчитан товар. | Поддерживаемые значения: adult; all ages; infant; kids; newborn; teen; toddler',
    source: { kind: 'fixed', cell: { t: 'string', v: 'adult' } }
  },
  {
    column: 'T',
    key: 'material',
    description:
      '# Необязательно | Материал; из которого изготовлен товар; например хлопок; деним или кожа. Лимит: 200\u00a0символов.',
    source: { kind: 'rowDetail', detail: 'material', fallback: { t: 'string', v: 'cotton' } }
  },
  {
    column: 'U',
    key: 'pattern',
    description:
      '# Необязательно | The pattern or graphic print on the item. Character limit: 100.',
    source: { kind: 'rowDetail', detail: 'pattern', fallback: { t: 'string', v: 'stripes' } }
  },
  {
    column: 'V',
    key: 'shipping',
    description:
      '# Необязательно | Информация о доставке товара в следующем формате: "Страна:Регион:Служба:Цена". В цене следует указать 3-буквенный код валюты по стандарту ISO 4217. Чтобы использовать в рекламе оверлей "Бесплатная доставка"; для цены доставки укажите значение "0.0". Данные о доставке в разные регионы или страны нужно отделять точкой с запятой (";") или запятой (";"). Только люди из определенного региона или страны увидят информацию о доставке в этот регион или страну. Если данные о доставке для всей страны одинаковы; регион можно не указывать (оставьте последовательность символов "::").',
    source: {
      kind: 'rowDetail',
      detail: 'shipping',
      fallback: { t: 'string', v: 'US:CA:Ground:9.99 USD;US:NY:Air:15.99 USD' }
    }
  },
  {
    column: 'W',
    key: 'shipping_weight',
    description:
      '# Необязательно | The shipping weight of the item. Include the unit of measurement (lb/oz/g/kg).',
    source: { kind: 'rowDetail', detail: 'shippingWeight', fallback: { t: 'string', v: '10 kg' } }
  },
  {
    column: 'X',
    key: 'offer_disclaimer',
    description:
      '# Необязательно | Legal disclaimer text for product offers. This text provides important legal or regulatory information that must be displayed with the product offer. For example: "Valid while supplies last. Terms and conditions apply."',
    source: {
      kind: 'fixed',
      cell: { t: 'string', v: 'Valid while supplies last. Terms and conditions apply.' }
    }
  },
  {
    column: 'Y',
    key: 'offer_disclaimer_url',
    description:
      '# Необязательно | URL linking to the full disclaimer text. This provides a link to a page containing the complete disclaimer information for the product offer. For example: "https://example.com/terms-and-conditions"',
    source: { kind: 'sourceLink' }
  },
  {
    column: 'Z',
    key: 'video[0].url',
    description:
      '# Необязательно | URL видео о товаре. Добавьте ссылку на видеофайл в файловом хранилище; а не на видеопроигрыватель. Поддерживаемые форматы видео: .3g2; .3gp; .3gpp; .asf; .avi; .dat; .divx; .dv; .f4v; .flv; .gif; .m2ts; .m4v; .mkv; .mod; .mov; .mp4; .mpe; .mpeg; .mpeg4; .mpg; .mts; .nsv; .ogm; .ogv; .qt; .tod; .ts; .vob и .wmv.',
    source: { kind: 'videoLink' }
  },
  {
    column: 'AA',
    key: 'video[0].tag[0]',
    description:
      '# Необязательно | URL видео о товаре. Добавьте ссылку на видеофайл в файловом хранилище; а не на видеопроигрыватель. Поддерживаемые форматы видео: .3g2; .3gp; .3gpp; .asf; .avi; .dat; .divx; .dv; .f4v; .flv; .gif; .m2ts; .m4v; .mkv; .mod; .mov; .mp4; .mpe; .mpeg; .mpeg4; .mpg; .mts; .nsv; .ogm; .ogv; .qt; .tod; .ts; .vob и .wmv.',
    source: { kind: 'rowDetail', detail: 'videoTag', fallback: { t: 'string', v: 'Gym' } }
  },
  {
    column: 'AB',
    key: 'gtin',
    description:
      '# Необязательно | Международный торговый код товара (GTIN). Рекомендуется для классификации товара. Может отображаться на штрихкоде; упаковке или обложке книги. Указывайте GTIN только в том случае; если вы уверены в его правильности. К типам GTIN относятся UPC (12 цифр); EAN (13 цифр); JAN (8 или 13 цифр); ISBN (13 цифр) или ITF-14 (14 цифр)',
    source: { kind: 'blank' }
  },
  {
    column: 'AC',
    key: 'product_tags[0]',
    description:
      '# Необязательно | Add labels to products to help filter them into product sets. Max characters: 110 per label; 5000 labels per product',
    source: { kind: 'rowDetail', detail: 'tag0', fallback: { t: 'string', v: 'some_string' } }
  },
  {
    column: 'AD',
    key: 'product_tags[1]',
    description:
      '# Необязательно | Add labels to products to help filter them into product sets. Max characters: 110 per label; 5000 labels per product',
    source: { kind: 'rowDetail', detail: 'tag1', fallback: { t: 'string', v: 'other' } }
  },
  {
    column: 'AE',
    key: 'style[0]',
    description: '# Необязательно | Опишите стиль этого товара.',
    source: { kind: 'rowDetail', detail: 'style', fallback: { t: 'string', v: 'Bodycon' } }
  }
];

/**
 * The whole sheet as cells: the template's description row, its key row, then one row per
 * product. A row planned from the space's pools carries its own name, text, price, picture and
 * details (024, US21); one without falls back to the settings and to Meta's example values.
 *
 * Content IDs are made here rather than taken from the rows, so every write of a sheet — the
 * first one and every update after it — carries IDs no catalog has used before. The video link
 * gets a distinct query appended per row, as 022's `?v=001` did.
 */
export type CatalogVideoCellDelivery =
  Readonly<{ kind: 'deferred' }> | Readonly<{ kind: 'assigned'; videoLinks: readonly string[] }>;

export function buildProductCatalogRows(input: {
  settings: ProductCatalogSettingsValues;
  sourceLink: string;
  videoLink: string;
  count: number;
  /** Append a per-row video variation; enabled for older callers by default. */
  randomLinkVariation?: boolean;
  /** Per-row values (024); a row without one repeats the settings. */
  rows?: readonly ProductCatalogRowValues[];
  /** A fresh content ID; injectable so a test can hold it still. */
  newId?: () => string;
  /** Trusted frozen publication decision; never inferred from metadata video_link. */
  videoDelivery?: CatalogVideoCellDelivery;
  /** 062: the catalog's creatives and, per row, which one it belongs to. */
  creatives?: readonly CatalogCreativeCells[];
  rowCreatives?: readonly number[];
}): Cell[][] {
  if (
    (input.creatives === undefined) !== (input.rowCreatives === undefined) ||
    (input.rowCreatives &&
      (input.rowCreatives.length !== input.count ||
        input.rowCreatives.some(
          ordinal => !Number.isSafeInteger(ordinal) || !input.creatives![ordinal]
        )))
  )
    throw new Error('INVALID_INPUT');
  const creativeOf = (index: number): CatalogCreativeCells | null =>
    input.rowCreatives ? input.creatives![input.rowCreatives[index - 1]!]! : null;
  if (
    input.videoDelivery?.kind === 'assigned' &&
    (input.videoDelivery.videoLinks.length !== input.count ||
      input.videoDelivery.videoLinks.some(
        link => typeof link !== 'string' || !/^https?:\/\//u.test(link)
      ))
  )
    throw new Error('INVALID_INPUT');
  const text = (v: string): Cell => ({ t: 'string', v });
  const rows: Cell[][] = [
    PRODUCT_CATALOG_TEMPLATE.map(column => text(column.description)),
    PRODUCT_CATALOG_TEMPLATE.map(column => text(column.key))
  ];
  const newId = input.newId ?? (() => contentId());
  const settingCell = (setting: keyof ProductCatalogSettingsValues, index: number): Cell => {
    const values = input.rows?.[index - 1] ?? input.settings;
    return setting === 'price' ? text(formatPrice(values.price)) : text(values[setting]);
  };
  const detailCell = (detail: RowDetailSource, index: number, fallback: Cell): Cell => {
    const values = input.rows?.[index - 1];
    if (!values) return fallback;
    if (detail === 'tag0' || detail === 'tag1') {
      const tag = values.tags?.[detail === 'tag0' ? 0 : 1];
      return tag === undefined ? fallback : text(tag);
    }
    const value = values[detail];
    if (value === undefined) return fallback;
    if (detail === 'salePrice') return text(formatPrice(value as number));
    return typeof value === 'number' ? { t: 'number', v: value } : text(String(value));
  };
  for (let index = 1; index <= input.count; index += 1) {
    const byColumn = new Map<string, Cell>();
    const row = PRODUCT_CATALOG_TEMPLATE.map(column => {
      const source = column.source;
      let cell: Cell;
      switch (source.kind) {
        case 'contentId': {
          const creative = creativeOf(index);
          cell = text(creative ? catalogProductId(creative.idPrefix, newId()) : newId());
          break;
        }
        case 'setting': {
          const creative = creativeOf(index);
          cell =
            source.setting === 'imageLink' && creative?.kind === 'image' && creative.imageLink
              ? text(creative.imageLink)
              : settingCell(source.setting, index);
          break;
        }
        case 'sourceLink':
          // Each creative's block links with its own SUB «Креатив» when it has one.
          cell = text(creativeOf(index)?.sourceLink ?? input.sourceLink);
          break;
        case 'copyOf':
          cell = byColumn.get(source.column) ?? text('');
          break;
        case 'videoLink': {
          const creative = creativeOf(index);
          if (creative?.kind === 'image') {
            cell = text('');
            break;
          }
          if (input.videoDelivery) {
            cell = text(
              input.videoDelivery.kind === 'deferred'
                ? ''
                : input.videoDelivery.videoLinks[index - 1]!
            );
            break;
          }
          const mark = input.rows?.[index - 1]?.videoParam ?? String(index).padStart(3, '0');
          const base = creative?.videoLink ?? input.videoLink;
          cell = text(
            input.randomLinkVariation === false ? base : catalogVideoVariation(base, mark)
          );
          break;
        }
        case 'rowDetail':
          cell =
            source.detail === 'videoTag' && creativeOf(index)?.kind === 'image'
              ? text('')
              : detailCell(source.detail, index, source.fallback);
          break;
        case 'blank':
          cell = text('');
          break;
        case 'fixed':
          cell = source.cell;
          break;
      }
      byColumn.set(column.column, cell);
      return cell;
    });
    rows.push(row);
  }
  return rows;
}

/** Narrow a persisted row recipe before reusing its random choices after a retry. */
export function parseCatalogRowRecipe(value: unknown): ProductCatalogRowValues[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > PRODUCT_COUNT_MAX) return null;
  const result: ProductCatalogRowValues[] = [];
  for (const r of value) {
    if (
      !isRecord(r) ||
      typeof r.title !== 'string' ||
      typeof r.description !== 'string' ||
      typeof r.price !== 'number' ||
      typeof r.imageLink !== 'string'
    )
      return null;
    const row: ProductCatalogRowValues = {
      title: r.title,
      description: r.description,
      price: r.price,
      imageLink: r.imageLink
    };
    if (r.contentPolicyVersion !== undefined || r.contentVariantId !== undefined) {
      if (
        r.contentPolicyVersion !== AUTOMATIC_CATALOG_CONTENT_VERSION ||
        typeof r.contentVariantId !== 'number' ||
        !Number.isInteger(r.contentVariantId) ||
        r.contentVariantId < 0 ||
        r.contentVariantId >= CATALOG_CONTENT_VARIANT_COUNT
      )
        return null;
      row.contentPolicyVersion = AUTOMATIC_CATALOG_CONTENT_VERSION;
      row.contentVariantId = r.contentVariantId;
    }
    for (const key of [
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
    ] as const) {
      if (r[key] !== undefined) {
        if (typeof r[key] !== 'string') return null;
        row[key] = r[key];
      }
    }
    for (const key of ['salePrice', 'quantity'] as const) {
      if (r[key] !== undefined) {
        if (typeof r[key] !== 'number' || !Number.isFinite(r[key])) return null;
        row[key] = r[key];
      }
    }
    if (r.pictureImage !== undefined) {
      if (!isPublishedCatalogImage(r.pictureImage)) return null;
      row.pictureImage = r.pictureImage;
    }
    if (r.pictureName !== undefined) {
      if (r.pictureName !== null && typeof r.pictureName !== 'string') return null;
      row.pictureName = r.pictureName;
    }
    if (r.tags !== undefined) {
      if (
        !Array.isArray(r.tags) ||
        r.tags.length !== 2 ||
        typeof r.tags[0] !== 'string' ||
        typeof r.tags[1] !== 'string'
      )
        return null;
      row.tags = [r.tags[0], r.tags[1]];
    }
    result.push(row);
  }
  return result;
}
