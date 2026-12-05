import {
  CATALOG_NAME_FIELDS,
  isLaunchNameTemplate
} from '../../../packages/shared/dist/team/launches/name-template.js';
import type { ProductCatalogDeps } from './product-catalog.ts';
import { TEAM_ERROR_CODES } from '../../../packages/shared/dist/team/transport.js';
import { isLaunchUuid } from '../../../packages/shared/dist/team/launches.js';
import { QUICK_CATALOG_BATCH_PRODUCTS_MAX } from '../../../packages/shared/dist/team/catalog-video-set.js';
import type { ServiceRpcClient } from '../_shared/credentials.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { launchFailure } from '../_shared/launch-failures.ts';
import { isRecord } from '../_shared/validation.ts';
import { CatalogStepYield } from './creative-image-pool.ts';
import { parseCreateProductCatalogRequest } from './product-catalog.ts';

/**
 * Answers that say «not now», not «never» (owner, 2026-12-05: four of eight quick catalogs
 * failed at once on the picture pool and one on «Сервер відповів несподівано»). The picture
 * pool refuses while its serving check is older than two minutes or a drawn picture waits for
 * its next probe; the image store and a busy database answer the same way under eight catalogs
 * at once. A row that meets one of these goes back to the line with its usual back-off (up to
 * 24 passes, about an hour) instead of ending red. The creation is resumable, so a pass repeats
 * nothing already done.
 */
export const QUICK_CATALOG_TRANSIENT: ReadonlySet<string> = new Set([
  'GLOBAL_IMAGE_READINESS_UNKNOWN',
  'GLOBAL_IMAGE_POOL_UNAVAILABLE',
  'GLOBAL_IMAGE_ALLOCATION_UNKNOWN',
  'IMAGE_PROVIDER_UNAVAILABLE',
  'IMAGE_PROVIDER_RATE_LIMITED',
  'IMAGE_PUBLIC_VERIFICATION_FAILED',
  'INVALID_RESPONSE',
  'TEAM_TRANSPORT_UNAVAILABLE',
  'RATE_LIMITED'
]);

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
  // The form says this before it sends (`quickCatalogBatchTooLarge`); the database refuses too.
  if (
    requests.reduce((sum, request) => sum + request.productCount, 0) >
    QUICK_CATALOG_BATCH_PRODUCTS_MAX
  )
    throw new TeamFunctionError('INVALID_INPUT');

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
  attemptId?: string,
  limit = 4,
  productBudget: number | null = QUICK_CATALOG_PRODUCTS_IN_FLIGHT
) {
  const owner = crypto.randomUUID();
  const answer = await rpc(service, 'service_claim_quick_catalog_rows', {
    p_owner: owner,
    p_limit: limit,
    ...(attemptId ? { p_attempt: attemptId } : {}),
    ...(productBudget !== null ? { p_product_budget: productBudget } : {})
  });
  // With a budget the answer is {rows, deferred}: rows that were due but held back for room.
  const claimed: unknown = isRecord(answer) ? answer.rows : answer;
  const deferred =
    isRecord(answer) && Number.isSafeInteger(answer.deferred) ? Number(answer.deferred) : 0;
  if (!Array.isArray(claimed) || claimed.length > limit)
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
      let outcome: unknown;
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
          retry = failure.retryable || QUICK_CATALOG_TRANSIENT.has(failure.code);
        }
      }
      // Still to finish: it stopped to wait (copies, variations) or failed in a way worth a retry.
      const open = !canceledCode(code) && (yielded || (code !== null && retry));
      if (videoProgress)
        await rpc(service, 'service_note_quick_catalog_row_progress', {
          p_attempt: row.attemptId,
          p_ordinal: row.ordinal,
          p_owner: owner,
          p_done: videoProgress.done,
          p_total: videoProgress.total
        }).catch(() => undefined);
      const accepted = await rpc(service, 'service_settle_quick_catalog_row', {
        p_attempt: row.attemptId,
        p_ordinal: row.ordinal,
        p_owner: owner,
        p_code: code,
        p_retry: retry,
        ...(yielded ? { p_yield: true } : {}),
        ...(releaseIntent ? { p_release_intent: true } : {})
      });
      return { accepted: accepted === true, open };
    })
  );
  return {
    claimed: claimed.length,
    deferred,
    settled: settled.filter(result => result.status === 'fulfilled' && result.value.accepted)
      .length,
    /**
     * Each claimed row and whether it is still to finish. A row whose pass threw before it
     * settled keeps its lease and comes back on its own: still open.
     */
    rows: settled.map((result, index) => {
      const row = claimed[index];
      return {
        key: isRecord(row) ? `${String(row.attemptId)}:${String(row.ordinal)}` : String(index),
        open: result.status === 'rejected' || result.value.open
      };
    })
  };
}

const canceledCode = (code: string | null) => code === 'PROCESS_CANCELED';

/** How many rows of a batch are made at once, each lane one row at a time. */
export const QUICK_CATALOG_LANES = 8;
/**
 * At most this many products in flight across every lane and every invocation (owner,
 * 2026-12-05: «abc роби, базу не збільшуємо»). On next eight 2 500-product catalogs at once took
 * 2.5–10+ minutes each: every lane rewrote a ~12 MB checkpoint on one Small database and they
 * shared one invocation's CPU, so rows retried and the image pool refused. Under this budget a
 * 2 500-product row runs alone or beside small ones, two never together; rows of 100 still get
 * all eight lanes. A row larger than the budget runs alone. The database keeps the count, so a
 * cron pass and a batch's own request share it (migration 20261229100000).
 */
export const QUICK_CATALOG_PRODUCTS_IN_FLIGHT = 4_000;
/**
 * How long one request keeps making rows. Inside the Edge runtime's wall clock with room to
 * spare; what is left over is the minute cron's, as before.
 */
export const QUICK_CATALOG_DRAIN_MS = 100_000;
/** How often an idle lane asks again while a row of the batch waits (copies, variations). */
export const QUICK_CATALOG_IDLE_MS = 2_000;
/**
 * A waiting row is due again within seconds (settle puts it back 3–15 s out). Nothing to claim
 * for this long means the rows went elsewhere — the cron took them, or they were canceled.
 */
export const QUICK_CATALOG_QUIET_MS = 30_000;

/**
 * Makes rows until there are none left to make, several at a time (owner, 2026-12-05: «дуже
 * довго створення … там явно десь завтики є»).
 *
 * Before, a batch got three passes of four rows right after «Згенерувати», each pass waiting for
 * its slowest row; every other row — the thirteenth on, and any that stopped to wait for an R2
 * copy of its video — waited for the minute cron, which took four more. A batch of twenty rows
 * whose links all existed took minutes. Now every lane claims one row, makes it, and claims the
 * next, so a slow row holds back nothing but itself; and while a row of this batch waits (it
 * comes back due in seconds), idle lanes ask again instead of leaving it to the cron.
 *
 * `follow` keeps lanes waiting for rows that stopped to wait; a cron pass over every batch does
 * not — it ends when nothing is due, and the next minute picks up the rest.
 */
export async function drainQuickCatalogs(
  pass: () => Promise<{
    claimed: number;
    /** Rows due but held back for the products budget; another lane is making room. */
    deferred?: number;
    rows: readonly { key: string; open: boolean }[];
  }>,
  options: {
    lanes?: number;
    budgetMs?: number;
    idleMs?: number;
    follow?: boolean;
    quietMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {}
): Promise<{ claimed: number }> {
  const lanes = Math.max(1, options.lanes ?? QUICK_CATALOG_LANES);
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const deadline = now() + (options.budgetMs ?? QUICK_CATALOG_DRAIN_MS);
  let claimed = 0;
  /** Rows that went back to wait, as their last pass left them; empty once none are left. */
  const waiting = new Set<string>();
  let lastClaimAt = now();
  const lane = async () => {
    while (now() < deadline) {
      const result = await pass();
      claimed += result.claimed;
      for (const row of result.rows) {
        if (row.open) waiting.add(row.key);
        else waiting.delete(row.key);
      }
      if (result.claimed > 0) {
        lastClaimAt = now();
        continue;
      }
      // Held back for room, not idle: the rows in flight finish and free it. Waits as long as
      // the request lasts, in a cron pass too, since the next minute would find the same.
      if ((result.deferred ?? 0) > 0) {
        await sleep(options.idleMs ?? QUICK_CATALOG_IDLE_MS);
        continue;
      }
      if (!options.follow || waiting.size === 0) return;
      if (now() - lastClaimAt >= (options.quietMs ?? QUICK_CATALOG_QUIET_MS)) return;
      await sleep(options.idleMs ?? QUICK_CATALOG_IDLE_MS);
    }
  };
  await Promise.all(Array.from({ length: lanes }, lane));
  return { claimed };
}
