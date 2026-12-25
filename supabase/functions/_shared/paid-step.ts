import './deno-type-dependencies.ts';
// @deno-types="../../../packages/shared/dist/team/ai-credits.d.ts"
import { AI_PRICE_VERSION } from '../../../packages/shared/dist/team/ai-credits.js';
import { recordModelUsage, type Rpc } from './ai-allowance.ts';
import {
  callUpperUsd,
  CreditRefusal,
  debitCredits,
  settleCredits,
  type CreditFeature
} from './ai-credits.ts';
import { requireBoughtSpace } from './bought-space.ts';
import {
  callStructured,
  type ClaudeClient,
  type ClaudeRequest,
  type StructuredFailure,
  type StructuredOutcome
} from './claude.ts';
import { TeamFunctionError } from './errors.ts';

/** What a step's own asking comes to; a `StructuredOutcome` is one. */
export type PaidAnswer = { ok: true; value: unknown } | { ok: false; reason: StructuredFailure };

/**
 * One paid AI step, the same for every feature: a price shown on a button, one model call, a
 * checked result. What a feature writes itself is only what it asks and how it reads the answer.
 *
 * Money: the price is the one the button showed or nothing runs. The job key is claimed before
 * the charge, so the same key returns the kept result for free, a key whose call failed is
 * refunded and spent, and a key nothing was charged for stays free. A run that dies in between
 * is refunded by the database, ten minutes later. (Database side: 20270110100000_ai_jobs.sql and
 * 20270112100000_ai_jobs_stale_refund.sql; a new feature adds its name to `private.ai_features`.)
 */
export interface PaidStep<Result extends object> {
  feature: CreditFeature;
  /** The client's key of this job; the same key is the same paid job. */
  jobKey: string;
  /** What the server says the job costs. */
  price: number;
  /** The price the button showed; null from a client that predates чарунки. */
  expectedPrice: number | null;
  priceVersion: string | null;
  request: ClaudeRequest;
  /**
   * For a step that may need several calls (a batch asked again in halves): every `ask` is one
   * recorded call. Left out, `request` is asked once. `request` still prices the month's hold.
   */
  answer?: (ask: (request: ClaudeRequest) => Promise<StructuredOutcome>) => Promise<PaidAnswer>;
  /** A generous bound on the prompt, for the month's hold. */
  maxInputTokens: number;
  /** The model's answer as the result the person paid for; throws when it does not fit. */
  read: (answer: unknown) => Result;
  /**
   * What this result costs when it is less than the price: only a part of the job was done. At
   * least 1; the difference goes back in the same step that keeps the result, so it goes back once.
   */
  charged?: (result: Result) => number;
  /** A kept result, checked again against this request. */
  revive: (kept: unknown) => Result;
  /**
   * A job that makes several things of one answer, and is charged only for those not paid for
   * yet. How many were paid for is read from the server's own journal (20270301100000), so
   * `price` is then the most the job can cost, and the caller's number is only what its button
   * showed: a job that costs less is charged less, one that costs more does not run.
   */
  metered?: PaidUnits;
}

export interface PaidUnits {
  /** What the job is about, whatever the number: 64 hex characters, made here of the request. */
  subject: string;
  /** How many things are asked for. */
  units: number;
  /** What one more costs once the answer is there. */
  unitPrice: number;
}

export interface PaidStepDeps {
  userId: string;
  serviceRpc: Rpc;
  /**
   * Database calls made as the person asking, for what only they may be told: whether they have
   * a bought space. Without it no step is run.
   */
  callerRpc?: Rpc;
  client: ClaudeClient | null;
  signal?: AbortSignal;
  now?: () => number;
}

export interface PaidStepOutcome<Result> {
  result: Result;
  /** What this request charged: the price, or 0 when the key was already paid for. */
  price: number;
  reused: boolean;
  credits: unknown;
}

function unavailable(): never {
  throw new TeamFunctionError('MODEL_UNAVAILABLE', { retryable: true });
}

function refusalError(refusal: CreditRefusal, price: number): TeamFunctionError {
  const details: Record<string, string | number | boolean | null> = { price };
  for (const [key, value] of Object.entries(refusal.details))
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
      details[key] = value;
  return new TeamFunctionError(refusal.code, { retryable: false, details });
}

export async function runPaidStep<Result extends object>(
  step: PaidStep<Result>,
  deps: PaidStepDeps
): Promise<PaidStepOutcome<Result>> {
  // Whoever the page showed the button to, the shared key answers only a bought space.
  await requireBoughtSpace(deps.callerRpc);
  // Checked before anything is charged: without a model there is nothing to pay for.
  const client = deps.client;
  if (!client) unavailable();
  const { feature, metered } = step;
  if (step.expectedPrice === null)
    throw new TeamFunctionError('CLIENT_UPGRADE', { retryable: false });
  const priceChanged = (now: number) =>
    new TeamFunctionError('PRICE_CHANGED', {
      retryable: false,
      details: { price: now, priceVersion: AI_PRICE_VERSION }
    });
  if (
    step.priceVersion !== AI_PRICE_VERSION ||
    (!metered && step.expectedPrice !== step.price) ||
    step.expectedPrice < 0
  )
    throw priceChanged(step.price);
  const opKey = `${feature}:${step.jobKey}`;
  const rpc = deps.serviceRpc;

  const claimed = metered
    ? await rpc('service_ai_job_claim_units', {
        p_user: deps.userId,
        p_feature: feature,
        p_op_key: opKey,
        p_subject: metered.subject,
        p_units: metered.units,
        p_full_price: step.price,
        p_unit_price: metered.unitPrice,
        p_expected_price: step.expectedPrice
      })
    : await rpc('service_ai_job_claim', {
        p_user: deps.userId,
        p_feature: feature,
        p_op_key: opKey,
        p_price: step.price
      });
  if (claimed.error) {
    if ((claimed.error.message ?? '').includes('KEY_REUSED'))
      throw new TeamFunctionError('KEY_REUSED', { retryable: false });
    unavailable();
  }
  const claim = (claimed.data ?? {}) as { state?: unknown; result?: unknown; price?: unknown };
  if (claim.state === 'done')
    return { result: step.revive(claim.result), price: 0, reused: true, credits: null };
  // The same key is being answered by another request right now: ask again in a moment.
  if (claim.state === 'running')
    throw new TeamFunctionError('IDEMPOTENCY_CONFLICT', { retryable: true });
  if (claim.state === 'price') throw priceChanged(Number(claim.price));
  // A failed key had its money back; running it again would be free. A new job needs a new key.
  if (claim.state !== 'claimed') throw new TeamFunctionError('KEY_REUSED', { retryable: false });
  // What the journal says it costs: the units that were paid for before are not in it.
  const price = metered ? Number(claim.price) : step.price;
  /** The answer that was paid for before; only the units are new. */
  const known = metered ? (claim.result ?? null) : null;

  let credits: unknown = null;
  try {
    const debit = await debitCredits(rpc, {
      userId: deps.userId,
      opKey,
      feature,
      amount: price,
      priceVersion: AI_PRICE_VERSION,
      subjectId: null,
      // Nothing is asked of the model for units of an answer that is here.
      usdUpper:
        known === null
          ? callUpperUsd(step.request.model, step.maxInputTokens, step.request.maxTokens)
          : 0
    });
    if (debit.replayed) throw new TeamFunctionError('KEY_REUSED', { retryable: false });
    credits = debit.credits;
  } catch (error) {
    // Nothing was charged: the key stays free for a try once there is money.
    await rpc('service_ai_job_release', { p_user: deps.userId, p_op_key: opKey });
    if (error instanceof CreditRefusal) throw refusalError(error, price);
    if (error instanceof TeamFunctionError) throw error;
    unavailable();
  }

  let result: Result | null = null;
  let failure: 'MODEL_UNAVAILABLE' | 'MODEL_OUTPUT_REJECTED' = 'MODEL_UNAVAILABLE';
  try {
    if (known !== null) result = step.revive(known);
    else {
      const ask = (request: ClaudeRequest) =>
        callStructured(client, request, {
          signal: deps.signal ?? new AbortController().signal,
          ...(deps.now ? { now: deps.now } : {}),
          record: entry =>
            recordModelUsage(rpc, { feature, userId: deps.userId, subjectId: null, entry, opKey })
        });
      const outcome = step.answer ? await step.answer(ask) : await ask(step.request);
      if (outcome.ok) result = step.read(outcome.value);
      else if (outcome.reason !== 'unavailable') failure = 'MODEL_OUTPUT_REJECTED';
    }
  } catch {
    // An answer that does not fit the request is the model's fault, not the person's.
    failure = 'MODEL_OUTPUT_REJECTED';
  }

  if (!result) {
    const refund = await rpc('service_ai_job_fail', { p_user: deps.userId, p_op_key: opKey });
    if (refund.error) console.error(`${feature} refund failed`, refund.error.code ?? 'unknown');
    // `refunded` tells the page the money is back and this key is spent: only then does it take
    // a new key. Without it (the refund failed, so the key still reads as running) the page
    // keeps the key, and the database gives the money back once the run is ten minutes old.
    // Every failure before the charge carries no `refunded`: nothing was taken.
    throw new TeamFunctionError(failure, {
      retryable: failure === 'MODEL_UNAVAILABLE',
      details: { refunded: !refund.error }
    });
  }
  const due = Math.max(1, Math.min(price, step.charged?.(result) ?? price));
  const part = due < price;
  const kept = await (part
    ? rpc('service_ai_job_finish_part', {
        p_user: deps.userId,
        p_op_key: opKey,
        p_result: result,
        p_charge: due
      })
    : rpc('service_ai_job_finish', { p_op_key: opKey, p_result: result }));
  // A job that was not kept still runs for the database, which soon gives the whole price back.
  if (kept.error) console.error(`${feature} keep failed`, kept.error.code ?? 'unknown');
  await settleCredits(rpc, opKey);
  if (part && !kept.error)
    return { result, price: due, reused: false, credits: kept.data ?? credits };
  return { result, price, reused: false, credits };
}
