import '../_shared/deno-type-dependencies.ts';
// @deno-types="../../../packages/shared/dist/inserts.d.ts"
import {
  INSERTS_AI_PLAN_SCHEMA,
  INSERTS_FOLDER_NAME_MAX_CHARS,
  INSERTS_MAX_FOLDERS,
  INSERTS_MAX_SLOTS,
  INSERTS_PHRASE_MAX_CHARS,
  INSERTS_SYSTEM_PROMPT,
  INSERTS_WISH_MAX_CHARS,
  insertsAnswerFolderNames,
  insertsPlanUserMessage,
  parseInsertsAiPlan,
  type InsertsAiPlan,
  type InsertsPlanRequest
} from '../../../packages/shared/dist/inserts.js';
// @deno-types="../../../packages/shared/dist/team/ai-credits.d.ts"
import {
  AI_PRICE_VERSION,
  insertsJobPrice
} from '../../../packages/shared/dist/team/ai-credits.js';
import { recordModelUsage, type Rpc } from '../_shared/ai-allowance.ts';
import { callUpperUsd, CreditRefusal, debitCredits, settleCredits } from '../_shared/ai-credits.ts';
import { callStructured, type ClaudeClient, type ClaudeModel } from '../_shared/claude.ts';
import { TeamFunctionError } from '../_shared/errors.ts';

/**
 * Auto-inserts: which clip folder suits each phrase of a voiceover, paid in чарунки (064).
 *
 * The agent cuts the voiceover into slots; this asks Claude, once per job, which folder fits
 * each slot's phrase and what the buyer's free-text wish means as folder shares. Only folder
 * names, short notes and phrases leave the machine; clips never do. The model answers each
 * folder by its number in the list it was sent (a short integer instead of a path of up to 120
 * characters, so 400 slots fit the output limit); the numbers become names here and the answer
 * is checked against the request, so a folder the model made up never reaches the renderer.
 *
 * Money: the job's price (see insertsJobPrice) is the one the button showed or nothing runs.
 * A job key is claimed before the charge, so the same key returns the kept plan for free, a
 * key whose call failed is refunded and spent, and a key nothing was charged for stays free.
 */

export const INSERTS_FEATURE = 'video_inserts';
export const INSERTS_PLAN_MODEL: ClaudeModel = 'claude-haiku-5-5';
export const INSERTS_PLAN_MAX_TOKENS = 16_000;
/** Generous bound on the prompt: every slot's phrase and every folder at their limits. */
export const INSERTS_PLAN_MAX_INPUT_TOKENS = 150_000;

const MAX_DESCRIPTION = 160;
const MAX_LANGUAGE = 16;
const JOB_KEY = /^[A-Za-z0-9_-]{8,100}$/u;

export interface InsertsJobRequest {
  plan: InsertsPlanRequest;
  jobKey: string;
  voiceoverMs: number;
  variations: number;
  /** The price the button showed; null from a client that predates чарунки. */
  expectedPrice: number | null;
  priceVersion: string | null;
}

function invalid(): never {
  throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
}

function unavailable(): never {
  throw new TeamFunctionError('MODEL_UNAVAILABLE', { retryable: true });
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

/** The body is the caller's: every field is bounded before any of it reaches the model. */
export function parseInsertsPlanRequest(body: unknown): InsertsJobRequest {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) invalid();
  const raw = body as Record<string, unknown>;
  const folders: InsertsPlanRequest['folders'] = [];
  for (const entry of Array.isArray(raw.folders) ? raw.folders : []) {
    const record = (entry ?? {}) as Record<string, unknown>;
    const name = text(record.name, INSERTS_FOLDER_NAME_MAX_CHARS);
    if (!name || folders.some(folder => folder.name === name)) continue;
    const description = text(record.description, MAX_DESCRIPTION);
    folders.push(description ? { name, description } : { name });
  }
  const slots: InsertsPlanRequest['slots'] = [];
  for (const entry of Array.isArray(raw.slots) ? raw.slots : []) {
    const record = (entry ?? {}) as Record<string, unknown>;
    const index = record.index;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) continue;
    if (slots.some(slot => slot.index === index)) continue;
    const phrase = text(record.phrase, INSERTS_PHRASE_MAX_CHARS) ?? '';
    const at = record.atSeconds;
    slots.push(
      typeof at === 'number' && Number.isFinite(at) && at >= 0 && at <= 24 * 3600
        ? { index, phrase, atSeconds: Math.round(at * 10) / 10 }
        : { index, phrase }
    );
  }
  if (
    !folders.length ||
    folders.length > INSERTS_MAX_FOLDERS ||
    !slots.length ||
    slots.length > INSERTS_MAX_SLOTS
  ) {
    invalid();
  }
  const jobKey = typeof raw.jobKey === 'string' && JOB_KEY.test(raw.jobKey) ? raw.jobKey : null;
  const { voiceoverMs, variations } = raw;
  if (
    !jobKey ||
    typeof voiceoverMs !== 'number' ||
    typeof variations !== 'number' ||
    insertsJobPrice(voiceoverMs, variations) === null
  ) {
    invalid();
  }
  const expectedPrice =
    typeof raw.expectedPrice === 'number' && Number.isInteger(raw.expectedPrice)
      ? raw.expectedPrice
      : null;
  const language = text(raw.language, MAX_LANGUAGE);
  return {
    plan: {
      folders,
      slots,
      wish: text(raw.wish, INSERTS_WISH_MAX_CHARS) ?? '',
      ...(language ? { language } : {})
    },
    jobKey,
    voiceoverMs,
    variations,
    expectedPrice,
    priceVersion: typeof raw.priceVersion === 'string' ? raw.priceVersion : null
  };
}

/** The structured request for one plan; the model and its limits are fixed here. */
export function insertsPlanCall(request: InsertsPlanRequest) {
  return {
    model: INSERTS_PLAN_MODEL,
    // Matching phrases to a short list of folders is routine work.
    effort: 'low' as const,
    system: INSERTS_SYSTEM_PROMPT,
    user: insertsPlanUserMessage(request),
    schema: INSERTS_AI_PLAN_SCHEMA as unknown as Record<string, unknown>,
    maxTokens: INSERTS_PLAN_MAX_TOKENS
  };
}

/** A plan by folder names (the kept one), checked against the folders and slots of the request. */
export function checkedPlan(value: unknown, request: InsertsPlanRequest): InsertsAiPlan {
  const slotIndexes = new Set(request.slots.map(slot => slot.index));
  const plan = parseInsertsAiPlan(value, request.folders, Math.max(...slotIndexes) + 1);
  return { ...plan, slots: plan.slots.filter(slot => slotIndexes.has(slot.index)) };
}

export interface InsertsPlanDeps {
  userId: string;
  serviceRpc: Rpc;
  client: ClaudeClient | null;
  signal?: AbortSignal;
  now?: () => number;
}

export interface InsertsPlanResult {
  plan: InsertsAiPlan;
  /** What this request charged: the price, or 0 when the key's plan was already paid for. */
  price: number;
  reused: boolean;
  credits: unknown;
}

function refusalError(refusal: CreditRefusal, price: number): TeamFunctionError {
  const details: Record<string, string | number | boolean | null> = { price };
  for (const [key, value] of Object.entries(refusal.details))
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
      details[key] = value;
  return new TeamFunctionError(refusal.code, { retryable: false, details });
}

export async function planInsertsJob(
  job: InsertsJobRequest,
  deps: InsertsPlanDeps
): Promise<InsertsPlanResult> {
  // Checked before anything is charged: without a model there is nothing to pay for.
  const client = deps.client;
  if (!client) unavailable();
  const price = insertsJobPrice(job.voiceoverMs, job.variations);
  if (price === null) invalid();
  if (job.expectedPrice === null)
    throw new TeamFunctionError('CLIENT_UPGRADE', { retryable: false });
  if (job.expectedPrice !== price || job.priceVersion !== AI_PRICE_VERSION) {
    throw new TeamFunctionError('PRICE_CHANGED', {
      retryable: false,
      details: { price, priceVersion: AI_PRICE_VERSION }
    });
  }
  const opKey = `${INSERTS_FEATURE}:${job.jobKey}`;
  const rpc = deps.serviceRpc;

  const claimed = await rpc('service_video_inserts_plan_claim', {
    p_user: deps.userId,
    p_op_key: opKey,
    p_price: price
  });
  if (claimed.error) {
    if ((claimed.error.message ?? '').includes('KEY_REUSED'))
      throw new TeamFunctionError('KEY_REUSED', { retryable: false });
    unavailable();
  }
  const claim = (claimed.data ?? {}) as { state?: unknown; plan?: unknown };
  if (claim.state === 'done') {
    return { plan: checkedPlan(claim.plan, job.plan), price: 0, reused: true, credits: null };
  }
  // The same key is being answered by another request right now: ask again in a moment.
  if (claim.state === 'running')
    throw new TeamFunctionError('IDEMPOTENCY_CONFLICT', { retryable: true });
  // A failed key had its money back; running it again would be free. A new job needs a new key.
  if (claim.state !== 'claimed') throw new TeamFunctionError('KEY_REUSED', { retryable: false });

  let credits: unknown = null;
  try {
    const debit = await debitCredits(rpc, {
      userId: deps.userId,
      opKey,
      feature: INSERTS_FEATURE,
      amount: price,
      priceVersion: AI_PRICE_VERSION,
      subjectId: null,
      usdUpper: callUpperUsd(
        INSERTS_PLAN_MODEL,
        INSERTS_PLAN_MAX_INPUT_TOKENS,
        INSERTS_PLAN_MAX_TOKENS
      )
    });
    if (debit.replayed) throw new TeamFunctionError('KEY_REUSED', { retryable: false });
    credits = debit.credits;
  } catch (error) {
    // Nothing was charged: the key stays free for a try once there is money.
    await rpc('service_video_inserts_plan_release', { p_user: deps.userId, p_op_key: opKey });
    if (error instanceof CreditRefusal) throw refusalError(error, price);
    if (error instanceof TeamFunctionError) throw error;
    unavailable();
  }

  let plan: InsertsAiPlan | null = null;
  let failure: 'MODEL_UNAVAILABLE' | 'MODEL_OUTPUT_REJECTED' = 'MODEL_UNAVAILABLE';
  try {
    const outcome = await callStructured(client, insertsPlanCall(job.plan), {
      signal: deps.signal ?? new AbortController().signal,
      ...(deps.now ? { now: deps.now } : {}),
      record: entry =>
        recordModelUsage(rpc, {
          feature: INSERTS_FEATURE,
          userId: deps.userId,
          subjectId: null,
          entry,
          opKey
        })
    });
    // The model answers folders by number; the kept and returned plan names them.
    if (outcome.ok)
      plan = checkedPlan(insertsAnswerFolderNames(outcome.value, job.plan.folders), job.plan);
    else if (outcome.reason !== 'unavailable') failure = 'MODEL_OUTPUT_REJECTED';
  } catch {
    // An answer that does not fit the request is the model's fault, not the person's.
    failure = 'MODEL_OUTPUT_REJECTED';
  }

  if (!plan) {
    const refund = await rpc('service_video_inserts_plan_fail', {
      p_user: deps.userId,
      p_op_key: opKey
    });
    if (refund.error) console.error('inserts plan refund failed', refund.error.code ?? 'unknown');
    // `refunded` tells the page the money is back and this key is spent: only then does it take
    // a new key. Without it (the refund failed, so the key still reads as running) the page
    // keeps the key, and the claim gives the money back once the run is five minutes old.
    // Every failure before the charge carries no `refunded`: nothing was taken.
    throw new TeamFunctionError(failure, {
      retryable: failure === 'MODEL_UNAVAILABLE',
      details: { refunded: !refund.error }
    });
  }
  const kept = await rpc('service_video_inserts_plan_finish', { p_op_key: opKey, p_plan: plan });
  if (kept.error) console.error('inserts plan keep failed', kept.error.code ?? 'unknown');
  await settleCredits(rpc, opKey);
  return { plan, price, reused: false, credits };
}
