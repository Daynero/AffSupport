import { knownTeamErrorCode, TeamFunctionError } from '../_shared/errors.ts';

/**
 * The error a failed database call of the catalog updater stands for.
 *
 * Production and beta, 2026-11-25: every refusal of a database function reached the
 * catalog manager and the logs as DRIVE_UNAVAILABLE — «Google Drive не відповідає» for a
 * picture pool that was not ready (GLOBAL_IMAGE_READINESS_UNKNOWN), a publication still on
 * its way, a lease someone else holds. A code the registry knows is passed on as it is; only
 * what is not one of ours (a connection that failed, a timeout, PostgREST's own errors)
 * stays the retryable DRIVE_UNAVAILABLE it always was.
 */
export function catalogUpdaterRpcError(
  name: string,
  failure: { code?: string; message?: string }
): TeamFunctionError {
  const code = knownTeamErrorCode(failure.message);
  if (code) return new TeamFunctionError(code);
  if (typeof failure.message === 'string' && /^[A-Z_]{2,64}$/u.test(failure.message))
    // A closed code the registry does not list yet: named in the log, retried as before.
    console.error('[catalog-updater] unregistered database code', name, failure.message);
  return new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: true });
}

/**
 * A call the database refused because a row it needed was locked by someone else: the lock
 * timeout (55P03) or a deadlock (40P01). The call's transaction was rolled back whole, so running
 * it again is safe for any call that may be repeated.
 */
export function isLockContention(failure: { code?: string } | null | undefined): boolean {
  return failure?.code === '55P03' || failure?.code === '40P01';
}

/**
 * What `callWithLockRetry` tries again: lock contention, and a statement cancelled by its
 * `statement_timeout` (57014) — the confirmation waits up to 6 s for its turn (20261231911000),
 * so a busy moment can outlast the statement. Either way the transaction was rolled back whole.
 */
export function isRetryableContention(failure: { code?: string } | null | undefined): boolean {
  return isLockContention(failure) || failure?.code === '57014';
}

/**
 * Production, 2026-12-09/10: a round whose feed was written and verified ended «unknown» because
 * the confirmation of its pictures' uses (`service_catalog_image_finalize_uses_v3` →
 * `service_catalog_global_confirm`, `lock_timeout` 50 ms) met another round counting the same
 * shared pool pictures — three catalogs of one space started in the same second, and seven on
 * 10.12. The database now lines confirmations up (20261231911000); a draw can still hold a
 * picture row for a moment, and a database without that migration lets confirmations collide.
 * So the call is tried again a few times (about four seconds in all), with a pause that grows
 * and a random part so rounds that collided do not collide again. Every try is a whole
 * transaction (the use receipts make the confirmation count each use once), and a lock no longer
 * held by the time of the next try lets it through. A statement timeout (57014) is tried again the
 * same way. Any other failure, and contention that outlasts the tries, is returned as it was.
 */
export const LOCK_RETRY_DELAYS_MS = [100, 250, 500, 1000, 2000] as const;

export async function callWithLockRetry<T extends { error: { code?: string } | null }>(
  call: () => PromiseLike<T>,
  deps: {
    sleep(ms: number): Promise<void>;
    random?: () => number;
    delaysMs?: readonly number[];
  }
): Promise<T> {
  const delays = deps.delaysMs ?? LOCK_RETRY_DELAYS_MS;
  const random = deps.random ?? Math.random;
  let result = await call();
  for (const delay of delays) {
    if (!isRetryableContention(result.error)) return result;
    await deps.sleep(Math.round(delay * (0.5 + random())));
    result = await call();
  }
  return result;
}
