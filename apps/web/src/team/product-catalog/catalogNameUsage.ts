import type { CatalogNamePlace, CatalogNameUsage } from '@video-compressor/shared';
import type { TranslationKey } from '../../i18n.js';

/** "in links", "in campaigns" or both; a sub is part of the link people paste. */
export function catalogNameWhereKey(places: readonly CatalogNamePlace[]): TranslationKey {
  const link = places.includes('link') || places.includes('sub');
  const campaign = places.includes('campaign');
  return link && campaign
    ? 'launchCatalogNameInBoth'
    : campaign
      ? 'launchCatalogNameInCampaigns'
      : 'launchCatalogNameInLinks';
}

/**
 * Names to show under the current one: only names still used (079 US4).
 * Older servers send names without places; they were always link evidence.
 */
export function oldCatalogNames(
  current: string,
  usages: readonly CatalogNameUsage[] | undefined,
  boundNames: readonly string[] | undefined
): CatalogNameUsage[] {
  const all: readonly CatalogNameUsage[] =
    usages ?? (boundNames ?? []).map(name => ({ name, places: ['link'] as CatalogNamePlace[] }));
  const seen = new Set<string>();
  return all.filter(usage => {
    if (usage.name === current || seen.has(usage.name)) return false;
    seen.add(usage.name);
    return true;
  });
}
