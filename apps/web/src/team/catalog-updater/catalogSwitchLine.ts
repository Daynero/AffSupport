import type { useI18n } from '../../i18n';
import { CATALOG_FIELDS } from './CatalogIconControls';
import type { CatalogField } from './useCatalogInlineChanges';

/** «Replace video: Off · 1–5 new products: Off»: what a save switched, each by its own name. */
export const catalogSwitchLine = (
  switches: readonly { field: CatalogField; after: boolean }[],
  t: ReturnType<typeof useI18n>['t']
) =>
  switches
    .flatMap(({ field, after }) => {
      const entry = CATALOG_FIELDS.find(item => item.field === field);
      return entry
        ? [`${t(entry.label)}: ${t(after ? 'catalogUpdaterBulkOn' : 'catalogUpdaterBulkOff')}`]
        : [];
    })
    .join(' · ');
