import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CATALOG_PRODUCT_COUNT_MAX,
  CATALOG_VARIANT_COUNT_MAX,
  CatalogVideoSetValidationError,
  parseCatalogVideoVariationCount
} from '../packages/shared/src/team/catalog-video-set.js';
import * as web from '../apps/web/src/team/product-catalog/limits.js';
import * as edge from '../supabase/functions/_shared/product-catalog.js';
import {
  CATALOG_IMAGE_DRAW_MAX,
  distinctImageBatches,
  drawCatalogImagePool,
  spreadCatalogImages
} from '../supabase/functions/_shared/catalog-image-draw.ts';
import { grownCount } from '../supabase/functions/catalog-updater/worker.ts';
import { globalFixtureId, globalImageFixture } from './fixtures/catalog-global.js';

// Owner, 2026-12-05: «прибери обмеження в 400 товарів в каталозі». A catalog holds what the
// system carries — 2 500, measured — and the count of different videos and pictures stays at 400.
const MIGRATION = readFileSync(
  new URL('../supabase/migrations/20261227600000_catalog_product_limit.sql', import.meta.url),
  'utf8'
);

describe('the product limit is one number', () => {
  it('in the web, the shared package, the Edge Functions and the database', () => {
    expect(edge.PRODUCT_COUNT_MAX).toBe(2_500);
    expect(web.PRODUCT_COUNT_MAX).toBe(edge.PRODUCT_COUNT_MAX);
    expect(CATALOG_PRODUCT_COUNT_MAX).toBe(edge.PRODUCT_COUNT_MAX);
    expect(edge.PRODUCT_CATALOG_ROWS_MAX).toBe(2_502);
    expect(MIGRATION).toContain(
      `check (product_count >= 1 and product_count <= ${edge.PRODUCT_COUNT_MAX})`
    );
    // No table guard of the migration names another number for rows.
    const tables = MIGRATION.slice(
      MIGRATION.indexOf('-- 1. Tables'),
      MIGRATION.indexOf('-- 2. Functions')
    );
    expect(tables.match(/<= \d+/gu)?.every(bound => bound === '<= 2500')).toBe(true);
  });

  it('and the count of different videos stays its own number', () => {
    expect(CATALOG_VARIANT_COUNT_MAX).toBe(400);
    expect(edge.CATALOG_VARIANT_COUNT_MAX).toBe(CATALOG_VARIANT_COUNT_MAX);
    expect(CATALOG_IMAGE_DRAW_MAX).toBe(400);
  });

  it.each(['401', '1000', '2500', '02500', '2501', '9999', '10000', '1000000'])(
    'and both sides say the same about %j',
    input => {
      const typed = web.validateProductCount(input);
      const parsed = edge.parseProductCount(input);
      expect(typed.ok).toBe(parsed.ok);
      expect(typed.ok).toBe(Number(input) <= 2_500);
    }
  );

  it('and a count field takes as many digits as the limit has', () => {
    expect(web.PRODUCT_COUNT_DIGITS).toBe(4);
  });
});

describe('a long catalog', () => {
  it('grows up to the limit and not past it', () => {
    expect(grownCount(400, true, () => 0)).toBe(401);
    expect(grownCount(2_498, true, () => 0.99)).toBe(2_500);
    expect(grownCount(2_500, true, () => 0.99)).toBe(2_500);
    expect(grownCount(2_490, true, () => 0, 50)).toBe(2_500);
  });

  it('may show at most 400 different videos', () => {
    expect(parseCatalogVideoVariationCount(400, 2_500, true)).toBe(400);
    expect(() => parseCatalogVideoVariationCount(401, 2_500, true)).toThrow(
      CatalogVideoSetValidationError
    );
    expect(() => parseCatalogVideoVariationCount(1, 2_501, false)).toThrow(
      CatalogVideoSetValidationError
    );
  });
});

describe('pictures for a catalog longer than one draw', () => {
  const named = (n: number, garment: string, color: string) => ({
    ...globalImageFixture(n),
    classification: { ...globalImageFixture(n).classification, garment, color }
  });

  it('asks the pool once, for 400, and shows those pictures again', async () => {
    const calls: Record<string, unknown>[] = [];
    const images = await drawCatalogImagePool(
      async (_name, params) => {
        calls.push(params);
        return Array.from({ length: 400 }, (_, n) => globalImageFixture(n + 1));
      },
      globalFixtureId(2),
      1_000,
      { contractVersion: 3, attemptId: globalFixtureId(3), catalogId: globalFixtureId(1) }
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.p_count).toBe(400);
    expect(images).toHaveLength(1_000);
    expect(images[400]).toEqual(images[0]);
    expect(images[999]).toEqual(images[199]);
    expect(new Set(images.map(image => JSON.stringify(image))).size).toBe(400);
  });

  it('sends the pool only the pairs of the rows it draws for', async () => {
    const pairs = Array.from({ length: 900 }, () => ({ garment: 'Hoodie', color: 'black' }));
    let sent: unknown;
    await drawCatalogImagePool(
      async (_name, params) => {
        sent = params.p_pairs;
        return Array.from({ length: 400 }, (_, n) => globalImageFixture(n + 1));
      },
      globalFixtureId(2),
      900,
      { contractVersion: 3, attemptId: globalFixtureId(3), catalogId: globalFixtureId(1), pairs }
    );
    expect(sent).toHaveLength(400);
  });

  it('asks as before for a catalog one draw covers', async () => {
    let asked: unknown;
    const images = await drawCatalogImagePool(
      async (_name, params) => {
        asked = params.p_count;
        return Array.from({ length: 400 }, (_, n) => globalImageFixture(n + 1));
      },
      globalFixtureId(2),
      400,
      { contractVersion: 3, attemptId: globalFixtureId(3), catalogId: globalFixtureId(1) }
    );
    expect(asked).toBe(400);
    expect(images).toHaveLength(400);
  });

  // The same table as supabase/tests/database/catalog-product-limit.test.sql: the database
  // spreads for a catalog it creates, this function for one the updater writes.
  it('gives a later row a drawn picture of its own garment and colour', () => {
    const drawn = [
      named(1, 'Hoodie', 'red'),
      named(2, 'Jeans', 'blue'),
      named(3, 'Hoodie', 'red'),
      { ...globalImageFixture(4), classification: { mode: 'unclassified' as const } }
    ];
    const hood = { garment: 'Hoodie', color: 'red' };
    const spread = spreadCatalogImages(drawn as never, 10, [
      null,
      null,
      null,
      null,
      hood,
      hood,
      { garment: 'Jeans', color: 'blue' },
      { garment: null, color: null },
      { garment: 'Coat', color: 'green' },
      hood
    ]);
    expect(spread.map(image => drawn.indexOf(image as never))).toEqual([
      0, 1, 2, 3, 0, 2, 1, 3, 0, 2
    ]);
  });

  it('repeats in order when no row names a pair', () => {
    const drawn = [globalImageFixture(1), globalImageFixture(2), globalImageFixture(3)];
    expect(spreadCatalogImages(drawn, 8).map(image => drawn.indexOf(image as never))).toEqual([
      0, 1, 2, 0, 1, 2, 0, 1
    ]);
    expect(spreadCatalogImages(drawn, 3)).toEqual(drawn);
    expect(spreadCatalogImages([], 5)).toEqual([]);
  });

  it('is checked once a picture, 400 a call', () => {
    const rows = Array.from({ length: 2_500 }, (_, n) => globalImageFixture((n % 900) + 1));
    const batches = distinctImageBatches(rows);
    expect(batches.map(batch => batch.length)).toEqual([400, 400, 100]);
    expect(distinctImageBatches([])).toEqual([]);
  });
});

// Owner, 2026-12-05: 2 500 is an R2 space's; a Google Drive space goes back to 400 — «жодним
// способом не більше … тільки не помилками а запобіжниками».
describe('a Google Drive space', () => {
  it('holds 400 products a catalog on both sides, and an R2 space 2 500', () => {
    expect(web.DRIVE_PRODUCT_COUNT_MAX).toBe(400);
    expect(edge.DRIVE_PRODUCT_COUNT_MAX).toBe(web.DRIVE_PRODUCT_COUNT_MAX);
    expect(web.productCountMaxFor(false)).toBe(400);
    expect(web.productCountMaxFor(true)).toBe(web.PRODUCT_COUNT_MAX);
  });

  it('brings a typed count down to the cap instead of refusing it', () => {
    expect(web.clampedCountText('900', 400)).toBe('400');
    expect(web.clampedCountText('400', 400)).toBe('400');
    expect(web.clampedCountText('0042', 400)).toBe('42');
    expect(web.clampedCountText('12a3', 2_500)).toBe('123');
    expect(web.clampedCountText('987654', 2_500)).toBe('2500');
    expect(web.clampedCountText('', 400)).toBe('');
    expect(web.validateProductCount('401', 400).ok).toBe(false);
    expect(web.validateProductCount('400', 400).ok).toBe(true);
  });

  it('is held by the database too: quick catalogs, launches, creating and growing', () => {
    const sql = readFileSync(
      'supabase/migrations/20261229600000_drive_catalog_cap_400.sql',
      'utf8'
    );
    expect(sql).toMatch(/then 2500 else 400 end/u);
    for (const target of [
      'service_admit_quick_catalogs',
      'service_begin_catalog_intent',
      'capture_catalog_round_video_snapshot',
      'catalog_nonvideo_update_context',
      'prepare_catalog_growth_video_recipe',
      'set_team_catalog_updater_grow_count_as_actor'
    ])
      expect(sql).toContain(target);
    expect(sql).toMatch(/before insert or update of draft_config on public\.team_launches/u);
  });
});
