import { catalogFeedKey, type CatalogFeedStore } from '../_shared/catalog-feed.ts';
import type { ServiceRpcClient } from '../_shared/credentials.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { catalogUpdaterRpcError } from './rpc-error.ts';

/**
 * 20261231910000: the readback of an R2 catalog's round whose result was not confirmed.
 *
 * Production, 2026-12-09/10: nine catalogs of R2 spaces stayed «Результат ще не підтверджено»
 * for good. Once a round has begun its write, a failure means the write may have landed
 * (`service_mark_catalog_update_unknown`), and only a readback of what the catalog holds may
 * settle the round. That readback knew Drive only: `service_claim_catalog_reconciliations` joins
 * the catalog's Drive connection, which a feed (057) does not have, so an R2 catalog was claimed
 * every five minutes and never handed out. `service_claim_catalog_reconciliations_v2` hands it out
 * with its feed, and the feed itself answers:
 *
 * - the feed carries this round's marker (`CATALOG_FEED_MARKER_HEADER`): the round's write is
 *   what readers get — delivered, the round completes from the frozen snapshot;
 * - another marker (or none), and the feed's recorded revision is still the one the round started
 *   from: the round's write is not there and was never recorded — unchanged, the round runs again.
 *   While a round awaits reconciliation nothing else writes the feed (the sheet editor and the
 *   video publication both wait for it), so its marker is the round's write or what came before;
 * - anything else (no feed, a revision that moved without this marker): inconclusive, the next
 *   tick reads again. No guess is ever settled.
 *
 * A Drive row never comes here: it keeps its own readback in `index.ts`, untouched.
 */

export type ReconciliationOutcome = 'delivered' | 'unchanged' | 'inconclusive';

export interface FeedReconciliation {
  catalogId: string;
  marker: string;
  baselineVersion: string | null;
  feedId: string;
  feedRevision: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const FEED_ID = /^[0-9a-f]{32}$/u;

function whole(value: unknown): number | null {
  const number = typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : value;
  return typeof number === 'number' && Number.isSafeInteger(number) && number >= 0 ? number : null;
}

/**
 * A claimed row of an R2 catalog, or null. A row with a Drive file and credential is Drive's
 * whatever else it carries, so the Drive readback keeps every row it had before.
 */
export function parseFeedReconciliation(row: Record<string, unknown>): FeedReconciliation | null {
  if (typeof row.drive_file_id === 'string' && typeof row.credential_id === 'string') return null;
  const feedRevision = whole(row.feed_revision);
  if (
    typeof row.catalog_material_id !== 'string' ||
    typeof row.marker !== 'string' ||
    !UUID.test(row.marker) ||
    typeof row.feed_id !== 'string' ||
    !FEED_ID.test(row.feed_id) ||
    feedRevision === null ||
    (row.baseline_version !== null && typeof row.baseline_version !== 'string')
  )
    return null;
  return {
    catalogId: row.catalog_material_id,
    marker: row.marker,
    baselineVersion: row.baseline_version,
    feedId: row.feed_id,
    feedRevision
  };
}

/** What the feed says about the round (see the module comment). */
export function classifyCatalogFeedReadback(
  held: { marker: string | null } | null,
  expected: { marker: string; baselineVersion: string | null; feedRevision: number }
): ReconciliationOutcome {
  if (!held) return 'inconclusive';
  if (held.marker !== null && held.marker.toLowerCase() === expected.marker.toLowerCase())
    return 'delivered';
  // The round's baseline is the feed revision it read before writing (worker.ts). A recorded
  // write moves the revision; a write the record lost would still carry the marker above.
  const baseline = whole(expected.baselineVersion);
  if (baseline !== null && baseline === expected.feedRevision) return 'unchanged';
  return 'inconclusive';
}

/**
 * Read the feed back and settle the round when the feed proves one way or the other.
 *
 * A readback that proves nothing, and a settlement the database refuses (`false`: the round moved
 * on, a lease, a publication holding the catalog), are logged with the catalog: they used to be
 * silent, and a round read back every five minutes for days looked like nothing at all. What
 * keeps such a round from waiting for ever is the database's limit (20261231941000).
 */
export async function reconcileCatalogFeedRound(
  deps: {
    store: CatalogFeedStore | null;
    signal: AbortSignal;
    resolve(outcome: 'delivered' | 'unchanged'): Promise<unknown>;
    log?: (message: string, detail: string) => void;
  },
  pending: FeedReconciliation
): Promise<ReconciliationOutcome> {
  if (!deps.store) throw new TeamFunctionError('STORAGE_UNAVAILABLE', { retryable: true });
  const held = await deps.store.readFeed(catalogFeedKey(pending.feedId), deps.signal);
  const outcome = classifyCatalogFeedReadback(held, pending);
  if (outcome === 'inconclusive') {
    deps.log?.(
      '[catalog-updater] feed reconciliation inconclusive',
      `${pending.catalogId} ${held ? 'other-marker' : 'no-feed'} revision=${pending.feedRevision} baseline=${pending.baselineVersion ?? 'none'}`
    );
    return outcome;
  }
  const settled = await deps.resolve(outcome);
  if (settled !== true)
    deps.log?.(
      '[catalog-updater] feed reconciliation not settled',
      `${pending.catalogId} ${outcome}`
    );
  return outcome;
}

/**
 * The reconciliations due now, Drive's and R2's. An edge function deployed before the database
 * function claims through the first one, as before (Drive only).
 */
export async function claimCatalogReconciliations(
  service: ServiceRpcClient,
  limit: number
): Promise<unknown[]> {
  const next = await service.rpc('service_claim_catalog_reconciliations_v2', { p_limit: limit });
  const missing = next.error?.code === 'PGRST202' || next.error?.code === '42883';
  const { data, error } = missing
    ? await service.rpc('service_claim_catalog_reconciliations', { p_limit: limit })
    : next;
  if (error)
    throw catalogUpdaterRpcError(
      missing
        ? 'service_claim_catalog_reconciliations'
        : 'service_claim_catalog_reconciliations_v2',
      error
    );
  return Array.isArray(data) ? data : [];
}
