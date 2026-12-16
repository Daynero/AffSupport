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
import { insertsJobPrice } from '../../../packages/shared/dist/team/ai-credits.js';
import type { ClaudeModel } from '../_shared/claude.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { runPaidStep, type PaidStepDeps } from '../_shared/paid-step.ts';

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
 * The money, the key of the job and the replay of a lost answer are the shared paid step's
 * (_shared/paid-step.ts); the price is insertsJobPrice.
 */

export const INSERTS_FEATURE = 'video_inserts' as const;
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

export interface InsertsPlanResult {
  plan: InsertsAiPlan;
  /** What this request charged: the price, or 0 when the key's plan was already paid for. */
  price: number;
  reused: boolean;
  credits: unknown;
}

export async function planInsertsJob(
  job: InsertsJobRequest,
  deps: PaidStepDeps
): Promise<InsertsPlanResult> {
  const price = insertsJobPrice(job.voiceoverMs, job.variations);
  if (price === null) invalid();
  const { result, ...receipt } = await runPaidStep<InsertsAiPlan>(
    {
      feature: INSERTS_FEATURE,
      jobKey: job.jobKey,
      price,
      expectedPrice: job.expectedPrice,
      priceVersion: job.priceVersion,
      request: insertsPlanCall(job.plan),
      maxInputTokens: INSERTS_PLAN_MAX_INPUT_TOKENS,
      // The model answers folders by number; the kept and returned plan names them.
      read: answer => checkedPlan(insertsAnswerFolderNames(answer, job.plan.folders), job.plan),
      revive: kept => checkedPlan(kept, job.plan)
    },
    deps
  );
  return { plan: result, ...receipt };
}
