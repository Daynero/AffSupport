import {
  isCatalogForegroundExecutorSnapshot,
  type CatalogForegroundExecutor,
  type CatalogForegroundExecutorSnapshot
} from './catalog-video-foreground';
import {
  isCatalogCommandUuid,
  type CatalogVideoPublicationRequest
} from '@video-compressor/shared';

export interface CatalogVideoCreationPreferences {
  catalogVideoProtocolVersion: 1;
  restitchEnabled: boolean;
  /**
   * 086: what closes the re-stitched video, sent beside `restitchEnabled` for an R2 space. Always
   * said: the server reads an absent one as the space's own end, which may be the other kind.
   */
  restitchTail?: 'image' | 'video';
  expectedExecutorId?: string;
  foregroundExecutor?: CatalogForegroundExecutor;
  videoVariationCount: number;
  videoPublication: CatalogVideoPublicationRequest;
  restitchDuration?: {
    finalDurationMode:
      'random-30-40' | 'random-40-50' | 'random-50-60' | 'random-centered' | 'custom';
    customFinalDurationSeconds: number;
    finalDurationRangeSeconds?: readonly [number, number];
  };
}
export interface CatalogVideoPreparingResult {
  outcome: 'preparing_video';
  executor?: CatalogForegroundExecutorSnapshot;
  catalogIntentId: string;
  videoSetId: string;
  requestedCount: number;
  registeredCount: number;
  state: 'preparing' | 'unknown' | 'cancel_requested' | 'canceled';
  /** The agent running this creation stopped heartbeating two minutes ago. */
  agentSilent?: true;
  /**
   * Set by this browser, never by the server: the local agent could not be
   * reached when this read was handed to it. The server state is still current.
   */
  agentUnreachable?: true;
  /**
   * 072: why the videos have not started — AGENT_REQUIRED (no live background work for the
   * computer the set was handed to), NEEDS_REAUTH (the source's Drive is gone). Advisory: any
   * code is shown through `catalogCodeMessage`, an unknown one in general words.
   */
  waitReason?: string;
  /** 072: background work exists but has not taken this set since it was accepted. */
  backgroundStalled?: true;
  /**
   * 057 T113 (R2 space): a variation's last run went silent and was closed; the next attempt
   * starts on its own (`waitReason` is then AGENT_STALLED).
   */
  retry?: { attempt: number; of: number };
  /** 057 T113 (R2 space): a variation used its three attempts; the creation cannot finish. */
  variantsFailed?: true;
  /**
   * catalog-flow 2.2: why the server itself stopped a canceled creation — the code its video
   * failed with, AGENT_REQUIRED / AGENT_STALLED when no computer took the videos. Advisory,
   * absent when the person canceled; read through `catalogCancelCode`.
   */
  cancelCode?: string;
}
/** The reason a canceled creation carries, or null: only a well-formed code is shown. */
export function catalogCancelCode(result: CatalogVideoPreparingResult | null | undefined) {
  const code = result?.state === 'canceled' ? result.cancelCode : undefined;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/u.test(code) ? code : null;
}
/** Pending work is an acknowledged operation, never a completed catalog. */
export function isCatalogVideoPreparingResult(
  value: unknown
): value is CatalogVideoPreparingResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    row.outcome === 'preparing_video' &&
    (row.executor === undefined || isCatalogForegroundExecutorSnapshot(row.executor)) &&
    isCatalogCommandUuid(row.catalogIntentId) &&
    (row.executor === undefined || isCatalogForegroundExecutorSnapshot(row.executor)) &&
    isCatalogCommandUuid(row.videoSetId) &&
    typeof row.requestedCount === 'number' &&
    Number.isInteger(row.requestedCount) &&
    row.requestedCount >= 1 &&
    row.requestedCount <= 400 &&
    typeof row.registeredCount === 'number' &&
    Number.isInteger(row.registeredCount) &&
    row.registeredCount >= 0 &&
    row.registeredCount <= row.requestedCount &&
    ['preparing', 'unknown', 'cancel_requested', 'canceled'].includes(String(row.state)) &&
    (row.agentSilent === undefined || row.agentSilent === true)
  );
}

/** Current output progress is separate from the immutable created catalog receipt. */
export interface CatalogCreatedVideoProgress {
  executor?: CatalogForegroundExecutorSnapshot;
  videoSetId: string;
  requestedCount: number;
  registeredCount: number;
  state: 'preparing' | 'ready' | 'unknown' | 'cancel_requested' | 'canceled';
  catalogVideoCells: 'deferred_blank' | 'assigned';
  providerCas?: 'unsupported';
  publicationHeld?: boolean;
}
export function isCatalogCreatedVideoProgress(
  value: unknown
): value is CatalogCreatedVideoProgress {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    (row.executor === undefined || isCatalogForegroundExecutorSnapshot(row.executor)) &&
    isCatalogCommandUuid(row.videoSetId) &&
    Number.isSafeInteger(row.requestedCount) &&
    Number(row.requestedCount) >= 1 &&
    Number(row.requestedCount) <= 400 &&
    Number.isSafeInteger(row.registeredCount) &&
    Number(row.registeredCount) >= 0 &&
    Number(row.registeredCount) <= Number(row.requestedCount) &&
    ['preparing', 'ready', 'unknown', 'cancel_requested', 'canceled'].includes(String(row.state)) &&
    (row.state !== 'ready' || row.registeredCount === row.requestedCount) &&
    ['deferred_blank', 'assigned'].includes(String(row.catalogVideoCells)) &&
    (row.providerCas === undefined || row.providerCas === 'unsupported') &&
    (row.publicationHeld === undefined || typeof row.publicationHeld === 'boolean')
  );
}
