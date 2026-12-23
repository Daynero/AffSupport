import '../_shared/deno-type-dependencies.ts';
// @deno-types="../../../packages/shared/dist/landing-editor/ask.d.ts"
import {
  landingAskPrice,
  readLandingAsk,
  type LandingAsk,
  type LandingTextAnswers
} from '../../../packages/shared/dist/landing-editor/ask.js';
import { requireBoughtSpace, requireSpaceMember } from '../_shared/bought-space.ts';
import type { ClaudeModel, ClaudeRequest } from '../_shared/claude.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { runPaidStep, type PaidStepDeps } from '../_shared/paid-step.ts';
import {
  landingPrompt,
  readAnalysis,
  readFormsAnswer,
  readPicturesAnswer,
  readTranslation
} from './model.ts';

/**
 * The landing editor's four questions (097), paid in чарунки: which names and prices a landing is
 * about, its text in another language, the case forms of a new name, and which of its pictures have
 * words drawn on them.
 *
 * Only words and small copies of pictures leave the machine: no markup, no addresses, no file
 * names, and nothing is logged. What the model is asked and how its answer is checked is model.ts;
 * the money, the key of the job and the replay of a lost answer are the shared paid step's
 * (_shared/paid-step.ts); the price is landingAskPrice, the same function the button asks.
 */

/** The model a transcript is translated with; `high` there was what stopped it inventing words. */
export const LANDING_MODEL: ClaudeModel = 'claude-haiku-5-5';

const CALLS = {
  // `maxInput` bounds the prompt for the month's hold: a character is at worst about a token.
  analyze: { feature: 'landing_analyze', effort: 'medium', maxTokens: 8_000, maxInput: 30_000 },
  // Answers have taken up to four tokens a character, thinking included: 16 000 of a full part.
  translate: { feature: 'landing_translate', effort: 'high', maxTokens: 20_000, maxInput: 16_000 },
  // Twenty languages with six cases of three names are about 7 000 tokens, and thinking as many.
  forms: { feature: 'landing_analyze', effort: 'medium', maxTokens: 20_000, maxInput: 4_000 },
  // 24 pictures of at most 640 px are about 13 000 tokens; the hold has room for a dearer count.
  pictures: { feature: 'landing_analyze', effort: 'medium', maxTokens: 8_000, maxInput: 40_000 }
} as const;

const JOB_KEY = /^[A-Za-z0-9_-]{8,100}$/u;
const TEAM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface LandingTextJob {
  ask: LandingAsk;
  /** The space the editor is open in; the caller has to be its member. */
  teamId: string;
  jobKey: string;
  /** The price the button showed; null when the client named none. */
  expectedPrice: number | null;
  priceVersion: string | null;
}

function invalid(): never {
  throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
}

/** The body is the caller's: every field is bounded before any of it reaches the model. */
export function parseLandingTextJob(body: unknown): LandingTextJob {
  const ask = readLandingAsk(body);
  if (!ask) invalid();
  const { teamId, jobKey, expectedPrice, priceVersion } = body as Record<string, unknown>;
  if (typeof teamId !== 'string' || !TEAM_ID.test(teamId)) invalid();
  if (typeof jobKey !== 'string' || !JOB_KEY.test(jobKey)) invalid();
  return {
    ask,
    teamId,
    jobKey,
    expectedPrice: Number.isInteger(expectedPrice) ? (expectedPrice as number) : null,
    priceVersion: typeof priceVersion === 'string' ? priceVersion : null
  };
}

export function landingTextCall(ask: LandingAsk): ClaudeRequest {
  const { effort, maxTokens } = CALLS[ask.action];
  return { model: LANDING_MODEL, effort, maxTokens, ...landingPrompt(ask) };
}

type LandingAnswer = LandingTextAnswers[keyof LandingTextAnswers];

function readAnswer(ask: LandingAsk, value: unknown): LandingAnswer {
  if (ask.action === 'analyze') {
    const analysis = readAnalysis(ask, value);
    if (analysis) return { analysis };
  } else if (ask.action === 'translate') {
    const translation = readTranslation(ask, value);
    if (translation) return { translation };
  } else if (ask.action === 'forms') {
    const forms = readFormsAnswer(ask, value);
    if (forms) return { forms };
  } else {
    const pictures = readPicturesAnswer(ask, value);
    if (pictures) return { pictures };
  }
  throw new Error('LANDING_ANSWER_REJECTED');
}

async function digest(ask: LandingAsk): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(ask));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...hash].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function landingTextJob(
  job: LandingTextJob,
  deps: PaidStepDeps
): Promise<LandingAnswer & { price: number; reused: boolean; credits: unknown }> {
  // Only a bought space has the AI of the editor, and only from a space the caller belongs to:
  // nothing is reserved or asked without both.
  await requireBoughtSpace(deps.callerRpc);
  await requireSpaceMember(deps.callerRpc, job.teamId);
  const { ask } = job;
  const price = landingAskPrice(ask);
  if (price === null) invalid();
  const call = CALLS[ask.action];
  const asked = await digest(ask);
  const { result, ...receipt } = await runPaidStep<{ asked: string; answer: LandingAnswer }>(
    {
      feature: call.feature,
      // Three actions share a feature: the action is part of the key, so one never replays another.
      jobKey: `${ask.action}:${job.jobKey}`,
      price,
      expectedPrice: job.expectedPrice,
      priceVersion: job.priceVersion,
      request: landingTextCall(ask),
      maxInputTokens: call.maxInput,
      read: value => ({ asked, answer: readAnswer(ask, value) }),
      // The kept answer was checked against its own question: it is given back to that one only.
      revive: kept => {
        const was = (kept ?? {}) as { asked?: unknown; answer?: LandingAnswer };
        if (was.asked !== asked || !was.answer)
          throw new TeamFunctionError('KEY_REUSED', { retryable: false });
        return { asked, answer: was.answer };
      }
    },
    deps
  );
  return { ...result.answer, ...receipt };
}
