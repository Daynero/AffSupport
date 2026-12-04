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
}

const CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

export function parseCatalogVideoRowProgress(value: unknown): CatalogVideoRowProgress | null {
  const progress = parseSharedProgress(value);
  if (!progress || progress.state !== 'canceled') return progress;
  const code = (value as { cancelCode?: unknown }).cancelCode;
  return typeof code === 'string' && CODE.test(code) ? { ...progress, cancelCode: code } : progress;
}
