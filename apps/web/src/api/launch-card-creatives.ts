import type { LaunchSummary } from '@video-compressor/shared';

/**
 * The creatives' source files a launch card shows (owner, 2026-12-04; 20261226940000), read on
 * the web side only: the card is the site's, and the shared summary the agent also builds with
 * stays as it is.
 */
export const LAUNCH_CARD_CREATIVES_MAX = 24;
export type LaunchCardSummary = LaunchSummary & {
  /** In order, at most LAUNCH_CARD_CREATIVES_MAX; absent on older servers. */
  creativeMaterialIds?: string[];
};

const MATERIAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** The parsed summary with the card's files from the raw row: ids only, unique, at most 24. */
export function withCardCreatives(summary: LaunchSummary, raw: unknown): LaunchCardSummary {
  const ids =
    raw && typeof raw === 'object'
      ? (raw as { creativeMaterialIds?: unknown }).creativeMaterialIds
      : undefined;
  if (!Array.isArray(ids)) return summary;
  return {
    ...summary,
    creativeMaterialIds: [
      ...new Set(ids.filter((id): id is string => typeof id === 'string' && MATERIAL_ID.test(id)))
    ].slice(0, LAUNCH_CARD_CREATIVES_MAX)
  };
}
