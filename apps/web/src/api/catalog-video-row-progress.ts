import {
  parseCatalogVideoRowProgress as parseSharedProgress,
  type CatalogVideoRowProgress as SharedProgress
} from '@video-compressor/shared';

/**
 * What a catalog row reads about its videos. The web adds one key to the shared contract — the
 * installed app does not read it, and a field added there would have to ride a full release.
 */
export interface CatalogVideoRowProgress extends SharedProgress {
  /**
   * Why the server itself stopped a `canceled` set of first videos (2026-12-04): no computer was
   * ever going to make them (AGENT_REQUIRED) or its background work never took them
   * (AGENT_STALLED). Absent when a person pressed stop. The manager offers to run them again.
   */
  cancelCode?: string;
  /**
   * The person reading the row may stop these first videos: they created the catalog, and the
   * set can still be stopped. The server lets nobody else, so nobody else is offered the stop.
   */
  canStop?: true;
}

const CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

export function parseCatalogVideoRowProgress(value: unknown): CatalogVideoRowProgress | null {
  const progress = parseSharedProgress(value);
  if (!progress) return progress;
  const row = value as { cancelCode?: unknown; canStop?: unknown };
  if (progress.state !== 'canceled')
    return row.canStop === true ? { ...progress, canStop: true } : progress;
  return typeof row.cancelCode === 'string' && CODE.test(row.cancelCode)
    ? { ...progress, cancelCode: row.cancelCode }
    : progress;
}
