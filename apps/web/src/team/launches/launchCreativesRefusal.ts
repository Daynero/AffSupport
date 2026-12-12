import type { LaunchDraft } from '@video-compressor/shared';
import type { TranslationKey } from '../../i18n';

/**
 * A refusal of the creative list says what does not add up, not just «Перевірте поля:
 * Креатив» over creatives that are plainly there (prod, Goor, 2026-12-08: five creatives
 * of 20 under «Товарів 200»).
 */
export function launchCreativesRefusal(
  code: string | undefined,
  config: LaunchDraft
): { key: TranslationKey; values: Record<string, number> } | null {
  const creatives = config.creatives ?? [];
  const products = config.catalog?.productCount;
  if (!creatives.length || typeof products !== 'number') return null;
  if (code === 'DISTRIBUTION_INVALID') {
    const shared = creatives.reduce((total, creative) => total + creative.copies, 0);
    if (products < creatives.length)
      return {
        key: 'launchesCreativesMoreThanProducts',
        values: { count: creatives.length, products }
      };
    return shared === products
      ? null
      : { key: 'launchesCreativesShareMismatch', values: { shared, products } };
  }
  if (code === 'VARIATIONS_RANGE') {
    const variations = config.catalog?.videoVariationCount ?? 1;
    if (variations < creatives.length)
      return {
        key: 'launchesCreativesVariationsShort',
        values: { count: creatives.length, variations }
      };
    if (variations > products)
      return { key: 'launchesCreativesVariationsOver', values: { variations, products } };
  }
  return null;
}
