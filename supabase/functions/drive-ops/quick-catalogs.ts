import { TEAM_ERROR_CODES } from '../../../packages/shared/dist/team/transport.js';
import { isLaunchUuid } from '../../../packages/shared/dist/team/launches.js';
import type { ServiceRpcClient } from '../_shared/credentials.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { launchFailure } from '../_shared/launch-failures.ts';
import { isRecord } from '../_shared/validation.ts';
import { parseCreateProductCatalogRequest } from './product-catalog.ts';

async function rpc(service: ServiceRpcClient, name: string, args: Record<string, unknown>) {
  const { data, error } = await service.rpc(name, args);
  if (error)
    throw new TeamFunctionError(
      TEAM_ERROR_CODES.find(code => code === error.message) ?? 'TEAM_TRANSPORT_UNAVAILABLE'
    );
  return data;
}

export async function admitQuickCatalogs(
  service: ServiceRpcClient,
  actorId: string,
  command: Record<string, unknown>
) {
  const { teamId, attemptKey, rows } = command;
  if (
    !isLaunchUuid(teamId) ||
    !isLaunchUuid(attemptKey) ||
    !Array.isArray(rows) ||
    rows.length < 1 ||
    rows.length > 100
  )
    throw new TeamFunctionError('INVALID_INPUT');

  const requests = rows.map(row => {
    if (
      !isRecord(row) ||
      row.replacesMaterialId ||
      row.restitchOperationId ||
      row.foregroundExecutor
    )
      throw new TeamFunctionError('INVALID_INPUT');
    const {
      idempotencyKey: ignoredKey,
      replacesMaterialId: ignoredReplacement,
      restitchOperationId: ignoredOperation,
      ...request
    } = parseCreateProductCatalogRequest({
      ...row,
      teamId,
      idempotencyKey: `product-catalog:${attemptKey}`
    });
    void ignoredKey;
    void ignoredReplacement;
    void ignoredOperation;
    return request;
  });

  return rpc(service, 'service_admit_quick_catalogs', {
    p_team: teamId,
    p_actor: actorId,
    p_attempt_key: attemptKey,
    p_requests: requests
  });
}

export async function runQuickCatalogRows(
  service: ServiceRpcClient,
  execute: (
    request: ReturnType<typeof parseCreateProductCatalogRequest>,
    actorId: string
  ) => Promise<unknown>,
  attemptId?: string
) {
  const owner = crypto.randomUUID();
  const claimed = await rpc(service, 'service_claim_quick_catalog_rows', {
    p_owner: owner,
    p_limit: 4,
    ...(attemptId ? { p_attempt: attemptId } : {})
  });
  if (!Array.isArray(claimed) || claimed.length > 4)
    throw new TeamFunctionError('INVALID_RESPONSE');
  const settled = await Promise.allSettled(
    claimed.map(async row => {
      if (
        !isRecord(row) ||
        !isLaunchUuid(row.attemptId) ||
        !isLaunchUuid(row.actorId) ||
        !Number.isSafeInteger(row.ordinal) ||
        !isRecord(row.request)
      )
        throw new TeamFunctionError('INVALID_RESPONSE');

      let code: string | null = null;
      let retry = true;
      try {
        await execute(parseCreateProductCatalogRequest(row.request), row.actorId);
      } catch (cause) {
        const failure = launchFailure(cause);
        code = failure.code;
        retry = failure.retryable;
      }
      return rpc(service, 'service_settle_quick_catalog_row', {
        p_attempt: row.attemptId,
        p_ordinal: row.ordinal,
        p_owner: owner,
        p_code: code,
        p_retry: retry
      });
    })
  );
  return {
    claimed: claimed.length,
    settled: settled.filter(result => result.status === 'fulfilled' && result.value === true).length
  };
}
