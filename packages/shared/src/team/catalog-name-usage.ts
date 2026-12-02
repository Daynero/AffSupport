/**
 * Where a catalog name is still used (079 US4). A name with no place is not
 * shown anywhere after a rename; a name with places is shown with them.
 */
export const CATALOG_NAME_PLACES = ['campaign', 'link', 'sub'] as const;
export type CatalogNamePlace = (typeof CATALOG_NAME_PLACES)[number];
export interface CatalogNameUsage {
  name: string;
  places: CatalogNamePlace[];
}

const isPlace = (value: unknown): value is CatalogNamePlace =>
  typeof value === 'string' && (CATALOG_NAME_PLACES as readonly string[]).includes(value);

/** Strict reader; null for any shape the server never sends. */
export function parseCatalogNameUsages(value: unknown): CatalogNameUsage[] | null {
  if (!Array.isArray(value) || value.length > 100) return null;
  const out: CatalogNameUsage[] = [];
  for (const item of value) {
    if (
      typeof item !== 'object' ||
      item === null ||
      typeof (item as { name?: unknown }).name !== 'string' ||
      !Array.isArray((item as { places?: unknown }).places)
    )
      return null;
    const { name, places } = item as { name: string; places: unknown[] };
    if (!name || places.length === 0 || !places.every(isPlace)) return null;
    out.push({ name, places: [...new Set(places)].sort() });
  }
  return out;
}
