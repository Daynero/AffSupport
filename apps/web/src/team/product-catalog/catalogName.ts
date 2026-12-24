import {
  catalogFileName,
  catalogNameValues,
  renderLaunchName,
  type CatalogNameField,
  type LaunchNameBlock
} from '@video-compressor/shared';
import type { CatalogNameSnapshot } from '../../api/team';
import { localDay } from '../../updates/update-reminder';
import { productCatalogNameFor } from '../materials/tail';

/**
 * A catalog made from a video's own menu is named by the space's catalog template, as a launch's
 * and a quick catalog's are (owner, 2026-12-05: «назви каталогів всюди так як в налаштованому
 * шаблоні»). Before, this one path sent no template and the server fell back to
 * `<video>_vN_catalog`.
 */
export type CatalogNameTemplate = readonly LaunchNameBlock<CatalogNameField>[];

/** The template frozen with the request; dated by the person's own day. */
export function catalogNameSnapshot(
  template: CatalogNameTemplate,
  now = new Date()
): CatalogNameSnapshot {
  return { catalog: [...template], date: localDay(now.getTime()), ordinal: 1 };
}

/**
 * The template to send, or none: one that names nothing for this video (a template of only the
 * offer or the buyer, unknown here) is refused by the server, so the standing name is kept.
 */
export function usableNameSnapshot(
  template: CatalogNameTemplate | null,
  videoName: string,
  variant: number
): CatalogNameSnapshot | null {
  if (!template) return null;
  const snapshot = catalogNameSnapshot(template);
  return rendered(videoName, variant, snapshot) ? snapshot : null;
}

/** The name the server will give the catalog: the same renderer and values it uses. */
export function plannedCatalogName(
  videoName: string,
  variant: number,
  snapshot: CatalogNameSnapshot | null
): string {
  return (
    (snapshot && rendered(videoName, variant, snapshot)) ||
    productCatalogNameFor(videoName, variant)
  );
}

function rendered(videoName: string, variant: number, snapshot: CatalogNameSnapshot): string {
  const { name } = renderLaunchName(
    snapshot.catalog,
    catalogNameValues({
      fileName: videoName,
      creativeCount: 1,
      variant,
      ordinal: snapshot.ordinal,
      date: snapshot.date
    }),
    512
  );
  return catalogFileName(name);
}
