/**
 * The space's files are streamed with a read grant in the address (`?g=`), and a grant lives
 * only ten minutes (`readGrantTtlSeconds`). A montage stays open longer than that, and every
 * address read at its opening then answers 401: the preview goes black and a thumbnail that
 * is drawn again stays empty. The grant is one for the whole space, so a renewed one is put
 * into the addresses already held instead of reading every file's address again.
 */

/** The grant an address carries; null for an address without one (the agent's own media). */
export function grantOf(url: string): string | null {
  try {
    return new URL(url).searchParams.get('g');
  } catch {
    return null;
  }
}

/** The address with `grant` in place of the one it carries; unchanged when it carries none. */
export function withGrant(url: string, grant: string | null): string {
  if (!grant) return url;
  try {
    const next = new URL(url);
    if (!next.searchParams.has('g')) return url;
    next.searchParams.set('g', grant);
    return next.toString();
  } catch {
    return url;
  }
}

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
