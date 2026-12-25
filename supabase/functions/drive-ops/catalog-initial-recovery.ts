import type { ServiceRpcClient } from '../_shared/credentials.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { isRecord } from '../_shared/validation.ts';
import { launchFailure, launchFailureFrames } from '../_shared/launch-failures.ts';
import { readAcceptedInitialCatalogRequest } from './catalog-video-generation.ts';
const uuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);
/** Existing catalog cron/worker-secret recovery lane. Canonical begin owns all
 * leases; this bounded observer never invents or resamples a browser request.
 * 057 T107: the same lane over `service_list_space_catalog_completions` finishes
 * the creations of an R2 space whose variations the background agent made, and over
 * `service_list_space_catalog_creations` an R2 creation without variations that nobody
 * reopened (its frozen request has no video protocol, so the space's own reader reads it). */
export async function runInitialCatalogRecovery(
  service: ServiceRpcClient,
  options: {
    enabled: boolean;
    executeFrozen(body: Record<string, unknown>, actorId: string): Promise<unknown>;
    /** The listing this lane takes its intents from; Drive's unless named. */
    listing?:
      | 'service_list_initial_catalog_recovery'
      | 'service_list_space_catalog_completions'
      | 'service_list_space_catalog_creations';
  }
): Promise<{ enabled: boolean; completed: number; pending: number }> {
  const result = { enabled: options.enabled, completed: 0, pending: 0 };
  if (!options.enabled) return result;
  const listed = await service.rpc(options.listing ?? 'service_list_initial_catalog_recovery', {
    p_limit: 3
  });
  if (listed.error || !Array.isArray(listed.data) || listed.data.length > 3)
    throw new TeamFunctionError('PROCESS_RESULT_UNCERTAIN');
  const plain = options.listing === 'service_list_space_catalog_creations';
  const seen = new Set<string>();
  for (const item of listed.data) {
    if (
      !isRecord(item) ||
      !uuid(item.teamId) ||
      !uuid(item.actorId) ||
      typeof item.idempotencyKey !== 'string' ||
      !/^product-catalog:[0-9a-f-]{36}$/iu.test(item.idempotencyKey) ||
      seen.has(item.idempotencyKey)
    )
      throw new TeamFunctionError('INVALID_RESPONSE');
    seen.add(item.idempotencyKey);
    try {
      const body = plain
        ? await readSpaceCatalogRequest(service, {
            teamId: item.teamId,
            actorId: item.actorId,
            idempotencyKey: item.idempotencyKey
          })
        : await readAcceptedInitialCatalogRequest(service, item.actorId, {
            teamId: item.teamId,
            expectedActorId: item.actorId,
            idempotencyKey: item.idempotencyKey
          });
      if (
        body.teamId !== item.teamId ||
        body.idempotencyKey !== item.idempotencyKey ||
        (!plain && body.catalogVideoProtocolVersion !== 1)
      )
        throw new TeamFunctionError('INVALID_RESPONSE');
      const receipt = await options.executeFrozen(body, item.actorId);
      if (
        isRecord(receipt) &&
        ['created', 'recreated', 'existing'].includes(String(receipt.outcome))
      )
        result.completed++;
      else result.pending++;
    } catch (error) {
      result.pending++;
      // Never silent: name the closed code and code frames (no content), and
      // spend a paced attempt so a failure before the claim cannot relist the
      // same intent on every pass forever.
      const code = launchFailure(error).code;
      const reason = error instanceof TeamFunctionError ? error.details?.reason : undefined;
      // What only a person can mend is one line that says what it waits for, not a failure.
      if (reason === 'settings_missing' || reason === 'not_a_video')
        console.warn('[catalog] initial recovery waits', item.idempotencyKey, code, reason);
      else
        console.error(
          '[catalog] initial recovery pass failed',
          item.idempotencyKey,
          code,
          launchFailureFrames(error)
        );
      try {
        await service.rpc('service_defer_initial_catalog_recovery', {
          p_team: item.teamId,
          p_actor: item.actorId,
          p_key: item.idempotencyKey,
          p_code: code
        });
      } catch {
        // The next pass retries; the failure itself is already logged.
      }
    }
  }
  return result;
}

/** The frozen request of an R2 creation (service_read_space_catalog_request, 20261226400000). */
async function readSpaceCatalogRequest(
  service: ServiceRpcClient,
  item: { teamId: string; actorId: string; idempotencyKey: string }
): Promise<Record<string, unknown>> {
  const result = await service.rpc('service_read_space_catalog_request', {
    p_team: item.teamId,
    p_actor: item.actorId,
    p_key: item.idempotencyKey
  });
  if (result.error || !isRecord(result.data)) throw new TeamFunctionError('WRONG_STATE');
  return result.data;
}
