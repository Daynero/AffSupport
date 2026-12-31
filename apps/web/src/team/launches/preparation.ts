import { TeamApiError } from '../../api/team';

export class LaunchPreparationError extends Error {
  constructor(readonly reason: 'canceled' | 'timeout') {
    super(reason);
  }
}

export interface LaunchCatalogPreparationClient {
  getProductCatalogSettings?(teamId: string): Promise<{
    title: string | null;
    description: string | null;
    imageLink: string | null;
  } | null>;
  listProductCatalogTexts?(teamId: string): Promise<readonly unknown[]>;
  listProductCatalogImageSources?(teamId: string): Promise<{ poolSize: number }>;
  catalogImages: {
    globalReadiness?: (teamId: string) => Promise<{ state: string; usable: boolean }>;
    capabilities(teamId: string): Promise<{ mode: 'legacy' | 'v2' }>;
    inventory(teamId: string): Promise<{ total: number; unclassified: number }>;
  };
}

/** Use the same admitted image source as the generator, including paused imports. */
export async function isLaunchCatalogReady(
  client: LaunchCatalogPreparationClient,
  teamId: string
): Promise<boolean> {
  if (client.catalogImages.globalReadiness) {
    const policy = await client.catalogImages.globalReadiness(teamId);
    if (policy.state !== 'prepared') return policy.usable;
  }
  const capabilities = await client.catalogImages.capabilities(teamId);
  if (capabilities.mode === 'v2') {
    const inventory = await client.catalogImages.inventory(teamId);
    // Pictures are the person's to add: the refusal says so, instead of «try again later».
    if (inventory.total === 0) throw new TeamApiError('CATALOG_IMAGE_POOL_EMPTY', false);
    return true;
  }
  // Legacy source/fallback eligibility is checked by the authoritative generator.
  // Browser admission never depends on retired price/text settings.
  return true;
}

/** How long a «ready» read ahead of the press is believed. */
const WARM_READY_MS = 90_000;
/** An unanswered one is joined only this long: past it, the press reads for itself. */
const WARM_PENDING_MS = 8_000;

/**
 * The readiness read, started before «Згенерувати» is pressed (perf, 2026-12-07).
 *
 * It is the one read between the press and the saved draft, and an edge function: prod
 * p90 of press → saved was 2.3 s for a catalog launch and 0.26 s without one. The form
 * asks while it is being filled in, and the press finds the answer. Only «ready» is kept:
 * a «not ready», a failure or an old answer is read again, so a picture added a moment
 * ago is never refused by what was true before it. The generator still checks for itself.
 */
export function createCatalogReadinessWarmer(read: () => Promise<boolean>) {
  let held: { at: number; value: Promise<boolean>; ready: boolean } | null = null;
  const usable = () =>
    held !== null && Date.now() - held.at < (held.ready ? WARM_READY_MS : WARM_PENDING_MS);
  const warm = () => {
    if (usable()) return;
    const entry = { at: Date.now(), value: read(), ready: false };
    held = entry;
    entry.value.then(
      ready => {
        if (ready) Object.assign(entry, { at: Date.now(), ready: true });
        else if (held === entry) held = null;
      },
      () => {
        if (held === entry) held = null;
      }
    );
  };
  return {
    warm,
    async read(): Promise<boolean> {
      const early = usable() ? held!.value : null;
      if (early && (await early.catch(() => false))) return true;
      held = null;
      return read();
    }
  };
}

/** Only read-only preflight work belongs here. A late read must never start generation. */
export async function readLaunchPreparation<T>(read: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void read.catch(() => {});
    throw new LaunchPreparationError('canceled');
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort = () => {};
  try {
    const value = await Promise.race([
      read,
      new Promise<never>((_resolve, reject) => {
        abort = () => reject(new LaunchPreparationError('canceled'));
        if (signal.aborted) {
          abort();
          return;
        }
        signal.addEventListener('abort', abort, { once: true });
        timer = setTimeout(() => reject(new LaunchPreparationError('timeout')), 15_000);
      })
    ]);
    if (signal.aborted) throw new LaunchPreparationError('canceled');
    return value;
  } finally {
    if (timer) clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}
