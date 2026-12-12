import { TeamFunctionError } from '../_shared/errors.ts';
import { parseClaimedCatalog } from './worker.ts';

/**
 * What stands between the per-minute tick and its rounds (catalog-flow plan 2.7б).
 *
 * Before `openRounds` the tick settles publications, Drive variant targets and readbacks. Any of
 * them that threw used to end the request: no round opened and none was claimed, in every space,
 * until whatever it was stopped failing. Each such step now runs through `tickStep`: its failure is
 * logged and answered with a fallback, and the rounds go on.
 *
 * Drive is a dependency of Drive work only. The OAuth gate and Google's client id/secret used to be
 * required up front, so a missing secret stopped the catalogs of R2 spaces too, which never touch
 * Drive. `readDriveAccess` reports instead of throwing; without Drive the tick does no Drive work at
 * all — no step is started that would record a Drive failure on someone's catalog, and a Drive
 * round that was claimed is handed back without a try counted (`handBackDriveClaims`).
 */

export type TickLog = (message: string, detail: string) => void;

function reason(error: unknown): string {
  return error instanceof Error ? error.message || error.name : 'UNKNOWN';
}

/** Run one step before the rounds; a failure is logged and answered with `fallback`. */
export async function tickStep<T, F>(
  name: string,
  step: () => Promise<T>,
  fallback: F,
  log: TickLog
): Promise<T | F> {
  try {
    return await step();
  } catch (error) {
    log('[catalog-updater] step pending', `${name} ${reason(error)}`);
    return fallback;
  }
}

export interface DriveConfig {
  clientId: string;
  clientSecret: string;
  oauthMode: string | undefined;
  signals: { siteUrl: string | undefined };
}

export type DriveAccess =
  { available: true; config: DriveConfig } | { available: false; code: string };

/** Whether this function may reach Google Drive at all, and with what. Never throws. */
export function readDriveAccess(
  env: (name: string) => string | undefined,
  gate: (signals: { siteUrl: string | undefined }, mode: string | undefined) => unknown
): DriveAccess {
  const signals = { siteUrl: env('WISHLY_SITE_URL') };
  const oauthMode = env('DRIVE_OAUTH_MODE');
  try {
    gate(signals, oauthMode);
  } catch (error) {
    return {
      available: false,
      code: error instanceof TeamFunctionError ? error.code : 'DRIVE_UNAVAILABLE'
    };
  }
  const clientId = env('GOOGLE_CLIENT_ID');
  const clientSecret = env('GOOGLE_CLIENT_SECRET');
  if (!clientId || !clientSecret) return { available: false, code: 'DRIVE_UNAVAILABLE' };
  return { available: true, config: { clientId, clientSecret, oauthMode, signals } };
}

/** The `driveFor` of a tick without Drive: every call is refused the same honest way. */
export function driveUnavailable(): Promise<never> {
  return Promise.reject(new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: true }));
}

/** How long a Drive round handed back waits; the database holds a deferral to ten minutes. */
export const DRIVE_HANDBACK_MS = 10 * 60_000;
/** Hand-backs of one round before DRIVE_UNAVAILABLE is recorded: six, an hour at ten minutes. */
export const DRIVE_HANDBACK_LIMIT = 6;
/** Claims one tick makes again when a whole claim was Drive rounds handed back. */
export const DRIVE_HANDBACK_RECLAIMS = 3;

/**
 * Claimed rows a tick without Drive can work on: a feed (R2 space) catalog, and a row the worker
 * cannot read (it parks that one itself, as always). A Drive catalog's round is handed back with
 * `defer`, which returns the claim's try: the round is neither failed nor counted. A deferral that
 * does not land leaves the lease to run out — still nothing recorded against the catalog. After
 * DRIVE_HANDBACK_LIMIT hand-backs of one round `defer` records DRIVE_UNAVAILABLE instead
 * (`'recorded'`): the round then has a trace and the ordinary limit of tries.
 */
export async function handBackDriveClaims(
  rows: unknown[],
  defer: (catalogId: string) => Promise<boolean | 'recorded'>,
  log: TickLog
): Promise<unknown[]> {
  const kept: unknown[] = [];
  for (const row of rows) {
    let parsed: ReturnType<typeof parseClaimedCatalog>;
    try {
      parsed = parseClaimedCatalog(row);
    } catch {
      parsed = null;
    }
    if (!parsed || parsed.feed) {
      kept.push(row);
      continue;
    }
    const handed = await defer(parsed.catalogId).catch(() => false as const);
    log(
      handed === 'recorded'
        ? '[catalog-updater] Drive round failed: Drive stayed unavailable'
        : handed
          ? '[catalog-updater] Drive round handed back'
          : '[catalog-updater] Drive round left to its lease',
      `${parsed.catalogId} DRIVE_UNAVAILABLE`
    );
  }
  return kept;
}
