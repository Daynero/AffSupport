// @deno-types="../../../packages/shared/dist/team/catalog-global-images.d.ts"
import { GLOBAL_CATALOG_IMAGE_LIMITS } from '../../../packages/shared/dist/team/catalog-global-images.js';
import { TeamFunctionError } from './errors.ts';
import { isRecord } from './validation.ts';
import {
  parseCatalogDrawnImage,
  type CatalogDrawnImage,
  type CatalogImageDrawOptions
} from './catalog-image-rows.ts';

export type CatalogImageRpc = (name: string, params: Record<string, unknown>) => Promise<unknown>;

export async function assertCatalogImageContract(
  call: CatalogImageRpc,
  teamId: string,
  version: 2 | 3 | undefined
) {
  const mode = await call('service_catalog_image_mode_v2', { p_team: teamId });
  if (mode !== 'legacy' && mode !== 'v2' && mode !== 'global')
    throw new TeamFunctionError('INVALID_RESPONSE');
  // A client below contract 3 predates the GLOBAL_* codes and would show
  // "unexpected response" (prod 2026-11-18: 1.4.4 tabs left open across the
  // 1.5.7 promotion). It knows this older code and asks to reload the page.
  if (mode === 'global' && version !== 3)
    throw new TeamFunctionError('CATALOG_IMAGE_UPGRADE_REQUIRED');
  if (mode === 'v2' && version !== 2 && version !== 3)
    throw new TeamFunctionError('CATALOG_IMAGE_UPGRADE_REQUIRED');
}

/**
 * How many pictures one draw asks the pool for. The pool's own bound: one recipe holds at most
 * 400 pictures (`service_catalog_global_allocate`, matched to the rows in set statements since
 * 20261231650000), and an attempt may draw only once. A catalog of more products shows the drawn pictures again
 * (`spreadCatalogImages`).
 */
export const CATALOG_IMAGE_DRAW_MAX = 400;

type ImagePair = { garment: string | null; color: string | null } | null;

/**
 * The pictures of the first rows, repeated down a catalog longer than one draw (owner,
 * 2026-12-05: no limit of 400 products). A row that named its own garment and colour takes, in
 * turn, a drawn picture of that garment and colour; one that named none, or whose pair was not
 * drawn, takes the next picture in order.
 */
export function spreadCatalogImages(
  drawn: readonly CatalogDrawnImage[],
  count: number,
  pairs?: readonly ImagePair[]
): CatalogDrawnImage[] {
  if (drawn.length === 0 || drawn.length >= count) return [...drawn];
  const result = [...drawn];
  const fitting = new Map<string, CatalogDrawnImage[]>();
  for (let index = drawn.length; index < count; index += 1) {
    const pair = pairs?.[index] ?? null;
    let pool: readonly CatalogDrawnImage[] = drawn;
    if (pair && pair.garment !== null && pair.color !== null) {
      const key = JSON.stringify([pair.garment, pair.color]);
      let matching = fitting.get(key);
      if (!matching) {
        // The pool's own comparison: the names as classified, a colour's hyphen read as a space.
        const color = pair.color.replace(/-/gu, ' ');
        matching = drawn.filter(image => {
          const facts = (image as { classification?: unknown }).classification;
          return (
            isRecord(facts) &&
            facts.mode === 'matched' &&
            facts.garment === pair.garment &&
            typeof facts.color === 'string' &&
            facts.color.replace(/-/gu, ' ') === color
          );
        });
        fitting.set(key, matching);
      }
      if (matching.length > 0) pool = matching;
    }
    result.push(pool[index % pool.length]!);
  }
  return result;
}

/**
 * The different pictures among a catalog's rows, in batches one validation call takes. A long
 * catalog shows each picture many times, and a picture is as valid on its hundredth row as on
 * its first: checking it once is the whole check.
 */
export function distinctImageBatches<T>(images: readonly T[]): T[][] {
  const seen = new Set<string>();
  const distinct: T[] = [];
  for (const image of images) {
    const key = JSON.stringify(image);
    if (seen.has(key)) continue;
    seen.add(key);
    distinct.push(image);
  }
  const batches: T[][] = [];
  for (let start = 0; start < distinct.length; start += CATALOG_IMAGE_DRAW_MAX)
    batches.push(distinct.slice(start, start + CATALOG_IMAGE_DRAW_MAX));
  return batches;
}

/** null denotes legacy mode; an empty admitted v2 pool needs settings repair. */
export async function drawCatalogImagePool(
  call: CatalogImageRpc,
  teamId: string,
  count: number,
  options: CatalogImageDrawOptions = {}
): Promise<CatalogDrawnImage[]> {
  if (
    count > CATALOG_IMAGE_DRAW_MAX &&
    (options.contractVersion === 2 || options.contractVersion === 3)
  ) {
    const drawn = await drawCatalogImagePool(call, teamId, CATALOG_IMAGE_DRAW_MAX, {
      ...options,
      ...(options.pairs ? { pairs: options.pairs.slice(0, CATALOG_IMAGE_DRAW_MAX) } : {})
    });
    // Legacy mode answers with the space's own Drive pictures, however few: they are not spread.
    return drawn.every(image => 'kind' in image)
      ? spreadCatalogImages(drawn, count, options.pairs)
      : drawn;
  }
  if (options.contractVersion === 2 || options.contractVersion === 3) {
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let result: unknown;
    try {
      result = await Promise.race([
        call(
          options.contractVersion === 3
            ? 'service_draw_product_catalog_images_v3'
            : 'service_draw_product_catalog_images_v2',
          {
            p_team: teamId,
            p_count: count,
            p_attempt: options.attemptId ?? null,
            p_scope: options.scope ?? 'create',
            ...(options.contractVersion === 3
              ? {
                  p_catalog: options.catalogId ?? options.attemptId ?? null,
                  p_pairs: options.pairs ?? []
                }
              : {})
          }
        ),
        new Promise<never>((_, reject) => {
          if (options.contractVersion !== 3) return;
          // The draw may first wait its turn behind other draws of the shared pool (20261229000000).
          deadline = setTimeout(
            () =>
              reject(new TeamFunctionError('GLOBAL_IMAGE_ALLOCATION_UNKNOWN', { retryable: true })),
            GLOBAL_CATALOG_IMAGE_LIMITS.allocationDeadlineMs +
              GLOBAL_CATALOG_IMAGE_LIMITS.allocationQueueMs
          );
        })
      ]);
    } finally {
      if (deadline !== undefined) clearTimeout(deadline);
    }
    if (result !== null) {
      if (!Array.isArray(result) || result.length > CATALOG_IMAGE_DRAW_MAX)
        throw new TeamFunctionError('INVALID_RESPONSE');
      if (result.length === 0)
        throw new TeamFunctionError('WRONG_STATE', { details: { reason: 'settings_missing' } });
      const global = result.some(value => isRecord(value) && value.kind === 'global');
      if (
        global &&
        (result.length !== count ||
          result.some(value => !isRecord(value) || value.kind !== 'global'))
      )
        throw new TeamFunctionError('INVALID_RESPONSE');
      return result.map(value => {
        const image = parseCatalogDrawnImage(value);
        if (!image || !('kind' in image) || !['r2', 'global'].includes(image.kind))
          throw new TeamFunctionError('INVALID_RESPONSE');
        return image;
      });
    }
  }
  const result = await call('service_draw_product_catalog_images', {
    p_team: teamId,
    p_count: count
  });
  if (!Array.isArray(result)) throw new TeamFunctionError('INVALID_RESPONSE');
  return result.map(value => {
    if (!isRecord(value) || typeof value.drive_file_id !== 'string')
      throw new TeamFunctionError('INVALID_RESPONSE');
    return {
      driveFileId: value.drive_file_id,
      resourceKey: typeof value.resource_key === 'string' ? value.resource_key : null,
      name: typeof value.name === 'string' ? value.name : null
    };
  });
}
