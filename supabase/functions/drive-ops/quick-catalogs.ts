import {
  CATALOG_NAME_FIELDS,
  isLaunchNameTemplate
} from '../../../packages/shared/dist/team/launches/name-template.js';
import type { ProductCatalogDeps } from './product-catalog.ts';
import { TEAM_ERROR_CODES } from '../../../packages/shared/dist/team/transport.js';
import { isLaunchUuid } from '../../../packages/shared/dist/team/launches.js';
import { QUICK_CATALOG_BATCH_PRODUCTS_MAX } from '../../../packages/shared/dist/team/catalog-video-set.js';
import type { ServiceRpcClient } from '../_shared/credentials.ts';
import { quotaRefusalDetails, TeamFunctionError } from '../_shared/errors.ts';
import { keepLease } from '../_shared/lease-keeper.ts';
import { launchFailure } from '../_shared/launch-failures.ts';
import { isRecord } from '../_shared/validation.ts';
import { CatalogStepYield } from './creative-image-pool.ts';
import { parseCreateProductCatalogRequest } from './product-catalog.ts';
import { personalCatalogTemplate } from './launch-name-templates.ts';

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

function rpcFailure(error: { message?: string; details?: unknown }) {
  const code = TEAM_ERROR_CODES.find(known => known === error.message);
  return new TeamFunctionError(code ?? 'TEAM_TRANSPORT_UNAVAILABLE', {
    details: quotaRefusalDetails(code, error.details)
  });
}

async function rpc(service: ServiceRpcClient, name: string, args: Record<string, unknown>) {
  const { data, error } = await service.rpc(name, args);
  if (error) throw rpcFailure(error);
  return data;
}

/**
 * False once the database said it has no claim taking `p_room` (PostgREST PGRST202: before
 * 20261230310000). drive-ops goes out first; until the migration, an invocation claims as
 * before, without room, instead of failing every claim.
 */
let claimTakesRoom = true;

/**
 * False once the database said it has no lease renewal for quick rows (PGRST202: before
 * 20261230330000). Its leases are then 180 s and were never renewed: nothing to do.
 */
let renewsQuickRows = true;

/**
 * Renews the lease of a row this invocation is making (20261230330000): true while it still
 * holds it, false once it does not. Rows are leased for 90 s; a dead invocation's row is free
 * again within that, instead of the 180 s it was never renewed for.
 */
async function renewQuickCatalogRow(
  service: ServiceRpcClient,
  owner: string,
  attemptId: string,
  ordinal: number
): Promise<boolean> {
  if (!renewsQuickRows) return true;
  const { data, error } = await service.rpc('service_renew_quick_catalog_row', {
    p_owner: owner,
    p_attempt: attemptId,
    p_ordinal: ordinal
  });
  if (!error) return data === true;
  if (error.code !== 'PGRST202') throw rpcFailure(error);
  renewsQuickRows = false;
  return true;
}

async function claimQuickCatalogRows(
  service: ServiceRpcClient,
  args: Record<string, unknown>,
  room: number | null
) {
  if (room !== null && claimTakesRoom) {
    const { data, error } = await service.rpc('service_claim_quick_catalog_rows', {
      ...args,
      p_room: room
    });
    if (!error) return data;
    if (error.code !== 'PGRST202') throw rpcFailure(error);
    claimTakesRoom = false;
  }
  return rpc(service, 'service_claim_quick_catalog_rows', args);
}

/** A day as names write it: `YYYY-MM-DD`, and one the calendar has. */
const isNameDate = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
  Number.isFinite(Date.parse(`${value}T00:00:00Z`));

export async function admitQuickCatalogs(
  service: ServiceRpcClient,
  actorId: string,
  command: Record<string, unknown>
) {
  const { teamId, attemptKey, rows } = command;
  // The member's own catalog name template (1.8.2), frozen with each row in place of the space's;
  // an unusable one is no template, and the space's names the catalogs.
  const catalogNameTemplate = personalCatalogTemplate(command.catalogNameTemplate);
  // The sender's own day for the names: by UTC a batch sent after midnight in Kyiv was dated
  // yesterday. Judged by its form alone, so a batch sent again under its key reads the same.
  const nameDate = isNameDate(command.nameDate) ? command.nameDate : null;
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
    return {
      ...request,
      ...(catalogNameTemplate ? { catalogNameTemplate } : {}),
      ...(nameDate ? { nameDate } : {})
    };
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

/**
 * How a drain shares one invocation between its lanes (20261230310000): claims are taken one at
 * a time (`turn`), each with the products the invocation may still take on (`room`, null when it
 * holds nothing), and what was claimed is reported before the rows run (`claimed`), with the
 * due rows the claim left within the products budget (`dueLeft`).
 */
export interface QuickCatalogClaimSlot {
  turn: <T>(claim: () => Promise<T>) => Promise<T>;
  room: () => number | null;
  claimed: (products: number, rows: number, dueLeft: number) => void;
}

/** What a claimed row weighs, as the claim weighs it (private.quick_catalog_row_products). */
function rowProducts(row: unknown): number {
  const count = isRecord(row) && isRecord(row.request) ? row.request.productCount : undefined;
  return typeof count === 'number' && Number.isFinite(count)
    ? Math.max(1, Math.min(100_000, Math.floor(count)))
    : 1;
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
  productBudget: number | null = quickCatalogProductsInFlight(),
  slot?: QuickCatalogClaimSlot
) {
  const owner = crypto.randomUUID();
  /** When the claim was sent: no later than the time its lease was granted. */
  let claimSentAt = Date.now();
  const answer = await (slot?.turn ?? (<T>(claim: () => Promise<T>) => claim()))(async () => {
    claimSentAt = Date.now();
    const reply = await claimQuickCatalogRows(
      service,
      {
        p_owner: owner,
        p_limit: limit,
        ...(attemptId ? { p_attempt: attemptId } : {}),
        ...(productBudget !== null ? { p_product_budget: productBudget } : {})
      },
      slot ? slot.room() : null
    );
    const rows: unknown = isRecord(reply) ? reply.rows : reply;
    if (Array.isArray(rows))
      slot?.claimed(
        rows.reduce<number>((sum, row) => sum + rowProducts(row), 0),
        rows.length,
        isRecord(reply) && Number.isSafeInteger(reply.dueLeft) ? Number(reply.dueLeft) : 0
      );
    return reply;
  });
  // With a budget the answer is {rows, deferred}: rows that were due but held back for room.
  const claimed: unknown = isRecord(answer) ? answer.rows : answer;
  const deferred =
    isRecord(answer) && Number.isSafeInteger(answer.deferred) ? Number(answer.deferred) : 0;
  // Rows too big for what this invocation still holds: another invocation should take them.
  const roomDeferred =
    isRecord(answer) && Number.isSafeInteger(answer.roomDeferred) ? Number(answer.roomDeferred) : 0;
  // When the next waiting row of this scope is due again; null when none is waiting.
  const nextDueInMs =
    isRecord(answer) && Number.isSafeInteger(answer.nextDueInMs)
      ? Math.max(0, Number(answer.nextDueInMs))
      : null;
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
      const attemptId = row.attemptId;
      const ordinal = Number(row.ordinal);
      // Held while it is made: a lost renewal is only told, since the creation's own lease
      // keeps a second invocation from making the same catalog, and the settle refuses a row
      // this owner no longer holds.
      const lease = keepLease({
        since: claimSentAt,
        renew: () => renewQuickCatalogRow(service, owner, attemptId, ordinal),
        onLost: () => console.warn('[quick catalogs] row lease lost', attemptId, ordinal)
      });
      try {
        const { nameSnapshot, nameDate, ...request } = row.request;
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
            nameTemplate: {
              catalog: nameSnapshot.catalog,
              // A row admitted before the day travelled with it has the server's own.
              date: isNameDate(nameDate) ? nameDate : nameSnapshot.date,
              ordinal
            }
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
          } else if (state === 'unknown' && outcome.variantsFailed === true) {
            // An R2 set with a variation out of its three runs: nothing will make it. The row
            // ends, failed — it used to come back every fifteen seconds for ever, and the
            // batch read «re-stitching: 0 of 1» without end (perf-bench, 2026-12-07).
            code = 'PROCESS_FAILED';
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
      } finally {
        await lease.stop();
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
  // What this pass made, weighed as the claim weighs it (private.quick_catalog_row_products).
  const products = claimed.reduce<number>((sum, row) => sum + rowProducts(row), 0);
  return {
    claimed: claimed.length,
    deferred,
    roomDeferred,
    nextDueInMs,
    products,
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
 * The lanes of one invocation in force: the constant, or the function secret of that name (1–8).
 * Rows of one invocation share its CPU; with fewer lanes the rest of a batch goes to other
 * invocations (`fanOut`), so this is set from measurements without a release.
 */
export function quickCatalogLanes(): number {
  const raw = (
    globalThis as typeof globalThis & { Deno?: { env: { get(name: string): string | undefined } } }
  ).Deno?.env.get('QUICK_CATALOG_LANES');
  const value = raw === undefined ? NaN : Number(raw);
  return Number.isSafeInteger(value) && value >= 1 && value <= 8 ? value : QUICK_CATALOG_LANES;
}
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
 * The budget in force: QUICK_CATALOG_PRODUCTS_IN_FLIGHT, or the function secret of that name,
 * so it can be raised and measured on next (7 500 = three 2 500 rows) without a release.
 */
export function quickCatalogProductsInFlight(): number {
  const raw = (
    globalThis as typeof globalThis & { Deno?: { env: { get(name: string): string | undefined } } }
  ).Deno?.env.get('QUICK_CATALOG_PRODUCTS_IN_FLIGHT');
  const value = raw === undefined ? NaN : Number(raw);
  return Number.isSafeInteger(value) && value >= 500 && value <= 50_000
    ? value
    : QUICK_CATALOG_PRODUCTS_IN_FLIGHT;
}
/**
 * How long one request keeps claiming rows. Inside the Edge runtime's wall clock with room to
 * spare; what is left over goes to the request the drain wakes as it ends.
 */
export const QUICK_CATALOG_DRAIN_MS = 100_000;
/** How often an idle lane asks again while a row of the batch waits (copies, variations). */
export const QUICK_CATALOG_IDLE_MS = 2_000;
/**
 * No row is claimed this close to the end of a drain's budget (next, 2026-12-05: a 2 500-product
 * row is ~12 s of work). It is left to the request the drain wakes as it ends, which starts
 * with a whole budget, rather than started at the edge of this one's.
 */
export const QUICK_CATALOG_CLAIM_MARGIN_MS = 15_000;
/**
 * Products one request makes before it hands the rest to a fresh one (next 20f6405e, 8 × 2 500:
 * rows 1–6 ready by 85 s in one request, then row 7 held its lease untouched until ~265 s, the
 * mark of an invocation that ended mid-row and left its lease to run out). Each 2 500 row
 * rewrites a checkpoint of megabytes, so one request making a whole batch heaps up CPU and
 * memory until the runtime stops it. Past this many a drain stops claiming and wakes the next
 * request, which starts clean. Three 2 500-product rows; any number of small ones up to that.
 */
export const QUICK_CATALOG_PRODUCTS_PER_REQUEST = 7_500;
/**
 * A waiting row is due again within seconds (settle puts it back 3–15 s out). Nothing to claim
 * for this long means the rows went elsewhere — the cron took them, or they were canceled.
 */
export const QUICK_CATALOG_QUIET_MS = 30_000;

/**
 * Products one invocation holds at once (perf/catalog-many, 2026-12-07). A row is checkpoints,
 * picture draws and sheet rows in the invocation's CPU and memory; on production, batches of
 * 2–8 catalogs in one invocation ran ~2× in parallel. Past this a lane leaves the next row to
 * another invocation and wakes one (`fanOut`). An invocation holding nothing takes any row, so a
 * row of 2 500 runs alone in its own; rows of 100 still fill all eight lanes.
 */
export const QUICK_CATALOG_PRODUCTS_PER_INVOCATION = 2_500;

/** The cap in force: the constant, or the function secret of that name (500–50 000). */
export function quickCatalogProductsPerInvocation(): number {
  const raw = (
    globalThis as typeof globalThis & { Deno?: { env: { get(name: string): string | undefined } } }
  ).Deno?.env.get('QUICK_CATALOG_PRODUCTS_PER_INVOCATION');
  const value = raw === undefined ? NaN : Number(raw);
  return Number.isSafeInteger(value) && value >= 500 && value <= 50_000
    ? value
    : QUICK_CATALOG_PRODUCTS_PER_INVOCATION;
}

/**
 * Wakes drive-ops `/quick-catalogs/drain` (migrations 20261229110000, 20261230310000) when a row
 * is claimable now or within seconds.
 * - A hand-off (what a drain left as it ends): at most once per 5 s, so drains ending together
 *   never fan out.
 * - `fanOut`: `invocations` more (1–4) beside a full one, at most once per second.
 * Best effort: the minute cron is still there.
 */
export async function wakeQuickCatalogs(
  service: ServiceRpcClient,
  options: { fanOut?: boolean; invocations?: number } = {}
): Promise<boolean> {
  const invocations = Math.min(4, Math.max(1, Math.floor(options.invocations ?? 1)));
  try {
    return (
      (await rpc(
        service,
        'service_wake_quick_catalogs',
        options.fanOut
          ? { p_fan_out: true, ...(invocations > 1 ? { p_invocations: invocations } : {}) }
          : {}
      )) === true
    );
  } catch {
    return false;
  }
}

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
  pass: (slot: QuickCatalogClaimSlot) => Promise<{
    claimed: number;
    /** Rows due but held back for the products budget; another lane is making room. */
    deferred?: number;
    /** Rows due but too big for what this invocation still holds; another invocation's. */
    roomDeferred?: number;
    /** When the next waiting row is due again, if the claim said. */
    nextDueInMs?: number | null;
    /** Products of the rows this pass made. */
    products?: number;
    rows: readonly { key: string; open: boolean }[];
  }>,
  options: {
    lanes?: number;
    budgetMs?: number;
    /** No claim closer than this to the end of the budget; at most a third of it. */
    marginMs?: number;
    /** Products after which this drain stops claiming and leaves the rest to the next request. */
    productsPerRequest?: number;
    /** Products this invocation holds at once; past it a row is another invocation's. */
    productsPerInvocation?: number;
    /**
     * Wakes this many more invocations for rows this one has no lane or room for (throttled by
     * the database).
     */
    fanOut?: (invocations: number) => Promise<unknown>;
    idleMs?: number;
    follow?: boolean;
    quietMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {}
): Promise<{ claimed: number; unfinished: boolean }> {
  const lanes = Math.max(1, options.lanes ?? QUICK_CATALOG_LANES);
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const budget = options.budgetMs ?? QUICK_CATALOG_DRAIN_MS;
  // The last moment a lane may claim: a row started later would run past the budget's edge.
  const lastClaim =
    now() + budget - Math.min(options.marginMs ?? QUICK_CATALOG_CLAIM_MARGIN_MS, budget / 3);
  const idle = options.idleMs ?? QUICK_CATALOG_IDLE_MS;
  const productCap = options.productsPerRequest ?? QUICK_CATALOG_PRODUCTS_PER_REQUEST;
  const invocationCap = options.productsPerInvocation ?? QUICK_CATALOG_PRODUCTS_PER_INVOCATION;
  let claimed = 0;
  let products = 0;
  /** Products and rows this invocation is making right now. */
  let inFlight = 0;
  let rowsInFlight = 0;
  /** When this drain last asked for another invocation: at most once per idle period. */
  let lastFanOut = -Infinity;
  const fanOut = (invocations: number) => {
    if (!options.fanOut || now() - lastFanOut < idle) return;
    lastFanOut = now();
    void options.fanOut(invocations).catch(() => undefined);
  };
  // Claims leave one at a time, so two lanes never both read an empty invocation.
  let turns: Promise<unknown> = Promise.resolve();
  const slot: QuickCatalogClaimSlot = {
    turn: claim => {
      const next = turns.then(claim);
      turns = next.catch(() => undefined);
      return next;
    },
    room: () => (inFlight === 0 ? null : Math.max(0, invocationCap - inFlight)),
    claimed: (count, rows, dueLeft) => {
      inFlight += count;
      rowsInFlight += rows;
      // Every lane busy and rows due: another invocation starts them now, not when a lane frees.
      if (dueLeft > 0 && rowsInFlight >= lanes) fanOut(Math.ceil(dueLeft / lanes));
    }
  };
  /**
   * Something was left when the drain ended: rows held back for room, a waiting row due soon,
   * or a lane stopped by the clock. The caller then wakes the next request instead of leaving
   * the rest to the minute cron.
   */
  let unfinished = false;
  /** Rows that went back to wait, as their last pass left them; empty once none are left. */
  const waiting = new Set<string>();
  let lastClaimAt = now();
  const lane = async () => {
    for (;;) {
      if (now() >= lastClaim || products >= productCap) {
        // Out of time, or made its share: the next request, woken by the caller, takes the
        // rest, if there is any (the wake asks the database first).
        unfinished = true;
        return;
      }
      const result = await pass(slot);
      inFlight = Math.max(0, inFlight - (result.products ?? 0));
      rowsInFlight = Math.max(0, rowsInFlight - result.claimed);
      claimed += result.claimed;
      products += result.products ?? 0;
      for (const row of result.rows) {
        if (row.open) waiting.add(row.key);
        else waiting.delete(row.key);
      }
      if (result.claimed > 0) {
        lastClaimAt = now();
        continue;
      }
      // Too big for this invocation: another one takes it now, and this lane waits for room
      // here in case none comes (the database throttles the wake, so lanes never fan out more
      // than one invocation a second).
      if ((result.roomDeferred ?? 0) > 0) {
        fanOut(1);
        await sleep(idle);
        continue;
      }
      // Held back for room, not idle: the rows in flight finish and free it. Waits as long as
      // the request lasts, in a cron pass too, since the next minute would find the same.
      if ((result.deferred ?? 0) > 0) {
        await sleep(idle);
        continue;
      }
      // A waiting row due again while this drain may still claim: be there when it is.
      const nextDue = result.nextDueInMs;
      if (typeof nextDue === 'number') {
        if (now() + nextDue < lastClaim) {
          lastClaimAt = now();
          await sleep(Math.max(250, Math.min(nextDue, idle * 4)));
          continue;
        }
        unfinished = true;
        return;
      }
      if (!options.follow || waiting.size === 0) return;
      if (now() - lastClaimAt >= (options.quietMs ?? QUICK_CATALOG_QUIET_MS)) return;
      await sleep(idle);
    }
  };
  await Promise.all(Array.from({ length: lanes }, lane));
  return { claimed, unfinished };
}
