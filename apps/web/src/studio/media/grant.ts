/**
 * The space's files are streamed with a read grant in the address (`?g=`), and a grant lives
 * only ten minutes (`readGrantTtlSeconds`). A montage stays open longer than that, so a fresh
 * one is taken before the old one runs out. One grant opens every file of the space.
 */

/** Renew this long before the grant runs out, so a stream opened now still has it. */
export const GRANT_RENEW_MARGIN_MS = 120_000;
/** Never sooner than this after the last renewal, however near the expiry looks. */
export const GRANT_RENEW_MIN_MS = 5_000;
/** A renewal that failed is tried again after this long. */
export const GRANT_RENEW_RETRY_MS = 30_000;

/** When to renew a grant that runs out at `expiresAtMs`: the wait in ms. */
export function renewDelay(expiresAtMs: number, now: number): number {
  if (!Number.isFinite(expiresAtMs)) return GRANT_RENEW_RETRY_MS;
  return Math.max(GRANT_RENEW_MIN_MS, expiresAtMs - now - GRANT_RENEW_MARGIN_MS);
}
