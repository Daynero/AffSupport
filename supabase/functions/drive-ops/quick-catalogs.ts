import {
  CATALOG_NAME_FIELDS,
  isLaunchNameTemplate
} from '../../../packages/shared/dist/team/launches/name-template.js';
import type { ProductCatalogDeps } from './product-catalog.ts';
import { TEAM_ERROR_CODES } from '../../../packages/shared/dist/team/transport.js';
import { isLaunchUuid } from '../../../packages/shared/dist/team/launches.js';
import type { ServiceRpcClient } from '../_shared/credentials.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { launchFailure } from '../_shared/launch-failures.ts';
import { isRecord } from '../_shared/validation.ts';
import { CatalogStepYield } from './creative-image-pool.ts';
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
    actorId: string,
    naming?: ProductCatalogDeps['nameForCatalog']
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
      // A step that stopped to wait (R2 copies of its videos still being made, or another pass
      // holding the creation) is not a failed attempt: it comes back soon without spending one.
      let yielded = false;
      // Only a pass that held the creation and stopped for copies gives its lease back.
      let releaseIntent = false;
      let outcome: unknown = null;
      let videoProgress: { done: number; total: number } | null = null;
      try {
        const { nameSnapshot, ...request } = row.request;
        const ordinal = Number(row.ordinal);
        if (
          nameSnapshot === undefined ||
          (isRecord(nameSnapshot) && nameSnapshot.catalog === null)
        ) {
          outcome = await execute(parseCreateProductCatalogRequest(request), row.actorId);
        } else {
          if (
            !isRecord(nameSnapshot) ||
            typeof nameSnapshot.date !== 'string' ||
            !isLaunchNameTemplate(nameSnapshot.catalog, CATALOG_NAME_FIELDS)
          )
            throw new TeamFunctionError('INVALID_RESPONSE');
          // Frozen with the request: a resume or a read that finishes this creation names it
          // the same way (before, only this worker knew the template).
          const parsed = parseCreateProductCatalogRequest({
            ...request,
            nameTemplate: { catalog: nameSnapshot.catalog, date: nameSnapshot.date, ordinal }
          });
          outcome = await execute(parsed, row.actorId);
        }
        // The agent is still making the re-stitched variations: the creation checkpointed
        // «interrupted» (its lease is free) and comes back when they are ready. That is a wait,
        // not a failed attempt — it neither spends a claim nor reads as LAUNCH_RESULT_UNCERTAIN.
        // An agent that went silent is not waited on for free: that pass counts.
        if (isRecord(outcome) && outcome.outcome === 'preparing_video') {
          const state = outcome.state;
          if (state === 'canceled' || state === 'cancel_requested') {
            code = 'PROCESS_CANCELED';
            retry = false;
          } else {
            yielded = outcome.agentSilent !== true;
            if (!yielded) code = 'AGENT_REQUIRED';
            if (
              Number.isSafeInteger(outcome.registeredCount) &&
              Number.isSafeInteger(outcome.requestedCount)
            )
              videoProgress = {
                done: Number(outcome.registeredCount),
                total: Number(outcome.requestedCount)
              };
          }
        }
      } catch (cause) {
        if (cause instanceof CatalogStepYield) {
          yielded = true;
          releaseIntent = true;
        } else if (cause instanceof TeamFunctionError && cause.code === 'GROUP_RECONCILING') {
          yielded = true;
        } else {
          const failure = launchFailure(cause);
          code = failure.code;
          retry = failure.retryable;
        }
      }
      if (videoProgress)
        await rpc(service, 'service_note_quick_catalog_row_progress', {
          p_attempt: row.attemptId,
          p_ordinal: row.ordinal,
          p_owner: owner,
          p_done: videoProgress.done,
          p_total: videoProgress.total
        }).catch(() => undefined);
      return rpc(service, 'service_settle_quick_catalog_row', {
        p_attempt: row.attemptId,
        p_ordinal: row.ordinal,
        p_owner: owner,
        p_code: code,
        p_retry: retry,
        ...(yielded ? { p_yield: true } : {}),
        ...(releaseIntent ? { p_release_intent: true } : {})
      });
    })
  );
  return {
    claimed: claimed.length,
    settled: settled.filter(result => result.status === 'fulfilled' && result.value === true).length
  };
}
