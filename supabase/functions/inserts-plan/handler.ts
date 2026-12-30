import '../_shared/deno-type-dependencies.ts';
// @deno-types="../../../packages/shared/dist/inserts.d.ts"
import {
  INSERTS_FOLDER_NAME_MAX_CHARS,
  INSERTS_MAX_FOLDERS,
  INSERTS_MAX_SLOTS
} from '../../../packages/shared/dist/inserts.js';
// @deno-types="../../../packages/shared/dist/inserts-ask.d.ts"
import {
  INSERTS_AI_PLAN_SCHEMA,
  INSERTS_CLIP_LABEL_MAX_CHARS,
  INSERTS_CLIP_LABELS,
  INSERTS_PHRASE_MAX_CHARS,
  INSERTS_SYSTEM_PROMPT,
  INSERTS_WISH_MAX_CHARS,
  insertsAnswerFolderNames,
  insertsPlanUserMessage,
  parseInsertsAiPlan,
  type InsertsAiPlan,
  type InsertsPlanRequest
} from '../../../packages/shared/dist/inserts-ask.js';
// @deno-types="../../../packages/shared/dist/team/ai-credits.d.ts"
import {
  INSERTS_VARIATION_PRICE,
  insertsJobPrice
} from '../../../packages/shared/dist/team/ai-credits.js';
import type { ClaudeModel } from '../_shared/claude.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { runPaidStep, type PaidStepDeps } from '../_shared/paid-step.ts';

/**
 * Auto-inserts: which clip folders show what each part of a voiceover is about, paid in
 * чарунки (064).
 *
 * The page cuts the voiceover into phrases; this asks Claude, once per job, what the talk is
 * about from phrase to phrase, which folders show it, and what the buyer's free-text wish means:
 * a mix of folders, a folder kept out. Only the phrases, short notes and what folders and clips
 * are called leave the machine; clips never do. The model answers each folder by its number in
 * the list it was sent (a short integer instead of a path of up to 120 characters); the numbers
 * become names here and the answer is checked against the request, so a folder the model made up
 * never reaches the renderer.
 *
 * The money, the key of the job and the replay of a lost answer are the shared paid step's
 * (_shared/paid-step.ts); the price is insertsJobPrice, and for variations added to a plan that
 * was paid for, INSERTS_VARIATION_PRICE each.
 */

export const INSERTS_FEATURE = 'video_inserts' as const;
export const INSERTS_PLAN_MODEL: ClaudeModel = 'claude-haiku-5-5';
export const INSERTS_PLAN_MAX_TOKENS = 16_000;
/** Generous bound on the prompt: every phrase and every folder at their limits. */
export const INSERTS_PLAN_MAX_INPUT_TOKENS = 150_000;

const MAX_DESCRIPTION = 160;
const MAX_LANGUAGE = 16;
const MAX_SECONDS = 24 * 3600;
/**
 * More letters than a minute of any speech holds. The price is for the minutes the caller names,
 * and the words are all there is here to check them by.
 */
const MAX_CHARS_PER_MINUTE = 5_000;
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
    const clips = (Array.isArray(record.clips) ? record.clips : [])
      .slice(0, INSERTS_CLIP_LABELS)
      .flatMap(clip => text(clip, INSERTS_CLIP_LABEL_MAX_CHARS) ?? []);
    folders.push({
      name,
      ...(description ? { description } : {}),
      ...(clips.length ? { clips } : {})
    });
  }
  // A phrase is known by its place in the list, so none may be left out. A video without words
  // has none, and its wish is still read.
  if (!Array.isArray(raw.phrases)) invalid();
  const phrases = raw.phrases.map(entry => {
    const { text: said, atSeconds } = (entry ?? {}) as Record<string, unknown>;
    const known = typeof atSeconds === 'number' && atSeconds >= 0 && atSeconds <= MAX_SECONDS;
    return {
      text: text(said, INSERTS_PHRASE_MAX_CHARS) ?? '',
      atSeconds: known ? Math.round(atSeconds * 10) / 10 : 0
    };
  });
  if (
    !folders.length ||
    folders.length > INSERTS_MAX_FOLDERS ||
    phrases.length > INSERTS_MAX_SLOTS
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
  const said = phrases.reduce((sum, phrase) => sum + phrase.text.length, 0);
  if (said > MAX_CHARS_PER_MINUTE * Math.ceil(voiceoverMs / 60_000)) invalid();
  const expectedPrice =
    typeof raw.expectedPrice === 'number' && Number.isInteger(raw.expectedPrice)
      ? raw.expectedPrice
      : null;
  const language = text(raw.language, MAX_LANGUAGE);
  const aboutIn = text(raw.aboutIn, MAX_LANGUAGE);
  return {
    plan: {
      folders,
      phrases,
      wish: text(raw.wish, INSERTS_WISH_MAX_CHARS) ?? '',
      ...(language ? { language } : {}),
      ...(aboutIn ? { aboutIn } : {})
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
    // At `low` every phrase is given a folder as if it showed it: the judging is what is asked.
    effort: 'medium' as const,
    system: INSERTS_SYSTEM_PROMPT,
    user: insertsPlanUserMessage(request),
    schema: INSERTS_AI_PLAN_SCHEMA as unknown as Record<string, unknown>,
    maxTokens: INSERTS_PLAN_MAX_TOKENS
  };
}

export interface InsertsPlanResult {
  plan: InsertsAiPlan;
  /** What this request charged: the price, or 0 when the key's plan was already paid for. */
  price: number;
  reused: boolean;
  credits: unknown;
}

/**
 * What a plan is about, as a digest: the words and their moments, the video's length, the wish,
 * and the folders with their descriptions, in whatever order they were sent. The number of
 * variations is not in it, nor is what the clips are called: a file added to a folder does not
 * make a paid reading a new one, and neither does Soty in another language. Another word, folder,
 * description or wish does.
 */
export async function insertsPlanSubject(job: InsertsJobRequest): Promise<string> {
  const { folders, phrases, wish, language } = job.plan;
  const made = JSON.stringify([
    'inserts-plan/1',
    job.voiceoverMs,
    language ?? null,
    wish,
    folders
      .map(folder => [folder.name, folder.description ?? ''])
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
    phrases.map(phrase => [phrase.atSeconds, phrase.text])
  ]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(made));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function planInsertsJob(
  job: InsertsJobRequest,
  deps: PaidStepDeps
): Promise<InsertsPlanResult> {
  const price = insertsJobPrice(job.voiceoverMs, job.variations);
  if (price === null) invalid();
  const checked = (plan: unknown) => {
    // The parser reads anything as a plan, an empty one if need be: that is not worth a чарунка.
    if (typeof plan !== 'object' || plan === null) throw new Error('not a plan');
    return parseInsertsAiPlan(plan, job.plan.folders, job.plan.phrases.length);
  };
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
      read: answer => checked(insertsAnswerFolderNames(answer, job.plan.folders)),
      revive: checked,
      // The talk is read once: a variation more of the same plan costs only itself.
      metered: {
        subject: await insertsPlanSubject(job),
        units: job.variations,
        unitPrice: INSERTS_VARIATION_PRICE
      }
    },
    deps
  );
  return { plan: result, ...receipt };
}
